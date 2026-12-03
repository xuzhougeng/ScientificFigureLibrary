import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";
import { z } from "zod";
import { sha256 } from "../digests.ts";
import { assertPortableFilesystemSegment } from "../library-runtime.ts";
import { networkProxySnapshot } from "../network-access.ts";
import { fetchWithOptionalProxy } from "../proxy-fetch.ts";
import { VERSION } from "../version.ts";
import { isNewerStableVersion, LATEST_RELEASE_URL, RELEASES_URL } from "./updates.ts";

const MiB = 1024 * 1024, PACKAGE_CAP = 140 * MiB, FILE_CAP = 200 * MiB, EXPANDED_CAP = 512 * MiB;
const MANIFEST = "install-manifest.json", AREA = ".sfl-update", SCHEMA = "figure-library.pending-update.v1";
const inflate = promisify(inflateRaw);
const entrySchema = z.object({ file: z.string().min(1).max(768), bytes: z.number().int().min(0).max(FILE_CAP), sha256: z.string().regex(/^[0-9a-f]{64}$/u) }).strict();
type Entry = z.infer<typeof entrySchema>;
const manifestSchema = z.object({ schema: z.literal("figure-library.local-install.v1"), target: z.literal("windows-x64"), version: z.string(), runtimeMode: z.enum(["bundled", "system"]), files: z.array(entrySchema).min(1).max(8192) });
type Mode = "installer" | "portable";
export type UpdateState = { phase: "idle" | "checking" | "downloading" | "verifying" | "installing" | "restarting" | "error"; downloadedBytes: number; totalBytes: number; message: string; error?: string };
type Options = { root?: string; localAppData?: string; shell?: string; platform?: NodeJS.Platform; arch?: string; version?: string; fetch?: typeof fetchWithOptionalProxy; proxy?: typeof networkProxySnapshot; timeoutMs?: number; enabled?: boolean };

