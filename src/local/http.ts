import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { integrationGuide, localConnection } from "./integrations.ts";
import { createSelfUpdater } from "./self-update.ts";
import { createClientUpdateChecker } from "./updates.ts";
import { VERSION } from "../version.ts";
import { createLibraryService, type LibraryService } from "../library-service.ts";
import { inspectNetworkAccess, loadNetworkAccess, saveNetworkAccess } from "../network-access.ts";
import { testNetworkAccess } from "../network-probe.ts";
import { pickLocalDirectory } from "./pick-directory.ts";

const BODY_LIMIT = 1024 * 1024;
const UPLOAD_LIMIT = 32 * 1024 * 1024;
const UPLOAD_TOTAL_LIMIT = 256 * 1024 * 1024;
const LOCAL_TOOLS = new Set([
  "figure_library_get_skill", "figure_library_source_status", "figure_library_search", "figure_library_search_page",
  "figure_library_get_candidate_images", "figure_library_describe", "figure_library_review_open",
  "figure_library_preview_working_revision", "figure_library_template_history", "figure_library_diff_revisions",
  "figure_library_plan_bind_global", "figure_library_apply_bind_global",
  "figure_library_plan_bind_workspace", "figure_library_apply_bind_workspace",
  "figure_library_plan_working_revision", "figure_library_apply_working_revision",
  "figure_library_plan_review_gate_update", "figure_library_apply_review_gate_update",
  "figure_library_plan_publish_working_revision", "figure_library_apply_publish_working_revision",
  "figure_library_plan_discard_working_revision", "figure_library_apply_discard_working_revision",
  "figure_library_plan_restore_release", "figure_library_apply_restore_release",
  "figure_library_plan_materialize", "figure_library_apply_materialize",
  "figure_library_list_provider_sources", "figure_library_plan_provider_source_change", "figure_library_apply_provider_source_change",
]);
const CallInput = z.object({
  name: z.string(), arguments: z.record(z.string(), z.unknown()).optional().default({}),
  approval: z.object({ planDigest: z.string().regex(/^[a-f0-9]{64}$/u), confirmedBy: z.literal("user") }).optional(),
}).strict();

