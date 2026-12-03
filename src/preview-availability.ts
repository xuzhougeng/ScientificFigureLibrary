import fs from "node:fs/promises";
import path from "node:path";

/** Check every component, including the snapshot root, before reusing any availability hint. */
export async function regularPreviewFile(root: string, relativePath: string) {
  const absoluteRoot = path.resolve(root);
  const file = path.resolve(absoluteRoot, relativePath);
  const relative = path.relative(absoluteRoot, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`unsafe preview path: ${relativePath}`);
  const parts = relative.split(path.sep);
  const stamps = [];
  let current = absoluteRoot;
  for (let index = 0; index <= parts.length; index++) {
    if (index) current = path.join(current, parts[index - 1]!);
    const stat = await fs.lstat(current, { bigint: true });
    if (stat.isSymbolicLink()) throw new Error(`preview path traverses a symbolic link: ${relativePath}`);
    if (index < parts.length ? !stat.isDirectory() : !stat.isFile()) throw new Error(`preview is not a regular file: ${relativePath}`);
    // Directory identity, not its modification time (unrelated siblings can change).
    stamps.push(index < parts.length ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
      : `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.birthtimeNs}`);
  }
  return { file, signature: stamps.join("/") };
}

/** At most eight concurrent validations across catalog listings, even when multiple requests overlap. */
const waiting: Array<() => void> = [];
let active = 0;
async function withPreviewSlot<T>(operation: () => Promise<T>) {
  if (active < 8) active++;
  else await new Promise<void>(resolve => waiting.push(resolve));
  try { return await operation(); }
  finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}

export class PreviewAvailability {
  private readonly validated = new Map<string, string>();
  /** Caches successful metadata checks only. A failed read or changing file is never blessed. */
  async validate(root: string, relative: string, identity: string, verify: () => Promise<unknown>) {
    await withPreviewSlot(async () => {
      const { signature } = await regularPreviewFile(root, relative);
      const key = `${relative}\0${identity}`;
      if (this.validated.get(key) === signature) return;
      this.validated.delete(key);
      await verify();
      if ((await regularPreviewFile(root, relative)).signature !== signature) throw new Error(`preview changed during validation: ${relative}`);
      this.validated.set(key, signature);
    });
  }
}
