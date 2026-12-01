import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
// @ts-expect-error Native ESM development fixture.
import { isolateTestEnvironment } from "../scripts/test-environment.mjs";
import { ensureLibraryRootMarker } from "../src/library-runtime.ts";

// Normal npm test workers discard inherited SFL_* settings. A release tester
// can explicitly point a standalone node --test run at the installed binary.
const entry = process.env.SFL_SESSION_TEST_ENTRY
  ? path.resolve(process.env.SFL_SESSION_TEST_ENTRY) : path.resolve(import.meta.dirname, "../src/index.ts");
async function isolated(t: {after: (cb: () => Promise<void>) => void}) {
  const cwd = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "sfl session test "));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const library = path.join(cwd, "library");
  await ensureLibraryRootMarker(library);
  return { cwd, env: isolateTestEnvironment({ ...process.env }, cwd, library) };
}

test("session recovers frame boundaries, rejects hidden operations, exposes real schemas, and closes on EOF", async t => {
  const options = await isolated(t);
  const requests = [
    Buffer.from([255]), Buffer.from("x".repeat(8 * 1024 * 1024 + 1)),
    '{"id":"bad","op":"help","args":[]}', '{"id":1,"op":"figure_library_apply_publication_pr"}',
    '{"id":2,"op":"preview"}', '{"id":3,"op":"help","args":{"op":"preview"}}', '{"id":4,"op":"help"}',
  ];
  const stdout = execFileSync(process.execPath, [entry, "session"], {
    ...options, input: Buffer.concat(requests.flatMap(r => [Buffer.from(r), Buffer.from("\r\n")])), encoding: "utf8", timeout: 30_000,
  });
  const rows = stdout.trim().split("\n").map(r => JSON.parse(r));
  assert.equal(rows.length, requests.length);
  assert.deepEqual(rows.slice(0, 5).map(r => [r.id, r.ok, r.error.code]), [
    [null, false, "invalid_json"], [null, false, "frame_too_large"], ["bad", false, "invalid_request"],
    [1, false, "unknown_operation"], [2, false, "invalid_arguments"],
  ]);
  assert.ok(rows[5].result.inputSchema.required.includes("resultSetId"));
  assert.ok(rows[6].result.operations.some((o: {op:string}) => o.op === "materialize-apply"));
  for (const [args, expected] of [[["--list"], rows[6].result], [["--help", "preview"], rows[5].result]] as const) {
    assert.deepEqual(JSON.parse(execFileSync(process.execPath, [entry, "session", ...args], { ...options, encoding: "utf8" })), expected);
  }
});

