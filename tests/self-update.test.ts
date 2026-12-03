import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { zipSync } from "fflate";
import { sha256 } from "../src/digests.ts";
import { createSelfUpdater } from "../src/local/self-update.ts";
import { createClientUpdateChecker, LATEST_RELEASE_URL, RELEASES_URL } from "../src/local/updates.ts";
import { startLocalHttp } from "../src/local/http.ts";
import type { LibraryService } from "../src/library-service.ts";

const old = "1.0.0", version = "1.1.0";
type Runtime = "bundled" | "system";
function payload(v: string, runtimeMode: Runtime) {
  const files: Record<string, Buffer> = { "SFL.exe": Buffer.from(`fake shell ${v}`), "dist/index.js": Buffer.from("fixture (never executed)") };
  if (v === version) {
    files["data/example.bin"] = Buffer.alloc(2 * 1024 * 1024, 47);
    for (let n = 0; n < 16; n++) files[`docs/test-${n}.txt`] = Buffer.from(`sample ${n}`);
  }
  const inventory = Object.entries(files).map(([file, data]) => ({ file, bytes: data.length, sha256: sha256(data) }));
  files["install-manifest.json"] = Buffer.from(JSON.stringify({ schema: "figure-library.local-install.v1", version: v, target: "windows-x64", runtimeMode, files: inventory }));
  return files;
}
async function setup(t: TestContext, runtime: Runtime = "system", installer = false) {
  const tmp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "sfl-update-test-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "SFL"), localAppData = path.join(tmp, "user");
  await fs.mkdir(localAppData);
  for (const [file, data] of Object.entries(payload(old, runtime))) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), data);
  }
  if (installer) for (const ext of ["exe", "dat"]) await fs.writeFile(path.join(root, `unins000.${ext}`), "fake uninstaller");
  const stem = `ScientificFigureLibrary-${version}-windows-x64${runtime === "system" ? "-no-node" : ""}`;
  const name = `${stem}${installer ? "-setup.exe" : ".zip"}`;
  const files = payload(version, runtime);
  const archive = (collection: Record<string, Buffer> = files) => Buffer.from(zipSync(Object.fromEntries(Object.entries(collection).map(([file, data]) => [`${stem}/${file}`, data]))));
  const binary = installer ? Buffer.from("non-executable mock installer") : archive();
  const urls = { payload: `${RELEASES_URL}/download/v${version}/${name}`, checksum: `${RELEASES_URL}/download/v${version}/${name}.sha256` };
  const base = { root, localAppData, platform: "win32" as const, arch: "x64", shell: "windows", version: old, proxy: async () => undefined };
  function source(data: Buffer = binary, digest = sha256(data)) {
    const sum = Buffer.from(`${digest}  ${name}\n`);
    const release = { tag_name: `v${version}`, prerelease: false, draft: false, assets: [
      { name, size: data.length, browser_download_url: urls.payload }, { name: `${name}.sha256`, size: sum.length, browser_download_url: urls.checksum },
    ] };
    const api = async (input: string | URL | Request) => {
      const url = String(input);
      if (url === LATEST_RELEASE_URL) return Response.json(release);
      if (url === urls.checksum) return new Response(sum);
      if (url === urls.payload) return new Response(Buffer.from(data));
      throw new Error(`Unexpected fetch: ${url}`);
    };
    return { release, api };
  }
  return { root, localAppData, base, archive, files, name, stem, source, urls, binary };
}

