import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { ZodError } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createLibraryService } from "./library-service.ts";
import { CliCoreOperationError, createCliCore } from "./service/cli-core.ts";

const HELP = `Usage: scientific-figure-library session
       scientific-figure-library session --list
       scientific-figure-library session --help <operation>

Keep this process open for a multi-step Agent workflow (UTF-8 JSON Lines over stdin/stdout).
Send {"id":1,"op":"help"} to list operations, or {"id":2,"op":"help","args":{"op":"preview"}} for a schema.
One request -> one reply with the same id. Check the operation's outcome; ok:true is not permission to write.
Image blocks refer to temporary files: inspect the actual image before confirming. Review plans separately.
Handles are valid only in this process; close stdin to finish and remove its temporary images.
See the bundled examples/cli-session.mjs for a read-only host example.`;

class FrameError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const MAX_FRAME = 8 * 1024 * 1024;
// Measure bytes, not JS characters. Discard one oversized frame through LF,
// without accumulating the rest of it or losing the next independent request.
async function* frames(input: AsyncIterable<Buffer>): AsyncGenerator<Buffer | null> {
  let parts: Buffer[] = [], length = 0, overflow = false;
  for await (const chunk of input) {
    for (let start = 0; start < chunk.length;) {
      const lf = chunk.indexOf(10, start);
      const part = chunk.subarray(start, lf === -1 ? chunk.length : lf);
      if (!overflow) {
        length += part.length;
        if (length > MAX_FRAME) { parts = []; overflow = true; }
        else parts.push(part);
      }
      if (lf === -1) break;
      yield overflow ? null : Buffer.concat(parts, length);
      parts = []; length = 0; overflow = false; start = lf + 1;
    }
  }
  if (overflow || length) yield overflow ? null : Buffer.concat(parts, length);
}

type Id = string | number;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const validId = (id: unknown): id is Id =>
  (typeof id === "string" && id.trim().length > 0 && id.length <= 128) ||
  (typeof id === "number" && Number.isSafeInteger(id) && id >= 0);

function failure(id: Id | null, code: string, message: string) {
  return { id, ok: false, error: { code, message } };
}

class SessionImages {
  private directory?: string;
  private files = 0;
  private bytes = 0;
  async project(result: CallToolResult) {
    const content = [];
    for (const item of result.content) {
      if (item.type === "text") { content.push({ type: "text", text: item.text }); continue; }
      if (item.type !== "image") throw new FrameError("unsupported_content", "This operation returned unsupported content.");
      const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[item.mimeType];
      if (!ext) throw new FrameError("unsupported_image", "This image format cannot be shown in a CLI session.");
      const bytes = Buffer.from(item.data, "base64");
      if (this.files >= 1024 || this.bytes + bytes.length > 128 * 1024 * 1024) {
        throw new FrameError("image_budget_exhausted", "Temporary image budget reached. Finish this session before starting another.");
      }
      this.directory ??= await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "sfl-cli-images-"));
      const file = path.join(this.directory, String(++this.files) + "." + ext);
      await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
      this.bytes += bytes.length;
      content.push({ type: "image", mimeType: item.mimeType, path: file });
    }
    // _meta is App-private, even when MCP search attaches thumbnail data URLs.
    return { content, ...(result.structuredContent && { structuredContent: result.structuredContent }),
      ...(result.isError !== undefined && { isError: result.isError }) };
  }
  async close() {
    if (!this.directory) return;
    const scratch = await fs.realpath(os.tmpdir());
    if (path.dirname(this.directory) !== scratch || await fs.realpath(this.directory) !== this.directory) {
      throw new Error("Unexpected preview cleanup location");
    }
    await fs.rm(this.directory, { recursive: true, force: true });
  }
}

function send(output: Writable, response: unknown) {
  return new Promise<void>((resolve, reject) => output.write(JSON.stringify(response) + "\n", err => err ? reject(err) : resolve()));
}

export async function runSessionCli(args: string[]) {
  if (args.length) {
    if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) { console.log(HELP); return; }
    if ((args[0] === "--list" && args.length === 1) || (args[0] === "--help" && args.length === 2)) {
      const service = await createLibraryService({ metadataOnly: true });
      try {
        await send(process.stdout, createCliCore(service).help(args[1]));
      } catch (err) {
        if (!(err instanceof CliCoreOperationError)) throw err;
        await send(process.stdout, failure(null, err.code, err.message)); process.exitCode = 2;
      } finally { await service.close(); }
      return;
    }
    await send(process.stdout, failure(null, "invalid_arguments", "Usage: scientific-figure-library session [--help]"));
    process.exitCode = 2;
    return;
  }
  const images = new SessionImages();
  let stopping = false;
  // A host can disconnect its reader before closing stdin. Node emits an
  // 'error' event in addition to rejecting the write callback on EPIPE.
  const disconnect = () => { stopping = true; process.exitCode = 1; process.stdin.destroy(); };
  const stop = (signal: NodeJS.Signals) => {
    stopping = true;
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    process.stdin.destroy();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdout.on("error", disconnect);
  let service: Awaited<ReturnType<typeof createLibraryService>> | undefined;
  let core: ReturnType<typeof createCliCore> | undefined;
  try {
    for await (const frame of frames(process.stdin)) {
      if (stopping) break;
      let id: Id | null = null;
      let response;
      try {
        if (frame === null) throw new FrameError("frame_too_large", "One request must be at most 8 MiB.");
        let request: unknown;
        try { request = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame)); }
        catch { throw new FrameError("invalid_json", "Expected one UTF-8 JSON object per line."); }
        if (record(request) && validId(request.id)) id = request.id;
        if (id === null || !record(request) || typeof request.op !== "string" || !request.op ||
            Object.keys(request).some(k => !["id", "op", "args"].includes(k)) ||
            (request.args !== undefined && !record(request.args))) {
          throw new FrameError("invalid_request", "Use {id,op,args?}: a short string or nonnegative integer id, operation name and object arguments.");
        }
        service ??= await createLibraryService();
        core ??= createCliCore(service);
        const input = request.args ?? {};
        let result;
        if (request.op === "help") {
          if (Object.keys(input).some(k => k !== "op") || (input.op !== undefined && typeof input.op !== "string")) {
            throw new FrameError("invalid_arguments", 'Use help with {} or {"op":"operation-name"}.');
          }
          result = core.help(input.op);
        } else {
          result = await images.project(await core.call(request.op, input));
        }
        response = { id, ok: true, result };
      } catch (error) {
        if (error instanceof FrameError || error instanceof CliCoreOperationError) response = failure(id, error.code, error.message);
        else if (error instanceof ZodError) {
          const fields = error.issues.slice(0, 4).map(i => i.path.join(".") || "args").join(", ");
          response = failure(id, "invalid_arguments", "Check the operation schema; invalid or missing: " + fields);
        } else response = failure(id, "operation_failed", "Could not complete this request. Check the source state and operation inputs before retrying.");
      }
      await send(process.stdout, response);
    }
  } catch (err) {
    if (!stopping) throw err;
  } finally {
    try {
      try { await service?.close(); } finally { await images.close(); }
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      process.stdout.off("error", disconnect);
    }
  }
}