function reject(message: string): never { throw new Error(message); }
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";
async function statMaybe(file: string) { try { return await fs.lstat(file); } catch (e) { if (missing(e)) return undefined; throw e; } }
// Check parents before accessing a child (including the root itself). Never follow a junction.
async function checkParents(dir: string, create = false) {
  const absolute = path.resolve(dir), base = path.parse(absolute).root;
  if (process.platform === "win32" && (!/^[A-Za-z]:\\$/u.test(base) || absolute.slice(base.length).split(path.sep).some(part => part.includes("~") || /[. ]$/u.test(part)))) reject("更新必须使用本机磁盘中的完整路径。");
  let current = base;
  for (const part of absolute.slice(base.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let st = await statMaybe(current);
    if (!st && create) { try { await fs.mkdir(current); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } st = await fs.lstat(current); }
    if (!st) return false;
    if (st.isSymbolicLink() || !st.isDirectory()) reject("更新路径必须使用真实目录，不可经过链接。");
  }
  return true;
}
async function regular(file: string) {
  if (!await checkParents(path.dirname(file))) return undefined;
  const st = await statMaybe(file);
  if (st && (!st.isFile() || st.isSymbolicLink())) reject("更新文件不是普通文件。");
  return st;
}
function safeName(file: string) {
  const parts = file.split("/");
  if (Buffer.byteLength(file, "utf8") > 768 || parts.length > 32 || /^(?:\.sfl-update|unins\d+\.(?:exe|dat|msg))(?:\/|$)/iu.test(file)) reject("无效的更新文件路径。");
  for (const part of parts) {
    assertPortableFilesystemSegment(part);
    if (part.length > 200 || part.includes("~") || part.includes("\u007f") || /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9¹²³])$/iu.test(part.split(".")[0]!.trimEnd())) reject("更新文件含 Windows 保留名称。");
  }
}
function ensureDistinct(names: string[]) {
  const seen = new Map<string, string>(), files = new Set<string>();
  for (const name of names) {
    safeName(name);
    let prefix = "";
    for (const part of name.split("/")) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const key = prefix.toUpperCase();
      if ((seen.has(key) && seen.get(key) !== prefix) || files.has(key) || (prefix === name && seen.has(key))) reject("更新清单存在重复名称或文件与目录冲突。");
      seen.set(key, prefix);
      if (prefix === name) files.add(key);
    }
  }
}
function manifest(raw: Buffer, version: string) {
  if (raw.length > 4 * MiB) reject("更新清单过大。");
  const parsed = manifestSchema.parse(JSON.parse(raw.toString("utf8")));
  if (parsed.version !== version || parsed.files.reduce((n, f) => n + f.bytes, 0) > EXPANDED_CAP || !parsed.files.some(f => f.file === "SFL.exe" && f.bytes > 0)) reject("安装清单与发行版本或启动器不匹配。");
  ensureDistinct([...parsed.files.map(f => f.file), MANIFEST]);
  return { runtimeMode: parsed.runtimeMode, files: [...parsed.files, { file: MANIFEST, bytes: raw.length, sha256: sha256(raw) }] };
}
async function installed(root: string, version: string) {
  if (version.length > 64 || !/^\d+\.\d+\.\d+$/u.test(version)) reject("此安装不是稳定版本，请手动更新。");
  if (!await checkParents(root) || root === path.parse(root).root) reject("缺少本地客户端安装目录。");
  await fs.access(root, constants.W_OK);
  const marker = path.join(root, MANIFEST), info = await regular(marker);
  if (!info || info.size > 4 * MiB) reject("无可用的安装清单。");
  const parsed = manifest(await fs.readFile(marker), version);
  const exe = await regular(path.join(root, "SFL.exe"));
  if (!exe || exe.size !== parsed.files.find(f => f.file === "SFL.exe")!.bytes) reject("安装启动器与清单不符。");
  const markers = (await fs.readdir(root)).filter(n => /^unins\d{3}\.(?:exe|dat)$/iu.test(n));
  for (const name of markers) {
    const st = await regular(path.join(root, name));
    const mate = name.toLowerCase().replace(/\.(exe|dat)$/u, (_, ext: string) => ext === "exe" ? ".dat" : ".exe");
    if (!st?.size || !markers.some(n => n.toLowerCase() === mate)) reject("缺少配套的卸载程序或安装记录，请手动更新。");
  }
  if (markers.length && parsed.runtimeMode !== "bundled") reject("不支持此安装包组合。");
  return { ...parsed, mode: (markers.length ? "installer" : "portable") as Mode };
}
function assetsFor(raw: unknown, current: string, local: Awaited<ReturnType<typeof installed>>) {
  const value = z.object({ tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/u).max(65), draft: z.literal(false), prerelease: z.literal(false), assets: z.array(z.unknown()).max(1000) }).parse(raw);
  const version = value.tag_name.slice(1);
  if (!isNewerStableVersion(version, current)) reject("没有可安装的更新版本。");
  const name = `ScientificFigureLibrary-${version}-windows-x64${local.mode === "installer" ? "-setup.exe" : local.runtimeMode === "system" ? "-no-node.zip" : ".zip"}`;
  function select(wanted: string, cap: number) {
    const matches = value.assets.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object" && (entry as Record<string, unknown>).name === wanted);
    const url = `${RELEASES_URL}/download/${value.tag_name}/${wanted}`;
    const size = matches[0]?.size;
    if (matches.length !== 1 || matches[0]?.browser_download_url !== url || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > cap) reject("官方发布缺少匹配的更新包或校验文件。");
    return { url, size };
  }
  return { version, name, binary: select(name, PACKAGE_CAP), checksum: select(`${name}.sha256`, 2048) };
}

