import { sha256 } from "../digests.ts";
import fs from "node:fs/promises";
import path from "node:path";

export const THUMBNAIL_URL_PREFIX = "/api/thumb/";
const DEFAULT_MAX_BYTES = 12 * 1024 * 1024;
export interface LocalThumbnail {
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
}
type FileEntry = { file: string; root: string; length: number; mimeType: LocalThumbnail["mimeType"] };
type Deferred = { load: () => Promise<LocalThumbnail | undefined>; pending?: Promise<LocalThumbnail | undefined> };

/** The immutable namespace names verified bytes; the deferred namespace names a session lookup. */
export class LocalThumbnailStore {
  private readonly entries = new Map<string, LocalThumbnail>();
  private readonly files = new Map<string, FileEntry>();
  private readonly deferred = new Map<string, Deferred>();
  private bytes = 0;
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly maxBytes: number;
  constructor(maxBytes = DEFAULT_MAX_BYTES) { this.maxBytes = maxBytes; }

  register(bytes: Uint8Array, mimeType: LocalThumbnail["mimeType"], digest = sha256(bytes)) {
    const previous = this.entries.get(digest);
    if (previous) this.entries.delete(digest);
    else this.bytes += bytes.byteLength;
    this.entries.set(digest, previous ?? { bytes, mimeType });
    while (this.entries.size > 1 && (this.bytes > this.maxBytes || this.entries.size > 4096)) {
      const key = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(key)!.bytes.byteLength;
      this.entries.delete(key);
    }
    return THUMBNAIL_URL_PREFIX + digest;
  }

  registerFile(digest: string, entry: FileEntry) {
    this.files.delete(digest);
    this.files.set(digest, entry);
    if (this.files.size > 8192) this.files.delete(this.files.keys().next().value!);
    return THUMBNAIL_URL_PREFIX + digest;
  }

  async resolve(digest: string): Promise<LocalThumbnail | undefined> {
    const cached = this.entries.get(digest);
    if (cached) return cached;
    const entry = this.files.get(digest);
    if (!entry) return;
    // The cache is rebuildable and mutable on disk. Never serve changed bytes (even same size)
    // under an immutable URL, or follow a replaced cache directory outside its Library.
    try {
      const real = await fs.realpath(entry.file);
      const relative = path.relative(await fs.realpath(entry.root), real);
      if (relative.startsWith("..") || path.isAbsolute(relative) || path.relative(entry.root, entry.file) !== relative) return;
      const handle = await fs.open(entry.file, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== entry.length) return;
        const bytes = Buffer.allocUnsafe(entry.length);
        let used = 0;
        while (used < bytes.length) {
          const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
          if (!bytesRead) return;
          used += bytesRead;
        }
        if (sha256(bytes) !== digest) return;
        return { bytes, mimeType: entry.mimeType };
      } finally { await handle.close(); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }

  registerLazy(token: string, load: Deferred["load"]) {
    const entry = this.deferred.get(token) ?? { load };
    this.deferred.delete(token);
    this.deferred.set(token, entry);
    if (this.deferred.size > 4096) this.deferred.delete(this.deferred.keys().next().value!);
    return `/api/thumb-lazy/${token}`;
  }

  resolveLazy(token: string) {
    const entry = this.deferred.get(token);
    if (!entry) return undefined;
    // Bound concurrent source reads/downloads as well as codec jobs. A saturated request
    // holds a small descriptor, not decoded pixels. Do not cache failed resolutions.
    return entry.pending ??= (async () => {
      if (this.active >= 3) {
        if (this.waiters.length >= 64) return undefined;
        await new Promise<void>(resolve => this.waiters.push(resolve));
      } else this.active++;
      try { return await entry.load(); }
      finally { const next = this.waiters.shift(); if (next) next(); else this.active--; }
    })().finally(() => { entry.pending = undefined; });
  }
}
