import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { mountProxySettings } from "../app/local/proxy-settings.ts";
import type { NetworkAccessStatus } from "../src/network-access.ts";

const html = await fs.readFile(new URL("../app/local-app.html", import.meta.url), "utf8");
const initialNetwork: NetworkAccessStatus = {
  schema: "figure-library.network-access.v1", useSystemProxy: false, httpsProxy: "", revision: "v1",
  detectedProxy: "http://127.0.0.1:8000", activeProxy: null, source: "off", configured: false,
  reachable: null, forwardingTested: null, scope: "same-user-and-machine",
};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("a confirmation from a closed detail cannot open the destination over a reopened copy of the same figure", async () => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL("../app/local/main.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", loader: { ".css": "empty", ".svg": "text" } });
  const dom = new JSDOM(html, { url: "https://sfl-fixture.invalid/", runScripts: "outside-only" });
  const { window } = dom, document = window.document;
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new window.Event("close")); },
  });
  Object.assign(window, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  // jsdom does not decode images; simulate the dimensions present after a real image load.
  Object.defineProperties(window.HTMLImageElement.prototype, { complete: { get: () => true }, naturalWidth: { get: () => 1 }, naturalHeight: { get: () => 1 } });
  const digest = createHash("sha256").update("x").digest();
  Object.defineProperty(window.crypto, "subtle", { value: { digest: async () => Uint8Array.from(digest).buffer } });
  const candidate = { providerId: "org.scientificfigurelibrary.local", candidateId: "c", templateId: "t", title: "Figure",
    exactSelector: { providerId: "org.scientificfigurelibrary.local", kind: "local-published.v1", identity: {} },
    sourceLabel: "Local", warnings: [], reasons: [], description: "fixture", application: "", inputFiles: [], packages: [],
    codeStatus: "reviewed", previewAvailable: true, previewStatus: "ready", materializable: true };
  let complete: (() => void) | undefined;
  Object.assign(window, { TextEncoder, TextDecoder, scrollTo() {}, fetch: async (url: string) => {
    let value: unknown = { content: [], structuredContent: {} };
    if (url === "/api/gallery") value = { content: [], structuredContent: { query: "", resultSetId: "set",
      pagination: { pageIndex: 1, total: 1, pageSize: 12 }, candidates: [candidate] } };
    if (url === "/api/preview") value = { content: [{ type: "image", mimeType: "image/png", data: "eA==" }],
      structuredContent: { previewChallenge: "fixture", transportSha256: digest.toString("hex") } };
    if (url === "/api/confirm") {
      await new Promise<void>(resolve => { complete = resolve; });
      value = { content: [], structuredContent: { previewReceipt: "old-receipt" } };
    }
    if (url === "/api/custom-tags") value = { tags: [], entries: [] };
    if (url === "/api/favorites") value = { items: [] };
    if (url === "/api/gallery-cache/status") value = { providers: {}, tasks: [] };
    if (url === "/api/network-access") value = initialNetwork;
    return { ok: true, json: async () => window.JSON.parse(JSON.stringify(value)) };
  } });
  try {
    window.eval(bundle.outputFiles[0]!.text); await tick();
    const card = document.querySelector<HTMLButtonElement>("#cards .preview-button")!;
    card.click(); await tick();
    const original = document.querySelector<HTMLDialogElement>(".candidate-dialog")!;
    original.querySelector(".detail-preview img")!.dispatchEvent(new window.Event("load"));
    original.querySelector<HTMLButtonElement>(".confirm-action")!.click();
    assert.ok(complete, "confirmation request is pending");
    original.querySelector<HTMLButtonElement>(".dialog-close")!.click();
    card.click(); await tick();
    const reopened = document.querySelector<HTMLDialogElement>(".candidate-dialog")!;
    assert.notEqual(reopened, original);
    complete(); await tick();
    assert.equal(reopened.open, true);
    assert.equal(document.querySelector<HTMLDialogElement>("#materialize-dialog")!.open, false);
    reopened.querySelector(".detail-preview img")!.dispatchEvent(new window.Event("load"));
    reopened.querySelector<HTMLButtonElement>(".confirm-action")!.click();
    complete(); await tick();
    assert.equal(document.querySelector<HTMLDialogElement>("#materialize-dialog")!.open, true,
      "a fresh confirmation on the current dialog still advances");
  } finally { window.close(); }
});