for (const [runtime, installer] of [["bundled", true], ["bundled", false], ["system", false]] as const) {
  test(`stages ${runtime} ${installer ? "Inno installer" : "portable ZIP"}; does not run payloads or replace live files`, async t => {
    const f = await setup(t, runtime, installer), { api, release } = f.source();
    const updater = createSelfUpdater({ ...f.base, fetch: api });
    const check = createClientUpdateChecker({ currentVersion: old, fetch: api, offer: updater.offer });
    assert.equal((await check()).assetName, f.name);
    assert.deepEqual(await updater.offer(release), { canSelfUpdate: true, assetName: f.name });
    await fs.mkdir(path.join(f.root, ".sfl-update")); // Native helper may have left an empty directory.
    const start = performance.now();
    const job = updater.install(); assert.equal(updater.status().phase, "checking"); assert.equal(job, updater.install());
    const result = await job;
    t.diagnostic(`staged fixture: ${f.binary.length} download bytes, ${installer ? 1 : Object.keys(f.files).length} files, ${installer ? f.binary.length : Object.values(f.files).reduce((sum, file) => sum + file.length, 0)} expanded bytes, ${(performance.now() - start).toFixed(1)} ms`);
    assert.equal(result.phase, "restarting", result.error); assert.equal(result.downloadedBytes, f.binary.length);
    const area = path.join(f.root, ".sfl-update"), ready = JSON.parse(await fs.readFile(path.join(area, "ready.json"), "utf8"));
    assert.equal(ready.schema, "figure-library.pending-update.v1"); assert.equal(ready.version, version);
    assert.equal(await fs.readFile(path.join(f.root, "SFL.exe"), "utf8"), `fake shell ${old}`);
    if (installer) {
      assert.equal(ready.mode, "installer"); assert.equal(ready.setupPath, path.join(f.localAppData, "ScientificFigureLibrary", "updates", version, f.name));
      assert.equal(sha256(await fs.readFile(ready.setupPath)), ready.setupSha256);
    } else {
      assert.equal(ready.mode, "portable"); assert.equal(ready.newFiles.length, Object.keys(f.files).length);
      assert.ok(ready.oldFiles.some((e: { file: string }) => e.file === "install-manifest.json"));
      for (const entry of ready.newFiles) assert.equal(sha256(await fs.readFile(path.join(area, "staged", entry.file))), entry.sha256);
    }
  });
}

test("capability declines wrong platforms, stale version/tag, incomplete Inno, mismatched URLs and duplicate assets", async t => {
  const f = await setup(t, "bundled"), { release } = f.source();
  for (const options of [{ platform: "linux" as const }, { arch: "arm64" }, { shell: "" }, { enabled: false }, { version: "0.8.0" }]) assert.equal(await createSelfUpdater({ ...f.base, ...options }).offer(release), undefined);
  const updater = createSelfUpdater(f.base);
  for (const value of [{ ...release, draft: true }, { ...release, prerelease: true }, { ...release, tag_name: "v1.0.0" }, { ...release, assets: [] }, { ...release, assets: [...release.assets, release.assets[0]] }, { ...release, assets: release.assets.map(e => ({ ...e, browser_download_url: `https://untrusted.test/${e.name}` })) }]) assert.equal(await updater.offer(value), undefined);
  await fs.writeFile(path.join(f.root, "unins000.dat"), "unmatched"); assert.equal(await updater.offer(release), undefined);
});

test("bad checksum, ZIP mismatches, reserved names, duplicates, extra or modified live files leave original and unrelated files alone", async t => {
  const f = await setup(t);
  const variants: Buffer[] = [
    f.archive({ ...f.files, "dist/index.js": Buffer.from("bad") }), f.archive({ ...f.files, "extra": Buffer.from("extra") }),
    ...["../escape", "CON.txt", "CON .txt", "COM¹.cfg", "invalid\u007ffile", "dir\\evil", "bad:ads", "FILE~1", ".sfl-update/new", "sfl.EXE"].map(file => f.archive({ ...f.files, [file]: Buffer.from("invalid") })),
  ];
  for (const [n, zip] of [f.binary, ...variants].entries()) {
    const { api } = f.source(zip, n === 0 ? "0".repeat(64) : sha256(zip));
    assert.equal((await createSelfUpdater({ ...f.base, fetch: api }).install()).phase, "error");
    await assert.rejects(fs.stat(path.join(f.root, ".sfl-update")), { code: "ENOENT" });
  }
  const updater = createSelfUpdater({ ...f.base, fetch: f.source().api });
  await fs.mkdir(path.join(f.root, "data")); await fs.writeFile(path.join(f.root, "data/example.bin"), "mine");
  assert.match((await updater.install()).error!, /覆盖/u); assert.equal(await fs.readFile(path.join(f.root, "data/example.bin"), "utf8"), "mine");
  await fs.writeFile(path.join(f.root, "dist/index.js"), "changed"); assert.match((await updater.install()).error!, /现有安装/u);
});

