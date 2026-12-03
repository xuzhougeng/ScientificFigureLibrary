import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountClientUpdates } from "../app/local/updates.ts";
import type { ClientUpdateResult } from "../src/local/updates.ts";
const available: ClientUpdateResult = {
  status: "available", currentVersion: "0.8.1", latestVersion: "0.9.0",
  checkedAt: "2026-09-22T00:00:00Z", releaseUrl: "https://github.com/xuzhougeng/ScientificFigureLibrary/releases/tag/v0.9.0",
};
async function setup(request: Parameters<typeof mountClientUpdates>[2], call?: Parameters<typeof mountClientUpdates>[3]) {
  const dom = new JSDOM(await fs.readFile(new URL("../app/local-app.html", import.meta.url), "utf8"));
  const updates = mountClientUpdates(dom.window.document, "0.8.1", request, call);
  return { dom, updates, element: (id: string) => dom.window.document.getElementById(id)! };
}

test("new version banner is dismissible and manual checking restores it", async () => {
  const forces: boolean[] = [];
  const { dom, updates, element } = await setup(async force => { forces.push(force); return available; });
  try {
    await updates.check(false);
    assert.equal(element("client-version").textContent, "0.8.1");
    assert.equal(element("update-banner").hidden, false);
    assert.equal(element("update-banner-release").getAttribute("href"), available.releaseUrl);
    element("dismiss-update").click();
    assert.equal(element("update-banner").hidden, true);
    await updates.check(false);
    assert.equal(element("update-banner").hidden, true);
    await updates.check(true);
    assert.equal(element("update-banner").hidden, false);
    assert.deepEqual(forces, [false, false, true]);
  } finally { dom.window.close(); }
});

test("button disables while checking; failure stays in settings with retry enabled", async () => {
  let resolve!: (value: ClientUpdateResult) => void;
  let calls = 0;
  const { dom, updates, element } = await setup(async force => {
    calls++; assert.equal(force, true);
    return new Promise(done => { resolve = done; });
  });
  try {
    const checking = updates.check(true);
    assert.equal((element("check-updates") as HTMLButtonElement).disabled, true);
    await updates.check(true); assert.equal(calls, 1);
    resolve({ status: "error", currentVersion: "0.8.1", checkedAt: available.checkedAt, releaseUrl: available.releaseUrl, message: "检查更新超时，请重试。" });
    await checking;
    assert.equal((element("check-updates") as HTMLButtonElement).disabled, false);
    assert.match(element("update-status").textContent!, /超时/u);
    assert.equal(element("update-banner").hidden, true);
  } finally { dom.window.close(); }
});

test("current version and local connection failure leave navigation available", async () => {
  let fails = false;
  const { dom, updates, element } = await setup(async () => {
    if (fails) throw new Error("disconnected");
    return { ...available, status: "current", latestVersion: "0.8.1" };
  });
  try {
    await updates.check(true);
    assert.match(element("update-status").textContent!, /最新版本/u);
    assert.equal(element("update-banner").hidden, true);
    fails = true;
    await updates.check(true);
    assert.match(element("update-status").textContent!, /本地服务/u);
    assert.equal((element("check-updates") as HTMLButtonElement).disabled, false);
    assert.equal((element("shutdown") as HTMLButtonElement).disabled, false);
  } finally { dom.window.close(); }
});

const eligible = { ...available, canSelfUpdate: true, assetName: "sfl-example-x64-setup.exe" };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("self-install needs a click, polls serially at 250ms, reports real progress and stops on announced restart", async t => {
  const calls: [string, unknown][] = [];
  const { dom, updates, element } = await setup(async () => eligible, async (path, body) => {
    calls.push([path, body]);
    if (calls.length === 1) return { phase: "downloading", downloadedBytes: 5, totalBytes: 20 };
    if (calls.length === 2) return { phase: "verifying" };
    if (calls.length === 3) return { phase: "installing" };
    return { phase: "restarting" };
  });
  t.after(() => dom.window.close());
  let next: (() => void) | undefined;
  t.mock.method(dom.window, "setTimeout", (callback: () => void, ms: number) => {
    assert.equal(ms, 250); assert.equal(next, undefined); next = callback; return 1;
  });
  async function advance() { assert.ok(next); const run = next; next = undefined; run(); await tick(); }
  await updates.check(false);
  const install = element("install-update") as HTMLButtonElement;
  assert.equal(install.hidden, false); assert.match(install.title, /sfl-example/); assert.deepEqual(calls, []);
  install.click(); install.click(); await tick();
  assert.deepEqual(calls, [["updates/install", {}]]);
  assert.equal(element("update-progress").getAttribute("aria-valuenow"), "25");
  assert.equal(element("update-progress-fill").style.transform, "scaleX(0.25)");
  assert.equal(element("update-phase").getAttribute("aria-live"), "polite");
  await advance(); assert.match(element("update-phase").textContent!, /校验/u);
  assert.equal(element("update-progress").hidden, true);
  await advance(); assert.match(element("update-phase").textContent!, /安装/u);
  await advance(); assert.match(element("update-phase").textContent!, /重启/u);
  assert.equal(next, undefined); assert.ok(install.disabled);
  assert.deepEqual(calls.slice(1), Array(3).fill(["updates/status", undefined]));
});

test("disconnect is not successful restart; error enables explicit retry and a manual release fallback", async t => {
  let installs = 0, reads = 0;
  const { dom, updates, element } = await setup(async () => eligible, async path => {
    if (path === "updates/status") { reads++; throw new TypeError("connection lost"); }
    if (++installs === 1) return { phase: "installing" };
    return { phase: "error", error: "校验失败" };
  });
  t.after(() => dom.window.close());
  t.mock.method(dom.window, "setTimeout", (callback: () => void) => { queueMicrotask(callback); return 1; });
  await updates.check(true);
  const install = element("install-update") as HTMLButtonElement;
  install.click(); await tick();
  assert.equal(reads, 1); assert.equal(installs, 1);
  assert.match(element("update-phase").textContent!, /无法确认/u);
  assert.doesNotMatch(element("update-phase").textContent!, /重启|成功/u);
  assert.equal(install.disabled, false); assert.match(install.textContent!, /重试/u);
  assert.equal(element("update-banner-release").getAttribute("href"), available.releaseUrl);
  install.click(); await tick();
  assert.match(element("update-phase").textContent!, /校验失败/u); assert.equal(installs, 2);
  assert.equal(reads, 1, "never poll an error state");
});

test("link-only or current release never grants installation capability", async t => {
  let mode: "eligible" | "links" | "current" = "eligible";
  let installs = 0;
  const { dom, updates, element } = await setup(async () => mode === "eligible" ? eligible : mode === "links" ? available : { ...eligible, status: "current" },
    async () => { installs++; return { phase: "idle" }; });
  t.after(() => dom.window.close());
  await updates.check(true); mode = "links"; await updates.check(true);
  assert.equal(element("install-update").hidden, true);
  element("install-update").click();
  assert.equal(element("update-banner-release").textContent, "查看更新");
  mode = "current"; await updates.check(true);
  assert.equal(element("update-banner").hidden, true);
  element("install-update").click(); assert.equal(installs, 0);
});