test("proxy drafts survive background refresh and cannot overwrite a newer saved revision", async () => {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  let network = initialNetwork;
  const refresh = mountProxySettings(document, async <T>() => network as T);
  try {
    await refresh();
    assert.equal(field("proxy-address").hidden, true);
    field("use-system-proxy").click();
    assert.equal(field("proxy-address").hidden, false);
    assert.equal(field("https-proxy").value, "", "auto detected proxy must not become a pinned address");
    field("https-proxy").value = "http://localhost:4321"; field("https-proxy").dispatchEvent(new dom.window.Event("input"));
    network = { ...network, revision: "v2", httpsProxy: "http://localhost:5678" };
    await refresh();
    assert.equal(field("https-proxy").value, "http://localhost:4321");
    assert.equal(field("save-proxy").disabled, true);
    assert.equal(field("test-proxy").disabled, true);
    field("discard-proxy").click();
    assert.equal(field("https-proxy").value, network.httpsProxy);
    assert.equal(field("proxy-address").hidden, true);
    assert.equal(field("save-proxy").hidden, true);
    field("use-system-proxy").click();
    network = { ...network, revision: "v3", httpsProxy: "http://localhost:6789" };
    await refresh();
    field("use-system-proxy").click();
    assert.equal(field("https-proxy").value, network.httpsProxy, "undoing the toggle adopts the newest state");
  } finally { dom.window.close(); }
});

test("actual local entrypoint keeps the latest search, distinguishes an empty result from failure and recovers", async () => {
  const output = await build({ entryPoints: [fileURLToPath(new URL("../app/local/main.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", loader: { ".css": "empty", ".svg": "text" } });
  const dom = new JSDOM(html, { url: "https://sfl-fixture.invalid/", runScripts: "outside-only" });
  const { window } = dom;
  const document = window.document;
  const byId = (id: string) => document.getElementById(id)!;
  const query = byId("search-query") as HTMLInputElement;
  const calls: Array<{ query?: string }> = [];
  let late!: () => void;
  let fail = false;
  const result = (q: string) => ({ structuredContent: { query: q, resultSetId: q || "all", candidates: [],
    pagination: { pageIndex: 1, total: 0, hasMore: false, nextCursor: null, pageSize: 12 } }, content: [] });
  Object.assign(window, { TextEncoder, TextDecoder, fetch: async (url: string, options: { body?: string }) => {
    const route = url.slice("/api/".length);
    const body = options.body ? JSON.parse(options.body) : {};
    let value: unknown = {};
    if (route === "gallery") {
      calls.push(body);
      if (body.query === "slow") await new Promise<void>(resolve => { late = resolve; });
      if (fail) throw new Error("offline fixture");
      value = result(body.query || "");
    } else if (route === "call") value = { structuredContent: {}, content: [] };
    else if (route === "state") value = { version: "0.0.0" };
    else if (route === "custom-tags") value = { tags: [], entries: [] };
    else if (route === "network-access") value = initialNetwork;
    else if (route === "gallery-cache/status") value = { providers: {}, tasks: [] };
    else if (route === "favorites") value = { items: [] };
    return { ok: true, json: async () => value };
  } });
  const submit = (text: string) => { query.value = text; query.dispatchEvent(new window.Event("input")); byId("search-form").dispatchEvent(new window.Event("submit", { cancelable: true })); };
  try {
    window.eval(output.outputFiles[0]!.text); await tick();
    assert.equal(byId("empty-import").hidden, false);
    assert.equal(byId("data-filter").hidden, true);
    assert.equal(byId("custom-tag-filter").hidden, true);
    submit("slow"); submit("latest"); await tick(); late(); await tick();
    assert.match(byId("results-title").textContent!, /latest/u);
    assert.equal(byId("reset-gallery").hidden, false);
    assert.equal(byId("local-pagination").hidden, true);
    fail = true; submit("retry this"); await tick();
    assert.equal(byId("gallery-error").hidden, false);
    assert.equal(byId("empty").hidden, true);
    fail = false; byId("retry-gallery").click(); await tick();
    assert.equal(calls.at(-1)?.query, "retry this");
    byId("reset-gallery").click(); await tick();
    assert.equal(query.value, "retry this");
    assert.equal(document.activeElement, query);
    const data = byId("search-data") as HTMLInputElement;
    data.value = "group"; submit("retry this"); await tick();
    assert.equal(byId("reset-gallery").textContent, "清除筛选，保留关键词");
    byId("reset-gallery").click(); await tick();
    assert.equal(query.value, "retry this");
    assert.equal(data.value, "");
    assert.equal(calls.at(-1)?.query, "retry this");
    byId("browse-all").click(); await tick();
    assert.equal(query.value, "");
    assert.equal(byId("empty-import").hidden, false);
    assert.equal(byId("gallery-error").hidden, true);
  } finally { window.close(); }
});
