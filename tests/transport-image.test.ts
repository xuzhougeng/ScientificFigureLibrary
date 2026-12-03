import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { decode as decodeJpeg } from "jpeg-js";
import { runCodec } from "../src/transport-image-pool.ts";
import { inspectImageHeader } from "../src/image-validation.ts";
import {
  ENCODER_POLICY_VERSION,
  budgetBucket,
  estimateDataUrlLength,
  prepareThumbnailImage,
  prepareTransportImage,
  SEARCH_PREVIEW_PAGE_BUDGET_MS,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_MAX_WIDTH,
  searchPerImageBudget,
  searchPreviewPageRemainingMs,
  singlePreviewBudget,
} from "../src/transport-image.ts";

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function patternedPng(width: number, height: number, alpha = false) {
  const png = new PNG({ width, height, colorType: alpha ? 6 : 2 });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (png.width * y + x) << 2;
      png.data[index] = x % 256;
      png.data[index + 1] = y % 256;
      png.data[index + 2] = (x * 13 + y * 7) % 256;
      png.data[index + 3] = alpha && x < 8 ? 80 : 255;
    }
  }
  return new Uint8Array(PNG.sync.write(png));
}

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("budget helpers keep search smaller than exact preview", () => {
  assert.equal(budgetBucket(200_000), 196_608);
  assert.ok(searchPerImageBudget(12) <= 256 * 1024);
  assert.ok(searchPerImageBudget(1) <= 256 * 1024);
  assert.ok(singlePreviewBudget() > 847_000);
  assert.equal(ENCODER_POLICY_VERSION, "transport-image-v1");
  assert.equal(SEARCH_PREVIEW_PAGE_BUDGET_MS, 4_000);
  assert.ok(searchPreviewPageRemainingMs(Date.now()) > 0);
  assert.ok(searchPreviewPageRemainingMs(Date.now() - 5_000) <= 0);
});

test("inspectImageHeader reads PNG dimensions without treating a huge header as safe to decode", () => {
  const header = inspectImageHeader(ONE_PIXEL_PNG);
  assert.deepEqual(header, {
    mimeType: "image/png",
    width: 1,
    height: 1,
    pixelsSafe: true,
  });
  const bomb = Buffer.from(ONE_PIXEL_PNG);
  bomb.writeUInt32BE(80_000, 16);
  bomb.writeUInt32BE(80_000, 20);
  const unsafe = inspectImageHeader(bomb);
  assert.equal(unsafe?.width, 80_000);
  assert.equal(unsafe?.height, 80_000);
  assert.equal(unsafe?.pixelsSafe, false);
});