test("fixed proxy across redirects, streamed progress, cap and timeout failures without fallback", async t => {
  const f = await setup(t, "bundled", true), { api } = f.source();
  const cdn = "https://release-assets.githubusercontent.com/example";
  let writes!: ReadableStreamDefaultController<Uint8Array>, entered!: () => void, calls = 0;
  const started = new Promise<void>(r => { entered = r; });
  const updater = createSelfUpdater({ ...f.base, proxy: async () => { calls++; return "http://127.0.0.1:7897"; }, fetch: async (url, init, snapshot) => {
    assert.equal(snapshot?.proxy, "http://127.0.0.1:7897"); assert.equal(init?.redirect, "manual");
    if (url === f.urls.payload) return new Response(null, { status: 302, headers: { Location: cdn } });
    if (url === cdn) return new Response(new ReadableStream({ start(c) { writes = c; c.enqueue(f.binary.subarray(0, 4)); }, pull() { entered(); } }));
    return api(url);
  } });
  const job = updater.install(); await Promise.race([started, job.then(result => { throw new Error(`download ended before producing a chunk: ${result.error}`); })]); assert.equal(updater.status().phase, "downloading");
  writes.enqueue(f.binary.subarray(4)); writes.close(); assert.equal((await job).phase, "restarting"); assert.equal(calls, 1);
  const second = await setup(t); const big = second.source(); big.release.assets[0]!.size = 101 * 1024 * 1024;
  assert.match((await createSelfUpdater({ ...second.base, proxy: async () => "http://127.0.0.1:7897", fetch: big.api }).install()).error!, /100 MiB/u);
  const timeout = createSelfUpdater({ ...second.base, timeoutMs: 30, fetch: async () => new Promise(() => {}) });
  assert.match((await timeout.install()).error!, /超时/u);
  const remote = second.source(); const visited: string[] = [];
  const blocked = createSelfUpdater({ ...second.base, fetch: async url => { visited.push(String(url)); return url === second.urls.payload ? new Response(null, { status: 302, headers: { Location: "https://another.test/asset" } }) : remote.api(url); } });
  assert.match((await blocked.install()).error!, /非官方/u); assert.ok(!visited.some(u => u.includes("another.test")));
});

test("foreign staging entries, symlinked destinations, and existing installer cache are never overwritten", async t => {
  const f = await setup(t), area = path.join(f.root, ".sfl-update"); await fs.mkdir(area); await fs.writeFile(path.join(area, "notes"), "mine");
  const updater = createSelfUpdater({ ...f.base, fetch: f.source().api }); assert.equal((await updater.install()).phase, "error"); assert.equal(await fs.readFile(path.join(area, "notes"), "utf8"), "mine");
  await fs.rm(area, { recursive: true });
  await fs.symlink(f.localAppData, area, process.platform === "win32" ? "junction" : "dir");
  assert.equal((await updater.install()).phase, "error"); assert.deepEqual(await fs.readdir(f.localAppData), []);
  const installed = await setup(t, "bundled", true), existing = path.join(installed.localAppData, "ScientificFigureLibrary", "updates", version); await fs.mkdir(existing, { recursive: true });
  await fs.writeFile(path.join(existing, installed.name), "old installer");
  assert.equal((await createSelfUpdater({ ...installed.base, fetch: installed.source().api }).install()).phase, "error");
  assert.equal(await fs.readFile(path.join(existing, installed.name), "utf8"), "old installer");
});

