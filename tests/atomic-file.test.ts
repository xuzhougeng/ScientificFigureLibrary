import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { atomicWriteJson, replaceFileAtomically } from "../src/atomic-file.ts";

test("JSON replacement preserves historical bytes and the caller's private mode", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-atomic-json-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, "nested", "state.json");
  await atomicWriteJson(target, { original: true });
  await atomicWriteJson(target, { z: 3, a: 1 }, 0o600);
  assert.equal(await fs.readFile(target, "utf8"), '{\n  "z": 3,\n  "a": 1\n}\n');
  assert.deepEqual(await fs.readdir(path.dirname(target)), ["state.json"]);
  if (process.platform !== "win32") assert.equal((await fs.stat(target)).mode & 0o777, 0o600 & ~process.umask());
});

test("a failed rename removes its own stage, preserves the destination and does not retry by deleting it", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-atomic-rename-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, "occupied");
  await fs.mkdir(target);
  await fs.writeFile(path.join(target, "keep"), "original");
  await assert.rejects(replaceFileAtomically(target, "new"));
  assert.equal(await fs.readFile(path.join(target, "keep"), "utf8"), "original");
  assert.deepEqual(await fs.readdir(root), ["occupied"]);
});
