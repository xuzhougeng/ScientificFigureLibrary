import { sha256 } from "./digests.ts";
import { replaceFileAtomically } from "./atomic-file.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { inspectImageHeader, assertMcpImageBytes } from "./image-validation.ts";
import { runCodec } from "./transport-image-pool.ts";
import {
  CODEC_REVISION, ENCODER_POLICY_VERSION, THUMBNAIL_POLICY_VERSION, BUDGET_BUCKET_BYTES,
  MIN_DATA_URL_BUDGET_BYTES, SEARCH_MAX_DATA_URL_BYTES, SEARCH_MAX_PAGE_DATA_URL_BYTES, SEARCH_PAGE_SAFETY,
  SINGLE_PREVIEW_MAX_DATA_URL_BYTES, SINGLE_PREVIEW_JSON_SLACK_BYTES, SEARCH_PREVIEW_PAGE_BUDGET_MS,
  SEARCH_LONG_EDGE_RUNGS, PREVIEW_LONG_EDGE_RUNGS, DEFAULT_ENCODE_TIMEOUT_MS, THUMBNAIL_MAX_BYTES,
  THUMBNAIL_MAX_WIDTH, THUMBNAIL_MAX_HEIGHT, estimateDataUrlLength, thumbnailSize,
  type TransportImagePurpose, type TransportFailureReason,
} from "./transport-image-policy.ts";
export {
  ENCODER_POLICY_VERSION, SEARCH_MAX_DATA_URL_BYTES, SEARCH_MAX_PAGE_DATA_URL_BYTES, SEARCH_PAGE_SAFETY,
  SINGLE_PREVIEW_MAX_DATA_URL_BYTES, SINGLE_PREVIEW_JSON_SLACK_BYTES, BUDGET_BUCKET_BYTES,
  MIN_DATA_URL_BUDGET_BYTES, SEARCH_LONG_EDGE_RUNGS, PREVIEW_LONG_EDGE_RUNGS, JPEG_QUALITIES,
  MAX_ENCODE_ATTEMPTS, DEFAULT_ENCODE_TIMEOUT_MS, SEARCH_CONCURRENCY, SEARCH_PREVIEW_PAGE_BUDGET_MS,
  THUMBNAIL_POLICY_VERSION, THUMBNAIL_MAX_WIDTH, THUMBNAIL_MAX_HEIGHT, THUMBNAIL_MAX_BYTES,
  estimateDataUrlLength, type TransportFailureReason, type TransportImagePurpose,
} from "./transport-image-policy.ts";

export function searchPreviewPageRemainingMs(startedAt: number, now = Date.now()) {
  return SEARCH_PREVIEW_PAGE_BUDGET_MS - (now - startedAt);
}

export interface PreparedTransportImage {
  ok: true;
  readonly dataUrl: string;
  /** Verified derivative file, never an original source path. Not set on passthrough. */
  cacheFile?: string;
  transportBytes: Uint8Array;
  transportMime: "image/png" | "image/jpeg" | "image/webp";
  transportSha256: string;
  width: number;
  height: number;
  inlineBytes: number;
  cacheHit: boolean;
  passthrough: boolean;
  attemptCount: number;
  elapsedMs: number;
  budgetBytes: number;
  purpose: TransportImagePurpose;
}

export interface FailedTransportImage {
  ok: false;
  reason: TransportFailureReason;
  attemptCount: number;
  elapsedMs: number;
  budgetBytes: number;
  purpose: TransportImagePurpose;
}

export type TransportImageResult = PreparedTransportImage | FailedTransportImage;

interface CacheManifest {
  schema: "figure-library.transport-image-cache.v1";
  sourceHash: string;
  renditionHash: string;
  purpose: TransportImagePurpose;
  outputMime: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
  rawByteSize: number;
  estimatedInlineSize: number;
  encoderPolicyVersion: string;
  budgetBucket: number;
  codecRevision: string;
  thumbnailPolicy: string | null;
}
export function budgetBucket(maxDataUrlBytes: number) {
  return Math.max(
    MIN_DATA_URL_BUDGET_BYTES,
    Math.floor(Math.max(0, maxDataUrlBytes) / BUDGET_BUCKET_BYTES) * BUDGET_BUCKET_BYTES,
  );
}

export function searchPerImageBudget(candidateCount: number) {
  const usablePage = Math.floor(SEARCH_MAX_PAGE_DATA_URL_BYTES * SEARCH_PAGE_SAFETY);
  const share = Math.floor(usablePage / Math.max(1, candidateCount));
  return Math.min(SEARCH_MAX_DATA_URL_BYTES, share);
}

export function singlePreviewBudget() {
  return SINGLE_PREVIEW_MAX_DATA_URL_BYTES - SINGLE_PREVIEW_JSON_SLACK_BYTES;
}

export function dataUrlFrom(bytes: Uint8Array, mimeType: string) {
  return `data:${mimeType};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`;
}

