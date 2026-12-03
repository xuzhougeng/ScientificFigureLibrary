import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { get } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createLibraryService } from "../src/library-service.ts";
import { createClientUpdateChecker } from "../src/local/updates.ts";
import { startLocalHttp } from "../src/local/http.ts";
import { browserLaunchSpec } from "../src/local/launch.ts";
import { createDefaultProviderRegistry } from "../src/provider-registry.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
import { resetNetworkAccessForTests } from "../src/network-access.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
function record(value: unknown): Record<string, unknown> { assert.ok(value && typeof value === "object" && !Array.isArray(value)); return value as Record<string, unknown>; }
function records(value: unknown) { return Array.isArray(value) ? value.map(record) : []; }
const data = (value: unknown) => record(record(value).structuredContent);
const code = (value: unknown) => record(data(value).envelope).code;

async function isolated(t: { after: (fn: () => Promise<void>) => void }, updateChecker?: ReturnType<typeof createClientUpdateChecker>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-local-client-test-"));
  const overrides = {
    XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"),
    APPDATA: path.join(root, "config"), LOCALAPPDATA: path.join(root, "data"),
    SFL_DIAGNOSTICS_DIR: path.join(root, "diagnostics"), SFL_WORKSPACE_LOCATOR_PATH: path.join(root, "config/workspace.json"),
    SFL_PREVIEW_CACHE_DIR: path.join(root, "library", "indexes", "preview-cache", "v1"),
    FIGURE_LIBRARY_DIR: path.join(root, "library"), FIGURE_WORKSPACE_DIR: path.join(root, "workspace"),
  };
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  delete process.env.FIGURE_WORKSPACE_DIR;
  const htmlPath = path.join(root, "index.html");
  await fs.writeFile(htmlPath, "<!doctype html><title>SFL local test</title>");
  const service = await createLibraryService({ registry: createDefaultProviderRegistry() });
  const local = await startLocalHttp({ service, htmlPath, updateChecker });
  t.after(async () => {
    await local.close();
    resetNetworkAccessForTests();
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = async (route: string, body?: unknown, headers: Record<string, string> = {}) => fetch(local.origin + route, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${local.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const api = async (route: string, body?: unknown) => {
    const response = await request(route, body);
    const value: unknown = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return record(value);
  };
  const call = (name: string, args: Record<string, unknown> = {}, approval = false) => api("/api/call", {
    name, arguments: args, ...(approval ? { approval: { confirmedBy: "user", planDigest: args.planDigest } } : {}),
  });
  return { root, local, service, request, api, call, overrides };
}

test("background cache endpoints require a local session and a valid confirmed plan", async t => {
  const { local, request, api } = await isolated(t);
  assert.equal((await fetch(local.origin + "/api/gallery-cache/tasks")).status, 401);
  assert.deepEqual((await api("/api/gallery-cache/tasks")).tasks, []);
  const response = await request("/api/gallery-cache/start", { planDigest: "00000000-0000-4000-8000-000000000000", confirmedBy: "user" });
  assert.equal(response.ok, false);
  assert.match(String(record(await response.json()).error), /缓存计划不存在/u);
});

test("local app HTML exposes dual gallery pagination without a browse-gallery button", async () => {
  const html = await fs.readFile(path.resolve(import.meta.dirname, "../app/local-app.html"), "utf8");
  assert.match(html, /id="local-pagination-top"/u);
  assert.match(html, /id="local-pagination"/u);
  assert.equal((html.match(/class="page-previous"/gu) ?? []).length, 2);
  assert.equal((html.match(/class="page-next"/gu) ?? []).length, 2);
  assert.doesNotMatch(html, /id="browse-gallery"/u);
  assert.match(html, /data-page="discover"[^>]*>图库</u);
  assert.match(html, /data-page="library"[^>]*>我的图库</u);
  assert.match(html, /data-page="galleries"[^>]*>连接外部图库</u);
  assert.match(html, /data-page="import"[^>]*>创建参考图</u);
  assert.match(html, /id="galleries-page"/u);
  assert.match(html, /id="copy-mcp"/u);
  assert.match(html, /id="gallery-loading"/u);
  assert.match(html, /正在同步图库/u);
  assert.doesNotMatch(html, /id="refresh"/u);
  assert.match(html, /id="pick-materialize-directory"/u);
  assert.match(html, /id="copy-selection"/u);
  assert.match(html, /复制绘图提示词/u);
  assert.match(html, /id="clear-selection"/u);
  assert.match(html, /id="gallery-filters"/u);
  assert.doesNotMatch(html, /id="cache-selection"|缓存所选参考/u);
  assert.doesNotMatch(html, /selection-hint/u);
  assert.match(html, /class="local-toast"/u);
  assert.match(html, /id="allow-network"[^>]*checked/u);
  assert.doesNotMatch(html, /请选择下面的某个图库/u);
  assert.match(html, /id="notice-message"/u);
  assert.match(html, /id="notice-copy"/u);
  assert.match(html, /id="notice-close"/u);
  assert.doesNotMatch(html, /发现模板|我的知识库|导入图片与代码|设置与连接/u);
  const main = await fs.readFile(path.resolve(import.meta.dirname, "../app/local/main.ts"), "utf8");
  assert.match(main, /notice-close/u);
  assert.match(main, /notice-copy/u);
  assert.match(main, /copy-selection/u);
  assert.match(main, /copyOrCacheReferences/u);
  assert.match(main, /copiedNotice/u);
  assert.match(main, /hideNotice/u);
  assert.match(main, /selectionPurpose: "复制绘图提示词"/u);
  assert.match(main, /showSelectionControl: false/u);
  assert.match(main, /galleryCacheActionLabel/u);
  assert.doesNotMatch(main, /缓存代码/u);
  const uiState = await fs.readFile(path.resolve(import.meta.dirname, "../app/local/ui-state.ts"), "utf8");
  assert.match(uiState, /缓存参考包/u);
  assert.doesNotMatch(uiState, /缓存代码/u);
  assert.doesNotMatch(main, /el\("notice"\)\.addEventListener\("click"/u);
  assert.doesNotMatch(main, /批量缓存参考|缓存所选参考/u);
});

test("packaged Windows smoke waits for runtime exit before deleting its verified temporary directory", async () => {
  const source = await fs.readFile(path.resolve(import.meta.dirname, "../scripts/smoke-packaged-local.mjs"), "utf8");
  assert.match(source, /child\.once\("exit", resolve\)/u);
  assert.match(source, /child\.once\("error", reject\)/u);
  assert.match(source, /finally\s*\{[\s\S]*await childExited;[\s\S]*path\.dirname\(await fs\.realpath\(scratch\)\) !== temporaryRoot[\s\S]*await fs\.rm\(scratch/u);
});

test("bundled runtime lock pins official Linux Node archives", async () => {
  const lock = JSON.parse(await fs.readFile(path.resolve(import.meta.dirname, "../scripts/runtime/node-runtime.json"), "utf8"));
  assert.equal(lock.archives["linux-x64"].file, `node-${lock.version}-linux-x64.tar.gz`);
  assert.equal(lock.archives["linux-arm64"].file, `node-${lock.version}-linux-arm64.tar.gz`);
  assert.equal(lock.archives["linux-x64"].sha256.length, 64);
  assert.equal(lock.archives["linux-arm64"].sha256.length, 64);
});

test("Linux no-node launcher resolves SFL_NODE_BINARY and rejects old Node", { skip: process.platform === "win32" }, async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execute = promisify(execFile);
  const script = path.resolve(import.meta.dirname, "../desktop/linux/Launch-SFL.sh");
  const found = (await execute(script, ["--resolve-only"], { env: { ...process.env, SFL_NODE_BINARY: process.execPath }, encoding: "utf8" })).stdout.trim();
  assert.equal(path.resolve(found), path.resolve(process.execPath));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-linux-launcher-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const oldNode = path.join(dir, "old-node");
  await fs.writeFile(oldNode, "#!/bin/sh\necho v20.0.0\n", { mode: 0o755 });
  await assert.rejects(
    execute(script, ["--resolve-only"], { env: { ...process.env, SFL_NODE_BINARY: oldNode } }),
    /Node\.js 22\+/u,
  );
  await assert.rejects(
    execute(script, ["--resolve-only"], { env: { ...process.env, SFL_NODE_BINARY: path.join(dir, "missing") } }),
    /absolute Node\.js executable/u,
  );
});

test("Windows local client opens loopback URLs with cmd start so #connect= reaches the browser", () => {
  const url = "http://127.0.0.1:12345/#connect=ticket";
  const windows = browserLaunchSpec(url, "win32");
  assert.equal(windows.command, process.env.ComSpec && process.env.ComSpec.length > 0 ? process.env.ComSpec : "cmd.exe");
  assert.deepEqual(windows.args, ["/c", "start", '""', `"${url}"`]);
  assert.equal(windows.windowsVerbatimArguments, true);
  assert.ok(!JSON.stringify(windows).toLowerCase().includes("explorer"));
  assert.deepEqual(browserLaunchSpec(url, "darwin"), { command: "/usr/bin/open", args: [url] });
  assert.deepEqual(browserLaunchSpec(url, "linux"), { command: "xdg-open", args: [url] });
  assert.throws(() => browserLaunchSpec("https://example.com/", "win32"), /non-local/u);
});

test("local browser/native session enforces origin, authentication, one-use launch tickets and operation boundaries", async (t) => {
  const { local, request, api } = await isolated(t);
  assert.equal((await fetch(local.origin + "/")).status, 200);
  assert.equal((await fetch(local.origin + "/api/state")).status, 401);
  assert.equal((await fetch(local.origin + "/api/integrations")).status, 401);
  const integration = await (await request("/api/integrations")).json();
  const connection = await (await request("/api/connection")).json();
  assert.equal(integration.schema, "figure-library.local-integration-guide.v1");
  assert.deepEqual(JSON.parse(integration.snippets.find((item: { id: string }) => item.id === "json").content), connection);
  assert.equal(integration.command, process.execPath);
  assert.ok(!JSON.stringify(integration).includes(local.token));
  const gallery = await api("/api/gallery", { limit: 2, providerIds: ["org.figureya.module"] });
  const listed = record(gallery.structuredContent);
  assert.equal(record(listed.envelope).outcome, "ok");
  assert.ok(Number(record(listed.pagination).total) > 2);
  assert.ok(Array.isArray(listed.candidates));
  assert.equal((listed.candidates as unknown[]).length, 2);
  assert.equal(listed.query, "");
  assert.equal((await request("/api/state", undefined, { Origin: "https://unrelated.example" })).status, 403);
  const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
    const request = get(local.origin + "/api/state", { headers: { Host: "unrelated.example", Authorization: `Bearer ${local.token}` } }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.on("error", reject);
  });
  assert.equal(wrongHost, 403);
  const ticket = new URLSearchParams(new URL(local.openUrl()).hash.slice(1)).get("connect");
  const connected = await fetch(local.origin + "/api/connect", { method: "POST", headers: { "Content-Type": "application/json", Origin: local.origin }, body: JSON.stringify({ ticket }) });
  assert.equal(connected.status, 200);
  const cookie = connected.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/u);
  assert.equal((await fetch(local.origin + "/api/state", { headers: { Cookie: cookie.split(";")[0]! } })).status, 200);
  assert.equal((await request("/api/connect", { ticket })).status, 401);
  assert.equal((await request("/api/call", { name: "figure_library_confirm_selection_headless", arguments: {} })).status, 403);
  assert.equal((await request("/api/call", { name: "figure_library_apply_bind_global", arguments: { planDigest: "0".repeat(64) } })).status, 403);
  assert.equal((await request("/api/resource", { uri: "file:///etc/passwd" })).status, 400);
  assert.equal((await request("/api/confirm", { previewChallenge: "fake", imageLoaded: false, displayedImageSha256: "0".repeat(64), confirmedBy: "user" })).status, 400);
  assert.equal(record(await api("/api/state?revision=0")).search, undefined);
  assert.equal((await request("/not-a-route")).status, 404);
});

test("local settings list built-in provider sources with the official manifest URL", async (t) => {
  const { call } = await isolated(t);
  const listed = data(await call("figure_library_list_provider_sources"));
  const sources = records(record(listed.result).sources);
  assert.ok(sources.some((source) => source.providerId === "org.figureya.module"), JSON.stringify(sources.map((source) => source.providerId)));
  const official = sources.find((source) => source.providerId === "io.github.jarxunlai.personal-figures");
  assert.equal(official?.sourceKind, "official-signed-overlay");
  assert.match(String(official?.manifestUrl ?? ""), /^https:\/\/raw\.githubusercontent\.com\//u);
  const missing = await call("figure_library_plan_provider_source_change", { action: "add" });
  assert.equal(code(missing), "provider_source_fields_required");
  const blockedLocal = await call("figure_library_plan_provider_source_change", {
    action: "remove",
    providerId: "org.scientificfigurelibrary.local",
  });
  assert.equal(code(blockedLocal), "provider_source_operation_failed");
  const planned = await call("figure_library_plan_provider_source_change", {
    action: "remove",
    providerId: "org.figureya.module",
  });
  assert.equal(code(planned), "provider_source_plan_ready");
  const plan = record(data(planned).plan);
  const applied = await call("figure_library_apply_provider_source_change", {
    planDigest: plan.planDigest,
    operationId: "disable-figureya",
    expectedAction: "remove",
    expectedProviderId: "org.figureya.module",
  }, true);
  assert.equal(code(applied), "provider_source_change_applied");
  const after = records(record(data(await call("figure_library_list_provider_sources")).result).sources);
  assert.equal(after.find((source) => source.providerId === "org.figureya.module")?.enabled, false);
});

test("local client defaults GitHub access off the system proxy and can save a loopback CONNECT proxy", async (t) => {
  const { api, request } = await isolated(t);
  const previous = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://127.0.0.1:7897";
  t.after(() => {
    if (previous === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = previous;
  });
  const off = await api("/api/network-access");
  assert.equal(off.schema, "figure-library.network-access.v1");
  assert.equal(off.useSystemProxy, false);
  assert.equal(off.activeProxy, null);
  assert.equal(off.source, "off");
  const saved = await api("/api/network-access", { useSystemProxy: true, httpsProxy: "http://127.0.0.1:7897" });
  assert.equal(saved.useSystemProxy, true);
  assert.equal(saved.activeProxy, "http://127.0.0.1:7897");
  assert.equal(saved.source, "saved");
  assert.equal((await request("/api/network-access", { useSystemProxy: true, httpsProxy: "http://8.8.8.8:8080" })).status, 400);
});

test("local client reports and clears the on-demand preview cache", async (t) => {
  const { api, request, overrides } = await isolated(t);
  const empty = await api("/api/preview-cache");
  assert.equal(empty.schema, "figure-library.preview-cache.v1");
  assert.equal(empty.directory, overrides.SFL_PREVIEW_CACHE_DIR);
  assert.equal(empty.exists, false);
  assert.equal(empty.fileCount, 0);
  assert.deepEqual(empty.galleries, []);
  const refused = await request("/api/preview-cache", { action: "prefetch", providerId: "org.figureya.module" });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(await refused.json()), /没有可按需下载/u);
  await fs.mkdir(overrides.SFL_PREVIEW_CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(overrides.SFL_PREVIEW_CACHE_DIR, `${hash(png)}.png`), png);
  await fs.writeFile(path.join(overrides.SFL_PREVIEW_CACHE_DIR, "keep.txt"), "notes");
  const filled = await api("/api/preview-cache");
  assert.equal(filled.exists, true);
  assert.equal(filled.fileCount, 1);
  assert.equal(filled.bytes, png.length);
  const cleared = await api("/api/preview-cache", { action: "clear" });
  assert.equal(cleared.removed, 1);
  assert.equal(cleared.fileCount, 0);
  assert.deepEqual(await fs.readdir(overrides.SFL_PREVIEW_CACHE_DIR), ["keep.txt"]);
});

test("local client binds, uploads, imports, reviews, publishes, previews and materializes through existing contracts", async (t) => {
  const { root, local, service, api, call, overrides } = await isolated(t);
  const plannedBinding = await call("figure_library_plan_bind_global", { libraryDirectory: overrides.FIGURE_LIBRARY_DIR, migrationMode: "none" });
  const binding = record(data(plannedBinding).plan);
  assert.equal(record(data(plannedBinding).envelope).outcome, "needs_user_confirmation");
  assert.equal(record(data(await call("figure_library_apply_bind_global", { planDigest: binding.planDigest, operationId: "bind-local-test" }, true)).envelope).outcome, "applied");
  const workspace = record(data(await call("figure_library_plan_bind_workspace", { workspaceDirectory: overrides.FIGURE_WORKSPACE_DIR })).plan);
  await call("figure_library_apply_bind_workspace", { planDigest: workspace.planDigest, operationId: "workspace-local-test" }, true);
  assert.equal(code(await call("figure_library_source_status")), "source_status_ready");
  const upload = async (name: string, bytes: Uint8Array) => {
    const response = await fetch(local.origin + "/api/upload", { method: "POST", headers: { Authorization: `Bearer ${local.token}`, "x-sfl-filename": name }, body: new Uint8Array(bytes) });
    assert.equal(response.status, 200);
    return String(record(await response.json()).sourcePath);
  };
  const imagePath = await upload("reference.png", png);
  // The code is stored and scanned as text only; the stop() call proves it never runs.
  const plotSource = "stop('must not execute')\ncols <- c(\"#E64B35\", \"#4DBBD5\")  # \"#000000\" stays a comment\nscale_fill_npg()\n";
  const codePath = await upload("plot.R", Buffer.from(plotSource));
  const planned = await call("figure_library_plan_working_revision", {
    mode: "create", templateId: "template-123d4567-1234-1234-1234-123456789abc", title: "localclientfixture reference", description: "Local image and code", application: "Reusable visual reference for localclientfixture", dataProfile: "x y",
    language: "R", license: "MIT", tags: ["localclientfixture", "single-cell"], assetKind: "plot_template", codeStatus: "scaffold", executionStatus: "not_run",
    visualAssets: [{ assetId: "reference", sourcePath: imagePath, visualRole: "source_reference" }],
    codeAssets: [{ assetId: "code", sourcePath: codePath, codeOrigin: "user_supplied", language: "R" }],
    canonicalCodeAssetId: "code",
    figureCodeLinks: [{ visualAssetId: "reference", codeAssetIds: ["code"], relationship: "user_supplied_pair", confirmedBy: "user", evidence: "User selected and confirmed this pair in the local UI." }],
    confirmations: { createOrUpdate: true, figureUnitBoundary: true, multiImageGrouping: true, primaryPreview: true, assetKind: true, canonicalImplementation: true, codeRelationships: true, codeOrigin: true, executionClaim: true, duplicateDecision: "create_new" },
  });
  const plan = record(data(planned).plan);
  assert.equal(record(data(planned).envelope).outcome, "needs_user_confirmation", JSON.stringify(planned));
  const applied = await call("figure_library_apply_working_revision", { planDigest: plan.planDigest, operationId: "local-test-import", expectedAction: plan.action, expectedTemplateId: plan.templateId, expectedSeriesDigest: plan.expectedSeriesDigest }, true);
  assert.equal(record(data(applied).envelope).outcome, "applied");
  const library = data(await api("/api/library"));
  assert.equal((library.items as unknown[]).length, 1);
  const review = await call("figure_library_review_open", { templateId: plan.templateId });
  assert.ok(data(review).workingContent);
  const content = record(data(review).workingContent);
  const annotations = await api("/api/custom-tags");
  await api("/api/custom-tags", { target: { templateId: plan.templateId }, tags: ["个人分类"], expectedTags: [], libraryContext: annotations.libraryContext });
  assert.deepEqual(data(await call("figure_library_review_open", { templateId: plan.templateId })).workingContent, content, "tag edits do not create revisions or change source metadata");
  const file = await api("/api/asset", { templateId: plan.templateId, revisionId: content.revisionId, contentDigest: content.contentDigest, logicalPath: (content.assets as Array<Record<string, unknown>>).find((asset) => asset.role === "code")!.logicalPath });
  assert.equal(Buffer.from(String(data(file).data), "base64").toString(), plotSource);
  const publication = record(data(await call("figure_library_plan_publish_working_revision", { templateId: plan.templateId })).plan);
  const published = await call("figure_library_apply_publish_working_revision", { planDigest: publication.planDigest, operationId: "local-test-publish", expectedTemplateId: plan.templateId, expectedSeriesDigest: publication.expectedSeriesDigest }, true);
  assert.equal(record(data(published).envelope).outcome, "applied", JSON.stringify(published));
  // A real external MCP client and the local app use the same business state.
  // The client exists only in this test; the local implementation has no MCP client.
  const mcp = await createServer({ service });
  const external = new Client({ name: "external-client-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(b);
  await external.connect(a);
  t.after(async () => { await external.close(); await mcp.close(); });
  const search = await external.callTool({ name: "figure_library_search", arguments: { query: "localclientfixture", providerIds: ["org.scientificfigurelibrary.local"] } });
  assert.ok((data(search).candidates as unknown[])?.length, JSON.stringify(search));
  const candidate = record((data(search).candidates as unknown[])[0]);
  const selection = { resultSetId: data(search).resultSetId, providerId: candidate.providerId, exactSelector: candidate.exactSelector };
  const preview = await api("/api/preview", selection);
  const exact = data(preview);
  const image = (preview.content as Array<Record<string, unknown>>).find((block) => block.type === "image")!;
  assert.equal(exact.transportSha256, hash(Buffer.from(String(image.data), "base64")));
  assert.equal(code(await service.execute("figure_library_confirm_selection_headless", { previewChallenge: exact.previewChallenge })), "preview_confirmation_mode_mismatch");
  assert.equal(code(await api("/api/confirm", { previewChallenge: exact.previewChallenge, displayedImageSha256: "0".repeat(64), imageLoaded: true, confirmedBy: "user" })), "preview_display_mismatch");
  const confirmed = await api("/api/confirm", { previewChallenge: exact.previewChallenge, displayedImageSha256: exact.transportSha256, imageLoaded: true, confirmedBy: "user" });
  assert.equal(code(confirmed), "preview_confirmed_local");
  const otherService = await createLibraryService({ registry: createDefaultProviderRegistry() });
  try {
    const rejected = await otherService.execute("figure_library_plan_materialize", { ...selection, previewReceipt: data(confirmed).previewReceipt, destination: path.join(root, "other-project"), allowNetwork: false });
    assert.equal(code(rejected), "preview_required");
  } finally { await otherService.close(); }
  const materialize = await call("figure_library_plan_materialize", { ...selection, previewReceipt: data(confirmed).previewReceipt, destination: path.join(root, "project"), allowNetwork: false });
  const prepared = record(data(materialize).plan);
  assert.equal(record(prepared.previewConfirmation).confirmationMode, "local");
  const applyArgs = { planDigest: prepared.planDigest, operationId: "local-test-materialize", expectedProviderId: candidate.providerId, expectedTarget: prepared.target };
  assert.equal(record(data(await call("figure_library_apply_materialize", applyArgs, true)).envelope).outcome, "applied");
  assert.equal(record(data(await call("figure_library_apply_materialize", applyArgs, true)).envelope).outcome, "replayed");
  const resource = String(candidate.thumbnailUri);
  assert.deepEqual(await service.readResource(resource), await external.readResource({ uri: resource }));

  const selected = { resultSetId: selection.resultSetId, candidateId: candidate.candidateId };
  const statusArgs = { resultSetId: selection.resultSetId, candidateIds: [candidate.candidateId] };
  const before = records((await api("/api/reference-cache/status", statusArgs)).items)[0]!;
  assert.equal(before.image, "cached");
  assert.equal(before.archive, "cached");
  assert.equal(before.reference, undefined);
  assert.equal(record(before.pack).hasCode, true);
  assert.ok(String(record(before.pack).prompt).includes(String(record(before.pack).target)));
  assert.match(String(record(before.pack).prompt), /无法读取这些路径/u);
  const ensured = record((await api("/api/reference-cache/ensure", { ...selected, allowNetwork: false })).pack);
  assert.equal(ensured.target, record(before.pack).target);
  assert.equal(ensured.hasCode, true);
  await assert.rejects(service.local.referenceStatus({ ...statusArgs, candidateIds: ["unknown"] }));
  const restarted = await createLibraryService({ registry: createDefaultProviderRegistry() });
  try {
    await assert.rejects(restarted.local.referenceStatus(statusArgs));
    const refreshed = data(await restarted.execute("figure_library_search", { query: "localclientfixture", providerIds: [candidate.providerId] }));
    const refreshedCandidate = records(refreshed.candidates)[0]!;
    const persisted = await restarted.local.referenceStatus({ resultSetId: refreshed.resultSetId, candidateIds: [refreshedCandidate.candidateId] });
    assert.equal(persisted.items[0]!.archive, "cached");
    assert.equal(persisted.items[0]!.pack!.target, record(before.pack).target);
  } finally { await restarted.close(); }
  const codeFile = (record(before.pack).files as string[]).find((file) => /\.r$/iu.test(file))!;
  assert.equal(await fs.readFile(path.join(String(record(before.pack).target), codeFile), "utf8"), plotSource);

  // Colours written in the locally stored code are read as text, never by running it.
  const colors = await api("/api/reference-colors", selected);
  assert.equal(colors.source, "reference_pack");
  assert.deepEqual(colors.files, [codeFile]);
  assert.deepEqual(records(colors.hex).map((color) => [color.hex, color.line]), [["#E64B35", 2], ["#4DBBD5", 2]]);
  assert.deepEqual(records(colors.palettes).map((palette) => [palette.source, palette.name, (palette.colors as string[]).length]), [["ggsci", "npg", 10]]);
  await assert.rejects(service.local.referenceColors({ resultSetId: selection.resultSetId, candidateId: "unknown" }));

  // The gallery reports group/domain facets over the matches and filters by them.
  const fixture = { query: "localclientfixture", providerIds: [String(candidate.providerId)] };
  const all = data(await api("/api/gallery", fixture));
  assert.deepEqual(all.filters, { familyGroup: null, domain: null });
  assert.deepEqual(record(all.facets).domain, [{ value: "single_cell", count: 1 }]);
  assert.deepEqual(records(all.candidates)[0]!.domains, ["single_cell"]);
  const other = data(await api("/api/gallery", { ...fixture, domain: "spatial" }));
  assert.equal(records(other.candidates).length, 0);
  assert.deepEqual(other.filters, { familyGroup: null, domain: "spatial" });
  assert.deepEqual(record(other.facets).domain, [{ value: "single_cell", count: 1 }], "facet counts describe the matches before the domain filter");
  assert.equal(records(data(await api("/api/gallery", { ...fixture, domain: "single_cell" })).candidates).length, 1);
  assert.equal(data(await call("figure_library_search", fixture)).facets, undefined, "the MCP search payload carries no facets");

});

test("closing a shared service ends direct operations and local preview access", async (t) => {
  const { local, service } = await isolated(t);
  await local.close();
  await assert.rejects(service.execute("figure_library_source_status"), /closed/u);
  await assert.rejects(service.local.library(), /closed/u);
  await assert.rejects(service.readResource("figure-library://guidance/figure-library/SKILL.md"), /closed/u);
});

test("custom tags validate targets, preserve originals and filter before pagination", async t => {
  const { local, api, request, call, overrides } = await isolated(t);
  assert.equal((await fetch(local.origin + "/api/custom-tags")).status, 401);
  assert.equal((await request("/api/custom-tags", {}, { Origin: "https://example.com" })).status, 403);
  const binding = record(data(await call("figure_library_plan_bind_global", { libraryDirectory: overrides.FIGURE_LIBRARY_DIR, migrationMode: "none" })).plan);
  await call("figure_library_apply_bind_global", { planDigest: binding.planDigest, operationId: "bind-custom-tags" }, true);
  const listed = record((await api("/api/gallery", { limit: 3, providerIds: ["org.figureya.module"] })).structuredContent);
  const candidates = records(listed.candidates);
  assert.equal(candidates.length, 3);
  const snapshot = await api("/api/custom-tags");
  const candidate = candidates[2]!;
  const target = { resultSetId: listed.resultSetId, candidateId: candidate.candidateId };
  const update = { target, tags: ["待使用", "单细胞"], expectedTags: [], libraryContext: snapshot.libraryContext };
  const saved = await api("/api/custom-tags", update);
  assert.equal(records(saved.entries).length, 1);
  const favorite = records((await api("/api/favorites", { action: "add", ...target })).items)[0]!;
  const reopened = data(await api("/api/favorites", { action: "open", id: favorite.id }));
  const reopenedCandidate = records(reopened.candidates)[0]!;
  assert.deepEqual(reopenedCandidate.exactSelector, candidate.exactSelector);
  // A favorite opens a new result session; personal tags remain editable there.
  await api("/api/custom-tags", {
    ...update,
    target: { resultSetId: reopened.resultSetId, candidateId: reopenedCandidate.candidateId },
    tags: ["单细胞", "待使用", "已收藏"], expectedTags: update.tags,
  });
  await api("/api/custom-tags", { ...update, expectedTags: ["单细胞", "待使用", "已收藏"] });
  assert.equal((await request("/api/custom-tags", { ...update, tags: ["冲突"] })).status, 400);
  assert.equal((await request("/api/custom-tags", { ...update, target: { ...target, candidateId: "missing" } })).status, 400);
  assert.equal((await request("/api/custom-tags", { ...update, target: { templateId: "missing" } })).status, 400);
  assert.equal((await request("/api/custom-tags", { ...update, libraryContext: "old-library" })).status, 400);
  // A tagged item outside the original first page must become the first filtered result.
  const filtered = record((await api("/api/gallery", { limit: 1, customTag: "待使用", providerIds: ["org.figureya.module"] })).structuredContent);
  assert.equal(filtered.total, 1);
  assert.deepEqual(records(filtered.candidates)[0]!.exactSelector, candidate.exactSelector);
  assert.deepEqual(records(filtered.candidates)[0]!.tags, candidate.tags, "personal tags must not overwrite source tags");
  const keywordFiltered = record((await api("/api/gallery", { limit: 1, customTag: "待使用", providerIds: ["org.figureya.module"], query: String(candidate.title) })).structuredContent);
  assert.ok(Number(keywordFiltered.total) <= 1);
  const none = record((await api("/api/gallery", { customTag: "不存在", limit: 1 })).structuredContent);
  assert.equal(none.total, 0);
  // Pagination must use the filtered candidate list, not filter a previously paginated page.
  await api("/api/custom-tags", { ...update, target: { resultSetId: listed.resultSetId, candidateId: candidates[0]!.candidateId } });
  const two = record((await api("/api/gallery", { limit: 1, customTag: "待使用", providerIds: ["org.figureya.module"] })).structuredContent);
  assert.equal(two.total, 2);
  const next = data(await call("figure_library_search_page", { resultSetId: two.resultSetId, cursor: record(two.pagination).nextCursor }));
  assert.equal(next.total, 2);
  assert.deepEqual(records(next.candidates)[0]!.exactSelector, candidate.exactSelector);
  await api("/api/custom-tags", { ...update, tags: [], expectedTags: ["待使用", "单细胞"] });
  assert.equal(records((await api("/api/custom-tags")).entries).length, 1);
  assert.deepEqual(records((await api("/api/favorites")).items)[0]!.exactSelector, candidate.exactSelector,
    "editing or removing personal tags must preserve the exact-version favorite");
});

test("update checks are authenticated, input-validated and opt-in at the local API", async t => {
  let calls = 0;
  const checker = createClientUpdateChecker({ currentVersion: "0.8.1", fetch: async () => {
    calls++;
    return Response.json({ tag_name: "v0.9.0", draft: false, prerelease: false });
  } });
  const { local, request, api } = await isolated(t, checker);
  await api("/api/state");
  assert.equal(calls, 0, "starting a server or reading state must not fetch a release");
  assert.equal((await fetch(local.origin + "/api/updates/check", { method: "POST", body: "{}" })).status, 401);
  assert.equal((await request("/api/updates/check", {}, { Origin: "https://example.com" })).status, 403);
  assert.equal((await request("/api/updates/check", { force: "yes" })).status, 400);
  assert.equal((await request("/api/updates/check", { url: "https://example.com" })).status, 400);
  assert.equal(calls, 0);
  assert.equal((await api("/api/updates/check", {})).status, "available");
  await api("/api/updates/check", {});
  assert.equal(calls, 1);
  await api("/api/updates/check", { force: true });
  assert.equal(calls, 2);
});

test("favorites endpoints authenticate, persist across sessions and open only the saved exact version", async t => {
  const { local, service, request, api } = await isolated(t);
  assert.equal((await fetch(local.origin + "/api/favorites")).status, 401);
  assert.equal((await request("/api/favorites", { action: "remove", id: "0".repeat(64) }, { Origin: "https://unrelated.example" })).status, 403);
  assert.deepEqual((await api("/api/favorites")).items, []);
  const gallery = data(await api("/api/gallery", { providerIds: ["org.figureya.module"], limit: 2 }));
  const candidate = records(gallery.candidates)[0]!;
  const add = { action: "add", resultSetId: gallery.resultSetId, candidateId: candidate.candidateId };
  const saved = records((await api("/api/favorites", add)).items)[0]!;
  assert.deepEqual(saved.exactSelector, candidate.exactSelector);
  assert.equal(records((await api("/api/favorites", add)).items).length, 1);
  await assert.rejects(service.local.changeFavorite({ ...add, candidateId: "unknown" }));
  const registry = createDefaultProviderRegistry();
  const restarted = await createLibraryService({ registry });
  try {
    assert.equal((await restarted.local.favorites()).items.length, 1);
    await assert.rejects(restarted.local.changeFavorite(add));
    const opened = data(await restarted.local.changeFavorite({ action: "open", id: saved.id }));
    assert.equal(records(opened.candidates).length, 1);
    assert.deepEqual(records(opened.candidates)[0]!.exactSelector, candidate.exactSelector);
    assert.notEqual(opened.resultSetId, gallery.resultSetId);
    assert.equal(opened.previewReceipt, undefined);
    registry.applyEnabledOverrides(new Map([["org.figureya.module", false]]));
    await assert.rejects(restarted.local.changeFavorite({ action: "open", id: saved.id }));
    assert.equal((await restarted.local.favorites()).items.length, 1);
  } finally { await restarted.close(); }
  await api("/api/favorites", { action: "remove", id: saved.id });
  assert.deepEqual((await api("/api/favorites")).items, []);
});

test("bootstrap needs a local session and returns only first-paint state", async t => {
  const { local, request, api } = await isolated(t);
  const anonymous = await fetch(local.origin + "/api/bootstrap");
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get("cache-control"), "no-store");
  const response = await request("/api/bootstrap");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const snapshot = record(await response.json());
  assert.deepEqual(Object.keys(snapshot).sort(), ["canShutdown", "customTags", "favorites", "sources", "status", "version"]);
  const state = await api("/api/state");
  assert.equal(snapshot.version, state.version); assert.equal(snapshot.canShutdown, state.canShutdown);
  assert.ok(data(snapshot.status).setup);
  assert.ok(records(record(data(snapshot.sources).result).sources).some(source => source.providerId === "org.figureya.module"));
  assert.deepEqual(snapshot.customTags, await api("/api/custom-tags"));
  assert.deepEqual(snapshot.favorites, await api("/api/favorites"));
});

function lazyCardUrl(response: Record<string, unknown>) {
  const cards = records(data(response).candidates);
  assert.ok(cards.length);
  assert.doesNotMatch(JSON.stringify(response), /data:image|"previewDataUrl"|"thumbnailUri"/u);
  const metadata = record(record(response._meta).candidatePreviews);
  const url = String(record(metadata[String(cards[0]!.candidateId)]).previewUrl);
  assert.match(url, /^\/api\/thumb-lazy\/[a-f0-9]{64}$/u);
  return url;
}

test("local gallery and library cards use cached, authenticated thumbnail URLs instead of inline images", async (t) => {
  const { local, api, call, request, overrides } = await isolated(t);
  const binding = record(data(await call("figure_library_plan_bind_global", { libraryDirectory: overrides.FIGURE_LIBRARY_DIR, migrationMode: "none" })).plan);
  await call("figure_library_apply_bind_global", { planDigest: binding.planDigest, operationId: "bind-thumb-test" }, true);
  const workspace = record(data(await call("figure_library_plan_bind_workspace", { workspaceDirectory: overrides.FIGURE_WORKSPACE_DIR })).plan);
  await call("figure_library_apply_bind_workspace", { planDigest: workspace.planDigest, operationId: "workspace-thumb-test" }, true);
  const { PNG } = await import("pngjs");
  const wide = new PNG({ width: 2250, height: 900, colorType: 2 });
  for (let index = 0; index < wide.data.length; index += 4) {
    const pixel = index >> 2;
    wide.data[index] = pixel % 251; wide.data[index + 1] = (pixel >> 3) % 241; wide.data[index + 2] = (pixel * 7) % 239; wide.data[index + 3] = 255;
  }
  const upload = await fetch(local.origin + "/api/upload", { method: "POST", headers: { Authorization: `Bearer ${local.token}`, "x-sfl-filename": "wide.png" }, body: new Uint8Array(PNG.sync.write(wide)) });
  const imagePath = String(record(await upload.json()).sourcePath);
  const planned = record(data(await call("figure_library_plan_working_revision", {
    mode: "create", templateId: "template-223d4567-1234-1234-1234-123456789abc", title: "thumbfixture wide reference", description: "Wide reference", application: "Reusable visual reference for thumbfixture", dataProfile: "x y",
    language: "R", license: "MIT", tags: ["thumbfixture"], assetKind: "visual_reference", codeStatus: "none", executionStatus: "not_run",
    visualAssets: [{ assetId: "reference", sourcePath: imagePath, visualRole: "source_reference" }], codeAssets: [],
    confirmations: { createOrUpdate: true, figureUnitBoundary: true, multiImageGrouping: true, primaryPreview: true, assetKind: true, canonicalImplementation: true, codeRelationships: true, codeOrigin: true, executionClaim: true, duplicateDecision: "create_new" },
  })).plan);
  const applied = await call("figure_library_apply_working_revision", { planDigest: planned.planDigest, operationId: "thumb-import", expectedAction: planned.action, expectedTemplateId: planned.templateId, expectedSeriesDigest: planned.expectedSeriesDigest }, true);
  assert.equal(record(data(applied).envelope).outcome, "applied", JSON.stringify(applied));
  const publication = record(data(await call("figure_library_plan_publish_working_revision", { templateId: planned.templateId })).plan);
  await call("figure_library_apply_publish_working_revision", { planDigest: publication.planDigest, operationId: "thumb-publish", expectedTemplateId: planned.templateId, expectedSeriesDigest: publication.expectedSeriesDigest }, true);

  const decode = async (response: Response) => PNG.sync.read(Buffer.from(await response.arrayBuffer()));
  const filter = { query: "thumbfixture", providerIds: ["org.scientificfigurelibrary.local"] };
  const deferred = await api("/api/gallery", { ...filter, thumbnailDelivery: "lazy" });
  const lazyUrl = lazyCardUrl(deferred);
  const lazyCard = records(data(deferred).candidates)[0]!;
  assert.notEqual(lazyCard.searchPreviewStatus, "ready", "declaring a file is not verification of card bytes");
  const unauthorized = await fetch(local.origin + lazyUrl);
  assert.equal(unauthorized.status, 401); assert.equal(unauthorized.headers.get("cache-control"), "no-store");
  for (const invalid of ["0".repeat(64), "not-a-token"]) {
    const unknown = await request(`/api/thumb-lazy/${invalid}`);
    assert.equal(unknown.status, 404); assert.equal(unknown.headers.get("cache-control"), "no-store");
  }
  const other = await startLocalHttp({ service: await createLibraryService({ registry: createDefaultProviderRegistry() }) });
  try {
    const foreign = await fetch(other.origin + lazyUrl, { headers: { Authorization: `Bearer ${other.token}` } });
    assert.equal(foreign.status, 404); assert.equal(foreign.headers.get("cache-control"), "no-store");
  } finally { await other.close(); }
  const deferredThumb = await request(lazyUrl);
  assert.equal(deferredThumb.status, 200);
  assert.equal(deferredThumb.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal((await decode(deferredThumb)).width, 480);
  const gallery = await api("/api/gallery", { ...filter, thumbnailDelivery: "url" });
  // Callers that do not opt in (the native macOS client) keep inline thumbnails.
  const inline = await api("/api/gallery", { query: "thumbfixture", providerIds: ["org.scientificfigurelibrary.local"] });
  assert.match(JSON.stringify(record(inline._meta).candidatePreviews), /"previewDataUrl":"data:image\//u);
  assert.ok(Buffer.byteLength(JSON.stringify(gallery)) < 100 * 1024);
  assert.doesNotMatch(JSON.stringify(gallery), /data:image/u);
  const candidate = records(data(gallery).candidates)[0]!;
  const preview = record(record(record(gallery._meta).candidatePreviews)[String(candidate.candidateId)]);
  const thumbUrl = String(preview.previewUrl);
  assert.match(thumbUrl, /^\/api\/thumb\/[a-f0-9]{64}$/u);
  const thumb = await request(thumbUrl);
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers.get("cache-control"), "private, max-age=31536000, immutable");
  const thumbBytes = new Uint8Array(await thumb.clone().arrayBuffer());
  assert.equal(hash(thumbBytes), thumbUrl.slice("/api/thumb/".length));
  assert.equal((await decode(thumb)).width, 480);
  const anonymous = await fetch(local.origin + thumbUrl);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get("cache-control"), "no-store");
  assert.equal((await request(`/api/thumb/${"0".repeat(64)}`)).status, 404);
  assert.equal((await request("/api/thumb/not-a-hash")).status, 404);

  // Exact preview and confirmation still use the exact displayed bytes, not the card thumbnail.
  const exact = await api("/api/preview", { resultSetId: data(gallery).resultSetId, providerId: candidate.providerId, exactSelector: candidate.exactSelector });
  const exactImage = (exact.content as Array<Record<string, unknown>>).find((block) => block.type === "image")!;
  assert.equal(data(exact).transportSha256, hash(Buffer.from(String(exactImage.data), "base64")));
  assert.notEqual(data(exact).transportSha256, hash(thumbBytes));

  const exactUrl = await api("/api/preview", { resultSetId: data(deferred).resultSetId, providerId: lazyCard.providerId, exactSelector: lazyCard.exactSelector, delivery: "url" });
  assert.doesNotMatch(JSON.stringify(exactUrl), /data:image|;base64|"type":"image"/u);
  const transport = data(exactUrl);
  assert.match(String(transport.transportSha256), /^[a-f0-9]{64}$/u);
  assert.equal(transport.previewUrl, `/api/thumb/${transport.transportSha256}`);
  const binary = await request(String(transport.previewUrl));
  assert.equal(binary.status, 200);
  assert.equal(binary.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(binary.headers.get("content-type"), transport.transportMime);
  const displayed = hash(new Uint8Array(await binary.arrayBuffer()));
  assert.equal(displayed, transport.transportSha256); assert.notEqual(displayed, hash(thumbBytes));
  const confirmation = { previewChallenge: transport.previewChallenge, confirmedBy: "user", imageLoaded: true };
  assert.equal(code(await api("/api/confirm", { ...confirmation, displayedImageSha256: hash(thumbBytes) })), "preview_display_mismatch");
  const receipt = await api("/api/confirm", { ...confirmation, displayedImageSha256: displayed });
  assert.equal(code(receipt), "preview_confirmed_local"); assert.equal(typeof data(receipt).previewReceipt, "string");

  const item = records(data(await api("/api/library")).items)[0]!;
  assert.equal(item.previewAvailable, true);
  const query = new URLSearchParams({ templateId: String(item.templateId), revisionId: String(item.revisionId), contentDigest: String(item.contentDigest) });
  const libraryThumb = await request(`/api/library-thumb?${query}`);
  assert.equal(libraryThumb.status, 200);
  assert.equal(libraryThumb.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal((await decode(libraryThumb)).width, 480);
  assert.equal((await fetch(`${local.origin}/api/library-thumb?${query}`)).status, 401);
  const missing = await request(`/api/library-thumb?${new URLSearchParams({ templateId: String(item.templateId), revisionId: String(item.revisionId), contentDigest: "0".repeat(64) })}`);
  assert.equal(missing.status, 400);
  assert.equal(missing.headers.get("cache-control"), "no-store");

  const full = await api("/api/gallery", { limit: 12, providerIds: ["org.figureya.module"], thumbnailDelivery: "url" });
  assert.equal(records(data(full).candidates).length, 12);
  // Card images are URLs now; what remains is candidate metadata (about 100 KiB for 12 FigureYa cards).
  assert.doesNotMatch(JSON.stringify(full), /data:image/u);
  assert.ok(Buffer.byteLength(JSON.stringify(full)) < 128 * 1024, `12-card gallery payload: ${Buffer.byteLength(JSON.stringify(full))} bytes`);
  const first = await api("/api/gallery", { limit: 1, providerIds: ["org.figureya.module"], thumbnailDelivery: "url" });
  const next = await api("/api/gallery-page", { resultSetId: data(first).resultSetId, cursor: record(data(first).pagination).nextCursor });
  assert.equal(record(data(next).pagination).pageIndex, 2);
  assert.doesNotMatch(JSON.stringify(next), /data:image/u);
  const lazyFirst = await api("/api/gallery", { query: "volcano", limit: 1, providerIds: ["org.figureya.module"], thumbnailDelivery: "lazy" });
  const firstUrl = lazyCardUrl(lazyFirst);
  const lazyNext = await api("/api/gallery-page", { resultSetId: data(lazyFirst).resultSetId, cursor: record(data(lazyFirst).pagination).nextCursor, thumbnailDelivery: "lazy" });
  assert.equal(record(data(lazyNext).pagination).pageIndex, 2);
  assert.notEqual(lazyCardUrl(lazyNext), firstUrl);
  const added = await api("/api/favorites", { action: "add", resultSetId: data(deferred).resultSetId, candidateId: lazyCard.candidateId });
  const opened = await api("/api/favorites", { action: "open", id: records(added.items)[0]!.id, thumbnailDelivery: "lazy" });
  lazyCardUrl(opened);
  assert.deepEqual(records(data(opened).candidates)[0]!.exactSelector, lazyCard.exactSelector);
});
