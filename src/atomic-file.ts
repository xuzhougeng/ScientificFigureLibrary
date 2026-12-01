import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** Replace one file in an existing directory. Never remove the destination
 * first or reuse another writer's staging file. Rename is the commit point;
 * this provides neither an inter-process lock nor a durability/fsync promise.
 */
export async function replaceFileAtomically(file: string, data: string | Uint8Array, mode?: number) {
  const stage = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  const handle = await fs.open(stage, "wx", mode);
  try {
    try { await handle.writeFile(data); }
    finally { await handle.close(); }
    await fs.rename(stage, file);
  } catch (error) {
    await fs.rm(stage, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Historical metadata encoding: pretty JSON, LF terminator, no key reordering.
 * Do not use for immutable objects, digest input or transactions spanning files.
 */
export async function atomicWriteJson(file: string, value: unknown, mode?: number) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await replaceFileAtomically(file, `${JSON.stringify(value, null, 2)}\n`, mode);
}
