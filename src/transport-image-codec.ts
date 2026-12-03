import { decode as decodeJpeg, encode as encodeJpeg } from "jpeg-js";
import { PNG } from "pngjs";
import { inspectImageHeader } from "./image-validation.ts";
import {
  SEARCH_LONG_EDGE_RUNGS, PREVIEW_LONG_EDGE_RUNGS, THUMBNAIL_WIDTH_RUNGS, JPEG_QUALITIES,
  MAX_ENCODE_ATTEMPTS, MAX_DECODE_PIXELS, thumbnailSize, estimateDataUrlLength,
  type CodecJob, type CodecResult,
} from "./transport-image-policy.ts";

interface RasterImage { width: number; height: number; data: Uint8Array; alpha: boolean }

function targetSize(width: number, height: number, maxEdge: number) {
  const edge = Math.max(width, height);
  if (edge <= maxEdge) return { width, height };
  const scale = maxEdge / edge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
function resizeRaster(source: RasterImage, width: number, height: number): RasterImage {
  if (source.width === width && source.height === height) return source;
  const data = new Uint8Array(width * height * 4);
  const xRatio = (source.width - 1) / Math.max(1, width - 1);
  const yRatio = (source.height - 1) / Math.max(1, height - 1);
  for (let y = 0; y < height; y += 1) {
    const srcY = Math.min(source.height - 1, y * yRatio);
    const y0 = Math.floor(srcY);
    const y1 = Math.min(source.height - 1, y0 + 1);
    const fy = srcY - y0;
    for (let x = 0; x < width; x += 1) {
      const srcX = Math.min(source.width - 1, x * xRatio);
      const x0 = Math.floor(srcX);
      const x1 = Math.min(source.width - 1, x0 + 1);
      const fx = srcX - x0;
      const top = (y0 * source.width + x0) * 4, bottom = (y1 * source.width + x0) * 4;
      const right = (x1 - x0) * 4;
      const dest = (y * width + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        const c00 = source.data[top + channel]!;
        const c10 = source.data[top + right + channel]!;
        const c01 = source.data[bottom + channel]!;
        const c11 = source.data[bottom + right + channel]!;
        data[dest + channel] = Math.round(
          c00 * (1 - fx) * (1 - fy) + c10 * fx * (1 - fy) + c01 * (1 - fx) * fy + c11 * fx * fy,
        );
      }
    }
  }
  let alpha = false;
  if (source.alpha) {
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] !== 255) {
        alpha = true;
        break;
      }
    }
  }
  return { width, height, data, alpha };
}

function jpegExifOrientation(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1]!;
    const length = (bytes[offset + 2]! << 8) + bytes[offset + 3]!;
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if (marker === 0xe1 && offset + 10 <= bytes.length) {
      const exifStart = offset + 4;
      if (
        bytes[exifStart] === 0x45 &&
        bytes[exifStart + 1] === 0x78 &&
        bytes[exifStart + 2] === 0x69 &&
        bytes[exifStart + 3] === 0x66 &&
        bytes[exifStart + 4] === 0x00 &&
        bytes[exifStart + 5] === 0x00
      ) {
        const tiff = exifStart + 6;
        const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
        const read16 = (at: number) =>
          little ? bytes[at]! + (bytes[at + 1]! << 8) : (bytes[at]! << 8) + bytes[at + 1]!;
        const read32 = (at: number) =>
          little
            ? bytes[at]! + (bytes[at + 1]! << 8) + (bytes[at + 2]! << 16) + (bytes[at + 3]! << 24)
            : (bytes[at]! << 24) + (bytes[at + 1]! << 16) + (bytes[at + 2]! << 8) + bytes[at + 3]!;
        if (tiff + 8 <= bytes.length) {
          const ifd0 = tiff + read32(tiff + 4);
          if (ifd0 + 2 <= bytes.length) {
            const count = read16(ifd0);
            for (let index = 0; index < count; index += 1) {
              const entry = ifd0 + 2 + index * 12;
              if (entry + 12 > bytes.length) break;
              if (read16(entry) === 0x0112 && read16(entry + 2) === 3) {
                const value = read16(entry + 8);
                if (value >= 1 && value <= 8) return value;
              }
            }
          }
        }
      }
    }
    if (marker === 0xda) break;
    offset += 2 + length;
  }
  return 1;
}

function applyOrientation(raster: RasterImage, orientation: number): RasterImage {
  if (orientation === 1) return raster;
  const { width, height, data, alpha } = raster;
  const swap = orientation >= 5;
  const nextWidth = swap ? height : width;
  const nextHeight = swap ? width : height;
  const next = new Uint8Array(nextWidth * nextHeight * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let dx = x;
      let dy = y;
      switch (orientation) {
        case 2:
          dx = width - 1 - x;
          dy = y;
          break;
        case 3:
          dx = width - 1 - x;
          dy = height - 1 - y;
          break;
        case 4:
          dx = x;
          dy = height - 1 - y;
          break;
        case 5:
          dx = y;
          dy = x;
          break;
        case 6:
          dx = height - 1 - y;
          dy = x;
          break;
        case 7:
          dx = height - 1 - y;
          dy = width - 1 - x;
          break;
        case 8:
          dx = y;
          dy = width - 1 - x;
          break;
        default:
          dx = x;
          dy = y;
      }
      const source = (y * width + x) * 4;
      const dest = (dy * nextWidth + dx) * 4;
      next[dest] = data[source] ?? 0;
      next[dest + 1] = data[source + 1] ?? 0;
      next[dest + 2] = data[source + 2] ?? 0;
      next[dest + 3] = data[source + 3] ?? 255;
    }
  }
  return { width: nextWidth, height: nextHeight, data: next, alpha };
}

