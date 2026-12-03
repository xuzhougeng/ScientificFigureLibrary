import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { PreviewAvailability } from "../src/preview-availability.ts";

test("availability bounds full-file validation across overlapping listings and reuses successes", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-preview-slots-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = Array.from({ length: 24 }, (_, i) => `preview-${i}.png`);
  await Promise.all(files.map(file => fs.writeFile(path.join(root, file), "fixture")));
  const catalogs = [new PreviewAvailability(), new PreviewAvailability()];
  let reads = 0, active = 0, peak = 0;
  const list = () => Promise.all(files.map((file, i) => catalogs[i % 2]!.validate(root, file, "pinned", async () => {
    reads++;
    peak = Math.max(peak, ++active);
    try { await setImmediate(); await fs.readFile(path.join(root, file)); }
    finally { active--; }
  })));
  await list();
  assert.equal(reads, files.length);
  assert.ok(peak > 0 && peak <= 8, `validation used ${peak} simultaneous reads`);
  await list();
  assert.equal(reads, files.length, "unchanged signatures must skip the expensive read");
});

test("available files are rechecked through their parent path, never through a substituted link", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-preview-parent-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "images"), moved = path.join(root, "old-images");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "one.png"), "fixture");
  const cache = new PreviewAvailability();
  let reads = 0;
  const check = () => cache.validate(root, "images/one.png", "pinned", async () => { reads++; });
  await check();
  await fs.rename(dir, moved);
  await fs.symlink(moved, dir, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(check(), /symbolic link/u);
  assert.equal(reads, 1, "reject the path before the callback can run");
});