test("small PNG and WebP pass through without recoding", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-transport-pass-"));
  try {
    const png = await prepareTransportImage({
      sourceBytes: ONE_PIXEL_PNG,
      sourceMime: "image/png",
      sourceSha256: sha256(ONE_PIXEL_PNG),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(png.ok, true);
    if (!png.ok) return;
    assert.equal(png.passthrough, true);
    assert.equal(png.transportMime, "image/png");
    assert.equal(png.transportSha256, sha256(ONE_PIXEL_PNG));

    const webp = await fs.readFile(
      path.resolve(import.meta.dirname, "..", "assets", "thumbs", "FigureYa59volcanoV2.webp"),
    );
    const webpResult = await prepareTransportImage({
      sourceBytes: webp,
      sourceMime: "image/webp",
      sourceSha256: sha256(webp),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(webpResult.ok, true);
    if (!webpResult.ok) return;
    assert.equal(webpResult.passthrough, true);
    assert.equal(webpResult.transportMime, "image/webp");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("oversized opaque PNG is adapted under the search budget and cached deterministically", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-transport-adapt-"));
  try {
    const source = patternedPng(1400, 1100);
    assert.ok(estimateDataUrlLength(source.byteLength, "image/png") > 256 * 1024);
    const first = await prepareTransportImage({
      sourceBytes: source,
      sourceMime: "image/png",
      sourceSha256: sha256(source),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.passthrough, false);
    assert.ok(first.inlineBytes <= 256 * 1024);
    assert.ok(first.width <= 720);
    assert.ok(["image/png", "image/jpeg"].includes(first.transportMime));

    const second = await prepareTransportImage({
      sourceBytes: source,
      sourceMime: "image/png",
      sourceSha256: sha256(source),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.cacheHit, true);
    assert.equal(second.transportSha256, first.transportSha256);

    const [left, right] = await Promise.all([
      prepareTransportImage({
        sourceBytes: source,
        sourceMime: "image/png",
        sourceSha256: sha256(source),
        purpose: "SearchCard",
        maxDataUrlBytes: 256 * 1024,
        libraryRoot: root,
      }),
      prepareTransportImage({
        sourceBytes: source,
        sourceMime: "image/png",
        sourceSha256: sha256(source),
        purpose: "SearchCard",
        maxDataUrlBytes: 256 * 1024,
        libraryRoot: root,
      }),
    ]);
    assert.equal(left.ok && right.ok, true);
    if (!left.ok || !right.ok) return;
    assert.equal(left.transportSha256, right.transportSha256);

    const cacheDir = path.join(root, "indexes", "transport-images", "v1");
    const files = await fs.readdir(cacheDir);
    const imageFile = files.find((name) => name.endsWith(".img"));
    assert.ok(imageFile);
    await fs.writeFile(path.join(cacheDir, imageFile), files[0] ?? "truncated");
    const rebuilt = await prepareTransportImage({
      sourceBytes: source,
      sourceMime: "image/png",
      sourceSha256: sha256(source),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(rebuilt.ok, true);
    if (!rebuilt.ok) return;
    assert.equal(rebuilt.cacheHit, false);
    assert.equal(rebuilt.transportSha256, first.transportSha256);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("transparent PNG stays PNG and exact preview can pass through a large source", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-transport-alpha-"));
  try {
    const transparent = patternedPng(900, 700, true);
    const search = await prepareTransportImage({
      sourceBytes: transparent,
      sourceMime: "image/png",
      sourceSha256: sha256(transparent),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(search.ok, true);
    if (!search.ok) return;
    assert.equal(search.transportMime, "image/png");

    const large = patternedPng(900, 700);
    const exactBudget = singlePreviewBudget();
    const exact = await prepareTransportImage({
      sourceBytes: large,
      sourceMime: "image/png",
      sourceSha256: sha256(large),
      purpose: "ExactPreview",
      maxDataUrlBytes: exactBudget,
      libraryRoot: root,
    });
    assert.equal(exact.ok, true);
    if (!exact.ok) return;
    assert.ok(exact.inlineBytes <= exactBudget);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("broken images and decode bombs fail closed", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-transport-fail-"));
  try {
    const broken = await prepareTransportImage({
      sourceBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      sourceMime: "image/png",
      sourceSha256: sha256(new Uint8Array([1, 2, 3])),
      purpose: "SearchCard",
      maxDataUrlBytes: 256 * 1024,
      libraryRoot: root,
    });
    assert.equal(broken.ok, false);
    if (broken.ok) return;
    assert.equal(broken.reason, "unreadable");

    const bombBytes = Buffer.from(ONE_PIXEL_PNG);
    bombBytes.writeUInt32BE(90_000, 16);
    bombBytes.writeUInt32BE(90_000, 20);
    const bomb = await prepareTransportImage({
      sourceBytes: bombBytes,
      sourceMime: "image/png",
      sourceSha256: sha256(bombBytes),
      purpose: "ExactPreview",
      maxDataUrlBytes: singlePreviewBudget(),
      libraryRoot: root,
    });
    assert.equal(bomb.ok, false);
    if (bomb.ok) return;
    assert.equal(bomb.reason, "unsafe_pixels");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("local thumbnails downscale wide figures to 480 px, cache them and pass small images through", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-thumbnail-test-"));
  try {
    const wide = patternedPng(2250, 900);
    const first = await prepareThumbnailImage({ sourceBytes: wide, sourceSha256: sha256(wide), libraryRoot: root });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.purpose, "SearchCard");
    assert.equal(first.width, THUMBNAIL_MAX_WIDTH);
    assert.equal(first.height, 192);
    assert.ok(first.transportBytes.byteLength <= THUMBNAIL_MAX_BYTES);
    assert.equal(first.cacheHit, false);
    const header = inspectImageHeader(first.transportBytes);
    assert.equal(header?.width, THUMBNAIL_MAX_WIDTH);
    const second = await prepareThumbnailImage({ sourceBytes: wide, sourceSha256: sha256(wide), libraryRoot: root });
    assert.equal(second.ok && second.cacheHit, true);
    assert.equal(second.ok && second.transportSha256, first.transportSha256);
    const tall = patternedPng(300, 1500);
    const narrow = await prepareThumbnailImage({ sourceBytes: tall, sourceSha256: sha256(tall), libraryRoot: root });
    assert.equal(narrow.ok && narrow.height, 2 * THUMBNAIL_MAX_WIDTH);
    const small = await prepareThumbnailImage({ sourceBytes: ONE_PIXEL_PNG, sourceSha256: sha256(ONE_PIXEL_PNG), libraryRoot: root });
    assert.equal(small.ok && small.passthrough, true);
    assert.equal(small.ok && small.transportSha256, sha256(ONE_PIXEL_PNG));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

function noisyTransparentPng() {
  const png = new PNG({ width: 1100, height: 850 });
  let state = 12345;
  for (let i = 0; i < png.data.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    png.data[i] = state >>> 24;
    png.data[i + 1] = state >>> 16;
    png.data[i + 2] = state >>> 8;
    png.data[i + 3] = (i / 4) % png.width < 200 ? 0 : 255;
  }
  return PNG.sync.write(png);
}

test("only local cards may composite transparency on white; exact remains unflattened PNG", async () => {
  const sourceBytes = noisyTransparentPng();
  const input = { sourceBytes, sourceSha256: sha256(sourceBytes), libraryRoot: "unused", cache: false };
  const local = await prepareThumbnailImage(input);
  assert.ok(local.ok);
  assert.equal(local.transportMime, "image/jpeg");
  assert.ok(local.transportBytes.byteLength <= THUMBNAIL_MAX_BYTES);
  const jpeg = decodeJpeg(local.transportBytes, { useTArray: true });
  assert.ok(jpeg.data.subarray(0, 3).every(n => n >= 250));
  const exact = await prepareTransportImage({ ...input, sourceMime: "image/png", purpose: "ExactPreview", maxDataUrlBytes: singlePreviewBudget() });
  assert.ok(exact.ok);
  assert.equal(exact.transportMime, "image/png");
  assert.equal(PNG.sync.read(Buffer.from(exact.transportBytes)).data[3], 0);
  assert.notEqual(local.transportSha256, exact.transportSha256);
  assert.equal(sha256(sourceBytes), input.sourceSha256, "worker never detaches or mutates caller's bytes");
});

test("coalesces cold requests in one Library but not across Libraries; validates metadata before cache reuse", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-transport-cache-policy-"));
  try {
    const sourceBytes = patternedPng(840, 480);
    const input = { libraryRoot: path.join(root, "a"), sourceBytes, sourceSha256: sha256(sourceBytes) };
    const [a, b, other] = await Promise.all([prepareThumbnailImage(input), prepareThumbnailImage(input),
      prepareThumbnailImage({ ...input, libraryRoot: path.join(root, "b") })]);
    assert.ok(a.ok && b.ok && other.ok && a.cacheFile && other.cacheFile);
    assert.equal(a, b);
    assert.notEqual(a.cacheFile, other.cacheFile);
    assert.equal(a.transportSha256, other.transportSha256);
    assert.ok(Object.getOwnPropertyDescriptor(a, "dataUrl")?.get);
    assert.equal(a.inlineBytes, a.dataUrl.length);
    const hit = await prepareThumbnailImage(input);
    assert.ok(hit.ok && hit.cacheHit && Object.getOwnPropertyDescriptor(hit, "dataUrl")?.get);
    const metaPath = a.cacheFile.replace(/\.img$/, ".json");
    const metadata = JSON.parse(await fs.readFile(metaPath, "utf8"));
    for (const patch of [{ sourceHash: "wrong" }, { purpose: "ExactPreview" }, { thumbnailPolicy: null },
      { width: 1 }, { outputMime: "image/webp" }, { rawByteSize: 1 }, { estimatedInlineSize: 1 },
      { budgetBucket: 0 }, { codecRevision: "stale" }]) {
      await fs.writeFile(metaPath, JSON.stringify({ ...metadata, ...patch }));
      const repaired = await prepareThumbnailImage(input);
      assert.ok(repaired.ok && !repaired.cacheHit);
      assert.equal(repaired.transportSha256, a.transportSha256);
    }
    const forged = await prepareThumbnailImage({ ...input, sourceBytes: patternedPng(810, 510) });
    assert.ok(!forged.ok && forged.reason === "unreadable");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("worker deadlines stop work, bounded admission fails closed, and the pool recovers", async () => {
  const sourceBytes = patternedPng(1200, 900);
  const job = { sourceBytes, thumbnail: true, purpose: "SearchCard" as const, budgetBytes: THUMBNAIL_MAX_BYTES };
  const expired = await runCodec(job, 1);
  assert.ok(!expired.ok && expired.reason === "timeout");
  // Submit together, before the event loop can deliver a completion: 3 running plus 12 waiting at most.
  const outstanding = Array.from({ length: 17 }, () => runCodec(job, 15));
  const refused = await outstanding[16]!;
  assert.ok(!refused.ok && refused.reason === "timeout");
  await Promise.all(outstanding);
  const recovered = await runCodec(job, 8000);
  assert.ok(recovered.ok);
});

test("a redirected Library cache directory cannot be used to create or read derivatives", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-transport-redirect-"));
  try {
    const libraryRoot = path.join(root, "library"), unrelated = path.join(root, "unrelated");
    await Promise.all([fs.mkdir(libraryRoot), fs.mkdir(unrelated)]);
    await fs.symlink(unrelated, path.join(libraryRoot, "indexes"), process.platform === "win32" ? "junction" : "dir");
    const sourceBytes = patternedPng(560, 300);
    await assert.rejects(prepareThumbnailImage({ libraryRoot, sourceBytes, sourceSha256: sha256(sourceBytes) }), /unsafe transport cache directory/);
    assert.deepEqual(await fs.readdir(unrelated), []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
