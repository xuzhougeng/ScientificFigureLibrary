import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { PreviewDownloadStore, PREVIEW_DOWNLOAD_MANIFEST, clearPreviewCache, inspectPreviewCache, prefetchPreviewCache, previewCacheDirectory, type PreviewDownloadFile } from "../src/preview-downloads.ts";
import { CatalogIndex } from "../src/catalog.ts";
import { ModuleCatalogIndex } from "../src/module-catalog.ts";

const root = path.resolve(import.meta.dirname, "..");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const file: PreviewDownloadFile = { path: "previews/test.png", bytes: png.length, sha256: hash(png), mediaType: "image/png" };
const manifest = (files = [file]) => ({ schema: "figure-library.preview-downloads.v1", providerId: "test", repository: "example/gallery", commit: "a".repeat(40), prefix: "assets", files });
const reply = (url: string, bytes: Uint8Array) => ({ url, bytes, mediaType: "image/png", accessUrls: [url] });
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-preview-download-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, PREVIEW_DOWNLOAD_MANIFEST), JSON.stringify(manifest()));
  return { dir, cacheDirectory: path.join(dir, "cache") };
}

test("preview downloads fetch only on read, deduplicate, pin the URL, and reuse verified cache offline", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  let requests = 0;
  const store = await PreviewDownloadStore.load(dir, "test", [file], { cacheDirectory, fetcher: { fetch: async (url, options) => {
    requests++;
    assert.equal(url, `https://raw.githubusercontent.com/example/gallery/${"a".repeat(40)}/assets/previews/test.png`);
    assert.equal(options.maxBytes, png.length);
    await new Promise(resolve => setTimeout(resolve, 20));
    return reply(url, png);
  } } });
  assert.ok(store);
  assert.ok(store.has(file.path));
  assert.equal(requests, 0);
  const images = await Promise.all([store.read(file.path), store.read(file.path), store.read(file.path)]);
  assert.equal(requests, 1);
  images.forEach(bytes => assert.deepEqual(bytes, png));
  const offline = await PreviewDownloadStore.load(dir, "test", [file], { cacheDirectory, fetcher: { fetch: async () => { throw new Error("offline cache must not use network"); } } });
  assert.deepEqual(await offline!.read(file.path, false), png);
  assert.deepEqual(await offline!.read(file.path), png);
  await fs.rm(cacheDirectory, { recursive: true });
  await assert.rejects(offline!.read(file.path, false), /no longer cached/u);
});

test("bad downloads never populate cache and corrupted cache requires a fresh preview", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  let bytes: Uint8Array = Buffer.alloc(png.length);
  let requests = 0;
  const store = (await PreviewDownloadStore.load(dir, "test", [file], { cacheDirectory, fetcher: { fetch: async url => { requests++; return reply(url, bytes); } } }))!;
  await assert.rejects(store.read(file.path), /pinned size or SHA-256/u);
  assert.deepEqual(await fs.readdir(cacheDirectory), []);
  bytes = png;
  await store.read(file.path);
  const cacheFile = path.join(cacheDirectory, file.sha256 + ".png");
  await fs.writeFile(cacheFile, "corrupt");
  await assert.rejects(store.read(file.path, false), /pinned size/u);
  assert.equal(requests, 2);
  assert.deepEqual(await store.read(file.path), png);
  assert.equal(requests, 3);
  assert.deepEqual(await fs.readFile(cacheFile), png);
});

test("preview descriptors cannot change identities, duplicate entries, or traverse paths", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  for (const value of [
    { ...manifest(), providerId: "wrong" },
    manifest([{ ...file, sha256: "b".repeat(64) }]),
    manifest([file, file]),
    { ...manifest(), prefix: "../assets" },
    { ...manifest(), commit: "main" },
    manifest([{ ...file, path: "../test.png" }]),
  ]) {
    await fs.writeFile(path.join(dir, PREVIEW_DOWNLOAD_MANIFEST), JSON.stringify(value));
    await assert.rejects(PreviewDownloadStore.load(dir, "test", [file], { cacheDirectory }));
  }
});