test("two independent CLI sessions enforce the actual import, publish, exact-preview and materialization gates", { timeout: 90_000 }, async t => {
  const options = await isolated(t);
  function start() {
    const child = spawn(process.execPath, [entry, "session"], { ...options, windowsHide: true, stdio: ["pipe","pipe","pipe"] });
    let stderr = "", disconnected = false;
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const finished = once(child, "close");
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    let seq = 0;
    return {
      async call(op: string, args: Record<string,unknown> = {}) {
        const id = ++seq;
        child.stdin.write(JSON.stringify({ id, op, args }) + "\n");
        const line = await lines.next(); assert.ok(!line.done, "missing CLI response");
        const reply = JSON.parse(line.value);
        assert.equal(reply.id, id);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        assert.ok(!("_meta" in reply.result), "never expose App-private metadata");
        return reply.result;
      },
      disconnectReader() {
        disconnected = true;
        child.stdout.destroy();
        child.stdin.end('{"id":"host-gone","op":"help"}\n');
      },
      async close() {
        if (!disconnected) child.stdin.end();
        const [code] = await finished;
        assert.equal(code, disconnected ? 1 : 0, stderr);
        assert.doesNotMatch(stderr, /Unhandled 'error'|Emitted 'error'/u);
      },
    };
  }
  const active = start(), other = start();
  const title = "FigureYa59volcanoV2", application = "Read the synthetic CLI-local release.";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const imagePath = path.join(options.cwd, "my image.png");
  const sourcePath = path.join(options.cwd, "my script.R");
  await fs.writeFile(imagePath, png);
  await fs.writeFile(sourcePath, "# Fixture: never execute\n");
  let previewFile: string | undefined, disconnectedImage: string | undefined;
  try {
    const working = (await active.call("import-plan", {
      mode:"create", templateId:title, title, description: application, application, tags:["volcano"], license:"MIT",
      assetKind:"plot_template", language:"R", plotFamily:"volcano", codeStatus:"reviewed", executionStatus:"not_run",
      visualAssets:[{assetId:"visual",sourcePath:imagePath,visualRole:"source_reference",mediaType:"image/png"}],
      codeAssets:[{assetId:"code",sourcePath,language:"R",codeOrigin:"user_supplied"}], canonicalCodeAssetId:"code",
      figureCodeLinks:[{visualAssetId:"visual",codeAssetIds:["code"],relationship:"user_supplied_pair",evidence:"One specified fixture pair",confirmedBy:"user"}],
      confirmations:{createOrUpdate:true,figureUnitBoundary:true,multiImageGrouping:true,assetKind:true,canonicalImplementation:true,
        codeRelationships:true,codeOrigin:true,executionClaim:true,duplicateDecision:"create_new"},
    })).structuredContent;
    assert.equal(working.envelope.outcome, "needs_user_confirmation", JSON.stringify(working.envelope));
    const p = working.plan;
    const created = await active.call("import-apply", { planDigest:p.planDigest, operationId:"session-fixture-import",
      expectedAction:p.action, expectedTemplateId:p.templateId, expectedSeriesDigest:p.expectedSeriesDigest });
    assert.equal(created.structuredContent.envelope.outcome, "applied");
    const publish = (await active.call("publish-plan", {templateId:title})).structuredContent;
    assert.equal(publish.envelope.outcome, "needs_user_confirmation");
    const pub = await active.call("publish-apply", { planDigest:publish.plan.planDigest, operationId:"session-fixture-publish",
      expectedTemplateId:title, expectedSeriesDigest:publish.plan.expectedSeriesDigest });
    assert.equal(pub.structuredContent.envelope.outcome, "applied");

    const found = (await active.call("search", { query:title })).structuredContent;
    const same = found.candidates.filter((c: {title:string}) => c.title === title);
    assert.deepEqual(new Set(same.map((c:{providerId:string}) => c.providerId)), new Set(["org.scientificfigurelibrary.local","org.figureya.module"]));
    const local = same.find((c:{providerId:string}) => c.providerId === "org.scientificfigurelibrary.local");
    const ref = {providerId:local.providerId, exactSelector:local.exactSelector};
    const target = { ...ref, destination:path.join(options.cwd,"output"), allowNetwork:false };
    assert.equal((await active.call("materialize-plan", target)).structuredContent.envelope.code, "preview_required");
    const thumbs = await active.call("images", {resultSetId:found.resultSetId,candidateIds:[local.candidateId]});
    const thumb = thumbs.content.find((b:{type:string}) => b.type === "image");
    assert.ok(thumb?.path && !thumb.data && !thumbs.structuredContent.previewChallenge);
    const preview = await active.call("preview",{ ...ref,resultSetId:found.resultSetId });
    assert.equal(preview.structuredContent.envelope.code,"exact_preview_ready");
    const block = preview.content.find((b:{type:string}) => b.type === "image");
    assert.ok(block && !block.data && path.isAbsolute(block.path));
    previewFile = String(block.path);
    assert.equal((await fs.readFile(previewFile)).subarray(1, 4).toString(), "PNG");
    const challenge = {previewChallenge:preview.structuredContent.previewChallenge};
    assert.ok(!(await other.call("confirm", challenge)).structuredContent.previewReceipt);
    const receipt = (await active.call("confirm", challenge)).structuredContent.previewReceipt;
    assert.ok(receipt);
    assert.ok(!(await active.call("confirm", challenge)).structuredContent.previewReceipt);
    const planned = (await active.call("materialize-plan",{ ...target,previewReceipt:receipt })).structuredContent;
    assert.equal(planned.envelope.outcome, "needs_user_confirmation");
    await assert.rejects(fs.stat(planned.plan.target), {code:"ENOENT"});
    const apply = {planDigest:planned.plan.planDigest,operationId:"session-fixture-output",expectedProviderId:ref.providerId,expectedTarget:planned.plan.target};
    assert.equal((await active.call("materialize-apply",apply)).structuredContent.envelope.outcome,"applied");
    assert.ok((await fs.stat(planned.plan.target)).isDirectory());
    assert.equal((await active.call("materialize-apply",apply)).structuredContent.envelope.outcome,"replayed");
    const second = (await other.call("search", {query:title})).structuredContent;
    const secondImage = await other.call("preview", {...ref, resultSetId:second.resultSetId});
    disconnectedImage = secondImage.content.find((b:{type:string}) => b.type === "image").path;
    other.disconnectReader();
  } finally { await Promise.all([active.close(),other.close()]); }
  await assert.rejects(fs.stat(previewFile!), {code:"ENOENT"});
  await assert.rejects(fs.stat(disconnectedImage!), {code:"ENOENT"});
});
