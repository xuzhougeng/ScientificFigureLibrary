import { createHash } from "node:crypto";

/** Git hashes the blob header and the bytes, not just the raw content. */
export function gitBlobSha1(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex");
}
