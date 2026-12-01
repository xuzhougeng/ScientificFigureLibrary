import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { replaceSourcePackFile, withSourcePackWriteLock } from "../src/source-pack-cache.ts";

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-source-pack-cache-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("derived pack locks retain their on-disk names and release after exceptions", async t => {
  const root = await fixture(t);
  for (const pack of ["open-modules", "figureya"] as const) {
    const packRoot = path.join(root, "source-packs", pack);
    const lock = path.join(root, "locks", `${pack}-source-pack`);
    await assert.rejects(withSourcePackWriteLock(packRoot, pack, async () => {
      assert.ok((await fs.stat(lock)).isDirectory());
      throw new Error("cache population failed");
    }), /cache population failed/u);
    assert.deepEqual(await fs.readdir(path.dirname(lock)), []);
    assert.equal(await withSourcePackWriteLock(packRoot, pack, async () => pack), pack);
  }
});

test("timed-out population cannot enter or remove another writer's lock", async t => {
  const root = await fixture(t);
  const directory = path.join(root, "locks", "figureya-source-pack");
  await fs.mkdir(directory, { recursive: true });
  let now = 0;
  t.mock.method(Date, "now", () => (now += 30_001));
  await assert.rejects(withSourcePackWriteLock(path.join(root, "source-packs", "figureya"), "figureya",
    async () => assert.fail("no concurrent write")), /FigureYa Source Pack is busy/u);
  assert.ok((await fs.stat(directory)).isDirectory());
});

test("only Windows sharing errors discard a replaceable destination and retry once", async t => {
  const root = await fixture(t);
  const target = path.join(root, "manifest.json");
  await fs.writeFile(target, "old");
  const rename = fs.rename;
  let calls = 0;
  t.mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => {
    if (++calls === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    assert.equal(await fs.stat(target).then(() => true, () => false), false);
    await rename(...args);
  });
  if (process.platform === "win32") {
    await replaceSourcePackFile(target, "new");
    assert.equal(calls, 2);
    assert.equal(await fs.readFile(target, "utf8"), "new");
  } else {
    await assert.rejects(replaceSourcePackFile(target, "new"), /busy/u);
    assert.equal(calls, 1);
    assert.equal(await fs.readFile(target, "utf8"), "old");
  }
  assert.deepEqual(await fs.readdir(root), ["manifest.json"]);
});

test("any other source-pack rename failure preserves the destination and cleans the stage", async t => {
  const root = await fixture(t);
  const target = path.join(root, "archive.zip");
  await fs.writeFile(target, "old");
  t.mock.method(fs, "rename", async () => { throw Object.assign(new Error("failed rename"), { code: "EIO" }); });
  await assert.rejects(replaceSourcePackFile(target, "new"), /failed rename/u);
  assert.equal(await fs.readFile(target, "utf8"), "old");
  assert.deepEqual(await fs.readdir(root), ["archive.zip"]);
});