async function cacheDirectory(libraryRoot: string) {
  // The chosen Library may itself be an alias. Never follow a symlink/junction
  // *inside* it to read/write derivatives elsewhere.
  await fs.mkdir(libraryRoot, { recursive: true });
  const root = await fs.realpath(libraryRoot);
  let directory = root;
  for (const name of ["indexes", "transport-images", "v1"]) {
    directory = path.join(directory, name);
    let stat;
    try { stat = await fs.lstat(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try { await fs.mkdir(directory); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      stat = await fs.lstat(directory);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("unsafe transport cache directory");
  }
  return directory;
}

function fail(
  reason: TransportFailureReason,
  input: { attemptCount: number; startedAt: number; budgetBytes: number; purpose: TransportImagePurpose },
): FailedTransportImage {
  return {
    ok: false,
    reason,
    attemptCount: input.attemptCount,
    elapsedMs: performance.now() - input.startedAt,
    budgetBytes: input.budgetBytes,
    purpose: input.purpose,
  };
}

interface PrepareInput {
  sourceBytes: Uint8Array;
  sourceSha256: string;
  libraryRoot: string;
  timeoutMs?: number;
  /** Pure preflight callers must not create rendition cache files. */
  cache?: boolean;
}
interface Policy {
  thumbnail: boolean;
  purpose: TransportImagePurpose;
  budgetBytes: number;
}
type SuccessInput = Omit<PreparedTransportImage, "dataUrl" | "inlineBytes" | "ok">;
function success(fields: SuccessInput): PreparedTransportImage {
  let url: string | undefined;
  return { ...fields, ok: true,
    inlineBytes: estimateDataUrlLength(fields.transportBytes.byteLength, fields.transportMime),
    get dataUrl() { return url ??= dataUrlFrom(fields.transportBytes, fields.transportMime); },
  };
}

/** Treat both cache files as untrusted. A cache hit never replaces provider source verification. */
async function readCache(prefix: string, sourceHash: string, policy: Policy, startedAt: number) {
  const metaFile = `${prefix}.json`, cacheFile = `${prefix}.img`;
  try {
    const [metaStat, imgStat] = await Promise.all([fs.lstat(metaFile), fs.lstat(cacheFile)]);
    if (!metaStat.isFile() || metaStat.size > 8192 || !imgStat.isFile() || imgStat.size > policy.budgetBytes) return;
    const meta = JSON.parse(await fs.readFile(metaFile, "utf8")) as CacheManifest;
    if (meta.schema !== "figure-library.transport-image-cache.v1" || meta.encoderPolicyVersion !== ENCODER_POLICY_VERSION ||
        meta.codecRevision !== CODEC_REVISION || meta.thumbnailPolicy !== (policy.thumbnail ? THUMBNAIL_POLICY_VERSION : null) ||
        meta.sourceHash !== sourceHash || meta.purpose !== policy.purpose || meta.budgetBucket !== budgetBucket(policy.budgetBytes) ||
        meta.rawByteSize !== imgStat.size || (meta.outputMime !== "image/png" && meta.outputMime !== "image/jpeg")) return;
    const bytes = await fs.readFile(cacheFile);
    const inline = estimateDataUrlLength(bytes.byteLength, meta.outputMime);
    const header = inspectImageHeader(bytes);
    if (meta.rawByteSize !== bytes.byteLength || meta.estimatedInlineSize !== inline ||
        !header?.pixelsSafe || header.mimeType !== meta.outputMime || header.width !== meta.width || header.height !== meta.height ||
        (policy.thumbnail ? (bytes.byteLength > policy.budgetBytes || meta.width > THUMBNAIL_MAX_WIDTH || meta.height > THUMBNAIL_MAX_HEIGHT) :
          (inline > policy.budgetBytes || Math.max(meta.width, meta.height) > (policy.purpose === "SearchCard" ? SEARCH_LONG_EDGE_RUNGS[0] : PREVIEW_LONG_EDGE_RUNGS[0])))) return;
    const hash = sha256(bytes);
    if (hash !== meta.renditionHash) return;
    assertMcpImageBytes({ bytes, mimeType: meta.outputMime, extension: meta.outputMime === "image/png" ? ".png" : ".jpg" });
    return success({ transportBytes: bytes, transportMime: meta.outputMime, transportSha256: hash,
      cacheFile, cacheHit: true, passthrough: false, attemptCount: 0, elapsedMs: performance.now() - startedAt,
      width: meta.width, height: meta.height, budgetBytes: policy.budgetBytes, purpose: policy.purpose });
  } catch { return undefined; } // Incomplete/stale pairs are regenerated; never unlink a concurrent writer's files.
}

async function writeCache(prefix: string, result: PreparedTransportImage, sourceHash: string, policy: Policy) {
  const manifest: CacheManifest = {
    schema: "figure-library.transport-image-cache.v1", sourceHash, renditionHash: result.transportSha256,
    purpose: policy.purpose, outputMime: result.transportMime, width: result.width, height: result.height,
    rawByteSize: result.transportBytes.byteLength, estimatedInlineSize: result.inlineBytes,
    encoderPolicyVersion: ENCODER_POLICY_VERSION, codecRevision: CODEC_REVISION,
    budgetBucket: budgetBucket(policy.budgetBytes), thumbnailPolicy: policy.thumbnail ? THUMBNAIL_POLICY_VERSION : null,
  };
  await replaceFileAtomically(`${prefix}.img`, result.transportBytes);
  await replaceFileAtomically(`${prefix}.json`, Buffer.from(`${JSON.stringify(manifest)}\n`));
  result.cacheFile = `${prefix}.img`;
}

const inflight = new Map<string, Promise<TransportImageResult>>();
// Bound sources retained during asynchronous manifest I/O, before worker admission.
const MAX_CACHE_FLIGHTS = 24;
const MAX_CACHE_FLIGHT_BYTES = 192 * 1024 * 1024;
let inflightBytes = 0;
async function prepare(input: PrepareInput, policy: Policy): Promise<TransportImageResult> {
  const startedAt = performance.now();
  const { budgetBytes, purpose, thumbnail } = policy;
  const rejected = (reason: TransportFailureReason, attemptCount = 0) => fail(reason, { startedAt, budgetBytes, purpose, attemptCount });
  const header = inspectImageHeader(input.sourceBytes);
  if (!header) return rejected("unreadable");
  if (!header.pixelsSafe) return rejected("unsafe_pixels");
  // A caller-supplied digest cannot authorize retrieval under another source's cache key.
  const sourceHash = sha256(input.sourceBytes);
  if (sourceHash !== input.sourceSha256) return rejected("unreadable");
  const size = thumbnailSize(header.width, header.height, THUMBNAIL_MAX_WIDTH);
  if (header.mimeType !== "image/gif" && (thumbnail ?
      size.width === header.width && size.height === header.height && input.sourceBytes.byteLength <= budgetBytes :
      estimateDataUrlLength(input.sourceBytes.byteLength, header.mimeType) <= budgetBytes)) {
    return success({ transportBytes: input.sourceBytes, transportMime: header.mimeType, transportSha256: sourceHash,
      width: header.width, height: header.height, cacheHit: false, passthrough: true,
      elapsedMs: performance.now() - startedAt, purpose, budgetBytes, attemptCount: 0 });
  }
  if (header.mimeType !== "image/png" && header.mimeType !== "image/jpeg") return rejected(thumbnail ? "unsupported" : "too_large");

  // Encode at a canonical budget so adjacent callers in the same bucket cannot contaminate one another's cache.
  const targetBudget = Math.min(budgetBytes, budgetBucket(budgetBytes));
  const generate = async (): Promise<TransportImageResult> => {
    const result = await runCodec({ thumbnail, purpose, budgetBytes: targetBudget, sourceBytes: input.sourceBytes },
      (input.timeoutMs ?? DEFAULT_ENCODE_TIMEOUT_MS) - (performance.now() - startedAt));
    if (!result.ok) return rejected(result.reason, result.attemptCount);
    return success({ transportBytes: result.bytes, transportMime: result.mime, transportSha256: sha256(result.bytes),
      width: result.width, height: result.height, cacheHit: false, passthrough: false,
      attemptCount: result.attemptCount, elapsedMs: performance.now() - startedAt, purpose, budgetBytes });
  };
  if (input.cache === false) return generate();
  const key = sha256([sourceHash, purpose, targetBudget, ENCODER_POLICY_VERSION, CODEC_REVISION,
    thumbnail ? THUMBNAIL_POLICY_VERSION : "inline"].join("\0"));
  // Don't share across libraries, timeouts, or callers reporting different exact budgets.
  const flightKey = `${path.resolve(input.libraryRoot)}\0${key}\0${budgetBytes}\0${input.timeoutMs ?? DEFAULT_ENCODE_TIMEOUT_MS}`;
  const existing = inflight.get(flightKey);
  if (existing) return existing;
  const retainedBytes = input.sourceBytes.byteLength;
  if (inflight.size >= MAX_CACHE_FLIGHTS || inflightBytes + retainedBytes > MAX_CACHE_FLIGHT_BYTES) return rejected("timeout");
  inflightBytes += retainedBytes;
  const work = (async () => {
    const prefix = path.join(await cacheDirectory(input.libraryRoot), key);
    const cached = await readCache(prefix, sourceHash, policy, startedAt);
    if (cached) return cached;
    const generated = await generate();
    if (generated.ok) await writeCache(prefix, generated, sourceHash, policy);
    return generated;
  })().finally(() => { inflightBytes -= retainedBytes; inflight.delete(flightKey); });
  inflight.set(flightKey, work);
  return work;
}

export function prepareTransportImage(input: PrepareInput & {
  sourceMime: string; purpose: TransportImagePurpose; maxDataUrlBytes: number;
}): Promise<TransportImageResult> {
  return prepare(input, { thumbnail: false, purpose: input.purpose, budgetBytes: input.maxDataUrlBytes });
}

/** For local card URLs only. Never an exact preview, challenge or confirmation. */
export function prepareThumbnailImage(input: PrepareInput): Promise<TransportImageResult> {
  return prepare(input, { thumbnail: true, purpose: "SearchCard", budgetBytes: THUMBNAIL_MAX_BYTES });
}

export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      output[index] = await mapper(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return output;
}
