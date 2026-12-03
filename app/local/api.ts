import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function records(value: unknown) { return Array.isArray(value) ? value.map(record) : []; }
export function details(result: unknown) { return record(record(result).structuredContent); }
export function requireResult(result: CallToolResult) {
  const envelope = record(details(result).envelope);
  if (result.isError || ["failed", "blocked", "conflict", "not_found", "needs_user_input"].includes(String(envelope.outcome))) {
    const text = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    throw new Error(String(envelope.summary ?? text ?? "操作失败"));
  }
  return result;
}
export class LocalHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export async function api<T = CallToolResult>(endpoint: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/${endpoint}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin", signal,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value: unknown = await response.json();
  if (!response.ok) throw new LocalHttpError(response.status, String(record(value).error ?? `连接失败 (${response.status})`));
  return value as T;
}
export async function call(name: string, args: Record<string, unknown> = {}, approve = false) {
  return requireResult(await api("call", {
    name, arguments: args,
    ...(approve ? { approval: { planDigest: args.planDigest, confirmedBy: "user" } } : {}),
  }));
}
export async function upload(file: File) {
  const response = await fetch("/api/upload", { method: "POST", body: file, headers: { "x-sfl-filename": encodeURIComponent(file.name) } });
  const value = record(await response.json());
  if (!response.ok) throw new Error(String(value.error));
  return String(value.sourcePath);
}
/** Only immutable local URLs can supply exact pixels. Deferred card URLs are never evidence. */
export async function fetchExactImage(data: Record<string, unknown>, signal: AbortSignal) {
  const { previewUrl, transportSha256, transportMime } = data;
  if (typeof transportSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(transportSha256) ||
      typeof previewUrl !== "string" || previewUrl !== `/api/thumb/${transportSha256}` || typeof transportMime !== "string" ||
      !["image/png", "image/jpeg", "image/webp"].includes(transportMime)) throw new Error("精确图片地址或类型无效");
  const response = await fetch(previewUrl, { credentials: "same-origin", redirect: "error", signal });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0]?.trim() !== transportMime) throw new Error("无法读取精确图片");
  const bytes = await response.arrayBuffer();
  const sha256 = await verifyDigest(bytes, transportSha256);
  return { sha256, blob: new Blob([bytes], { type: transportMime }) };
}
async function verifyDigest(bytes: BufferSource, expected: unknown) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
  if (sha256 !== expected) throw new Error("精确图片传输校验失败");
  return sha256;
}
/** Compatibility for local responses that contain only verified inline bytes, never a card placeholder. */
export async function inlineExactImage(response: CallToolResult) {
  const image = response.content.find(item => item.type === "image");
  if (!image || !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType)) throw new Error("服务没有返回精确图片");
  const sha256 = await verifyDigest(Uint8Array.from(atob(image.data), ch => ch.charCodeAt(0)), details(response).transportSha256);
  return { sha256, url: `data:${image.mimeType};base64,${image.data}` };
}
