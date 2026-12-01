import assert from "node:assert/strict";
import test from "node:test";
import { prepareCandidateImages, prepareCandidatePage } from "../src/candidate-thumbnails.ts";
import { LOCAL_LIBRARY_PROVIDER_ID, localPublishedExactSelector } from "../src/providers.ts";
import type { TemplateCandidate } from "../src/types.ts";

const candidate: TemplateCandidate = {
  templateId: "fixture", providerId: LOCAL_LIBRARY_PROVIDER_ID,
  exactSelector: localPublishedExactSelector({ templateId: "fixture", revisionId: "r1", contentDigest: "a".repeat(64), releaseId: "release-1" }),
  sourceLabel: "fixture", title: "fixture", retrievalScore: 0, matchedTerms: [], reasons: [], warnings: [],
  excerpt: "", description: "", application: "", dataProfile: "", inputFiles: [], codeFiles: [], packages: [],
  materializable: false, previewAvailable: true, previewStatus: "ready", searchPreviewAvailable: true,
  assetKind: "plot_template", language: "R", plotFamily: "", reviewStatus: "not_reviewed", codeStatus: "provided",
  executionStatus: "not_run", license: "unknown", management: { templateId: "fixture", canArchive: false, canUpdate: false },
};

test("thumbnail delivery preserves exact-preview availability on search-image failure in either workflow", async () => {
  let calls = 0;
  const source = { libraryRoot: "", load: async () => { calls++; throw new Error("unsupported thumbnail format"); } };
  const page = await prepareCandidatePage("fixture-result", [candidate], source);
  const images = await prepareCandidateImages([candidate], source);
  for (const rendered of [page.visibleCandidates[0], images[0]]) {
    assert.equal(rendered?.searchPreviewAvailable, false);
    assert.equal(rendered?.searchPreviewStatus, "unsupported");
    assert.equal(rendered?.previewAvailable, true);
    assert.equal(rendered?.previewStatus, "ready");
  }
  assert.equal(calls, 2);
  assert.deepEqual(page.candidatePreviews, {});
  assert.equal(candidate.searchPreviewAvailable, true, "do not mutate the saved result set");

  const absent = await prepareCandidateImages([{ ...candidate, searchPreviewAvailable: false }], source);
  assert.equal(absent[0]?.searchPreviewStatus, "missing");
  assert.equal(calls, 2, "do not call the source for a known missing thumbnail");
});