function decodeRaster(bytes: Uint8Array, mimeType: string): RasterImage {
  if (mimeType === "image/png") {
    const png = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const data = png.data;
    let alpha = Boolean(png.alpha);
    if (alpha) {
      alpha = false;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] !== 255) {
          alpha = true;
          break;
        }
      }
    }
    return { width: png.width, height: png.height, data, alpha };
  }
  if (mimeType === "image/jpeg") {
    const decoded = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: MAX_DECODE_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 256,
    });
    return applyOrientation(
      {
        width: decoded.width,
        height: decoded.height,
        data: decoded.data instanceof Uint8Array ? decoded.data : Uint8Array.from(decoded.data),
        alpha: false,
      },
      jpegExifOrientation(bytes),
    );
  }
  throw new Error("unsupported decode");
}

function encodePng(raster: RasterImage) {
  const png = new PNG();
  png.width = raster.width;
  png.height = raster.height;
  png.data = Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.byteLength);
  return PNG.sync.write(png, { colorType: raster.alpha ? 6 : 2, deflateLevel: 3 });
}

function encodeJpegRaster(raster: RasterImage, quality: number) {
  const encoded = encodeJpeg(
    { data: raster.data, width: raster.width, height: raster.height },
    quality,
  );
  return encoded.data instanceof Uint8Array ? encoded.data : Uint8Array.from(encoded.data);
}

/** Only a local card is allowed to lose transparency, and only after PNG fails its budget. */
function overWhite(raster: RasterImage): RasterImage {
  const data = Uint8Array.from(raster.data);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]! / 255;
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c]! * alpha + 255 * (1 - alpha));
    data[i + 3] = 255;
  }
  return { ...raster, data, alpha: false };
}

/** Synchronous and deterministic; invoked only inside a worker. Its caller enforces the deadline. */
export function encodeJob(job: CodecJob): CodecResult {
  const header = inspectImageHeader(job.sourceBytes);
  if (!header) return { ok: false, reason: "unreadable", attemptCount: 0 };
  if (!header.pixelsSafe || header.width * header.height > MAX_DECODE_PIXELS) {
    return { ok: false, reason: "unsafe_pixels", attemptCount: 0 };
  }
  if (header.mimeType !== "image/png" && header.mimeType !== "image/jpeg") {
    return { ok: false, reason: "unsupported", attemptCount: 0 };
  }
  let raster: RasterImage;
  try { raster = decodeRaster(job.sourceBytes, header.mimeType); }
  catch { return { ok: false, reason: "unreadable", attemptCount: 0 }; }

  const lengths = job.thumbnail ? THUMBNAIL_WIDTH_RUNGS :
    job.purpose === "SearchCard" ? SEARCH_LONG_EDGE_RUNGS : PREVIEW_LONG_EDGE_RUNGS;
  const sizeFor = job.thumbnail ? thumbnailSize : targetSize;
  let previousWidth = 0, previousHeight = 0, attemptCount = 0;
  for (const length of lengths) {
    const { width, height } = sizeFor(raster.width, raster.height, length);
    if (width === previousWidth && height === previousHeight) continue;
    previousWidth = width;
    previousHeight = height;
    const resized = resizeRaster(raster, width, height);
    const accepts = (bytes: Uint8Array, mime: string) =>
      (job.thumbnail ? bytes.byteLength : estimateDataUrlLength(bytes.byteLength, mime)) <= job.budgetBytes;
    try {
      attemptCount++;
      const png = encodePng(resized);
      if (accepts(png, "image/png")) return { ok: true, bytes: png, mime: "image/png", width, height, attemptCount };
      // Even if a thin transparent feature disappeared during scaling, preserve the source's PNG semantics.
      if (raster.alpha && !job.thumbnail) continue;
      const opaque = resized.alpha ? overWhite(resized) : resized;
      for (const quality of JPEG_QUALITIES) {
        if (attemptCount >= MAX_ENCODE_ATTEMPTS) break;
        attemptCount++;
        const jpeg = encodeJpegRaster(opaque, quality);
        if (accepts(jpeg, "image/jpeg")) return { ok: true, bytes: jpeg, mime: "image/jpeg", width, height, attemptCount };
      }
    } catch { return { ok: false, reason: "encode_failed", attemptCount }; }
    if (attemptCount >= MAX_ENCODE_ATTEMPTS) break;
  }
  return { ok: false, reason: "too_large", attemptCount };
}
