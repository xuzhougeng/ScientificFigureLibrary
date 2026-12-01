import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** One rebuildable pack at a time. Unlike the authoritative Library lock this
 * has no heartbeat or recovery protocol and never steals an existing lock. */
export async function withSourcePackWriteLock<T>(
  root: string, pack: "figureya" | "open-modules", write: () => Promise<T>,
): Promise<T> {
  const directory = path.join(path.resolve(root, "..", ".."), "locks", `${pack}-source-pack`);
  await fs.mkdir(path.dirname(directory), { recursive: true });
  const started = Date.now();
  while (true) {
    try {
      await fs.mkdir(directory);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() - started > 30_000) {
        const label = pack === "figureya" ? "FigureYa" : "Open Modules";
        throw new Error(`${label} Source Pack is busy: ${directory}`);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try { return await write(); }
  finally { await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined); }
}

/** Cache-only: for the existing Windows sharing/replacement errors, discard
 * the replaceable destination and retry once. Do NOT use for authority files. */
export async function replaceSourcePackFile(file: string, bytes: Uint8Array | string) {
  const stage = `${file}.tmp-${randomUUID()}`;
  await fs.writeFile(stage, bytes, { flag: "wx" });
  try {
    try { await fs.rename(stage, file); }
    catch (error) {
      if (process.platform !== "win32" || !["EEXIST", "EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await fs.rm(file, { force: true });
      await fs.rename(stage, file);
    }
  } catch (error) {
    await fs.rm(stage, { force: true }).catch(() => undefined);
    throw error;
  }
}
