import { sha256 } from "./digests.ts";
import { replaceFileAtomically } from "./atomic-file.ts";
import fs from "node:fs/promises";
import { resolveLibraryRuntimeSnapshotSync } from "./library-runtime.ts";
import path from "node:path";
import { z } from "zod";
import { assertMcpImageBytes } from "./image-validation.ts";
import { SecureProviderSourceFetcher } from "./provider-source-fetch.ts";
import { cacheStateDatabase } from "./local/cache-state-db.ts";

export const PREVIEW_DOWNLOAD_MANIFEST = "preview-downloads.json";
const HASH = /^[a-f0-9]{64}$/u;
const safePath = (value: string) => value.length > 0 && !value.includes("\\") && !path.posix.isAbsolute(value) && value.split("/").every(part => part !== "" && part !== "." && part !== "..");
const FileSchema = z.object({
  path: z.string().max(1000).refine(safePath), bytes: z.number().int().positive().max(64 * 1024 * 1024),
  sha256: z.string().regex(HASH), mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
}).strict();
const ManifestSchema = z.object({
  schema: z.literal("figure-library.preview-downloads.v1"),
  providerId: z.string().min(1), repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
  commit: z.string().regex(/^[a-f0-9]{40}$/u), prefix: z.string().refine(safePath),
  files: z.array(FileSchema).max(10000),
}).strict();
export type PreviewDownloadFile = z.infer<typeof FileSchema>;
export interface PreviewDownloadOptions { cacheDirectory?: string; fetcher?: Pick<SecureProviderSourceFetcher, "fetch"> }
const CACHE_FILE = /^[a-f0-9]{64}\.(png|jpe?g|webp|gif)$/u;
const PREFETCH_CONCURRENCY = 4;
const cacheExtension = (relative: string) => path.posix.extname(relative).toLowerCase();

export function previewCacheDirectory(root = resolveLibraryRuntimeSnapshotSync().root) {
  const override = process.env.SFL_PREVIEW_CACHE_DIR;
  if (override) {
    const relative = path.relative(root, override);
    if (!path.isAbsolute(override) || !relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("Preview cache directory must be inside the selected Library storage location");
    return path.resolve(override);
  }
  return path.join(root, "indexes", "preview-cache", "v1");
}

export interface PreviewCacheGalleryStatus {
  providerId: string;
  sourceLabel: string;
  declared: number;
  cached: number;
  missing: number;
  bytesDeclared: number;
  bytesCached: number;
  lastCachedAt?: string;
  lastVerifiedAt?: string;
}

export interface PreviewCacheGallery {
  providerId: string;
  sourceLabel: string;
  store: PreviewDownloadStore;
}

export interface PreviewCacheStatus {
  schema: "figure-library.preview-cache.v1";
  directory: string;
  exists: boolean;
  fileCount: number;
  bytes: number;
  galleries: PreviewCacheGalleryStatus[];
}

export interface PreviewCachePrefetchResult extends PreviewCacheStatus {
  prefetch: {
    providerId: string;
    declared: number;
    alreadyCached: number;
    downloaded: number;
    failed: number;
    failures: Array<{ path: string; message: string }>;
  };
}

async function mapPool<T, R>(items: readonly T[], limit: number, mapper: (item: T) => Promise<R>) {
  const output = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      output[index] = await mapper(items[index]!);
    }
  }));
  return output;
}