// A narrow reader for exactly the format emitted by package-local-client: regular
// store/deflate members, no descriptors, ZIP64, extra fields or archive comments.
// Inspect both headers before expanding a single member; cap actual inflater output.
function windowsZip(data: Buffer, prefix: string) {
  const end = data.length - 22;
  if (end < 0 || data.readUInt32LE(end) !== 0x06054b50 || data.readUInt32LE(end + 4) !== 0 || data.readUInt16LE(end + 20) !== 0) reject("不支持的更新 ZIP 尾部。");
  const count = data.readUInt16LE(end + 10), central = data.readUInt32LE(end + 16);
  if (!count || count > 8193 || count !== data.readUInt16LE(end + 8) || central + data.readUInt32LE(end + 12) !== end) reject("更新 ZIP 目录无效。");
  const members = new Map<string, { start: number; stop: number; bytes: number; method: number }>();
  let c = central, nextLocal = 0, total = 0;
  for (let i = 0; i < count; i++) {
    if (c + 46 > end || data.readUInt32LE(c) !== 0x02014b50) reject("更新 ZIP 目录条目无效。");
    const flags = data.readUInt16LE(c + 8), method = data.readUInt16LE(c + 10), packed = data.readUInt32LE(c + 20), bytes = data.readUInt32LE(c + 24);
    const length = data.readUInt16LE(c + 28), offset = data.readUInt32LE(c + 42), attrs = data.readUInt32LE(c + 38);
    const kind = (attrs >>> 16) & 0xf000;
    if ((flags & ~0x806) || ![0, 8].includes(method) || (kind !== 0 && kind !== 0x8000) || (attrs & 0x410) || data.readUInt32LE(c + 30) || data.readUInt16LE(c + 34) || offset !== nextLocal || c + 46 + length > end || bytes > FILE_CAP || (total += bytes) > EXPANDED_CAP) reject("ZIP 含不支持的条目或超过解包限制。");
    const encoded = data.subarray(c + 46, c + 46 + length), name = new TextDecoder("utf-8", { fatal: true }).decode(encoded);
    if (!name.startsWith(`${prefix}/`) || offset + 30 + length > central || data.readUInt32LE(offset) !== 0x04034b50 || data.readUInt16LE(offset + 6) !== flags || data.readUInt16LE(offset + 8) !== method || data.readUInt32LE(offset + 14) !== data.readUInt32LE(c + 16) || data.readUInt32LE(offset + 18) !== packed || data.readUInt32LE(offset + 22) !== bytes || data.readUInt16LE(offset + 26) !== length || data.readUInt16LE(offset + 28) || !data.subarray(offset + 30, offset + 30 + length).equals(encoded)) reject("更新 ZIP 本地文件头与目录不符。");
    const start = offset + 30 + length, file = name.slice(prefix.length + 1);
    safeName(file);
    nextLocal = start + packed;
    if (nextLocal > central || members.has(file)) reject("更新 ZIP 重复或越界。");
    members.set(file, { start, stop: nextLocal, bytes, method });
    c += 46 + length;
  }
  if (c !== end || nextLocal !== central) reject("更新 ZIP 存在未声明内容。");
  ensureDistinct([...members.keys()]);
  return { members, read: async (file: string, limit: number) => {
    const e = members.get(file);
    if (!e || e.bytes > limit) reject("更新 ZIP 文件缺失或过大。");
    const compressed = data.subarray(e.start, e.stop);
    const value = e.method === 0 ? compressed : await inflate(compressed, { maxOutputLength: Math.max(e.bytes, 1) });
    if (value.length !== e.bytes) reject("更新 ZIP 展开大小不匹配。");
    return value;
  } };
}

