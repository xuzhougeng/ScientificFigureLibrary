import assert from "node:assert/strict";
import test from "node:test";
import { canonicalJsonSha256, sha256 } from "../src/digests.ts";

test("raw digests preserve the exact byte preimage, with UTF-8 for strings", () => {
  const expected = "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c";
  assert.equal(sha256("é"), expected);
  assert.equal(sha256(Uint8Array.of(0xc3, 0xa9)), expected);
  assert.notEqual(sha256("e\u0301"), expected, "raw text must not be Unicode-normalized");
});

test("canonical JSON digests sort object keys without changing the raw text contract", () => {
  const expected = "43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777";
  assert.equal(canonicalJsonSha256({ b: 2, a: 1 }), expected);
  assert.equal(sha256('{"a":1,"b":2}'), expected);
  assert.notEqual(sha256('{"b":2,"a":1}'), expected);
  assert.notEqual(canonicalJsonSha256("abc"), sha256("abc"));
  assert.throws(() => canonicalJsonSha256({ absent: undefined }), /undefined/u);
});
