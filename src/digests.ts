import { createHash } from "node:crypto";
import { canonicalJson } from "./canonical-json.ts";

/** Lowercase hexadecimal SHA-256 of the supplied bytes (UTF-8 for strings).
 * Domain separators, prefixes and legacy serializations belong to the caller. */
export function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Hash RFC 8785 JSON, not arbitrary text or insertion-order JSON.stringify output. */
export function canonicalJsonSha256(value: unknown): string {
  return sha256(canonicalJson(value));
}