class StageFiles {
  // Record only entries created by this attempt. Cleanup never recursively
  // removes a tree which may now contain someone else's recovery data.
  private entries: Array<{ file: string; dir: boolean; dev: bigint; ino: bigint }> = [];
  async directory(file: string) {
    if (!await checkParents(path.dirname(file))) reject("更新暂存目录的父目录不存在。");
    await fs.mkdir(file); // EEXIST is a conflict, not permission to replace a previous transaction
    await this.track(file, true);
  }
  private async track(file: string, dir: boolean) {
    const st = await fs.lstat(file, { bigint: true });
    this.entries.push({ file, dir, dev: st.dev, ino: st.ino });
  }
  async output(file: string) {
    if (!await checkParents(path.dirname(file))) reject("更新暂存目录不存在。");
    const handle = await fs.open(file, "wx", 0o600);
    try { await this.track(file, false); return handle; } catch (e) { await handle.close(); throw e; }
  }
  async write(file: string, data: Buffer | string) {
    const handle = await this.output(file);
    try { await handle.writeFile(data); } finally { await handle.close(); }
  }
  async cleanup() {
    for (const e of this.entries.reverse()) {
      try {
        if (!await checkParents(path.dirname(e.file))) continue;
        const st = await fs.lstat(e.file, { bigint: true });
        if (st.isSymbolicLink() || st.dev !== e.dev || st.ino !== e.ino) continue;
        if (e.dir) await fs.rmdir(e.file); else await fs.unlink(e.file);
      } catch { /* Leave unfamiliar/non-empty entries for manual recovery. */ }
    }
  }
}
const redirectHosts = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);
async function transfer(input: { url: string; metadata?: boolean; size?: number; cap: number; fetcher: typeof fetchWithOptionalProxy; proxy: string | undefined; signal: AbortSignal; sink?(chunk: Uint8Array): Promise<void> }) {
  let url = input.url;
  for (let hop = 0; hop <= 4; hop++) {
    const { signal } = input;
    signal.throwIfAborted();
    let abortFetch!: () => void;
    const deadline = new Promise<never>((_, reject) => {
      abortFetch = () => reject(signal.reason);
      signal.addEventListener("abort", abortFetch, { once: true });
    });
    const response = await Promise.race([deadline, input.fetcher(url, { redirect: "manual", signal: input.signal, headers: { Accept: input.metadata ? "application/vnd.github+json" : "application/octet-stream", "Accept-Encoding": "identity", "User-Agent": `ScientificFigureLibrary/${VERSION}` } }, { proxy: input.proxy })]).finally(() => signal.removeEventListener("abort", abortFetch));
    if (response.redirected || (response.url && response.url !== url)) { await response.body?.cancel(); reject("更新下载出现未授权的重定向。"); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (input.metadata || hop === 4 || !location) reject("更新下载重定向无效。");
      const next = new URL(location, url);
      if (next.protocol !== "https:" || next.port || next.username || next.password || next.hash || !redirectHosts.has(next.hostname)) reject("更新下载被重定向到非官方地址。");
      url = next.href; continue;
    }
    const length = response.headers.get("content-length");
    if (response.status !== 200 || !response.body || (length !== null && (!/^\d+$/u.test(length) || Number(length) > input.cap || (input.size !== undefined && Number(length) !== input.size)))) {
      await response.body?.cancel(); reject("更新下载失败或响应大小不匹配。");
    }
    const reader = response.body.getReader(), parts: Buffer[] = [];
    let total = 0;
    const abort = () => { void reader.cancel().catch(() => undefined); };
    input.signal.addEventListener("abort", abort, { once: true });
    try {
      while (true) {
        input.signal.throwIfAborted();
        const next = await reader.read();
        if (next.done) break;
        total += next.value.length;
        if (total > input.cap || (input.size !== undefined && total > input.size)) reject("更新下载超过大小限制。");
        if (input.sink) await input.sink(next.value); else parts.push(Buffer.from(next.value));
      }
      input.signal.throwIfAborted();
      if (input.size !== undefined && total !== input.size) reject("更新包下载不完整。");
      return Buffer.concat(parts);
    } finally { input.signal.removeEventListener("abort", abort); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
  return reject("更新下载重定向次数过多。");
}

async function verifyOld(root: string, files: Entry[]) {
  for (const e of files) {
    const name = path.join(root, e.file), st = await regular(name);
    if (!st || st.size !== e.bytes) reject("现有安装文件已修改或缺失，请手动更新。");
    const hash = createHash("sha256"), handle = await fs.open(name, "r");
    try { for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk); } finally { await handle.close(); }
    if (hash.digest("hex") !== e.sha256) reject("现有安装文件校验失败，请手动更新。");
  }
}
// Inno may replace dedicated payload directories recursively. Never launch a
// silent installer from a non-dedicated tree: unknown entries belong to the user.
async function verifyInstallerTree(root: string, files: Entry[]) {
  const known = new Set(files.map(entry => entry.file)), dirs = new Set<string>();
  for (const name of known) {
    for (let i = name.indexOf("/"); i !== -1; i = name.indexOf("/", i + 1)) dirs.add(name.slice(0, i));
  }
  async function walk(dir: string, prefix: string) {
    if (!await checkParents(dir)) reject("安装目录已变化。");
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      if (relative === AREA && item.isDirectory()) {
        const area = path.join(root, AREA);
        if (!await checkParents(area) || (await fs.readdir(area)).join() !== "pending.lock") reject("更新暂存目录包含不属于本次操作的文件。");
        continue;
      }
      if (item.isDirectory() && dirs.has(relative)) await walk(path.join(dir, item.name), relative);
      else if (!item.isFile() || (!known.has(relative) && !/^unins\d{3}\.(exe|dat|msg)$/iu.test(relative))) reject("安装目录中有非安装包文件，已停止自动更新，请先移出个人文件。");
    }
  }
  await verifyOld(root, files);
  await walk(root, "");
}
async function preparePortable(opts: { root: string; zip: Buffer; asset: string; version: string; local: Awaited<ReturnType<typeof installed>>; stage: StageFiles; area: string }) {
  const { root, local, stage, area } = opts;
  const zip = windowsZip(opts.zip, opts.asset.slice(0, -4));
  const next = manifest(await zip.read(MANIFEST, 4 * MiB), opts.version);
  if (next.runtimeMode !== local.runtimeMode || next.files.length !== zip.members.size || next.files.some(f => zip.members.get(f.file)?.bytes !== f.bytes)) reject("更新 ZIP 内容与指定版本的安装清单不完全一致。");
  const oldNames = new Set(local.files.map(f => f.file));
  ensureDistinct([...new Set([...oldNames, ...next.files.map(f => f.file)])]);
  await verifyOld(root, local.files);
  for (const entry of next.files) {
    const prior = oldNames.has(entry.file);
    const existing = await regular(path.join(root, entry.file));
    if (!prior && existing) reject("更新将覆盖不属于本安装的文件，已停止。");
  }
  const staged = path.join(area, "staged"); await stage.directory(staged);
  const dirs = new Set([staged]);
  for (const entry of next.files) {
    const data = await zip.read(entry.file, entry.bytes);
    if (sha256(data) !== entry.sha256) reject("更新包内文件 SHA-256 校验不符。");
    let parent = staged;
    for (const part of entry.file.split("/").slice(0, -1)) {
      parent = path.join(parent, part);
      if (!dirs.has(parent)) { await stage.directory(parent); dirs.add(parent); }
    }
    await stage.write(path.join(staged, entry.file), data);
  }
  return { schema: SCHEMA, mode: "portable", version: opts.version, oldFiles: local.files, newFiles: next.files };
}

