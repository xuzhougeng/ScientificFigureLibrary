import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { createLibraryService } from "../src/library-service.ts";
import { ensureLibraryRootMarker } from "../src/library-runtime.ts";
import { DefaultProviderRegistry, LocalPublishedProviderAdapter } from "../src/provider-registry.ts";
import { LOCAL_LIBRARY_PROVIDER_ID } from "../src/providers.ts";
import { CliCoreOperationError, createCliCore } from "../src/service/cli-core.ts";

// No installed provider is contacted or changed; the only adapter is the temporary Local Published library.
test("session discovery is an allowlist; local intake, publish and exact-preview calls preserve the service guards", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-session-core-"));
  const previous = { ...process.env };
  const user = path.join(root, "user"), library = path.join(root, "library");
  for (const key of Object.keys(process.env)) if (/^(SFL_|FIGURE_LIBRARY_|FIGURE_WORKSPACE_|FIGUREYA_|PERSONAL_MODULE_)/iu.test(key)) delete process.env[key];
  for (const key of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_CACHE_HOME"]) process.env[key] = user;
  Object.assign(process.env, { FIGURE_LIBRARY_DIR: library, FIGURE_WORKSPACE_DIR: path.join(root, "workspace"), SFL_DIAGNOSTICS_DIR: path.join(root, "diagnostics") });
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    await fs.rm(root, { recursive: true, force: true });
  });
  await ensureLibraryRootMarker(library);
  const service = await createLibraryService({ registry: new DefaultProviderRegistry([new LocalPublishedProviderAdapter()]) });
  t.after(() => service.close());
  const core = createCliCore(service);
  const listed = core.help().operations!.map(item => item.op);
  assert.deepEqual(listed, ["search", "page", "catalog", "describe", "images", "preview", "confirm", "materialize-plan", "materialize-apply",
    "plot-task", "skill", "sources", "status", "review", "working-preview", "history", "import-plan", "import-apply", "publish-plan", "publish-apply"]);
  for (const op of listed) {
    const help = core.help(op);
    assert.equal(help.op, op);
    assert.ok(help.title && help.description && help.inputSchema);
    assert.doesNotThrow(() => JSON.stringify(help));
  }
  assert.deepEqual(core.help("confirm").inputSchema?.required, ["previewChallenge"]);
  assert.ok(core.help("materialize-plan").inputSchema?.properties?.previewReceipt);
  assert.ok(core.help("materialize-apply").inputSchema?.required?.includes("expectedTarget"));
  for (const hidden of ["__proto__", "constructor", "toString", "figure_library_preview_exact", "figure_library_apply_publication_pr",
    "figure_library_plan_bind_global", "figure_library_apply_publish", "apply", "help"]) {
    assert.throws(() => core.help(hidden), CliCoreOperationError);
    await assert.rejects(core.call(hidden, {}), CliCoreOperationError);
  }
  await assert.rejects(core.call("search", { query: "" }), z.ZodError);
  const data = async (op: string, args: Record<string, unknown>) => {
    const result = await core.call(op, args);
    assert.ok(result.structuredContent, JSON.stringify(result.content));
    return result.structuredContent;
  };
  const code = (value: Record<string, unknown>) => (value.envelope as Record<string, unknown>).code;
  const source = path.join(root, "fixture.png");
  await fs.writeFile(source, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  const templateId = "session-core-fixture";
  const intake = await data("import-plan", {
    mode: "create", templateId, title: "Session core fixture", description: "A visual reference.", application: "Test the session.",
    license: "MIT", assetKind: "visual_reference", language: "none", codeStatus: "none", executionStatus: "not_run",
    visualAssets: [{ assetId: "figure-1", sourcePath: source, visualRole: "source_reference", mediaType: "image/png" }],
    primaryVisualAssetId: "figure-1", confirmations: { createOrUpdate: true, figureUnitBoundary: true, primaryPreview: true,
      assetKind: true, executionClaim: true, duplicateDecision: "create_new" },
  });
  assert.equal(code(intake), "working_revision_plan_ready");
  const plan = intake.plan as Record<string, unknown>;
  const workingApply = { planDigest: plan.planDigest, operationId: "core-create", expectedAction: plan.action, expectedTemplateId: templateId, expectedSeriesDigest: plan.expectedSeriesDigest };
  const saved = await data("import-apply", workingApply);
  assert.equal((saved.envelope as Record<string, unknown>).outcome, "applied");
  const working = (await data("review", { templateId })).workingContent as Record<string, unknown>;
  assert.equal(working.title, "Session core fixture");
  const workingImage = await core.call("working-preview", { templateId, revisionId: working.revisionId, contentDigest: working.contentDigest });
  assert.ok(workingImage.content.some(block => block.type === "image"));
  assert.ok(!workingImage.structuredContent?.previewReceipt);
  const publicPlan = (await data("publish-plan", { templateId })).plan as Record<string, unknown>;
  const published = await data("publish-apply", { planDigest: publicPlan.planDigest, operationId: "core-publish", expectedTemplateId: templateId, expectedSeriesDigest: publicPlan.expectedSeriesDigest });
  assert.equal((published.envelope as Record<string, unknown>).outcome, "applied");

  const found = await data("search", { query: "Session core fixture", providerIds: [LOCAL_LIBRARY_PROVIDER_ID], limit: 1 });
  const candidate = (found.candidates as Record<string, unknown>[])[0]!;
  assert.equal(candidate.templateId, templateId);
  const reference = { providerId: candidate.providerId, exactSelector: candidate.exactSelector };
  const destination = path.join(root, "destination");
  const writePlanArgs = { ...reference, destination, allowNetwork: false };
  assert.equal(code(await data("materialize-plan", writePlanArgs)), "preview_required", "search results do not authorize a write");
  const seen = await core.call("preview", { resultSetId: found.resultSetId, ...reference });
  assert.ok(seen.content.some(block => block.type === "image"));
  const challenge = seen.structuredContent?.previewChallenge;
  assert.equal(typeof challenge, "string");
  const confirmed = await data("confirm", { previewChallenge: challenge });
  assert.equal(typeof confirmed.previewReceipt, "string");
  const again = await data("confirm", { previewChallenge: challenge });
  assert.notEqual((again.envelope as Record<string, unknown>).outcome, "ok", "a challenge cannot be confirmed twice");
  assert.equal(await fs.stat(destination).then(() => true, () => false), false, "confirmation alone writes nothing to the project");
  await fs.mkdir(destination);
  const materialPlan = (await data("materialize-plan", { ...writePlanArgs, previewReceipt: confirmed.previewReceipt })).plan as Record<string, unknown>;
  assert.equal(materialPlan.providerId, LOCAL_LIBRARY_PROVIDER_ID);
  await assert.rejects(fs.stat(String(materialPlan.target)), { code: "ENOENT" }, "planning does not write");
  const applyArgs = { planDigest: materialPlan.planDigest, operationId: "core-materialize", expectedProviderId: materialPlan.providerId, expectedTarget: materialPlan.target };
  const applied = await data("materialize-apply", applyArgs);
  assert.equal((applied.envelope as Record<string, unknown>).outcome, "applied");
  const replay = await data("materialize-apply", applyArgs);
  assert.equal((replay.envelope as Record<string, unknown>).outcome, "replayed");
  await service.close();
  await assert.rejects(core.call("skill", {}), /session is closed/);
});