test("matching digest alone cannot turn malformed bytes into a preview", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  const bytes = Buffer.from("this is not an image");
  const invalid = { ...file, bytes: bytes.length, sha256: hash(bytes) };
  await fs.writeFile(path.join(dir, PREVIEW_DOWNLOAD_MANIFEST), JSON.stringify(manifest([invalid])));
  const store = (await PreviewDownloadStore.load(dir, "test", [invalid], { cacheDirectory, fetcher: { fetch: async url => reply(url, bytes) } }))!;
  await assert.rejects(store.read(file.path), /image|PNG|png/u);
  assert.deepEqual(await fs.readdir(cacheDirectory), []);
});

test("preview cache status lists only hashed image files and clear leaves unrelated files", async t => {
  const cacheDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-preview-cache-status-"));
  const previousRoot = process.env.FIGURE_LIBRARY_DIR;
  process.env.FIGURE_LIBRARY_DIR = os.tmpdir();
  t.after(() => { if (previousRoot === undefined) delete process.env.FIGURE_LIBRARY_DIR; else process.env.FIGURE_LIBRARY_DIR = previousRoot; });
  const previous = process.env.SFL_PREVIEW_CACHE_DIR;
  process.env.SFL_PREVIEW_CACHE_DIR = cacheDirectory;
  t.after(async () => {
    if (previous === undefined) delete process.env.SFL_PREVIEW_CACHE_DIR;
    else process.env.SFL_PREVIEW_CACHE_DIR = previous;
    await fs.rm(cacheDirectory, { recursive: true, force: true });
  });
  const image = path.join(cacheDirectory, `${hash(png)}.png`);
  const extra = path.join(cacheDirectory, "notes.txt");
  await fs.writeFile(image, png);
  await fs.writeFile(extra, "keep");
  const emptyTmp = path.join(cacheDirectory, `${hash(png)}.png.${"a".repeat(36)}.tmp`);
  await fs.writeFile(emptyTmp, "partial");
  const status = await inspectPreviewCache();
  assert.equal(status.schema, "figure-library.preview-cache.v1");
  assert.equal(status.directory, cacheDirectory);
  assert.equal(status.exists, true);
  assert.equal(status.fileCount, 1);
  assert.equal(status.bytes, png.length);
  assert.deepEqual(status.galleries, []);
  const cleared = await clearPreviewCache();
  assert.equal(cleared.removed, 1);
  assert.equal(cleared.bytesFreed, png.length);
  assert.equal(cleared.fileCount, 0);
  assert.deepEqual((await fs.readdir(cacheDirectory)).sort(), ["notes.txt"]);
});

test("missing preview cache reports empty status without creating the directory", async t => {
  const missing = path.join(os.tmpdir(), `sfl-preview-cache-missing-${Date.now()}`);
  const previousRoot = process.env.FIGURE_LIBRARY_DIR;
  process.env.FIGURE_LIBRARY_DIR = os.tmpdir();
  t.after(() => { if (previousRoot === undefined) delete process.env.FIGURE_LIBRARY_DIR; else process.env.FIGURE_LIBRARY_DIR = previousRoot; });
  const previous = process.env.SFL_PREVIEW_CACHE_DIR;
  process.env.SFL_PREVIEW_CACHE_DIR = missing;
  t.after(() => {
    if (previous === undefined) delete process.env.SFL_PREVIEW_CACHE_DIR;
    else process.env.SFL_PREVIEW_CACHE_DIR = previous;
  });
  const status = await inspectPreviewCache();
  assert.equal(status.exists, false);
  assert.equal(status.fileCount, 0);
  assert.deepEqual(status.galleries, []);
  await assert.rejects(fs.lstat(missing), { code: "ENOENT" });
  const cleared = await clearPreviewCache();
  assert.equal(cleared.removed, 0);
});

