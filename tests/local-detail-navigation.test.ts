import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// Exercise the bundled local entrypoint and its real UI handlers, but never open
// a real library or run downloaded code. Same-title rows have different exact identities.
const html = await fs.readFile(new URL("../app/local-app.html", import.meta.url), "utf8");
const bundle = await build({ entryPoints: [fileURLToPath(new URL("../app/local/main.ts", import.meta.url))],
  bundle: true, write: false, platform: "browser", format: "iife", loader: { ".css": "empty", ".svg": "text" } });
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() {
  let resolve!: () => void;
  return { wait: new Promise<void>(done => { resolve = done; }), release: () => resolve() };
}
function row(id: string, provider = "org.scientificfigurelibrary.local") {
  return { providerId: provider, candidateId: "c-" + id, templateId: id === "b" || id === "c" ? "shared-id" : "t-" + id, title: "同名参考",
    exactSelector: { schema: "figure-library.provider-selector.v1", providerId: provider,
      kind: provider === "org.scientificfigurelibrary.local" ? "local-published.v1" : "module-archive.v1", identity: { version: id } },
    sourceLabel: provider, warnings: [], reasons: [], description: id, inputFiles: [], packages: [],
    codeStatus: "reviewed", previewAvailable: true, previewStatus: "ready", materializable: true };
}
const rows = [row("a"), row("b"), row("c", "example.other-provider")];
const envelope = (structuredContent: object) => ({ content: [], structuredContent });
function page(n: number, candidates = n === 1 ? rows.slice(0, 1) : rows.slice(1), set = "gallery", query = "scatter") {
  return envelope({ resultSetId: set, query, candidates, pagination: { pageIndex: n, pageSize: 2,
    total: set === "gallery" ? 3 : 1, hasMore: set === "gallery" && n === 1, nextCursor: set === "gallery" && n === 1 ? "more" : null } });
}
async function fixture() {
  const dom = new JSDOM(html, { url: "https://sfl-fixture.invalid/", runScripts: "outside-only" });
  const { window } = dom, document = window.document;
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new window.Event("close")); },
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.assign(window, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  // jsdom does not decode images; simulate the dimensions present after a real image load.
  Object.defineProperties(window.HTMLImageElement.prototype, { complete: { get: () => true }, naturalWidth: { get: () => 1 }, naturalHeight: { get: () => 1 } });
  const digest = createHash("sha256").update("x").digest();
  Object.defineProperty(window.crypto, "subtle", { value: { digest: async () => Uint8Array.from(digest).buffer } });
  const favorites = [row("saved"), row("later")].map(c => ({ id: c.templateId, ...c }));
  const calls: Array<{ route: string; body: Record<string, any> }> = [];
  const delays = new Map<string, Promise<void>>();
  let geometry = 0;
  Object.defineProperty(window, "scrollY", { get: () => geometry });
  Object.assign(window, { TextEncoder, TextDecoder, scrollTo: (_x: number, y: number) => { geometry = y; },
    fetch: async (url: string, init: { body?: string }) => {
      const route = url.slice(5), body = init.body ? JSON.parse(init.body) : {};
      calls.push({ route, body });
      let value: unknown = envelope({});
      if (route === "gallery") value = page(1, undefined, "gallery", body.query || "");
      if (route === "gallery-page") value = page(2);
      if (route === "favorites") {
        if (body.action !== "open") value = { items: favorites };
        else {
          await delays.get(body.id);
          const item = favorites.find(x => x.id === body.id)!;
          value = page(1, [item], "favorite-" + item.id, "");
        }
      }
      if (route === "preview") {
        const id = body.exactSelector.identity.version;
        await delays.get("preview-" + id);
        value = { content: [{ type: "image", mimeType: "image/png", data: "eA==" }],
          structuredContent: { previewChallenge: "challenge-" + id, transportSha256: digest.toString("hex") } };
      }
      if (route === "confirm") {
        await delays.get(body.previewChallenge);
        value = envelope({ previewReceipt: "receipt-" + body.previewChallenge });
      }
      if (route === "reference-cache/status") value = { items: [] };
      if (route === "custom-tags") value = { tags: ["keep"], entries: [] };
      if (route === "gallery-cache/status") value = { providers: {}, tasks: [] };
      if (route === "gallery-cache/tasks") value = { tasks: [] };
      if (route === "network-access") value = { revision: "v", useSystemProxy: false, httpsProxy: "" };
      if (route === "call" && body.name === "figure_library_plan_materialize") value = envelope({ plan: { target: "/fixture", planDigest: "fixture-plan" } });
      return { ok: true, json: async () => window.JSON.parse(JSON.stringify(value)) };
    },
  });
  window.eval(bundle.outputFiles[0]!.text); await tick();
  const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
  const query = document.getElementById("search-query") as HTMLInputElement;
  const tag = document.getElementById("search-custom-tag") as HTMLSelectElement;
  query.value = "scatter"; tag.value = "keep"; tag.dispatchEvent(new window.Event("change")); await tick();
  click("#cards .candidate-title"); click("#local-pagination-top .page-next"); await tick();
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("#cards .preview-button")];
  return { window, document, calls, delays, query, tag, click, buttons,
    dialog: () => document.querySelector<HTMLDialogElement>(".candidate-dialog[open]")! };
}

