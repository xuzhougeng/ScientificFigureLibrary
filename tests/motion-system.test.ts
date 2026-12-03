import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { actionFeedback, cardImage, clearFeedback, pageChanged } from "../app/motion.ts";
import { mountExactPreviewImage } from "../app/view.ts";

// Deterministic state checks; no real timers, image downloads, native canvas or system Library.
test("only page identity changes move the list; hydration, selection redraw and reduced motion do not", t => {
  const { window: w } = new JSDOM("<section></section>"); t.after(() => w.close());
  const region = w.document.querySelector("section")!;
  let reduced = false; const played: Keyframe[][] = [];
  Object.assign(w, { matchMedia: () => ({ matches: reduced }) });
  Object.assign(region, { animate: (frames: Keyframe[]) => { played.push(frames); return { cancel() {} }; } });
  pageChanged(region, "a", 1); pageChanged(region, "a", 1); assert.equal(played.length, 0);
  pageChanged(region, "a", 2); pageChanged(region, "a", 2); assert.equal(played.length, 1);
  pageChanged(region, "a", 1); assert.match(String(played[1]![0]!.transform), /-6px/u);
  reduced = true; pageChanged(region, "b", 1); assert.equal(played.length, 2);
});

test("card image state avoids a second reveal for a resolved source", t => {
  const { window: w } = new JSDOM(); t.after(() => w.close());
  const src = `/api/thumb/${"a".repeat(64)}`;
  const first = w.document.createElement("img"); cardImage(first, src, src);
  assert.equal(first.dataset.imageState, "pending");
  first.dispatchEvent(new w.Event("load")); assert.equal(first.dataset.imageState, "ready");
  const again = w.document.createElement("img"); cardImage(again, src, src);
  assert.equal(again.dataset.imageState, "cached");
  again.dispatchEvent(new w.Event("load")); assert.equal(again.dataset.imageState, "cached");
  const immediate = w.document.createElement("img");
  Object.defineProperties(immediate, { complete: { value: true }, naturalWidth: { value: 1 } });
  cardImage(immediate, "/other", "other"); assert.equal(immediate.dataset.imageState, "cached");
});

test("exact handoff keeps the placeholder through a failed or undecoded image and gates confirmation", t => {
  const { window: w } = new JSDOM('<dialog open><div class="detail-preview"><img data-preview-placeholder="true"></div></dialog>');
  t.after(() => w.close()); const d = w.document, dialog = d.querySelector("dialog")!;
  const button = () => d.createElement("button");
  const elements = { dialog, preview: d.querySelector<HTMLElement>(".detail-preview")!, confirmButton: button(), closeButton: button(), exactPreviewButton: button(), status: d.createElement("p") };
  const { preview, confirmButton } = elements;
  let loads = 0, errors = 0;
  const mount = () => mountExactPreviewImage({ elements, document: d, dataUrl: "blob:exact", alt: "figure", onLoaded: () => { loads++; }, onError: () => { errors++; } });
  const first = mount(); assert.equal(preview.dataset.handoff, "pending");
  first.dispatchEvent(new w.Event("load")); assert.ok(confirmButton.disabled); assert.equal(loads, 0);
  first.dispatchEvent(new w.Event("error")); assert.equal(errors, 1); assert.ok(preview.querySelector("[data-preview-placeholder]"));
  const second = mount(); first.dispatchEvent(new w.Event("load")); assert.equal(loads, 0);
  Object.defineProperties(second, { complete: { value: true }, naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
  second.dispatchEvent(new w.Event("load")); assert.equal(loads, 1); assert.equal(confirmButton.disabled, false);
  assert.equal(preview.querySelector("[data-preview-placeholder]"), null); assert.equal(second.dataset.imageState, "ready");
});

test("repeated feedback survives stale 1100 ms reset callbacks, without changing keyboard labels", t => {
  const { window: w } = new JSDOM('<button aria-label="复制">复制</button>'); t.after(() => w.close());
  const control = w.document.querySelector("button")!, callbacks: Array<() => void> = []; let restored = 0;
  Object.assign(w, { setTimeout: (fn: () => void, ms: number) => { assert.equal(ms, 1100); callbacks.push(fn); return callbacks.length; }, clearTimeout() {} });
  control.focus(); actionFeedback(control, "copied", () => restored++); actionFeedback(control, "saved", () => restored++);
  callbacks[0]!(); assert.equal(control.dataset.feedback, "saved"); assert.equal(restored, 0);
  callbacks[1]!(); assert.equal(control.dataset.feedback, undefined); assert.equal(restored, 1);
  assert.equal(w.document.activeElement, control); assert.equal(control.getAttribute("aria-label"), "复制");
  actionFeedback(control, "error", () => restored++); clearFeedback(control); callbacks[2]!(); assert.equal(restored, 1);
});

test("motion CSS uses shared tokens, delayed dim with immediate restore and a non-layout progress fill", async () => {
  const [shared, local] = await Promise.all(["app/styles.css", "app/local/styles.css"].map(path => readFile(path, "utf8")));
  for (const [name, ms] of [["press", 90], ["fast", 150], ["normal", 200], ["sheet", 240]]) assert.match(shared!, new RegExp(`--motion-${name}: ${ms}ms`));
  for (const css of [shared!, local!]) {
    assert.match(css, /prefers-reduced-motion: reduce/u); assert.match(css, /animation: none !important/u);
    assert.doesNotMatch(css, /backdrop-filter|brightness\(|transition:\s*(?:all|width|height|left|top|margin|padding)\b/u);
  }
  assert.match(shared!, /\[aria-busy="true"\]:not\(:empty\)[^}]*110ms/u);
  assert.match(shared!, /:not\(\[aria-busy="true"\]\)[^}]*transition: none/u);
  assert.match(local!, /#update-progress-fill[^}]*transform-origin: left center[^}]*transition: transform/u);
});
