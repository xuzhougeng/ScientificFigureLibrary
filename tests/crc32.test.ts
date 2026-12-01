import assert from "node:assert/strict";
import test from "node:test";
import { crc32 } from "../src/crc32.ts";

test("PNG and ZIP use unsigned IEEE CRC-32 over the view, not its backing buffer", () => {
  assert.equal(crc32(new Uint8Array()), 0);
  const text = new TextEncoder().encode("[123456789]");
  assert.equal(crc32(text.subarray(1, -1)), 0xcbf43926);
  assert.equal(crc32(new Uint8Array([0xff])), 0xff000000);
});
