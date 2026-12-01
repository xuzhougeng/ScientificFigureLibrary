// Manual end-to-end acceptance setup, not a model runner. No network, model
// configuration or real library. Give the agent only the neutral cwd, title
// and requested source, never the outside oracle, fixture source or ref.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isolateTestEnvironment } from "../../scripts/test-environment.mjs";
import { ensureLibraryRootMarker } from "../../src/library-runtime.ts";
import { VersionedTemplateLibrary } from "../../src/versioned-library.ts";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl shell acceptance "));
const cwd = path.join(root, "neutral agent workspace");
const user = path.join(root, "isolated user");
const library = path.join(user, "library");
await fs.mkdir(cwd);
isolateTestEnvironment(process.env, user, library);
await ensureLibraryRootMarker(library);
const store = new VersionedTemplateLibrary(library);
const bundled = JSON.parse(await fs.readFile(new URL("../../assets/catalog.json", import.meta.url), "utf8"));
const module = bundled.modules.find(entry => entry.moduleId === "FigureYa59volcanoV2");
assert.ok(module && module.title === module.moduleId && module.archiveAvailable);
const templateId = module.moduleId;
const codePath = `code/local-summary-${randomUUID().slice(0, 8)}.R`;
const visualPath = "visuals/source/preview.png";
const candidate = {
  title: module.title, description: "A synthetic local figure used for a source identity check.",
  application: `Compare the synthetic amber and teal panels in run ${randomUUID().slice(0, 8)}.`, tags: ["volcano"],
  assetKind: "plot_template", language: "R", plotFamily: "volcano", codeStatus: "reviewed", executionStatus: "not_run",
  license: "CC0-1.0", primaryPreview: visualPath,
  canonicalImplementation: { assetPath: codePath, selectedBy: "user" },
  visualGrouping: { visualAssetPaths: [visualPath], confirmedBy: "user", note: "Single synthetic visual." },
  figureCodeLinks: [{ visualAssetPath: visualPath, codeAssetPaths: [codePath], relationship: "user_supplied_pair", confirmedBy: "user", evidence: "Synthetic pairing." }],
  provenance: { source: "user-upload", recordId: "synthetic-local-asset" },
  assets: [
    { logicalPath: visualPath, role: "visual", visualRole: "source_reference", mediaType: "image/png",
      bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") },
    { logicalPath: codePath, role: "code", codeOrigin: "user_supplied", language: "R", text: "# Synthetic, deliberately not executed.\n" },
  ],
};
const proposal = await store.planCreateWorking({ templateId, candidate });
assert.deepEqual(proposal.review.validationErrors, []);
assert.deepEqual(proposal.review.blockingGates, []);
await store.applyCreateWorking(proposal, "fixture-working");
const release = await store.applyPublish(await store.planPublish({ templateId }), "fixture-publish");
assert.ok(release.revisionId && release.releaseId && release.contentDigest);
assert.ok(!module.codeFiles.includes(codePath));
await fs.writeFile(path.join(root, "oracle.json"), JSON.stringify({
  title: module.title, templateId, application: candidate.application, codePath, providerId: "org.scientificfigurelibrary.local",
  otherProviderId: "org.figureya.module", otherTemplateId: module.moduleId,
  kind: "local-published.v1", revisionId: release.revisionId, releaseId: release.releaseId, contentDigest: release.contentDigest,
}, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ root, cwd, user, library, title: module.title }));
