import type { ExactTemplateSelector, TemplateCandidate } from "../types.ts";
import type { ProviderDescription, ResolvedProviderTemplate } from "../provider-registry.ts";
import { assertLocalPublishedSelectorMatches } from "../providers.ts";
import { catalogEntrySummary, type CatalogListingDetail } from "../catalog-listing.ts";
import { candidateDomains } from "../domains.ts";
import { plotFamilyGroups } from "../plot-family-groups.ts";
import type { TemplateCodeInspection } from "../code-inspection.ts";

/** A metadata reference names one immutable provider revision, not a search/preview credential. */
function identity(providerId: string, templateId: string, exactSelector: ExactTemplateSelector, sourceLabel: string) {
  if (providerId !== exactSelector.providerId) throw new Error("Provider returned a mismatched exact reference");
  return { ref: { providerId, exactSelector }, sourceLabel, templateId };
}

export function candidateMetadata(candidate: TemplateCandidate) {
  return {
    ...identity(candidate.providerId, candidate.templateId, candidate.exactSelector, candidate.sourceLabel),
    title: candidate.title, ...(candidate.titleEn && { titleEn: candidate.titleEn }),
    assetKind: candidate.assetKind, language: candidate.language, plotFamily: candidate.plotFamily,
    retrievalScore: candidate.retrievalScore, ...(candidate.matchEvidence && { matchEvidence: candidate.matchEvidence }),
    reviewStatus: candidate.reviewStatus, codeStatus: candidate.codeStatus, executionStatus: candidate.executionStatus,
  };
}

export function catalogCandidateMetadata(candidate: TemplateCandidate, detail: CatalogListingDetail = "compact") {
  const familyGroups = plotFamilyGroups(candidate);
  return {
    ...identity(candidate.providerId, candidate.templateId, candidate.exactSelector, candidate.sourceLabel),
    title: candidate.title,
    ...(candidate.titleEn && { titleEn: candidate.titleEn }),
    familyGroup: familyGroups[0]!,
    familyGroups,
    domains: candidateDomains(candidate),
    plotFamily: candidate.plotFamily || "unclassified",
    language: candidate.language || "unknown",
    assetKind: candidate.assetKind,
    ...(candidate.templateKind ? { templateKind: candidate.templateKind } : {}),
    summary: catalogEntrySummary(candidate, detail),
  };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Select public descriptive fields; never forward the adapter's full content/review/manifest,
 * working paths, file inventory, raw bytes or transport-specific details. */
export function describeMetadata(
  resolved: ResolvedProviderTemplate,
  description: ProviderDescription,
  sourceLabel: string,
  codeInspection?: TemplateCodeInspection,
) {
  const { detail } = description;
  let metadata: Record<string, unknown> = detail;
  if (resolved.value.kind === "local-published") {
    const { content, release } = resolved.value;
    assertLocalPublishedSelectorMatches(resolved.exactSelector, {
      templateId: release.templateId, revisionId: release.revisionId, contentDigest: release.contentDigest, releaseId: release.releaseId,
    });
    metadata = { ...content, reviewStatus: "approved" };
  } else if (resolved.value.kind === "public-catalog") {
    const entry = record(detail.entry);
    metadata = { ...record(entry.search), ...entry, ...detail };
  } else if (resolved.value.kind === "module-catalog") {
    metadata = { ...resolved.value.module, ...detail };
  }
  const publicFields: Record<string, string> = {};
  for (const key of ["titleEn", "description", "application", "scientificQuestion", "dataProfile", "visualProfile", "assetKind", "language",
    "plotFamily", "reviewStatus", "localReviewStatus", "codeStatus", "executionStatus", "upstreamStatus", "publisherReviewStatus", "publisherExecutionStatus", "curationStatus", "renderValidation"]) {
    if (typeof metadata[key] === "string") publicFields[key] = metadata[key];
  }
  return {
    ...identity(resolved.providerId, resolved.templateId, resolved.exactSelector, sourceLabel),
    title: typeof metadata.title === "string" ? metadata.title : resolved.templateId, ...publicFields,
    ...(Array.isArray(metadata.packages) ? { packages: metadata.packages } : {}),
    ...(Array.isArray(metadata.codeFiles) ? { codeFiles: metadata.codeFiles } : {}),
    ...(Array.isArray(metadata.inputFiles) ? { inputFiles: metadata.inputFiles } : {}),
    ...(codeInspection ? { codeInspection } : {}),
  };
}