test("prefetch downloads only the selected gallery, skips cached files, and reports failed identities", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  const other = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const extra: PreviewDownloadFile = { path: "previews/other.png", bytes: other.length, sha256: hash(other), mediaType: "image/png" };
  const broken: PreviewDownloadFile = { path: "previews/broken.png", bytes: png.length, sha256: "b".repeat(64), mediaType: "image/png" };
  await fs.writeFile(path.join(dir, PREVIEW_DOWNLOAD_MANIFEST), JSON.stringify(manifest([file, extra, broken])));
  const requested: string[] = [];
  const store = (await PreviewDownloadStore.load(dir, "test", [file, extra, broken], {
    cacheDirectory,
    fetcher: { fetch: async (url) => {
      requested.push(url);
      if (url.endsWith("broken.png")) return reply(url, png);
      if (url.endsWith("other.png")) return reply(url, other);
      return reply(url, png);
    } },
  }))!;
  await store.read(file.path);
  const inspected = await inspectPreviewCache({ galleries: [{ providerId: "test", sourceLabel: "Test gallery", store }] });
  assert.equal(inspected.galleries[0]?.declared, 3);
  assert.equal(inspected.galleries[0]?.cached, 1);
  assert.equal(inspected.galleries[0]?.missing, 2);
  const result = await prefetchPreviewCache("test", [{ providerId: "test", sourceLabel: "Test gallery", store }]);
  assert.equal(result.prefetch.alreadyCached, 1);
  assert.equal(result.prefetch.downloaded, 1);
  assert.equal(result.prefetch.failed, 1);
  assert.equal(result.prefetch.failures[0]?.path, broken.path);
  assert.equal(result.galleries[0]?.cached, 2);
  assert.equal(requested.filter((url) => url.endsWith("test.png")).length, 1);
  await assert.rejects(prefetchPreviewCache("other", [{ providerId: "test", sourceLabel: "Test gallery", store }]), /没有可按需下载/u);
});

test("preview cache refuses symlink entries", { skip: process.platform === "win32" }, async t => {
  const { dir, cacheDirectory } = await fixture(t);
  await fs.mkdir(cacheDirectory);
  const target = path.join(dir, "outside.png");
  await fs.writeFile(target, png);
  await fs.symlink(target, path.join(cacheDirectory, file.sha256 + ".png"));
  const store = (await PreviewDownloadStore.load(dir, "test", [file], { cacheDirectory, fetcher: { fetch: async () => { throw new Error("must not fetch"); } } }))!;
  await assert.rejects(store.read(file.path), /not a regular file/u);
  assert.deepEqual(await fs.readFile(target), png);
});

test("lightweight FigureYa and module catalogs search without image I/O and fetch only selected roles", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  // Use the same payload descriptors as the installer, without copying any gallery image.
  const script = path.join(root, "scripts/preview-download-manifest.mjs");
  const { previewDownloadManifests } = await import(pathToFileURL(script).href);
  const { manifests, excluded } = await previewDownloadManifests(root, "xuzhougeng/ScientificFigureLibrary", "a".repeat(40));
  assert.equal(excluded.size, 388);
  for (const relative of ["assets/catalog.json", "assets/figureya-preview.manifest.json", ...["module-catalog.json", "module-preview.manifest.json", "module-source-pack.manifest.json", "PERSONAL_MODULES_LICENSE.txt"].map(name => "assets/personal-modules/" + name)]) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await fs.copyFile(path.join(root, relative), path.join(dir, relative));
  }
  for (const [relative, bytes] of manifests) await fs.writeFile(path.join(dir, relative), bytes);
  const requests: string[] = [];
  const fetcher = { fetch: async (url: string) => {
    const relative = decodeURIComponent(new URL(url).pathname.split("/").slice(4).join("/"));
    assert.ok(excluded.has(relative));
    requests.push(relative);
    return reply(url, await fs.readFile(path.join(root, relative)));
  } };
  const figureYa = await CatalogIndex.load(path.join(dir, "assets"), { cacheDirectory, fetcher });
  const modules = await ModuleCatalogIndex.load(path.join(dir, "assets/personal-modules"), { downloads: { cacheDirectory, fetcher } });
  const figures = await figureYa.searchAll({ query: "volcano" });
  const results = await modules.searchAll({ query: "heatmap" });
  assert.ok(figures.length > 0 && results.length > 0);
  assert.equal(requests.length, 0);
  assert.equal(figures[0]!.previewDelivery, "download");
  assert.equal(results[0]!.previewDelivery, "download");
  const module = modules.catalog.modules[0]!;
  await modules.preview(module, "thumbnail");
  assert.deepEqual(requests, ["assets/personal-modules/" + module.thumbnail.path]);
  await assert.rejects(modules.preview(module, "primary", false), /no longer cached/u);
  assert.equal(requests.length, 1);
  await modules.preview(module, "primary");
  assert.equal(requests[1], "assets/personal-modules/" + module.preview.path);
  await figureYa.preview(figures[0]!.exactSelector);
  assert.equal(requests.length, 3);
  const offline = await CatalogIndex.load(path.join(dir, "assets"), { cacheDirectory, fetcher: { fetch: async () => { throw new Error("offline"); } } });
  assert.ok(await offline.preview(figures[0]!.exactSelector, false));
  assert.equal(requests.length, 3);
});

