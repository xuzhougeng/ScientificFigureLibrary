import type { Facet } from "../src/catalog-listing.ts";
import type { TemplateCandidate } from "../src/types.ts";

/** Scoped client projection. Older host/cache payloads need not contain every
 * field of a freshly produced candidate; the field types belong to the provider model. */
export type Candidate = Partial<TemplateCandidate> & Pick<TemplateCandidate,
  | "templateId" | "providerId" | "exactSelector" | "sourceLabel" | "title"
  | "retrievalScore" | "reasons" | "warnings" | "excerpt" | "description"
  | "inputFiles" | "packages" | "materializable" | "previewAvailable" | "assetKind"
  | "language" | "plotFamily" | "reviewStatus" | "codeStatus" | "executionStatus" | "management"
> & { candidateId: string };

type FacetCount = Facet[number];

export interface SearchResult {
  query: string;
  libraryVersion: string;
  materializationProtocolVersion: number;
  intentFamilies: string[];
  reviewRequired: boolean;
  resultSetId: string;
  correlationId?: string;
  diagnosticsDegraded?: boolean;
  pagination: {
    total: number;
    pageIndex: number;
    pageSize: number;
    hasMore: boolean;
    nextCursor: string | null;
  };
  candidates: Candidate[];
  /** Local clients only: group and domain counts over the matches before those two filters. */
  facets?: { familyGroup: FacetCount[]; domain: FacetCount[] };
  /** Local clients only: the group and domain filters applied to this result. */
  filters?: { familyGroup: string | null; domain: string | null };
}

function parseFacetCounts(value: unknown): FacetCount[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is FacetCount =>
    Boolean(item) && typeof item === "object" && typeof (item as FacetCount).value === "string" && typeof (item as FacetCount).count === "number");
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

// Only thumbnail fields belong to component-only delivery metadata. In particular
// a preview cannot redefine a scoped identity, prose or validation state.
function previewFields(value: unknown) {
  const fields = record(value);
  if (!fields) return {};
  const { previewDataUrl, previewUrl, previewMimeType, previewByteLength, previewSha256 } = fields;
  return {
    ...(typeof previewDataUrl === "string" ? { previewDataUrl } : {}),
    ...(typeof previewUrl === "string" ? { previewUrl } : {}),
    ...(previewMimeType === "image/png" || previewMimeType === "image/jpeg" || previewMimeType === "image/webp" ? { previewMimeType } : {}),
    ...(typeof previewByteLength === "number" ? { previewByteLength } : {}),
    ...(typeof previewSha256 === "string" ? { previewSha256 } : {}),
  } satisfies Partial<TemplateCandidate>;
}

export function parseSearchResult(value: unknown, meta?: unknown): SearchResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const raw = value as Partial<SearchResult>;
  if (
    typeof raw.query !== "string" ||
    typeof raw.resultSetId !== "string" ||
    !Array.isArray(raw.candidates) ||
    !raw.pagination ||
    typeof raw.pagination !== "object" ||
    typeof raw.pagination.total !== "number" ||
    typeof raw.pagination.pageIndex !== "number"
  ) {
    return;
  }
  const previews = record(record(meta)?.candidatePreviews);
  const candidates = raw.candidates
    .filter((candidate): candidate is Candidate => {
      if (!candidate || typeof candidate !== "object") return false;
      const value = candidate as Partial<Candidate>;
      return (
        typeof value.candidateId === "string" &&
        typeof value.templateId === "string" &&
        typeof value.providerId === "string"
      );
    })
    .map((candidate) => ({ ...candidate, ...previewFields(previews?.[candidate.candidateId]) }));
  return {
    query: raw.query,
    libraryVersion: typeof raw.libraryVersion === "string" ? raw.libraryVersion : "unknown",
    materializationProtocolVersion:
      typeof raw.materializationProtocolVersion === "number"
        ? raw.materializationProtocolVersion
        : 0,
    intentFamilies: Array.isArray(raw.intentFamilies)
      ? raw.intentFamilies.filter((item): item is string => typeof item === "string")
      : [],
    reviewRequired: raw.reviewRequired === true,
    resultSetId: raw.resultSetId,
    ...(typeof raw.correlationId === "string" ? { correlationId: raw.correlationId } : {}),
    diagnosticsDegraded: raw.diagnosticsDegraded === true,
    pagination: {
      total: raw.pagination.total,
      pageIndex: raw.pagination.pageIndex,
      pageSize:
        typeof raw.pagination.pageSize === "number" ? raw.pagination.pageSize : candidates.length,
      hasMore: raw.pagination.hasMore === true,
      nextCursor:
        typeof raw.pagination.nextCursor === "string" ? raw.pagination.nextCursor : null,
    },
    candidates,
    ...(raw.facets && typeof raw.facets === "object"
      ? { facets: { familyGroup: parseFacetCounts(raw.facets.familyGroup), domain: parseFacetCounts(raw.facets.domain) } }
      : {}),
    ...(raw.filters && typeof raw.filters === "object"
      ? {
          filters: {
            familyGroup: typeof raw.filters.familyGroup === "string" ? raw.filters.familyGroup : null,
            domain: typeof raw.filters.domain === "string" ? raw.filters.domain : null,
          },
        }
      : {}),
  };
}
