import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { runInContext } from "node:vm";

test("cache task panel restores running progress, preserves collapse and shows failures", async t => {
  const bundle = await build({ entryPoints: ["app/local/cache-tasks.ts"], bundle: true, write: false, format: "iife", globalName: "cacheTasks" });
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const task = { id: "fixture", providerId: "org.figureya.module", mode: "images", state: "running", total: 2, processed: 1, currentItem: "second/image", failures: [] as Array<{ item: string; message: string }> };
  dom.window.fetch = async () => new Response(JSON.stringify({ tasks: [task] }));
  const context = dom.getInternalVMContext();
  runInContext(bundle.outputFiles![0]!.text, context);
  runInContext("cacheTasks.watchCacheTasks()", context);
  await runInContext("cacheTasks.refreshCacheTasks()", context);
  const panel = dom.window.document.querySelector("details")!;
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelector("progress")!.value, 1);
  assert.match(panel.textContent!, /second\/image/u);
  panel.open = false;
  task.state = "completed"; task.processed = 2;
  task.failures = [{ item: "second/image", message: "network unavailable" }];
  await runInContext("cacheTasks.refreshCacheTasks()", context);
  assert.equal(panel.open, false);
  assert.match(panel.textContent!, /完成，有失败项/u);
  assert.match(panel.textContent!, /network unavailable/u);
  panel.querySelector("button")!.click();
  assert.equal(panel.hidden, true);
});

test("idle task list does not poll; starting a task resumes polling and hiding the tab pauses it", async t => {
  const bundle = await build({ entryPoints: ["app/local/cache-tasks.ts"], bundle: true, write: false, format: "iife", globalName: "cacheTasks" });
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window, context = dom.getInternalVMContext(); let calls = 0, active = false, timers = 0, cancelled = 0;
  w.setTimeout = () => ++timers;
  w.clearTimeout = id => { if (id) cancelled = id; };
  w.fetch = async () => { calls++; return Response.json({ tasks: active ? [{ id: "t", providerId: "fixture", state: "running", total: 1, processed: 0, mode: "images", failures: [] }] : [] }); };
  runInContext(bundle.outputFiles![0]!.text, context);
  runInContext("cacheTasks.watchCacheTasks()", context);
  // Explicit refresh shares the in-flight initial request.
  await runInContext("cacheTasks.refreshCacheTasks()", context);
  assert.equal(calls, 1); assert.equal(timers, 0);
  active = true; await runInContext("cacheTasks.refreshCacheTasks(true)", context);
  assert.equal(timers, 1);
  Object.defineProperty(w.document, "hidden", { value: true, configurable: true });
  w.document.dispatchEvent(new w.Event("visibilitychange")); assert.equal(cancelled, 1);
  active = false; Object.defineProperty(w.document, "hidden", { value: false });
  w.document.dispatchEvent(new w.Event("visibilitychange"));
  await runInContext("cacheTasks.refreshCacheTasks()", context);
  assert.equal(calls, 3); assert.equal(timers, 1);
});