test("default preview cache follows the selected Library when an existing store is reused", async t => {
  const { dir } = await fixture(t);
  const savedRoot = process.env.FIGURE_LIBRARY_DIR;
  const savedCache = process.env.SFL_PREVIEW_CACHE_DIR;
  t.after(() => { if (savedRoot === undefined) delete process.env.FIGURE_LIBRARY_DIR; else process.env.FIGURE_LIBRARY_DIR = savedRoot; if (savedCache === undefined) delete process.env.SFL_PREVIEW_CACHE_DIR; else process.env.SFL_PREVIEW_CACHE_DIR = savedCache; });
  delete process.env.SFL_PREVIEW_CACHE_DIR;
  process.env.FIGURE_LIBRARY_DIR = path.join(dir, "library-one");
  let requests = 0;
  const store = (await PreviewDownloadStore.load(dir, "test", [file], { fetcher: { fetch: async url => { requests++; return reply(url, png); } } }))!;
  const first = previewCacheDirectory();
  assert.equal(first, path.join(dir, "library-one", "indexes", "preview-cache", "v1"));
  await store.read(file.path);
  assert.equal((await inspectPreviewCache()).fileCount, 1);
  process.env.FIGURE_LIBRARY_DIR = path.join(dir, "library-two");
  assert.equal((await store.inspect()).cached, 0);
  await store.read(file.path);
  assert.equal(requests, 2);
  assert.equal((await inspectPreviewCache()).fileCount, 1);
  assert.equal((await fs.readdir(first)).length, 1);
  process.env.SFL_PREVIEW_CACHE_DIR = path.join(dir, "outside");
  assert.throws(() => previewCacheDirectory(), /inside the selected Library/u);
});

test("equal-length manifests with changed pins do not share cache state; inventory skips undeclared misses", async t => {
  const { dir, cacheDirectory } = await fixture(t);
  const store = (await PreviewDownloadStore.load(dir, "test", [file], { cacheDirectory }))!;
  const changed = { ...file, sha256: "a".repeat(64) };
  await fs.writeFile(path.join(dir, PREVIEW_DOWNLOAD_MANIFEST), JSON.stringify(manifest([changed])));
  const second = (await PreviewDownloadStore.load(dir, "test", [changed], { cacheDirectory }))!;
  assert.match(store.cacheIdentity, /^[0-9a-f]{64}$/u);
  assert.notEqual(store.cacheIdentity, second.cacheIdentity);
  await fs.mkdir(cacheDirectory);
  await fs.writeFile(path.join(cacheDirectory, `${file.sha256}.png`), png);
  const stats = t.mock.method(fs, "lstat");
  assert.equal((await second.inspect()).cached, 0);
  assert.equal(stats.mock.calls.some(call => String(call.arguments[0]).includes(changed.sha256)), false);
  assert.equal(await store.present(file.path), true);
  assert.equal(await second.present(file.path), false);
});