function matches(secret: string, value: string | undefined) {
  if (!value) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(value);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function readBody(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const raw of request) {
    const chunk = Buffer.from(raw);
    size += chunk.length;
    if (size > limit) throw new Error("Request body exceeds the allowed size");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Thumbnail URLs name exact bytes (content hash or exact content digest), so they never change.
function image(response: ServerResponse, thumbnail: { bytes: Uint8Array; mimeType: string } | undefined) {
  if (!thumbnail) return json(response, 404, { error: "Thumbnail unavailable" });
  response.writeHead(200, {
    "Content-Type": thumbnail.mimeType,
    "Content-Length": thumbnail.bytes.byteLength,
    "Cache-Control": "private, max-age=31536000, immutable",
  });
  response.end(thumbnail.bytes);
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

export async function startLocalHttp(options: {
  service?: LibraryService;
  htmlPath?: string;
  port?: number;
  allowShutdown?: boolean;
  updateChecker?: ReturnType<typeof createClientUpdateChecker>;
  selfUpdater?: ReturnType<typeof createSelfUpdater>;
} = {}) {
  const service = options.service ?? await createLibraryService();
  const updater = options.selfUpdater ?? createSelfUpdater({ enabled: options.allowShutdown !== false });
  const checkUpdates = options.updateChecker ?? createClientUpdateChecker({ offer: updater.offer });
  const token = randomBytes(32).toString("base64url");
  const cookieName = `sfl_${randomBytes(8).toString("hex")}`;
  const tickets = new Map<string, number>();
  const uploads = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-local-intake-"));
  let uploadBytes = 0;
  let origin = "";
  let closing = false;
  const htmlPath = options.htmlPath ?? path.resolve(import.meta.dirname, "local-app.html");
  // Only the two fixed application assets are registered in this per-server cache.
  const assets = new Map<string, { mtimeMs: number; bytes: Buffer }>();
  async function readCachedAsset(file: string) {
    const stat = await fs.stat(file);
    const cached = assets.get(file);
    if (cached?.mtimeMs === stat.mtimeMs && cached.bytes.length === stat.size) return cached.bytes;
    const bytes = await fs.readFile(file);
    assets.set(file, { mtimeMs: stat.mtimeMs, bytes });
    return bytes;
  }
  const http = createServer((request, response) => { void handle(request, response); });
  const authorized = (request: IncomingMessage) => {
    const bearer = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7) : undefined;
    const cookie = request.headers.cookie?.split(";").map((item) => item.trim()).find((item) => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    return matches(token, bearer) || matches(token, cookie);
  };
  const close = async () => {
    if (closing) return;
    closing = true;
    await new Promise<void>((resolve, reject) => {
      http.close((error) => error ? reject(error) : resolve());
      http.closeIdleConnections();
    });
    await service.close();
    await fs.rm(uploads, { recursive: true, force: true });
  };
  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (closing) return json(response, 503, { error: "Client is shutting down" });
      if (request.headers.host !== new URL(origin).host ||
          (request.headers.origin && request.headers.origin !== origin) ||
          request.headers["sec-fetch-site"] === "cross-site") {
        return json(response, 403, { error: "This local client accepts only its own origin" });
      }
      const url = new URL(request.url ?? "/", origin);
      if (url.pathname === "/" && request.method === "GET") {
        const html = await readCachedAsset(htmlPath);
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(html);
        return;
      }
      if (url.pathname === "/favicon.svg" && request.method === "GET") {
        const icon = await readCachedAsset(path.resolve(import.meta.dirname, "../assets/brand/sfl-favicon.svg"));
        response.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" });
        response.end(icon);
        return;
      }
      if (url.pathname === "/api/connect" && request.method === "POST") {
        const { ticket } = z.object({ ticket: z.string().max(100) }).strict().parse(JSON.parse((await readBody(request, BODY_LIMIT)).toString()));
        const expires = tickets.get(ticket);
        tickets.delete(ticket);
        if (!expires || expires < Date.now()) return json(response, 401, { error: "Open the client again to obtain a new connection" });
        response.setHeader("Set-Cookie", `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/`);
        return json(response, 200, { version: VERSION, canShutdown: options.allowShutdown !== false });
      }
      if (!authorized(request)) return json(response, 401, { error: "Local client authentication required" });
      if (request.method === "GET" && url.pathname === "/api/updates/status") return json(response, 200, updater.status());
      if (request.method === "GET" && url.pathname === "/api/bootstrap") {
        return json(response, 200, { version: VERSION, canShutdown: options.allowShutdown !== false, ...await service.local.bootstrap() });
      }
      if (request.method === "GET" && url.pathname === "/api/state") {
        return json(response, 200, { version: VERSION, canShutdown: options.allowShutdown !== false });
      }
      if (request.method === "GET" && url.pathname === "/api/connection") {
        return json(response, 200, localConnection({ node: process.execPath, server: path.resolve(import.meta.dirname, "index.js") }));
      }
      if (request.method === "GET" && url.pathname === "/api/integrations") return json(response, 200, integrationGuide({ server: path.resolve(import.meta.dirname, "index.js") }));
      if (request.method === "GET" && url.pathname === "/api/custom-tags") return json(response, 200, await service.local.customTags());
      if (request.method === "GET" && url.pathname === "/api/favorites") return json(response, 200, await service.local.favorites());
      if (request.method === "GET" && url.pathname === "/api/library") return json(response, 200, await service.local.library());
      if (request.method === "GET" && url.pathname === "/api/preview-cache") return json(response, 200, await service.local.previewCache());
      if (request.method === "GET" && url.pathname === "/api/gallery-cache/tasks") return json(response, 200, await service.local.galleryCacheTasks());
      if (request.method === "GET" && url.pathname === "/api/gallery-cache/status") return json(response, 200, await service.local.galleryCacheStatus());
      if (request.method === "GET" && url.pathname === "/api/network-access") return json(response, 200, await inspectNetworkAccess());
      if (request.method === "GET" && url.pathname.startsWith("/api/thumb/")) {
        const sha256 = url.pathname.slice("/api/thumb/".length);
        return image(response, /^[a-f0-9]{64}$/u.test(sha256) ? await service.local.thumbnail(sha256) : undefined);
      }
      if (request.method === "GET" && url.pathname.startsWith("/api/thumb-lazy/")) {
        const token = url.pathname.slice("/api/thumb-lazy/".length);
        return image(response, /^[a-f0-9]{64}$/u.test(token) ? await service.local.lazyThumbnail(token) : undefined);
      }
      if (request.method === "GET" && url.pathname === "/api/library-thumb") {
        return image(response, await service.local.libraryThumbnail({
          templateId: url.searchParams.get("templateId"), revisionId: url.searchParams.get("revisionId"),
          contentDigest: url.searchParams.get("contentDigest"),
        }));
      }
      if (request.method !== "POST") return json(response, 404, { error: "Unknown local client endpoint" });
      if (url.pathname === "/api/upload") {
        const filename = z.string().min(1).max(200).parse(request.headers["x-sfl-filename"]);
        if (!/^[^/\\\x00-\x1f]+\.(?:png|jpe?g|webp|r|py|txt|md|csv|tsv|json)$/iu.test(filename)) throw new Error("Unsupported upload filename");
        const bytes = await readBody(request, UPLOAD_LIMIT);
        if (uploadBytes + bytes.length > UPLOAD_TOTAL_LIMIT) throw new Error("Local intake limit reached; finish or restart this client session");
        const file = path.join(uploads, `${randomBytes(12).toString("hex")}${path.extname(filename).toLowerCase()}`);
        await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
        uploadBytes += bytes.length;
        return json(response, 200, { sourcePath: file, filename, bytes: bytes.length });
      }
      const input: unknown = JSON.parse((await readBody(request, BODY_LIMIT)).toString());
      if (url.pathname === "/api/custom-tags") return json(response, 200, await service.local.setCustomTags(input));
      if (url.pathname === "/api/gallery-cache/start") return json(response, 202, await service.local.startGalleryCache(input));
      if (url.pathname === "/api/gallery-cache/plan") return json(response, 200, await service.local.planGalleryCache(input));
      if (url.pathname === "/api/gallery-cache/apply") {
        request.socket?.setTimeout(0);
        return json(response, 200, await service.local.applyGalleryCache(input));
      }
      if (url.pathname === "/api/call") {
        const call = CallInput.parse(input);
        if (!LOCAL_TOOLS.has(call.name)) return json(response, 403, { error: "This operation is not available through the local interface" });
        if (call.name.startsWith("figure_library_apply_") && (!call.approval || call.approval.planDigest !== call.arguments.planDigest)) {
          return json(response, 403, { error: "Approve the exact plan before applying it" });
        }
        return json(response, 200, await service.execute(call.name, call.arguments));
      }
      if (url.pathname === "/api/preview-cache") {
        const body = z.discriminatedUnion("action", [
          z.object({ action: z.literal("clear") }).strict(),
          z.object({ action: z.literal("prefetch"), providerId: z.string().min(1).max(128) }).strict(),
        ]).parse(input);
        if (body.action === "clear") return json(response, 200, await service.local.clearPreviewCache());
        request.socket?.setTimeout(0);
        return json(response, 200, await service.local.prefetchPreviewCache(body.providerId));
      }
      if (url.pathname === "/api/updates/install") {
        z.object({}).strict().parse(input);
        if (options.allowShutdown === false) return json(response, 403, { error: "此客户端不允许自动安装和重启。" });
        if (updater.busy()) return json(response, 409, { ...updater.status(), error: "已有更新正在进行。" });
        // Only schedule shutdown after BOTH a successful handoff and flushing
        // the acceptance response. Other HTTP clients can poll during staging.
        const job = updater.install();
        response.once("finish", () => { void job.then(result => {
          if (result.phase === "restarting") setTimeout(() => { void close(); }, 450).unref();
        }); });
        return json(response, 202, updater.status());
      }
      if (url.pathname === "/api/updates/check") {
        const { force } = z.object({ force: z.boolean().optional().default(false) }).strict().parse(input);
        return json(response, 200, await checkUpdates(force));
      }
      if (url.pathname === "/api/network-access") {
        const body = z.object({
          useSystemProxy: z.boolean(),
          httpsProxy: z.string().max(200).optional(),
          revision: z.string().length(64).optional(),
        }).strict().parse(input);
        return json(response, 200, await saveNetworkAccess(body));
      }
      if (url.pathname === "/api/network-access/test") return json(response, 200, await testNetworkAccess());
      if (url.pathname === "/api/preview") return json(response, 200, await service.local.preview(input));
      if (url.pathname === "/api/reference-cache/status") return json(response, 200, await service.local.referenceStatus(input));
      if (url.pathname === "/api/reference-cache/ensure") {
        request.socket?.setTimeout(0);
        return json(response, 200, await service.local.ensureReference(input));
      }
      if (url.pathname === "/api/reference-colors") return json(response, 200, await service.local.referenceColors(input));
      if (url.pathname === "/api/confirm") return json(response, 200, await service.local.confirm(input));
      if (url.pathname === "/api/asset") return json(response, 200, await service.local.asset(input));
      if (url.pathname === "/api/favorites") return json(response, 200, await service.local.changeFavorite(input));
      if (url.pathname === "/api/gallery") return json(response, 200, await service.local.gallery(input));
      if (url.pathname === "/api/gallery-page") return json(response, 200, await service.local.galleryPage(input));
      if (url.pathname === "/api/resource") {
        const { uri } = z.object({ uri: z.string().max(2_000) }).strict().parse(input);
        if (!uri.startsWith("figure-library://candidate-images/") && !uri.startsWith("figure-library://guidance/")) throw new Error("Unsupported resource");
        return json(response, 200, await service.readResource(uri));
      }
      if (url.pathname === "/api/pick-directory") {
        request.socket?.setTimeout(0);
        return json(response, 200, await pickLocalDirectory());
      }
      if (url.pathname === "/api/shutdown" && options.allowShutdown !== false) {
        json(response, 200, { closed: true });
        void close();
        return;
      }
      return json(response, 404, { error: "Unknown local client endpoint" });
    } catch (error) {
      if (!response.headersSent) json(response, 400, { error: error instanceof Error ? error.message : String(error) });
      else response.end();
    }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(options.port ?? 0, "127.0.0.1", () => { http.off("error", reject); resolve(); });
    });
  } catch (error) {
    await service.close();
    await fs.rm(uploads, { recursive: true, force: true });
    throw error;
  }
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Local server did not bind a TCP port");
  origin = `http://127.0.0.1:${address.port}`;
  return {
    origin, token, service, close,
    openUrl: () => {
      const ticket = randomBytes(24).toString("base64url");
      tickets.set(ticket, Date.now() + 5 * 60_000);
      while (tickets.size > 16) tickets.delete(tickets.keys().next().value!);
      return `${origin}/#connect=${ticket}`;
    },
  };
}