export function createSelfUpdater(options: Options = {}) {
  const root = path.resolve(options.root ?? path.join(import.meta.dirname, "..")); // bundled dist/index.js
  const current = options.version ?? VERSION;
  const supported = options.enabled !== false && (options.platform ?? process.platform) === "win32" && (options.arch ?? process.arch) === "x64" && (options.shell ?? process.env.SFL_DESKTOP_SHELL) === "windows";
  let state: UpdateState = { phase: "idle", downloadedBytes: 0, totalBytes: 0, message: "" };
  const status = () => ({ ...state });
  let pending: Promise<UpdateState> | undefined;
  async function inspect() {
    if (!supported) reject("当前客户端不支持自动更新，请从官方发布页下载。");
    const local = await installed(root, current);
    if (local.mode === "installer") {
      const base = options.localAppData ?? process.env.LOCALAPPDATA;
      if (!base || !path.isAbsolute(base) || !await checkParents(base)) reject("缺少安全的用户本地更新目录。");
      await fs.access(base, constants.W_OK);
    }
    const area = path.join(root, AREA);
    if (await statMaybe(area) && (!await checkParents(area) || (await fs.readdir(area)).length)) reject("存在未完成的更新暂存，请先检查安装目录，不会覆盖已有数据。");
    return local;
  }
  async function offer(raw: unknown): Promise<{ canSelfUpdate: true; assetName: string } | undefined> {
    try {
      const local = await inspect(), pair = assetsFor(raw, current, local);
      if (local.mode === "installer") {
        const dir = path.join(options.localAppData ?? process.env.LOCALAPPDATA!, "ScientificFigureLibrary", "updates", pair.version);
        if (await checkParents(dir)) return undefined;
      }
      return { canSelfUpdate: true, assetName: pair.name };
    }
    catch { return undefined; }
  }
  async function run() {
    const stage = new StageFiles(), controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("更新下载超时，请检查网络后重试。")), options.timeoutMs ?? 180_000);
    state = { phase: "checking", downloadedBytes: 0, totalBytes: 0, message: "正在确认 Windows 安装类型和最新稳定版本…" };
    try {
      const local = await inspect();
      const proxy = await (options.proxy ?? networkProxySnapshot)();
      const network = { fetcher: options.fetch ?? fetchWithOptionalProxy, proxy, signal: controller.signal };
      const metadata = await transfer({ ...network, url: LATEST_RELEASE_URL, metadata: true, cap: 2 * MiB });
      const pair = assetsFor(JSON.parse(metadata.toString("utf8")), current, local);
      if (proxy && pair.binary.size > 100 * MiB) reject("此更新包超过代理传输的 100 MiB 限制。请从官方发布页手动下载。");
      const checksum = await transfer({ ...network, ...pair.checksum, cap: 2048 });
      const match = /^([a-f0-9]{64}) [ *]([^\r\n]+)\r?\n?$/u.exec(checksum.toString("utf8"));
      if (!match || match[2] !== pair.name) reject("官方 SHA-256 文件未指定匹配的安装包。");
      const area = path.join(root, AREA);
      if (!await statMaybe(area)) await stage.directory(area);
      else if (!await checkParents(area) || (await fs.readdir(area)).length) reject("暂存目录不为空，已停止更新。");
      // Shared across HTTP server instances: an empty native recovery directory
      // can be reused, but only the owner of this exclusive claim may stage.
      const claim = path.join(area, "pending.lock"); await stage.write(claim, "staging");
      let download = path.join(area, "package.zip");
      if (local.mode === "installer") {
        const base = options.localAppData ?? process.env.LOCALAPPDATA;
        if (!base || !path.isAbsolute(base)) reject("未找到用户本地更新目录。");
        const parent = path.join(base, "ScientificFigureLibrary", "updates"); await checkParents(parent, true);
        const dir = path.join(parent, pair.version); await stage.directory(dir);
        download = path.join(dir, pair.name);
      }
      state = { phase: "downloading", totalBytes: pair.binary.size, downloadedBytes: 0, message: "正在下载已匹配的官方更新包…" };
      const handle = await stage.output(download), hash = createHash("sha256");
      try { await transfer({ ...network, ...pair.binary, cap: PACKAGE_CAP, sink: async chunk => { await handle.writeFile(chunk); hash.update(chunk); state.downloadedBytes += chunk.byteLength; } }); }
      finally { await handle.close(); }
      state.phase = "verifying"; state.message = "正在校验更新包和安装清单…";
      const digest = hash.digest("hex");
      if (digest !== match[1]) reject("下载的更新包 SHA-256 不匹配，原安装未修改。");
      const info = await regular(download);
      if (info?.size !== pair.binary.size) reject("下载后更新文件已变化。");
      let ready;
      if (local.mode === "portable") {
        const data = await fs.readFile(download);
        if (sha256(data) !== digest) reject("暂存的 ZIP 已变化。");
        ready = await preparePortable({ root, area, local, zip: data, stage, asset: pair.name, version: pair.version });
        if (!await checkParents(area)) reject("暂存目录消失。");
        await fs.unlink(download);
      } else {
        await verifyInstallerTree(root, local.files);
        ready = { schema: SCHEMA, mode: "installer", version: pair.version, setupPath: download, setupSha256: digest };
      }
      controller.signal.throwIfAborted();
      state.phase = "installing"; state.message = "正在向桌面启动器提交已校验的更新…";
      // Link a complete file without replacing any pre-existing ready marker.
      const temp = path.join(area, "ready.tmp");
      const description = JSON.stringify(ready);
      if (Buffer.byteLength(description) > 8 * MiB) reject("更新交接清单超过启动器限制。");
      await stage.write(temp, description);
      if (!await checkParents(area)) reject("暂存目录消失。");
      await fs.link(temp, path.join(area, "ready.json"));
      await fs.unlink(temp).catch(() => undefined);
      await fs.unlink(claim).catch(() => undefined);
      state.phase = "restarting"; state.message = "已准备更新，桌面客户端即将重启。";
    } catch (error) {
      await stage.cleanup();
      const detail = controller.signal.aborted ? "更新操作超时，请检查网络后重试。" : error instanceof z.ZodError ? "发行信息或安装清单无效，请从官方发布页手动更新。" : error instanceof Error ? error.message : "更新失败。";
      state.phase = "error"; state.error = state.message = detail.slice(0, 300);
    } finally { clearTimeout(timer); }
    return status();
  }
  return { offer, status, busy: () => !!pending || state.phase === "restarting", install() {
    if (pending) return pending;
    if (state.phase === "restarting") return Promise.resolve(status());
    pending = run().finally(() => { pending = undefined; });
    return pending;
  } };
}
