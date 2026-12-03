import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountColorPanel } from "../app/local/colors.ts";
import type { ReferenceCodeColors } from "../src/local/reference-cache.ts";

// No native canvas dependency: exercise the UI's scheduling and actual canvas
// calls, including the source crop and target/readback dimensions.
function harness() {
  const dom = new JSDOM('<div id="preview"></div>');
  const win = dom.window;
  const document = win.document;
  const preview = document.getElementById("preview")!;
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  win.requestAnimationFrame = (callback) => { frames.set(++frameId, callback); return frameId; };
  win.cancelAnimationFrame = (id) => { frames.delete(id); };
  const frame = () => { const work = [...frames.values()]; frames.clear(); for (const callback of work) callback(0); };
  const reads: number[][] = [], draws: number[][] = [];
  Object.defineProperty(win.HTMLCanvasElement.prototype, "getContext", { value() { return {
    clearRect() {}, fillRect() {}, strokeRect() {},
    drawImage(source: CanvasImageSource, ...args: number[]) { if (source instanceof win.HTMLImageElement) draws.push(args); },
    getImageData(_x: number, _y: number, width: number, height: number) {
      reads.push([width, height]);
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < data.length; i += 4) data.set(width > 11 ? [255, 255, 255, 255] : [17, 34, 51, 255], i);
      return { width, height, data };
    },
  }; } });
  let visible: (() => void) | undefined;
  Object.defineProperty(win, "IntersectionObserver", { value: class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { visible = () => callback([{ isIntersecting: true }]); }
    observe() {} disconnect() { visible = undefined; }
  } });
  const image = (complete = true) => {
    const img = document.createElement("img");
    Object.defineProperties(img, { complete: { value: complete }, naturalWidth: { value: 8000 }, naturalHeight: { value: 4000 },
      getBoundingClientRect: { value: () => ({ left: 0, top: 0, width: 200, height: 100 }) } });
    return img;
  };
  let fetches = 0;
  let resolve!: (report: ReferenceCodeColors) => void;
  const mount = () => mountColorPanel({ document, preview, hasCode: true, loadCodeColors: () => {
    fetches++; return new Promise<ReferenceCodeColors>((done) => { resolve = done; });
  } });
  return { dom, win, preview, frame, frames, reads, draws, image, mount, show: () => visible?.(), fetches: () => fetches,
    finish: () => resolve({ source: "unavailable", canCache: false, files: [], hex: [], named: [], palettes: [] }) };
}

test("skips temporary thumbnails, paints before bounded palette sampling and picks from native coordinates", async () => {
  const h = harness();
  try {
    const placeholder = h.image(); placeholder.className = "detail-preview-placeholder";
    h.preview.append(placeholder);
    const colors = h.mount();
    assert.equal(h.frames.size, 0);
    assert.equal(h.fetches(), 0);
    h.preview.replaceChildren(h.image());
    await Promise.resolve();
    h.frame();
    assert.deepEqual(h.reads, []);
    h.frame();
    assert.deepEqual(h.reads, [[256, 128]]);
    const move = (x: number, y: number) => h.preview.dispatchEvent(new h.win.MouseEvent("mousemove", { clientX: x, clientY: y }));
    move(100, 50);
    assert.equal(h.reads.length, 1);
    colors.panel.querySelector<HTMLButtonElement>(".color-pick-toggle")!.click();
    move(100, 50);
    assert.deepEqual(h.draws.at(-1), [3995, 1995, 11, 11, 0, 0, 11, 11]);
    assert.equal(h.preview.querySelector(".color-loupe-label")!.textContent, "#112233");
    move(0, 0);
    assert.deepEqual(h.draws.at(-1), [0, 0, 6, 6, 0, 0, 6, 6]);
    assert.deepEqual(h.reads, [[256, 128], [11, 11], [6, 6]]);
    h.show(); h.show();
    assert.equal(h.fetches(), 1);
    h.finish(); await Promise.resolve();
    assert.match(colors.panel.textContent!, /代码还没有下载/u);
    colors.dispose(); move(100, 50);
    assert.equal(h.reads.length, 3);
    assert.equal(h.preview.querySelector(".color-loupe"), null);
  } finally { h.dom.window.close(); }
});

test("replacing or closing the preview cancels stale reads and late code-color results", async () => {
  const h = harness();
  try {
    const old = h.image(false);
    h.preview.append(old);
    const colors = h.mount();
    h.preview.replaceChildren(h.image()); await Promise.resolve();
    old.dispatchEvent(new h.win.Event("load"));
    assert.equal(h.frames.size, 1);
    h.frame(); h.show();
    const note = colors.panel.querySelector(".color-note")!;
    const pending = note.textContent;
    colors.dispose(); h.frame(); h.finish(); await Promise.resolve();
    assert.deepEqual(h.reads, []);
    assert.equal(note.textContent, pending);
    h.preview.replaceChildren(h.image()); await Promise.resolve();
    assert.equal(h.frames.size, 0);
  } finally { h.dom.window.close(); }
});