test("HTTP status/install require local auth, reject caller-controlled paths, acknowledge a running job and return conflict on replay", async t => {
  const f = await setup(t), source = f.source();
  let resolve!: (value: Response) => void;
  const gate = new Promise<Response>(r => { resolve = r; });
  const updater = createSelfUpdater({ ...f.base, fetch: async url => url === LATEST_RELEASE_URL ? gate : source.api(url) });
  const service = { close: async () => {} } as unknown as LibraryService;
  const client = await startLocalHttp({ service, selfUpdater: updater }); t.after(() => client.close());
  const route = client.origin + "/api/updates/";
  const headers = { Authorization: `Bearer ${client.token}`, "Content-Type": "application/json" };
  assert.equal((await fetch(route + "status")).status, 401);
  assert.equal((await fetch(route + "install", { method: "POST", body: "{}" })).status, 401);
  assert.equal((await fetch(route + "install", { method: "POST", headers, body: '{"url":"https://other.test"}' })).status, 400);
  const accepted = await fetch(route + "install", { method: "POST", headers, body: "{}" }); assert.equal(accepted.status, 202); assert.equal((await accepted.json()).phase, "checking");
  assert.equal((await fetch(route + "install", { method: "POST", headers, body: "{}" })).status, 409);
  const done = updater.install(); resolve(Response.json({ ...source.release, draft: true })); assert.equal((await done).phase, "error");
  assert.equal((await (await fetch(route + "status", { headers })).json()).phase, "error");
  const stop = await startLocalHttp({ service, selfUpdater: updater, allowShutdown: false }); t.after(() => stop.close());
  assert.equal((await fetch(stop.origin + "/api/updates/install", { method: "POST", headers: { Authorization: `Bearer ${stop.token}` }, body: "{}" })).status, 403);
});


test("an installer cannot take over a directory containing personal files or a version slot left by someone else", async t => {
  const f = await setup(t, "bundled", true);
  const userFile = path.join(f.root, "dist", "my-note.txt"); await fs.writeFile(userFile, "personal");
  const result = await createSelfUpdater({ ...f.base, fetch: f.source().api }).install();
  assert.equal(result.phase, "error"); assert.match(result.error!, /非安装包文件/u);
  assert.equal(await fs.readFile(userFile, "utf8"), "personal");
  await assert.rejects(fs.stat(path.join(f.root, ".sfl-update", "ready.json")), { code: "ENOENT" });
});

test("body overrun, forged local headers, excessive expansion and truncated CDN hops never publish ready", async t => {
  const f = await setup(t);
  const invalid = Buffer.from(f.binary); invalid[30] = invalid[30]! ^ 32; // local member name differs from central name
  const oversized = Buffer.from(f.binary); const central = oversized.readUInt32LE(oversized.length - 6); oversized.writeUInt32LE(210 * 1024 * 1024, central + 24);
  for (const zip of [invalid, oversized]) assert.equal((await createSelfUpdater({ ...f.base, fetch: f.source(zip).api }).install()).phase, "error");
  let redirects = 0;
  const source = f.source();
  const hopping = createSelfUpdater({ ...f.base, fetch: async url => {
    if (url === f.urls.payload || String(url).startsWith("https://release-assets.githubusercontent.com/")) { redirects++; return new Response(null, { status: 302, headers: { Location: `https://release-assets.githubusercontent.com/${redirects}` } }); }
    return source.api(url);
  } });
  assert.equal((await hopping.install()).phase, "error"); assert.equal(redirects, 5);
  const growing = createSelfUpdater({ ...f.base, fetch: async url => url === f.urls.payload ? new Response(Buffer.alloc(f.binary.length + 1)) : source.api(url) });
  assert.equal((await growing.install()).phase, "error"); await assert.rejects(fs.lstat(path.join(f.root, ".sfl-update")), { code: "ENOENT" });
});
