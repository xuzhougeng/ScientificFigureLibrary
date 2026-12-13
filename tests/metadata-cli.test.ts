import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
// @ts-expect-error Shared ESM fixture used for non-worker subprocesses too.
import { isolateTestEnvironment } from "../scripts/test-environment.mjs";

const entry = path.resolve(import.meta.dirname, "../src/index.ts");

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "sfl cli with spaces "));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = isolateTestEnvironment({ ...process.env }, cwd);
  return {
    cwd,
    run(args: string[], input?: string | Buffer) {
      const child = spawnSync(process.execPath, [entry, ...args], { cwd, env, input, encoding: "utf8", timeout: 45_000, windowsHide: true });
      if (child.error) throw child.error;
      assert.equal(child.signal, null);
      return { ...child, json(expected: number) {
        assert.equal(child.status, expected, child.stderr + child.stdout);
        // JSON.parse also refuses stray stdout banners or a second envelope.
        return JSON.parse(child.stdout);
      } };
    },
  };
}

test("shell CLI returns an opaque versioned reference usable from another process, via stdin or a UTF-8 file", async t => {
  const { cwd, run } = await fixture(t);
  const found = run(["search", "FigureYa59volcanoV2", "--limit", "1"]).json(0);
  assert.equal(found.schema, "figure-library.cli.search.v1");
  assert.equal(found.query, "FigureYa59volcanoV2");
  assert.ok(found.total >= 1 && found.sources.length >= 1);
  assert.equal(found.candidates.length, 1);
  const candidate = found.candidates[0];
  assert.ok(candidate.title && candidate.sourceLabel);
  assert.equal(candidate.ref.providerId, candidate.ref.exactSelector.providerId);
  for (const key of ["resultSetId", "cursor", "previewReceipt", "candidateId", "dataUri"]) {
    assert.ok(!JSON.stringify(found).includes(`"${key}":`), key);
  }
  const ref = JSON.stringify(candidate.ref);
  const description = run(["describe", "--ref-file", "-", "--json"], ref).json(0);
  assert.equal(description.schema, "figure-library.cli.describe.v1");
  assert.equal(description.item.title, candidate.title);
  assert.deepEqual(description.item.ref, candidate.ref);
  const filename = "选中的 ref.json";
  await writeFile(path.join(cwd, filename), "\uFEFF" + ref, "utf8");
  assert.deepEqual(run(["describe", "--ref-file", filename]).json(0), description);
  const stale = structuredClone(candidate.ref);
  stale.exactSelector.identity = { ...stale.exactSelector.identity, contentDigest: "sha256:" + "f".repeat(64) };
  assert.equal(run(["describe", "--ref-file", "-"], JSON.stringify(stale)).json(1).error.code, "describe_failed");
});

test("shell CLI distinguishes empty results, invalid inputs and operational failures; typos do not start MCP", async t => {
  const { run } = await fixture(t);
  const empty = run(["search", "--", "--NOSUCHQxYz9876543210"]).json(0);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.candidates, []);
  for (const [args, input, exitCode, code] of [
    [["serach"], undefined, 2, "invalid_arguments"],
    [["search", "a", "--limit", "13"], undefined, 2, "invalid_arguments"],
    [["search", "a", "--limit", "2.5"], undefined, 2, "invalid_arguments"],
    [["search", "   "], undefined, 2, "invalid_arguments"],
    [["describe", "--ref-file", "missing file.json"], undefined, 1, "ref_read_failed"],
    [["describe", "--ref-file", "-"], Buffer.from([0xff, 0xfe, 0x31]), 2, "invalid_ref"],
    [["describe", "--ref-file", "-"], '{"providerId":"one","exactSelector":{"providerId":"two","schema":"figure-library.provider-selector.v1","kind":"demo","identity":{}}}', 2, "invalid_ref"],
    [["describe", "--ref-file", "-"], '{"title":"choose this namesake"}', 2, "invalid_ref"],
    [["describe", "--ref-file", "a", "--ref-file", "b"], undefined, 2, "invalid_arguments"],
  ] as const) {
    const out = run([...args], input).json(exitCode);
    assert.equal(out.schema, "figure-library.cli.error.v1");
    assert.equal(out.error.code, code);
    if (args[0] === "serach") assert.match(out.error.message, /Run sfl --help/u);
  }
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /MCP server over stdio/u);
  assert.match(help.stdout, /^  sfl catalog\b/mu);
  assert.match(help.stdout, /^  sfl search <query>/mu);
  for (const command of ["catalog", "search", "describe", "session"]) {
    const out = run([command, "--help"]);
    assert.equal(out.status, 0);
    assert.match(out.stdout, new RegExp("^Usage: sfl " + command + "\\b", "m"));
    if (command === "describe") {
      assert.match(out.stdout, /candidate's unchanged ref/u);
      assert.match(out.stdout, /^Example: sfl describe --ref-file/mu);
    }
  }
  assert.match(run(["session", "--not-an-option"]).json(2).error.message, /^Usage: sfl session/u);
});

test("shell CLI catalog supports facets, filters, analysis-only exclusion and pipes exact refs into describe --include-code", async t => {
  const { run } = await fixture(t);
  const facetsOnly = run(["catalog", "--limit", "0", "--json"]).json(0);
  assert.equal(facetsOnly.schema, "figure-library.cli.catalog.v1");
  assert.ok(facetsOnly.total > 200);
  assert.equal(facetsOnly.entries.length, 0);
  assert.ok(facetsOnly.excludedAnalysisCount >= 20, "pure data-prep FigureYa modules are excluded from default figure catalog");
  for (const key of ["resultSetId", "cursor", "previewReceipt", "candidateId", "dataUri"]) {
    assert.ok(!JSON.stringify(facetsOnly).includes(`"${key}":`), key);
  }

  const volcanoCatalog = run(["catalog", "--family-group", "volcano", "--limit", "5"]).json(0);
  assert.equal(volcanoCatalog.schema, "figure-library.cli.catalog.v1");
  assert.ok(volcanoCatalog.entries.length >= 1);
  const firstEntry = volcanoCatalog.entries[0];
  assert.equal(firstEntry.familyGroup, "volcano");
  assert.equal(firstEntry.ref.providerId, firstEntry.ref.exactSelector.providerId);

  const described = run(["describe", "--ref-file", "-", "--include-code"], JSON.stringify(firstEntry.ref)).json(0);
  assert.equal(described.schema, "figure-library.cli.describe.v1");
  assert.equal(described.item.templateId, firstEntry.templateId);
  assert.ok(described.item.codeInspection, "describe --include-code returns codeInspection metadata");
  assert.ok(["ready", "source_pack_or_network_required"].includes(described.item.codeInspection.availability));

  assert.equal(run(["catalog", "--family-group", "not-a-group"]).json(2).error.code, "invalid_arguments");
  assert.equal(run(["catalog", "unexpected-positional"]).json(2).error.code, "invalid_arguments");
});
