import { realpath } from "node:fs/promises";
import type { TemplateCandidate } from "./types.ts";
import type { LoadedProviderPreview } from "./provider-registry.ts";
import type { LocalThumbnailStore } from "./local/thumbnails.ts";
import { candidateImageUri, MAX_CANDIDATE_IMAGES, scopedCandidateId } from "./candidate-images.ts";
import {
  mapPool, MIN_DATA_URL_BUDGET_BYTES, prepareThumbnailImage, prepareTransportImage, SEARCH_CONCURRENCY,
  SEARCH_MAX_PAGE_DATA_URL_BYTES, searchPerImageBudget, searchPreviewPageRemainingMs,
} from "./transport-image.ts";

type ThumbnailStore = Pick<LocalThumbnailStore, "register"> & Partial<Pick<LocalThumbnailStore, "registerFile">>;

/** Cache files belong to a canonical Library; the store verifies containment and SHA on every read. */
export async function registerTransport(store: ThumbnailStore, image: import("./transport-image.ts").PreparedTransportImage, root: string) {
  return image.cacheFile && store.registerFile
    ? store.registerFile(image.transportSha256, { file: image.cacheFile, root: await realpath(root), length: image.transportBytes.byteLength, mimeType: image.transportMime })
    : store.register(image.transportBytes, image.transportMime, image.transportSha256);
}

interface ThumbnailSource {
  libraryRoot: string;
  load(candidate: TemplateCandidate): Promise<Pick<LoadedProviderPreview, "bytes" | "byteLength" | "mimeType" | "sha256">>;
}

function transportPreviewStatus(reason: string): TemplateCandidate["previewStatus"] {
  if (reason === "unsupported") return "unsupported";
  if (reason === "too_large" || reason === "unsafe_pixels") return "too_large";
  return "unreadable";
}

function searchPageInlineBytes(candidates: TemplateCandidate[]) {
  return candidates.reduce(
    (sum, candidate) => sum + (candidate.previewDataUrl ? candidate.previewDataUrl.length : 0),
    0,
  );
}

function searchPreviewUnavailable(
  candidate: TemplateCandidate,
  status: NonNullable<TemplateCandidate["previewStatus"]> = "missing",
): TemplateCandidate {
  return {
    ...candidate,
    searchPreviewAvailable: false,
    searchPreviewStatus: status,
    ...(candidate.searchPreviewAvailable === undefined ? { previewStatus: status } : {}),
  };
}