// A presence inventory is not a verified preview. Only read() can return image bytes.
type CacheInventory = { directory: string; exists: boolean; sizes: Map<string, number> };
async function cacheInventory(directory: string, libraryRoot?: string): Promise<CacheInventory> {
  const sizes = new Map<string, number>();
  try { await assertPreviewCacheDirectory(directory, libraryRoot); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { directory, exists: false, sizes };
    throw error;
  }
  const entries = await fs.readdir(directory, { withFileTypes: true });
  await mapPool(entries.filter(entry => entry.isFile() && CACHE_FILE.test(entry.name)), 8, async entry => {
    try {
      const stat = await fs.lstat(path.join(directory, entry.name));
      if (stat.isFile() && !stat.isSymbolicLink()) sizes.set(entry.name, stat.size);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  });
  return { directory, exists: true, sizes };
}

async function assertPreviewCacheDirectory(directory: string, libraryRoot?: string, allowMissing = false) {
  const parts = libraryRoot ? path.relative(libraryRoot, directory).split(path.sep).filter(Boolean) : [];
  let current = libraryRoot ?? directory;
  for (const part of ["", ...parts]) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Preview cache must be a regular directory");
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

export async function inspectPreviewCache(options: { galleries?: PreviewCacheGallery[]; refreshProviderId?: string; refreshAll?: boolean } = {}): Promise<PreviewCacheStatus> {
  const root = resolveLibraryRuntimeSnapshotSync().root;
  const directory = previewCacheDirectory(root);
  const inventories = new Map<string, CacheInventory>();
  const inventory = await cacheInventory(directory, root);
  inventories.set(directory, inventory);
  const galleries: PreviewCacheGalleryStatus[] = [];
  if (options.galleries?.length) {
    const stateDb = await cacheStateDatabase(root);
    try {
      for (const { providerId, sourceLabel, store } of options.galleries) {
        const cacheRoot = store.configuredDirectory ?? directory;
        const own = inventories.get(cacheRoot) ?? await cacheInventory(cacheRoot);
        inventories.set(cacheRoot, own);
        const current = store.inventoryCounts(own.sizes);
        const previous = stateDb.get(providerId, "preview", store.cacheIdentity);
        const cached = previous?.cacheRoot === cacheRoot ? previous : undefined;
        const changed = store.needsCacheStateRefresh || options.refreshProviderId === providerId;
        const now = new Date().toISOString();
        const lastCachedAt = changed ? now : cached?.lastCachedAt;
        const refresh = !cached || changed || options.refreshAll || current.cached !== cached.cachedCount || current.bytesCached !== cached.bytesCached;
        const lastVerifiedAt = refresh ? now : cached.lastVerifiedAt;
        if (refresh) stateDb.put({ providerId, kind: "preview", sourceIdentity: store.cacheIdentity, sourceLabel,
          cacheRoot, declaredCount: current.declared, cachedCount: current.cached, missingCount: current.missing,
          bytesDeclared: current.bytesDeclared, bytesCached: current.bytesCached, lastScannedAt: now,
          ...(lastCachedAt ? { lastCachedAt } : {}), ...(lastVerifiedAt ? { lastVerifiedAt } : {}) });
        store.markCacheStateClean();
        galleries.push({ providerId, sourceLabel, ...current, ...(lastCachedAt ? { lastCachedAt } : {}), ...(lastVerifiedAt ? { lastVerifiedAt } : {}) });
      }
    } finally { stateDb.close(); }
  }
  return { schema: "figure-library.preview-cache.v1", directory, exists: inventory.exists, fileCount: inventory.sizes.size,
    bytes: [...inventory.sizes.values()].reduce((sum, bytes) => sum + bytes, 0), galleries };
}

export async function clearPreviewCache() {
  const libraryRoot = resolveLibraryRuntimeSnapshotSync().root;
  const directory = previewCacheDirectory(libraryRoot);
  const result = { schema: "figure-library.preview-cache.v1" as const, directory, exists: false, fileCount: 0, bytes: 0,
    galleries: [] as PreviewCacheGalleryStatus[], removed: 0, bytesFreed: 0 };
  try { await assertPreviewCacheDirectory(directory, libraryRoot); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return result; throw error; }
  result.exists = true;
  for (const name of await fs.readdir(directory)) {
    const image = CACHE_FILE.test(name);
    if (!image && !name.endsWith(".tmp")) continue;
    const file = path.join(directory, name);
    if (previewCacheDirectory() !== directory) throw new Error("Preview cache location changed");
    await assertPreviewCacheDirectory(directory, libraryRoot);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    await fs.unlink(file);
    if (image) { result.removed++; result.bytesFreed += stat.size; }
  }
  return result;
}

export async function prefetchPreviewCache(providerId: string, galleries: PreviewCacheGallery[]): Promise<PreviewCachePrefetchResult> {
  const gallery = galleries.find((entry) => entry.providerId === providerId);
  if (!gallery) throw new Error("这个图库没有可按需下载的预览图。请选择 FigureYa 或 Open Figure 等在线图库后再缓存。");
  const prefetch = await gallery.store.prefetch();
  return { ...await inspectPreviewCache({ galleries, refreshProviderId: providerId }), prefetch: { providerId, ...prefetch } };
}

/** Explicit lightweight-package manifest. Catalog identities remain authoritative. */
export class PreviewDownloadStore {
  private readonly pending = new Map<string, Promise<Uint8Array>>();
  private cacheStateDirty = false;
  private readonly files: Map<string, PreviewDownloadFile>;
  private readonly fetcher: Pick<SecureProviderSourceFetcher, "fetch">;
  private readonly configuredCache?: string;
  get configuredDirectory() { return this.configuredCache; }
  readonly cacheIdentity: string;
  private cacheLocation() {
    if (this.configuredCache) return { directory: this.configuredCache };
    const root = resolveLibraryRuntimeSnapshotSync().root;
    return { directory: previewCacheDirectory(root), root };
  }
  private readonly manifest: z.infer<typeof ManifestSchema>;
  private constructor(manifest: z.infer<typeof ManifestSchema>, options: PreviewDownloadOptions) {
    this.manifest = manifest;
    this.cacheIdentity = sha256(JSON.stringify(manifest));
    this.files = new Map(manifest.files.map(file => [file.path, file]));
    this.fetcher = options.fetcher ?? new SecureProviderSourceFetcher({ timeoutMs: 15000, maxRedirects: 2 });
    this.configuredCache = options.cacheDirectory ? path.resolve(options.cacheDirectory) : undefined;
  }
  get needsCacheStateRefresh() { return this.cacheStateDirty; }
  markCacheStateClean() { this.cacheStateDirty = false; }
  static async load(root: string, providerId: string, expected: PreviewDownloadFile[], options: PreviewDownloadOptions = {}) {
    let source: string;
    try {
      const file = path.join(root, PREVIEW_DOWNLOAD_MANIFEST);
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error("Invalid preview download manifest file");
      source = await fs.readFile(file, "utf8");
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    const manifest = ManifestSchema.parse(JSON.parse(source));
    if (manifest.providerId !== providerId || manifest.files.length !== expected.length) throw new Error("Preview download manifest does not match its catalog");
    const identities = new Map(expected.map(file => [file.path, file]));
    if (identities.size !== expected.length || new Set(manifest.files.map(file => file.path)).size !== expected.length) throw new Error("Duplicate preview download identity");
    for (const file of manifest.files) {
      const identity = identities.get(file.path);
      if (!identity || identity.bytes !== file.bytes || identity.sha256 !== file.sha256 || identity.mediaType !== file.mediaType) throw new Error("Preview download manifest changed a pinned image identity");
    }
    return new PreviewDownloadStore(manifest, options);
  }
  has(relative: string) { return this.files.has(relative); }
  private async cachedBytes(identity: PreviewDownloadFile, cache: string) {
    try {
      const stat = await fs.lstat(path.join(cache, identity.sha256 + cacheExtension(identity.path)));
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size === identity.bytes) return stat.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return 0;
  }
  async present(relative: string) {
    const identity = this.files.get(relative);
    if (!identity) return false;
    const { directory: cache, root } = this.cacheLocation();
    try { await assertPreviewCacheDirectory(cache, root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
    return (await this.cachedBytes(identity, cache)) > 0;
  }
  async inspect() {
    const { directory, root } = this.cacheLocation();
    return this.inventoryCounts((await cacheInventory(directory, root)).sizes);
  }
  inventoryCounts(sizes: ReadonlyMap<string, number>) {
    let cached = 0;
    let bytesCached = 0;
    let bytesDeclared = 0;
    for (const identity of this.files.values()) {
      bytesDeclared += identity.bytes;
      const size = sizes.get(identity.sha256 + cacheExtension(identity.path));
      if (size === identity.bytes) {
        cached += 1;
        bytesCached += size;
      }
    }
    return {
      declared: this.files.size,
      cached,
      missing: this.files.size - cached,
      bytesDeclared,
      bytesCached,
    };
  }
  async prefetch(concurrency = PREFETCH_CONCURRENCY) {
    const results = await mapPool([...this.files.keys()], concurrency, async (relative) => {
      if (await this.present(relative)) return { status: "cached" as const };
      try {
        await this.read(relative, true);
        return { status: "downloaded" as const };
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/gu, " ").slice(0, 200);
        return { status: "failed" as const, path: relative, message };
      }
    });
    const failures = results.flatMap((result) => result.status === "failed" ? [{ path: result.path, message: result.message }] : []);
    return {
      declared: this.files.size,
      alreadyCached: results.filter((result) => result.status === "cached").length,
      downloaded: results.filter((result) => result.status === "downloaded").length,
      failed: failures.length,
      failures: failures.slice(0, 12),
    };
  }
  private verify(bytes: Uint8Array, identity: PreviewDownloadFile) {
    if (bytes.byteLength !== identity.bytes || sha256(bytes) !== identity.sha256) throw new Error("Downloaded preview differs from its pinned size or SHA-256");
    assertMcpImageBytes({ bytes, mimeType: identity.mediaType, extension: path.posix.extname(identity.path).toLowerCase() });
    return bytes;
  }
  async read(relative: string, allowDownload = true): Promise<Uint8Array> {
    const identity = this.files.get(relative);
    if (!identity) throw new Error("Preview download identity is not declared");
    const { directory: cache, root } = this.cacheLocation();
    if (allowDownload) {
      await assertPreviewCacheDirectory(cache, root, true);
      await fs.mkdir(cache, { recursive: true });
    }
    try { await assertPreviewCacheDirectory(cache, root); }
    catch (error) {
      if (!allowDownload && (error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("preview_unavailable: confirmed preview is no longer cached; view it again");
      throw error;
    }
    const cacheFile = path.join(cache, identity.sha256 + cacheExtension(identity.path));
    try {
      const stat = await fs.lstat(cacheFile);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Preview cache entry is not a regular file");
      try {
        if (stat.size !== identity.bytes) throw new Error("Cached preview differs from its pinned size");
        return this.verify(await fs.readFile(cacheFile), identity);
      }
      catch (error) { if (!allowDownload) throw error; await fs.unlink(cacheFile); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (!allowDownload) throw new Error("preview_unavailable: confirmed preview is no longer cached; view it again");
    const running = this.pending.get(cacheFile);
    if (running) return running;
    const operation = (async () => {
      const relativeUrl = `${this.manifest.prefix}/${identity.path}`.split("/").map(encodeURIComponent).join("/");
      const url = `https://raw.githubusercontent.com/${this.manifest.repository}/${this.manifest.commit}/${relativeUrl}`;
      const fetched = await this.fetcher.fetch(url, { maxBytes: identity.bytes, mediaTypes: [identity.mediaType, "application/octet-stream"] });
      const bytes = this.verify(fetched.bytes, identity);
      if (this.cacheLocation().directory !== cache) throw new Error("Preview cache location changed during download");
      await assertPreviewCacheDirectory(cache, root);
      await replaceFileAtomically(cacheFile, bytes, 0o600);
      this.cacheStateDirty = true;
      return bytes;
    })();
    this.pending.set(cacheFile, operation);
    try { return await operation; } finally { this.pending.delete(cacheFile); }
  }
}
