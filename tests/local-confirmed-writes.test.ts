import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const bundle = await build({ entryPoints: [fileURLToPath(new URL("../app/local/main.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", platform: "browser", loader: { ".css": "empty", ".svg": "text" } });
const html = await fs.readFile(new URL("../app/local-app.html", import.meta.url), "utf8");
const tick = () => new Promise<void>(done => setImmediate(done));

test("a write is submitted once; uncertain response and refresh after acknowledged save have different recovery", async () => {
  let applyError = true, refreshError = false;
  const writes: Array<{ arguments: Record<string, string>; approval: Record<string, string> }> = [];
  const dom = new JSDOM(html, { url: "https://fixture.invalid/#page=settings", runScripts: "outside-only" });
  const { window } = dom;
  window.scrollTo = () => {};
  const id = <T extends HTMLElement>(key: string) => window.document.getElementById(key)! as T;
  const click = (key: string) => id<HTMLButtonElement>(key).click();
  const form = id<HTMLFormElement>("library-binding-form");
  const submit = () => form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new window.Event("close")); };
  const info = (content: Record<string, unknown>) => ({ content: [], structuredContent: content });
  Object.assign(window, { TextEncoder, TextDecoder, fetch: async (url: string, opts: { body?: string }) => {
    const route = url.slice(5), data = opts.body ? JSON.parse(opts.body) : {};
    let result: unknown = {};
    if (route === "call") {
      if (data.name === "figure_library_apply_bind_global") {
        writes.push(data);
        if (applyError) throw new Error("connection lost after send");
        refreshError = true;
      } else if (data.name === "figure_library_source_status" && refreshError) throw new Error("status not available");
      result = info(data.name === "figure_library_plan_bind_global" ? { plan: { planDigest: "p", libraryDirectory: "C:/fixture" } }
        : data.name === "figure_library_source_status" ? { setup: { required: true, libraryBound: true, workspaceBound: false }, workspace: { directorySource: "locator", root: "C:/missing-workspace" } } : {});
    } else if (route === "state") result = { version: "test" };
    else if (route === "network-access") result = { revision: "v", useSystemProxy: false };
    else if (route === "custom-tags") result = { tags: [], entries: [] };
    return { ok: true, json: async () => result };
  } });
  try {
    window.eval(bundle.outputFiles[0]!.text); await tick();
    assert.equal(id<HTMLInputElement>("workspace-directory").value, "C:/missing-workspace");
    assert.equal(id("workspace-binding-form").querySelector<HTMLButtonElement>('button[type="submit"]')!.hidden, false, "allow rechecking the saved but unavailable workspace");
    window.document.querySelector<HTMLButtonElement>('.local-sidebar button[data-page="import"]')!.click();
    assert.equal(id("setup-banner").hidden, true, "a missing workspace does not nag a bound library");
    window.document.querySelector<HTMLButtonElement>('.local-sidebar button[data-page="settings"]')!.click();
    await tick();
    const field = id<HTMLInputElement>("library-directory"); field.value = "C:/fixture";
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    submit(); await tick(); assert.equal(id<HTMLDialogElement>("plan-dialog").open, true);
    click("plan-apply"); click("plan-apply"); await tick(); click("plan-apply");
    assert.equal(writes.length, 1); assert.ok(writes[0]?.arguments.operationId);
    assert.equal(writes[0]?.approval.confirmedBy, "user");
    assert.equal(writes[0]?.approval.planDigest, writes[0]?.arguments.planDigest);
    assert.match(id("plan-feedback").textContent!, /核对当前状态/);
    assert.equal(id<HTMLButtonElement>("plan-apply").disabled, true);
    click("plan-cancel"); applyError = false;
    submit(); await tick(); click("plan-apply"); await tick();
    assert.equal(writes.length, 2);
    assert.notEqual(writes[0]?.arguments.operationId, writes[1]?.arguments.operationId);
    assert.equal(id<HTMLDialogElement>("plan-dialog").open, false);
    assert.match(id("notice-message").textContent!, /操作已保存.*页面未能更新/);
  } finally { window.close(); }
});

test("cancelled or abandoned uploads cannot retarget an import; draft review uses the human title", async () => {
  const dom = new JSDOM(html, { url: "https://fixture.invalid/#page=import", runScripts: "outside-only" });
  const { window } = dom;
  const doc = window.document;
  window.scrollTo = () => {};
  window.confirm = () => true;
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new window.Event("close")); };
  const templateId = "template-abcdef-12345", title = "Fixture Figure";
  let assetsRead = 0;
  let finishUpload!: () => void, planRequests = 0;
  const image = new window.File(["fixture"], "plot.png", { type: "image/png" });
  const originalGet = window.FormData.prototype.get;
  window.FormData.prototype.get = function(name) {
    return name === "image" ? image : originalGet.call(this, name);
  };
  Object.assign(window, { TextEncoder, TextDecoder, fetch: async (url: string, opts: { body?: unknown }) => {
    const route = url.slice(5); let result: unknown = {};
    if (route === "upload") {
      await new Promise<void>(done => { finishUpload = done; });
      result = { sourcePath: "C:/fixture/plot.png" };
    } else if (route === "call") {
      const { name } = JSON.parse(String(opts.body));
      if (name === "figure_library_plan_working_revision") planRequests++;
      const structuredContent = name === "figure_library_review_open"
        ? { workingContent: { title, assets: [{ role: "code", logicalPath: "code/a.R" }] } }
        : name === "figure_library_plan_discard_working_revision" ? { plan: { planDigest: "discard", templateId } }
        : name === "figure_library_plan_working_revision" ? { plan: { planDigest: "save", templateId, content: { title, language: "R", assets: [{ role: "code" }, { role: "visual" }] } } }
        : name === "figure_library_source_status" ? { setup: { libraryBound: false, workspaceBound: false, required: true } } : {};
      result = { content: [], structuredContent };
    } else if (route === "library") {
      result = { content: [], structuredContent: { items: [{ title, templateId, workingHead: true, previewAvailable: false }] } };
    } else if (route === "asset") {
      assetsRead++;
      result = { content: [], structuredContent: { data: "YQ==" } };
    } else if (route === "state") result = { version: "test" };
    else if (route === "network-access") result = { revision: "v", useSystemProxy: false };
    else if (route === "custom-tags") result = { tags: [], entries: [] };
    return { ok: true, json: async () => result };
  } });
  try {
    window.eval(bundle.outputFiles[0]!.text); await tick();
    const importPage = () => doc.querySelector<HTMLButtonElement>('.local-sidebar button[data-page="import"]')!.click();
    const libraryPage = () => doc.querySelector<HTMLButtonElement>('.local-sidebar button[data-page="library"]')!.click();
    const byText = (text: string) => Array.from(doc.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === text)!;
    const form = doc.querySelector<HTMLFormElement>("#import-form")!;
    assert.equal(doc.getElementById("setup-banner")!.hidden, false);
    (form.elements.namedItem("title") as HTMLInputElement).value = "Draft";
    doc.querySelector<HTMLButtonElement>('#setup-banner button[data-page="settings"]')!.click();
    assert.equal(doc.getElementById("setup-banner")!.hidden, true);
    importPage(); assert.equal((form.elements.namedItem("title") as HTMLInputElement).value, "Draft");
    (form.elements.namedItem("confirmed") as HTMLInputElement).checked = true;
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    assert.equal(typeof finishUpload, "function");
    doc.querySelector<HTMLButtonElement>('.local-sidebar button[data-page="library"]')!.click();
    doc.querySelector<HTMLButtonElement>('.local-sidebar button[data-page="import"]')!.click();
    finishUpload(); await tick();
    assert.equal(planRequests, 0);
    assert.equal(doc.querySelector<HTMLDialogElement>("#plan-dialog")!.open, false);
    libraryPage(); await tick();
    assert.ok(!doc.getElementById("library-items")!.textContent!.includes(templateId));
    byText("查看与管理").click(); await tick();
    byText("查看代码：code/a.R").click(); await tick();
    byText("收起代码：code/a.R").click(); byText("查看代码：code/a.R").click(); await tick();
    assert.equal(assetsRead, 1);
    byText("丢弃草稿").click(); await tick();
    assert.ok(doc.getElementById("plan-summary")!.textContent!.includes(title));
    assert.ok(doc.getElementById("plan-json")!.textContent!.includes(templateId));
    doc.querySelector<HTMLButtonElement>("#plan-cancel")!.click();
    byText("查看与管理").click(); await tick(); byText("更新图片与代码").click(); await tick();
    assert.equal(doc.querySelector<HTMLButtonElement>("#cancel-import-edit")!.hidden, false);
    (form.elements.namedItem("confirmed") as HTMLInputElement).checked = true;
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    doc.querySelector<HTMLButtonElement>("#cancel-import-edit")!.click();
    finishUpload(); await tick();
    assert.equal(planRequests, 0, "cancelled update must never turn into create");
    (form.elements.namedItem("confirmed") as HTMLInputElement).checked = true;
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    finishUpload(); await tick();
    assert.match(doc.getElementById("plan-summary")!.textContent!, /图片 1 张，代码 1 份/);
    assert.match(doc.getElementById("plan-summary")!.textContent!, /代码语言R.*不运行代码/);

  } finally { window.close(); }
});
