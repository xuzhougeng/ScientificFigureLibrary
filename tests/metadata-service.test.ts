import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CatalogIndex } from "../src/catalog.ts";
import { createLibraryService } from "../src/library-service.ts";
import { ensureLibraryRootMarker } from "../src/library-runtime.ts";
import { DefaultProviderRegistry, FigureYaProviderAdapter, LocalPublishedProviderAdapter } from "../src/provider-registry.ts";
import { FIGUREYA_PROVIDER_ID, LOCAL_LIBRARY_PROVIDER_ID } from "../src/providers.ts";
import { PreviewConfirmationStore } from "../src/preview-confirmation.ts";
import { VersionedTemplateLibrary } from "../src/versioned-library.ts";

test("one-shot metadata lookup retains exact identities across fresh services and releases without previews or session tokens", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-one-shot-"));
  const previous = process.env.FIGURE_LIBRARY_DIR;
  process.env.FIGURE_LIBRARY_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.FIGURE_LIBRARY_DIR; else process.env.FIGURE_LIBRARY_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  });
  await ensureLibraryRootMarker(root);
  const library = new VersionedTemplateLibrary(root);
  const templateId = "FigureYa59volcanoV2";
  const bytes = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  async function publish(name: string) {
    await library.applyCreateWorking(await library.planCreateWorking({ templateId, candidate: {
      title: templateId, description: "A source-qualified fixture", application: "Metadata from " + name, dataProfile: "Test table",
      assetKind: "visual_reference", codeStatus: "none", executionStatus: "not_run", license: "MIT", language: "none", tags: ["volcano"],
      visualGrouping: { visualAssetPaths: ["visuals/source/example.png"], confirmedBy: "user" },
      assets: [{ logicalPath: "visuals/source/example.png", role: "visual", visualRole: "source_reference", mediaType: "image/png", bytes }],
    } }), "working-" + name);
    await library.applyPublish(await library.planPublish({ templateId }), "publish-" + name);
  }
  await publish("first");

  const fail = () => { throw new Error("metadata should not request candidate images or session tokens"); };
  const firstService = await createLibraryService({ metadataOnly: true, registry: new DefaultProviderRegistry([new LocalPublishedProviderAdapter(), new FigureYaProviderAdapter()]) });
  const firstPreview = t.mock.method(CatalogIndex.prototype, "previewAvailable", fail);
  const registrations = t.mock.method(PreviewConfirmationStore.prototype, "registerResultSet", fail);
  const localPreview = t.mock.method(VersionedTemplateLibrary.prototype as unknown as { checkedRevisionAsset: () => unknown }, "checkedRevisionAsset", fail);
  const search = await firstService.metadata.search({ query: templateId, limit: 5 });
  await firstService.close();
  const same = search.candidates.filter(c => c.templateId === templateId && c.title === templateId);
  assert.deepEqual(same.map(c => c.ref.providerId).sort(), [LOCAL_LIBRARY_PROVIDER_ID, FIGUREYA_PROVIDER_ID].sort());
  assert.equal(same[0]?.retrievalScore, 100);
  assert.ok(search.total >= 2);
  const data = JSON.stringify(search);
  assert.ok(!data.includes(root) && !data.includes("Metadata from first"));
  assert.doesNotMatch(data, /resultSetId|previewDataUrl|previewReceipt|previewChallenge|thumbnailUri|candidateId|correlationId/);
  assert.equal(localPreview.mock.callCount(), 0); localPreview.mock.restore();
  const local = same.find(c => c.ref.providerId === LOCAL_LIBRARY_PROVIDER_ID)!;
  const bundled = same.find(c => c.ref.providerId === FIGUREYA_PROVIDER_ID)!;
  await publish("second");

  const figureYa = new FigureYaProviderAdapter();
  const registry = new DefaultProviderRegistry([new LocalPublishedProviderAdapter(), figureYa]);
  const nextService = await createLibraryService({ metadataOnly: true, registry });
  t.after(() => nextService.close());
  const a = await nextService.metadata.describe(local.ref), b = await nextService.metadata.describe(bundled.ref);
  assert.equal((a as Record<string, unknown>).application, "Metadata from first", "never substitute the newer Published Head");
  assert.equal((a as Record<string, unknown>).dataProfile, "Test table");
  assert.deepEqual(a.ref, local.ref); assert.deepEqual(b.ref, bundled.ref);
  assert.equal(b.title, templateId);
  await assert.rejects(nextService.metadata.describe({ ...local.ref, providerId: bundled.ref.providerId }), /does not match/);
  await assert.rejects(nextService.metadata.describe({ ...local.ref, exactSelector: { ...local.ref.exactSelector,
    identity: { ...local.ref.exactSelector.identity, releaseId: "missing-release" } } }), /exact reference is unavailable/);
  await assert.rejects(nextService.metadata.describe({ ...local.ref, exactSelector: { ...local.ref.exactSelector,
    identity: { ...local.ref.exactSelector.identity, localPath: root } } }), /exact reference is unavailable/);
  registry.applyEnabledOverrides(new Map([[bundled.ref.providerId, false]]));
  await assert.rejects(nextService.metadata.describe(bundled.ref), /exact reference is unavailable/);
  await assert.rejects(nextService.metadata.search({ query: "volcano", providerIds: [bundled.ref.providerId] }), /disabled/);
  registry.applyEnabledOverrides(new Map());
  const offline = t.mock.method(figureYa, "search", async () => { throw new Error(`offline ${root}`); });
  const partial = await nextService.metadata.search({ query: templateId });
  assert.equal(partial.sources.find(source => source.providerId === FIGUREYA_PROVIDER_ID)?.health, "degraded");
  assert.ok(partial.candidates.some(c => c.ref.providerId === LOCAL_LIBRARY_PROVIDER_ID));
  assert.ok(!JSON.stringify(partial).includes(root), "do not emit raw provider errors or local paths");
  offline.mock.restore();
  const normal = figureYa.resolve.bind(figureYa);
  t.mock.method(figureYa, "resolve", async (...args: Parameters<typeof normal>) => ({ ...await normal(...args), exactSelector: local.ref.exactSelector }));
  await assert.rejects(nextService.metadata.describe(bundled.ref), /exact reference is unavailable/);
  assert.equal(firstPreview.mock.callCount(), 0);
  assert.equal(registrations.mock.callCount(), 0);
});