async function hydrateCandidatePreviews(options: {
  candidates: TemplateCandidate[];
  source: ThumbnailSource;
  perImageBudget?: number;
  /** Local web client: register a URL thumbnail instead of inlining a data URL. */
  thumbnails?: ThumbnailStore;
}) {
  const needed = options.candidates.filter(
    (candidate) => candidate.searchPreviewAvailable ?? candidate.previewAvailable,
  ).length;
  let perImageBudget = options.perImageBudget ?? searchPerImageBudget(needed);
  const hydrateOnce = (budget: number): Promise<TemplateCandidate[]> => {
    const startedAt = Date.now();
    return mapPool(options.candidates, SEARCH_CONCURRENCY, async (candidate): Promise<TemplateCandidate> => {
      if (!candidate.previewAvailable) {
        if (!(candidate.searchPreviewAvailable ?? false)) {
          return {
            ...candidate,
            previewStatus: "missing" as const,
            searchPreviewStatus: "missing" as const,
            previewRef: undefined,
          };
        }
      }
      if (candidate.searchPreviewAvailable === false) {
        return { ...candidate, searchPreviewStatus: "missing" as const };
      }
      const remaining = searchPreviewPageRemainingMs(startedAt);
      if (remaining <= 0) return searchPreviewUnavailable(candidate);
      try {
        const hydrate = (async (): Promise<TemplateCandidate> => {
          const preview = await options.source.load(candidate);
          const transport = options.thumbnails
            ? await prepareThumbnailImage({
                sourceBytes: preview.bytes,
                sourceSha256: preview.sha256,
                libraryRoot: options.source.libraryRoot,
              })
            : await prepareTransportImage({
                sourceBytes: preview.bytes,
                sourceMime: preview.mimeType,
                sourceSha256: preview.sha256,
                purpose: "SearchCard",
                maxDataUrlBytes: budget,
                libraryRoot: options.source.libraryRoot,
              });
          if (!transport.ok) {
            return searchPreviewUnavailable(candidate, transportPreviewStatus(transport.reason));
          }
          return {
            ...candidate,
            ...(candidate.searchPreviewAvailable === undefined
              ? { previewStatus: "ready" as const }
              : {}),
            searchPreviewStatus: "ready" as const,
            ...(options.thumbnails
              ? { previewUrl: await registerTransport(options.thumbnails, transport, options.source.libraryRoot) }
              : { previewDataUrl: transport.dataUrl }),
            previewMimeType: preview.mimeType,
            previewByteLength: preview.byteLength,
            previewSha256: preview.sha256,
          };
        })();
        let timer: NodeJS.Timeout | undefined;
        try {
          return await Promise.race([
            hydrate,
            new Promise<TemplateCandidate>((resolve) => {
              timer = setTimeout(() => resolve(searchPreviewUnavailable(candidate)), remaining);
              timer.unref();
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const previewStatus: NonNullable<TemplateCandidate["previewStatus"]> = message.includes(
          "unsupported",
        )
          ? "unsupported"
          : message.includes("no preview")
            ? "missing"
            : "unreadable";
        return searchPreviewUnavailable(candidate, previewStatus);
      }
    });
  };

  let output = await hydrateOnce(perImageBudget);
  while (
    searchPageInlineBytes(output) > SEARCH_MAX_PAGE_DATA_URL_BYTES &&
    perImageBudget > MIN_DATA_URL_BUDGET_BYTES
  ) {
    perImageBudget = Math.max(MIN_DATA_URL_BUDGET_BYTES, Math.floor(perImageBudget / 2));
    output = await hydrateOnce(perImageBudget);
  }
  if (searchPageInlineBytes(output) > SEARCH_MAX_PAGE_DATA_URL_BYTES) {
    let remaining = searchPageInlineBytes(output);
    for (let index = output.length - 1; index >= 0 && remaining > SEARCH_MAX_PAGE_DATA_URL_BYTES; index -= 1) {
      const candidate = output[index];
      if (!candidate?.previewDataUrl) continue;
      remaining -= candidate.previewDataUrl.length;
      output[index] = {
        ...candidate,
        searchPreviewAvailable: false,
        searchPreviewStatus: "too_large" as const,
        ...(candidate.searchPreviewAvailable === undefined
          ? { previewStatus: "too_large" as const }
          : {}),
        previewDataUrl: undefined,
      };
    }
  }
  return output;
}

/** Model-visible candidates never contain the thumbnail image or its local URL. */
export async function prepareCandidatePage(
  resultSetId: string, page: TemplateCandidate[], source: ThumbnailSource, thumbnails?: ThumbnailStore,
  lazyThumbnail?: (resultSetId: string, candidateId: string) => string,
) {
  // A lazy card only names a deferred lookup. Do not load bytes, mark it ready, or advertise a verified image URI.
  const candidates = lazyThumbnail ? page.map(candidate => (candidate.searchPreviewAvailable ?? candidate.previewAvailable)
    ? { ...candidate, previewUrl: lazyThumbnail(resultSetId, scopedCandidateId(resultSetId, candidate)) }
    : candidate) : await hydrateCandidatePreviews({ candidates: page, source, thumbnails });
  const candidatePreviews: Record<
    string,
    ({ previewDataUrl: string } | { previewUrl: string }) & {
      previewMimeType?: string;
      previewByteLength?: number;
      previewSha256?: string;
    }
  > = {};
  const visibleCandidates = candidates.map((candidate) => {
    const candidateId = scopedCandidateId(resultSetId, candidate);
    const { previewDataUrl, previewUrl, ...visible } = candidate;
    if (previewDataUrl || previewUrl) {
      candidatePreviews[candidateId] = {
        ...(previewDataUrl ? { previewDataUrl } : { previewUrl: previewUrl! }),
        previewMimeType: candidate.previewMimeType,
        previewByteLength: candidate.previewByteLength,
        previewSha256: candidate.previewSha256,
      };
    }
    return { ...visible, candidateId, ...(!lazyThumbnail && (previewDataUrl || previewUrl) ? { thumbnailUri: candidateImageUri(resultSetId, candidateId) } : {}) };
  });
  return { visibleCandidates, candidatePreviews };
}

/** Explicit candidate-image requests always reserve enough space for the maximum batch. */
export function prepareCandidateImages(candidates: TemplateCandidate[], source: ThumbnailSource) {
  return hydrateCandidatePreviews({ candidates, source, perImageBudget: searchPerImageBudget(MAX_CANDIDATE_IMAGES) });
}
