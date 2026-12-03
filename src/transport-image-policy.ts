/** The public receipt version is stable; byte-affecting changes get a new internal cache identity. */
export const ENCODER_POLICY_VERSION = "transport-image-v1";
export const SEARCH_MAX_DATA_URL_BYTES = 256 * 1024;
export const SEARCH_MAX_PAGE_DATA_URL_BYTES = 3 * 1024 * 1024;
export const SEARCH_PAGE_SAFETY = 0.8;
export const SINGLE_PREVIEW_MAX_DATA_URL_BYTES = 1024 * 1024;
export const SINGLE_PREVIEW_JSON_SLACK_BYTES = 16 * 1024;
export const BUDGET_BUCKET_BYTES = 4096;
export const MIN_DATA_URL_BUDGET_BYTES = 32 * 1024;
export const SEARCH_LONG_EDGE_RUNGS = [720, 640, 560, 480, 384] as const;
export const PREVIEW_LONG_EDGE_RUNGS = [1400, 1200, 1000, 800, 640, 480] as const;
export const JPEG_QUALITIES = [88, 82, 76] as const;
export const MAX_ENCODE_ATTEMPTS = 24;
export const DEFAULT_ENCODE_TIMEOUT_MS = 8_000;
export const SEARCH_CONCURRENCY = 3;
export const SEARCH_PREVIEW_PAGE_BUDGET_MS = 4_000;
export type TransportImagePurpose =
  | "SearchCard"
  | "ExactPreview"
  | "WorkingPreview"
  | "CompatibilityPreview";

export type TransportFailureReason =
  | "too_large"
  | "unreadable"
  | "unsupported"
  | "unsafe_pixels"
  | "timeout"
  | "encode_failed";

export function estimateDataUrlLength(byteLength: number, mimeType: string) {
  return `data:${mimeType};base64,`.length + 4 * Math.ceil(byteLength / 3);
}

export const THUMBNAIL_POLICY_VERSION = "local-thumbnail-v2";
export const THUMBNAIL_MAX_WIDTH = 480;
export const THUMBNAIL_MAX_HEIGHT = 960;
export const THUMBNAIL_MAX_BYTES = 160 * 1024;
export const THUMBNAIL_WIDTH_RUNGS = [THUMBNAIL_MAX_WIDTH, 384, 320] as const;

export function thumbnailSize(width: number, height: number, maxWidth: number) {
  const scale = Math.min(1, maxWidth / width, (maxWidth * 2) / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export const CODEC_REVISION = "bounded-raster-v2";
// PNG/JPEG decoders may allocate multiple full-image buffers. Applies only to re-encoding.
export const MAX_DECODE_PIXELS = 32 * 1024 * 1024;
export interface CodecJob {
  thumbnail: boolean;
  purpose: TransportImagePurpose;
  budgetBytes: number;
  sourceBytes: Uint8Array;
}
export type CodecResult =
  | { ok: true; bytes: Uint8Array; mime: "image/jpeg" | "image/png"; width: number; height: number; attemptCount: number }
  | { ok: false; reason: TransportFailureReason; attemptCount: number };