test("favorites open in place without replacing gallery page, filters, checked items, scroll or focus", async () => {
  const { window, document, calls, delays, query, tag, click, buttons, dialog } = await fixture();
  try {
    click("#cards .candidate-title");
    const origin = buttons()[1]!;
    origin.focus(); window.scrollTo(0, 260);
    click('.local-sidebar [data-page="favorites"]'); await tick();
    window.scrollTo(0, 10);
    const pending = deferred(); delays.set("t-later", pending.wait);
    click('[data-open-favorite="t-later"]');
    click('[data-open-favorite="t-saved"]'); await tick();
    assert.equal(document.getElementById("favorites-page")?.hidden, false);
    assert.equal(dialog().querySelector(".detail-navigation"), null);
    const last = calls.filter(c => c.route === "preview").at(-1)!.body;
    assert.equal(last.resultSetId, "favorite-t-saved");
    assert.equal(last.exactSelector.identity.version, "saved");
    pending.release(); await tick();
    assert.equal(document.querySelectorAll(".candidate-dialog[open]").length, 1);
    assert.equal(calls.filter(c => c.route === "preview").length, 1, "late favorite open did not replace the chosen item");
    click(".candidate-dialog .dialog-close"); await tick();
    assert.equal(document.activeElement, document.querySelector('[data-open-favorite="t-saved"]'));
    click('.local-sidebar [data-page="discover"]'); await tick();
    assert.equal(query.value, "scatter"); assert.equal(tag.value, "keep");
    assert.match(document.querySelector("#local-pagination-top .page-label")!.textContent!, /第 2/);
    assert.match(document.getElementById("selection-count")!.textContent!, /2/);
    assert.equal(document.activeElement, origin);
    assert.equal(window.scrollY, 260);
  } finally { window.close(); }
});

test("detail paging never carries confirmation across same-title figures or fetches another page", async () => {
  const { window, document, calls, delays, buttons, dialog, click } = await fixture();
  try {
    const [b, c] = buttons();
    b!.click(); await tick();
    const original = dialog();
    assert.equal(original.querySelector<HTMLButtonElement>(".detail-navigation button")!.disabled, true);
    const editing = document.createElement("input"); original.append(editing);
    const arrow = (target: Element, key: string) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    assert.equal(arrow(editing, "ArrowRight"), true); assert.equal(dialog(), original);
    const pending = deferred(); delays.set("challenge-b", pending.wait);
    original.querySelector(".detail-preview img")!.dispatchEvent(new window.Event("load"));
    original.querySelector<HTMLButtonElement>(".confirm-action")!.click();
    const nextPreview = deferred(); delays.set("preview-c", nextPreview.wait);
    arrow(original, "ArrowRight"); await tick();
    const next = dialog();
    assert.notEqual(next, original);
    assert.match(next.querySelector(".detail-navigation")!.textContent!, /2 \/ 2/);
    assert.equal(next.querySelector<HTMLButtonElement>(".detail-navigation button:last-child")!.disabled, true);
    assert.equal(next.querySelector<HTMLButtonElement>(".confirm-action")!.disabled, true);
    pending.release(); await tick();
    assert.equal((document.getElementById("materialize-dialog") as HTMLDialogElement).open, false);
    assert.equal(calls.filter(c => c.route === "confirm").length, 1);
    click(".candidate-dialog .dialog-close"); await tick();
    assert.equal(document.activeElement, c);
    b!.click(); await tick();
    nextPreview.release(); await tick();
    assert.equal(calls.filter(call => call.route === "gallery-page").length, 1);
    assert.equal(dialog().querySelector<HTMLButtonElement>(".confirm-action")!.disabled, true);
    assert.equal(document.querySelectorAll(".candidate-dialog[open]").length, 1);
    click(".detail-navigation button:last-child"); await tick();
    dialog().querySelector(".detail-preview img")!.dispatchEvent(new window.Event("load"));
    click(".candidate-dialog .confirm-action"); await tick();
    assert.equal(calls.filter(call => call.route === "confirm").at(-1)!.body.previewChallenge, "challenge-c");
    const destination = document.getElementById("materialize-directory") as HTMLInputElement;
    destination.value = "/fixture";
    document.getElementById("materialize-form")!.dispatchEvent(new window.Event("submit", { cancelable: true })); await tick();
    const plan = calls.find(call => call.body.name === "figure_library_plan_materialize")!.body.arguments;
    assert.equal(plan.previewReceipt, "receipt-challenge-c");
    assert.equal(plan.exactSelector.identity.version, "c"); assert.equal(plan.providerId, rows[2]!.providerId);
    assert.equal(calls.some(call => call.body.name === "figure_library_apply_materialize"), false);
  } finally { window.close(); }
});
