import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { setTimeout as turn } from "node:timers/promises";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { runInContext } from "node:vm";
import { fetchExactImage } from "../app/local/api.ts";

const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJZ8AAAAASUVORK5CYII=", "base64");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const metadata = { previewUrl: `/api/thumb/${sha256}`, transportSha256: sha256, transportMime: "image/png", previewChallenge: "one-use" };
const tool = (structuredContent: unknown) => ({ structuredContent, content: [] });
const json = (value: unknown) => Response.json(value);
const candidate = (id: string) => ({ candidateId: id, templateId: id, providerId: "fixture", title: id, sourceLabel: "Fixture", exactSelector: { schema: "figure-library.provider-selector.v1", providerId: "fixture", kind: "fixture", identity: { templateId: id } }, previewAvailable: true, searchPreviewAvailable: true, previewUrl: `/api/thumb-lazy/${"a".repeat(64)}`, materializable: true, reasons: [], warnings: [], description: "Figure", application: "Data", inputFiles: [], packages: [], codeStatus: "none", assetKind: "plot_template", language: "R", management: { templateId: id } });
const result = (id: string) => tool({ resultSetId: id, query: id, pagination: { total: 1, pageIndex: 1, pageSize: 12 }, candidates: [candidate(id)] });
const bootstrap = { version: "1.0", canShutdown: false, status: tool({}), sources: tool({ sources: [] }), customTags: { entries: [], tags: [], libraryContext: "test" }, favorites: { items: [] } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const bundle = build({ entryPoints: ["app/local/main.ts"], format: "iife", bundle: true, write: false, loader: { ".svg": "text", ".css": "empty" } }).then(r => r.outputFiles![0]!.text);
async function app(t: TestContext, respond: (url: string, body: Record<string, unknown>) => Response | Promise<Response> | undefined) {
  const dom = new JSDOM(await readFile("app/local-app.html", "utf8"), { url: "http://localhost/#connect=test", runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document;
  const requests: string[] = [], revoked: string[] = [];
  Object.assign(w, { TextEncoder, TextDecoder, scrollTo: () => {}, requestIdleCallback: () => 1 });
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.URL.createObjectURL = () => "blob:exact";
  w.URL.revokeObjectURL = value => { revoked.push(value); };
  w.fetch = async (input, init) => {
    const path = String(input).replace(/^\/api\//u, "");
    requests.push(path);
    const response = await (respond(path, JSON.parse(String(init?.body ?? "{}"))) ?? (
      path === "connect" ? json({}) : path === "gallery" ? json(result("initial")) : path === "bootstrap" ? json(bootstrap) :
      path === "reference-cache/status" ? json({ items: [] }) : path === "reference-colors" ? json({ source: "unavailable", hex: [], named: [] }) : undefined));
    if (!response) throw new Error(`Unexpected: ${path}`);
    // Real Fetch parses JSON in the page's realm; jsdom shares Node's Response implementation.
    response.json = async () => w.JSON.parse(await response.text());
    return response;
  };
  runInContext(await bundle, dom.getInternalVMContext());
  await turn(0);
  return { w, d, requests, revoked };
}

test("discover paints before bootstrap finishes, requests badge summaries only, and ignores stale searches", async t => {
  const boot = deferred<Response>(), old = deferred<Response>();
  const { w, d, requests } = await app(t, (url, body) => {
    if (url === "bootstrap") return boot.promise;
    if (url === "reference-cache/status") { assert.equal(body.summary, true); return json({ items: [] }); }
    if (url === "gallery") { assert.equal(body.thumbnailDelivery, "lazy"); return body.query === "old" ? old.promise : json(result(String(body.query || "initial"))); }
  });
  assert.deepEqual(requests, ["connect", "bootstrap", "gallery", "reference-cache/status"]);
  assert.ok(d.querySelector('[data-candidate-id="initial"]'));
  boot.resolve(json(bootstrap)); await turn(0);
  function search(query: string) {
    (d.querySelector("#search-query") as HTMLInputElement).value = query;
    d.querySelector("#search-form")!.dispatchEvent(new w.Event("submit", { cancelable: true }));
  }
  search("old"); search("new"); await turn(0);
  old.resolve(json(result("old"))); await turn(0);
  assert.equal(d.querySelector(".card")?.getAttribute("data-candidate-id"), "new");
  const image = d.querySelector(".card img")!;
  assert.match(image.getAttribute("src")!, /^\/api\/thumb-lazy\/[a-f0-9]{64}$/u);
  image.dispatchEvent(new w.Event("error")); assert.match(d.querySelector(".card")!.textContent!, /缩略图暂不可用/u);
  assert.ok(!requests.some(route => ["state", "preview-cache", "network-access", "gallery-cache/status", "custom-tags", "favorites"].includes(route)));
});

test("partial bootstrap fetches only missing sections, and authorization errors never fall back", async t => {
  const partial = await app(t, route => {
    if (route === "bootstrap") { const { favorites: _missing, ...rest } = bootstrap; return json(rest); }
    if (route === "favorites") return json({ items: [] });
  });
  assert.equal(partial.requests.filter(route => route === "favorites").length, 1);
  assert.ok(!partial.requests.some(route => ["custom-tags", "state", "call"].includes(route)));
  const denied = await app(t, route => route === "bootstrap" ? Response.json({ error: "session expired" }, { status: 401 }) : undefined);
  assert.ok(!denied.requests.some(route => ["custom-tags", "favorites", "state", "call"].includes(route)));
  assert.match(denied.d.getElementById("notice-message")!.textContent!, /session expired/u);
});

test("exact actions ignore placeholder load, verify transport, await decoded pixels, and revoke the URL on close", async t => {
  const binary = deferred<Response>();
  let confirmation: unknown;
  const { d, w, revoked } = await app(t, (url, body) => {
    if (url === "preview") { assert.equal(body.delivery, "url"); return json(tool(metadata)); }
    if (url === `thumb/${sha256}`) return binary.promise;
    if (url === "confirm") { confirmation = body; return json(tool({ previewReceipt: "receipt" })); }
  });
  d.querySelector<HTMLButtonElement>(".card .preview")!.click(); await turn(0);
  const detail = d.querySelector<HTMLDialogElement>(".candidate-dialog")!;
  const confirm = detail.querySelector<HTMLButtonElement>(".confirm-action")!;
  const copy = detail.querySelector<HTMLButtonElement>('[aria-label="复制图片"]')!;
  detail.querySelector("[data-preview-placeholder]")!.dispatchEvent(new w.Event("load"));
  confirm.click(); assert.ok(confirm.disabled && copy.disabled); assert.equal(confirmation, undefined);
  binary.resolve(new Response(bytes, { headers: { "Content-Type": "image/png" } }));
  await t.waitFor(() => assert.ok(detail.querySelector("img[data-exact-preview]")));
  const exact = detail.querySelector<HTMLImageElement>("img[data-exact-preview]")!;
  exact.dispatchEvent(new w.Event("load")); assert.ok(confirm.disabled && copy.disabled);
  Object.defineProperties(exact, { complete: { value: true }, naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
  exact.dispatchEvent(new w.Event("load")); assert.ok(!confirm.disabled && !copy.disabled);
  confirm.click(); await turn(0);
  assert.deepEqual(confirmation, { previewChallenge: "one-use", displayedImageSha256: sha256, imageLoaded: true, confirmedBy: "user" });
  assert.deepEqual(revoked, ["blob:exact"]);
});

test("exact bytes reject alternate origins, lazy URLs, digest mismatch and wrong MIME", async t => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("wrong", { headers: { "content-type": "image/png" } }));
  for (const previewUrl of [`https://other.invalid${metadata.previewUrl}`, `/api/thumb-lazy/${sha256}`, `${metadata.previewUrl}?x`, `/api/thumb/${"a".repeat(64)}`]) {
    await assert.rejects(fetchExactImage({ ...metadata, previewUrl }, signal), /地址/u);
  }
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(fetchExactImage(metadata, signal), /传输校验失败/u);
  fetch.mock.mockImplementation(async () => new Response(bytes, { headers: { "content-type": "text/html" } }));
  await assert.rejects(fetchExactImage(metadata, signal), /无法读取/u);
});

test("corrupt binary cannot unlock detail actions; reopening after close uses its own request", async t => {
  const late = deferred<Response>(); let request = 0;
  const { d, w, revoked, requests } = await app(t, url => {
    if (url === "preview") return ++request === 1 ? late.promise : json(tool(metadata));
    if (url === `thumb/${sha256}`) return new Response("corrupt", { headers: { "Content-Type": "image/png" } });
  });
  const opener = d.querySelector<HTMLButtonElement>(".card .preview")!;
  opener.click(); await turn(0);
  d.querySelector<HTMLDialogElement>(".candidate-dialog")!.close();
  opener.click(); await turn(0);
  const detail = d.querySelector<HTMLDialogElement>(".candidate-dialog")!;
  late.resolve(json(tool(metadata)));
  await t.waitFor(() => assert.match(detail.textContent!, /传输校验失败/u));
  detail.querySelector("[data-preview-placeholder]")!.dispatchEvent(new w.Event("load"));
  assert.equal(requests.filter(r => r === `thumb/${sha256}`).length, 1);
  assert.ok(detail.querySelector<HTMLButtonElement>(".confirm-action")!.disabled);
  assert.ok(detail.querySelector<HTMLButtonElement>('[aria-label="复制图片"]')!.disabled);
  assert.deepEqual(revoked, []);
});
