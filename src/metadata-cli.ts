import { createReadStream } from "node:fs";
import { parseArgs } from "node:util";
import { createLibraryService, MetadataSearchInput } from "./library-service.ts";
import { assertExactTemplateSelector } from "./providers.ts";
import type { ExactTemplateSelector } from "./types.ts";

const SEARCH_HELP = `Usage: scientific-figure-library search <query> [--limit N] [--json]

Search the configured sources for figure metadata (default 6, maximum 12).
Quote multiword queries; use -- before a query starting with a dash.
Output is JSON by default. Each candidate has a sourceLabel and a complete ref.
Pass the chosen ref, not its title, template ID or rank, to describe.`;
const DESCRIBE_HELP = `Usage: scientific-figure-library describe --ref-file <path|-> [--json]

Read metadata for exactly one version; no fallback to latest or a namesake.
Supply one candidate's unchanged ref object as UTF-8 JSON. Use - for stdin.
Example: scientific-figure-library describe --ref-file "selected ref.json"
This command does not fetch or confirm an image, materialize files or run code.`;

class InputError extends Error {
  readonly code: string;
  readonly status: 1 | 2;
  constructor(code: string, message: string, status: 1 | 2 = 2) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function writeCliError(code: string, message: string, status: 1 | 2) {
  process.stdout.write(JSON.stringify({ schema: "figure-library.cli.error.v1", error: { code, message } }) + "\n");
  process.exitCode = status;
}

async function readRef(file: string): Promise<{ providerId: string; exactSelector: ExactTemplateSelector }> {
  if (file === "-" && process.stdin.isTTY) {
    throw new InputError("invalid_ref", "Pipe one search candidate's ref as UTF-8 JSON, or specify a file path.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of file === "-" ? process.stdin : createReadStream(file)) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 1024 * 1024) throw new InputError("invalid_ref", "The input exceeds the 1 MiB limit for a single ref.");
      chunks.push(bytes);
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("ref_read_failed", "Cannot read --ref-file. Check the path and permissions, or use - for stdin.", 1);
  }
  try {
    const ref = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!ref || typeof ref !== "object" || Object.keys(ref).length !== 2) throw new Error();
    assertExactTemplateSelector(ref.exactSelector);
    if (ref.providerId !== ref.exactSelector.providerId) throw new Error();
    return { providerId: ref.providerId, exactSelector: ref.exactSelector };
  } catch {
    throw new InputError("invalid_ref", "Expected one unchanged candidate.ref with matching providerId and exactSelector, encoded as UTF-8 JSON.");
  }
}

type Command = "search" | "describe";

type Request =
  | { kind: "help"; text: string }
  | { kind: "search"; query: string; limit?: number }
  | { kind: "describe"; ref: Awaited<ReturnType<typeof readRef>> };

async function parse(command: Command, args: string[]): Promise<Request> {
  const options = { help: { type: "boolean", short: "h" }, json: { type: "boolean" } } as const;
  try {
    if (command === "search") {
      const { values, positionals, tokens } = parseArgs({
        args, allowPositionals: true, tokens: true, options: { ...options, limit: { type: "string" } },
      });
      if (values.help) return { kind: "help", text: SEARCH_HELP };
      const query = positionals[0]?.trim();
      if (positionals.length !== 1 || !query || tokens.filter(t => t.kind === "option" && t.name === "limit").length > 1 ||
          (values.limit !== undefined && !/^\d+$/u.test(values.limit))) {
        throw new InputError("invalid_arguments", "Expected one nonempty query (quote multiword queries) and an optional integer --limit from 1 to 12.");
      }
      const parsed = MetadataSearchInput.safeParse({ query, limit: values.limit === undefined ? undefined : Number(values.limit) });
      if (!parsed.success) throw new InputError("invalid_arguments", "Use a query of 1 to 2000 characters and a --limit from 1 to 12.");
      return { kind: "search", query: parsed.data.query, limit: parsed.data.limit };
    }
    const { values, tokens } = parseArgs({
      args, tokens: true, options: { ...options, "ref-file": { type: "string" } },
    });
    if (values.help) return { kind: "help", text: DESCRIBE_HELP };
    if (!values["ref-file"] || tokens.filter(t => t.kind === "option" && t.name === "ref-file").length !== 1) {
      throw new InputError("invalid_arguments", "Use describe --ref-file <path|-> with exactly one chosen candidate's ref object.");
    }
    return { kind: "describe", ref: await readRef(values["ref-file"]) };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("invalid_arguments", `Invalid ${command} arguments. See scientific-figure-library ${command} --help.`);
  }
}

async function result(command: Command, args: string[]) {
  const request = await parse(command, args);
  if (request.kind === "help") return request.text;
  const service = await createLibraryService({ metadataOnly: true });
  try {
    if (request.kind === "search") {
      const found = await service.metadata.search({ query: request.query, limit: request.limit });
      return JSON.stringify({ schema: "figure-library.cli.search.v1", ...found });
    }
    const item = await service.metadata.describe(request.ref);
    return JSON.stringify({ schema: "figure-library.cli.describe.v1", item });
  } finally {
    await service.close();
  }
}

export async function runMetadataCli(command: Command, args: string[]) {
  try {
    process.stdout.write(await result(command, args) + "\n");
  } catch (error) {
    if (error instanceof InputError) writeCliError(error.code, error.message, error.status);
    else {
      writeCliError(command + "_failed", command === "describe"
        ? "Could not read this exact version. Check that its source and version are available; no other version was substituted."
        : "Could not search the catalog. Check the configured sources.", 1);
    }
  }
}
