import { createHash } from "node:crypto";
import path from "node:path";
import { canonicalJson } from "./canonical-json.ts";

/** Lexical identity in plans/receipts, not proof of filesystem containment or
 * equality of inodes. Library binding deliberately preserves Unicode spelling. */
export function nativeTargetKey(target: string, platform = process.platform) {
  const resolved = (platform === "win32" ? path.win32 : path.posix).resolve(target).normalize("NFC");
  return platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
}

export function sameNativeTarget(left: string, right: string) {
  return nativeTargetKey(left) === nativeTargetKey(right);
}

export function targetPathDigest(target: string, platform = process.platform) {
  return createHash("sha256").update(canonicalJson({
    schema: "figure-library.native-target-path.v1", platform, path: nativeTargetKey(target, platform),
  })).digest("hex");
}
