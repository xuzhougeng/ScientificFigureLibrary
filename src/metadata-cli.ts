import { CLI_NAME } from "./version.ts";
import { createReadStream } from "node:fs";
import { parseArgs } from "node:util";
import { createLibraryService, MetadataCatalogInput, MetadataSearchInput } from "./library-service.ts";
import { assertExactTemplateSelector } from "./providers.ts";
import type { ExactTemplateSelector } from "./types.ts";

const SEARCH_HELP = `Usage: ${CLI_NAME} search <query> [--limit N] [--include-duplicates] [--json]

Search the configured sources for figure metadata (default 6, maximum 12).
Quote multiword queries; use -- before a query starting with a dash.
Output is JSON by default. Each candidate has a sourceLabel and a complete ref.
Pass the chosen ref, not its title, template ID or rank, to describe.`;
const CATALOG_HELP = `Usage: ${CLI_NAME} catalog [--family-group <id>] [--domain <id>] [--language <lang>]
                   [--provider <id>] [--offset N] [--limit N]
                   [--detail compact|full] [--include-duplicates]
                   [--include-analysis] [--json]

List the scientific figure catalog for semantic selection without MCP.
Use --limit 0 to read Provider counts, familyGroup/domain/language facets only,
then narrow by --family-group or --domain and page with --offset and --limit (0-100).
Each entry includes its complete ref for ${CLI_NAME} describe --ref-file - --include-code.`;
const DESCRIBE_HELP = `Usage: ${CLI_NAME} describe --ref-file <path|-> [--include-code] [--include-inputs] [--allow-network] [--json]

Read metadata (and optionally read-only canonical code + input-table columns) for
exactly one version; no fallback to latest or a namesake.
Supply one candidate's unchanged ref object as UTF-8 JSON. Use - for stdin.
Example: ${CLI_NAME} describe --ref-file "selected ref.json" --include-code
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

type Command = "search" | "catalog" | "describe";

type Request =
  | { kind: "help"; text: string }
  | { kind: "search"; query: string; limit?: number; includeDuplicates?: boolean }
  | { kind: "catalog"; input: ReturnType<typeof MetadataCatalogInput.parse> }
  | { kind: "describe"; ref: Awaited<ReturnType<typeof readRef>>; includeCode?: boolean; includeInputs?: boolean; allowNetwork?: boolean };

async function parse(command: Command, args: string[]): Promise<Request> {
  const options = { help: { type: "boolean", short: "h" }, json: { type: "boolean" } } as const;
  try {
    if (command === "search") {
      const { values, positionals, tokens } = parseArgs({
        args, allowPositionals: true, tokens: true,
        options: { ...options, limit: { type: "string" }, "include-duplicates": { type: "boolean" } },
      });
      if (values.help) return { kind: "help", text: SEARCH_HELP };
      const query = positionals[0]?.trim();
      if (positionals.length !== 1 || !query || tokens.filter(t => t.kind === "option" && t.name === "limit").length > 1 ||
          (values.limit !== undefined && !/^\d+$/u.test(values.limit))) {
        throw new InputError("invalid_arguments", "Expected one nonempty query (quote multiword queries) and an optional integer --limit from 1 to 12.");
      }
      const parsed = MetadataSearchInput.safeParse({
        query,
        limit: values.limit === undefined ? undefined : Number(values.limit),
        ...(values["include-duplicates"] ? { includeDuplicates: true } : {}),
      });
      if (!parsed.success) throw new InputError("invalid_arguments", "Use a query of 1 to 2000 characters and a --limit from 1 to 12.");
      return {
        kind: "search",
        query: parsed.data.query,
        limit: parsed.data.limit,
        ...(parsed.data.includeDuplicates ? { includeDuplicates: true } : {}),
      };
    }
    if (command === "catalog") {
      const { values, positionals, tokens } = parseArgs({
        args, allowPositionals: false, tokens: true,
        options: {
          ...options,
          "family-group": { type: "string" },
          domain: { type: "string" },
          "plot-family": { type: "string" },
          language: { type: "string" },
          "asset-kind": { type: "string" },
          provider: { type: "string", multiple: true },
          offset: { type: "string" },
          limit: { type: "string" },
          detail: { type: "string" },
          "include-duplicates": { type: "boolean" },
          "include-analysis": { type: "boolean" },
        },
      });
      if (values.help) return { kind: "help", text: CATALOG_HELP };
      if (
        positionals.length > 0 ||
        tokens.filter(t => t.kind === "option" && t.name === "limit").length > 1 ||
        tokens.filter(t => t.kind === "option" && t.name === "offset").length > 1 ||
        (values.limit !== undefined && !/^\d+$/u.test(values.limit)) ||
        (values.offset !== undefined && !/^\d+$/u.test(values.offset))
      ) {
        throw new InputError("invalid_arguments", `Invalid catalog arguments. See ${CLI_NAME} catalog --help.`);
      }
      const parsed = MetadataCatalogInput.safeParse({
        ...(values.provider?.length ? { providerIds: values.provider } : {}),
        ...(values["family-group"] !== undefined ? { familyGroup: values["family-group"] } : {}),
        ...(values.domain !== undefined ? { domain: values.domain } : {}),
        ...(values["plot-family"] !== undefined ? { plotFamily: values["plot-family"] } : {}),
        ...(values.language !== undefined ? { language: values.language } : {}),
        ...(values["asset-kind"] !== undefined ? { assetKind: values["asset-kind"] } : {}),
        ...(values.offset !== undefined ? { offset: Number(values.offset) } : {}),
        ...(values.limit !== undefined ? { limit: Number(values.limit) } : {}),
        ...(values.detail !== undefined ? { detail: values.detail } : {}),
        ...(values["include-duplicates"] ? { includeDuplicates: true } : {}),
        ...(values["include-analysis"] ? { includeAnalysisOnly: true } : {}),
      });
      if (!parsed.success) {
        throw new InputError("invalid_arguments", `Invalid catalog filter values. See ${CLI_NAME} catalog --help.`);
      }
      return { kind: "catalog", input: parsed.data };
    }
    const { values, tokens } = parseArgs({
      args, tokens: true,
      options: {
        ...options,
        "ref-file": { type: "string" },
        "include-code": { type: "boolean" },
        "include-inputs": { type: "boolean" },
        "allow-network": { type: "boolean" },
      },
    });
    if (values.help) return { kind: "help", text: DESCRIBE_HELP };
    if (!values["ref-file"] || tokens.filter(t => t.kind === "option" && t.name === "ref-file").length !== 1) {
      throw new InputError("invalid_arguments", `Use ${CLI_NAME} describe --ref-file <path|-> with exactly one chosen candidate's ref object.`);
    }
    return {
      kind: "describe",
      ref: await readRef(values["ref-file"]),
      ...(values["include-code"] ? { includeCode: true } : {}),
      ...(values["include-inputs"] ? { includeInputs: true } : {}),
      ...(values["allow-network"] ? { allowNetwork: true } : {}),
    };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("invalid_arguments", `Invalid ${command} arguments. See ${CLI_NAME} ${command} --help.`);
  }
}

async function result(command: Command, args: string[]) {
  const request = await parse(command, args);
  if (request.kind === "help") return request.text;
  const service = await createLibraryService({ metadataOnly: true });
  try {
    if (request.kind === "search") {
      const found = await service.metadata.search({
        query: request.query,
        limit: request.limit,
        ...(request.includeDuplicates ? { includeDuplicates: true } : {}),
      });
      return JSON.stringify({ schema: "figure-library.cli.search.v1", ...found });
    }
    if (request.kind === "catalog") {
      const listed = await service.metadata.catalog(request.input);
      return JSON.stringify({ schema: "figure-library.cli.catalog.v1", ...listed });
    }
    const item = await service.metadata.describe({
      ...request.ref,
      ...(request.includeCode ? { includeCode: true } : {}),
      ...(request.includeInputs ? { includeInputs: true } : {}),
      ...(request.allowNetwork ? { allowNetwork: true } : {}),
    });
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
        : command === "catalog"
          ? "Could not list the catalog. Check the configured sources and filter values."
          : "Could not search the catalog. Check the configured sources.", 1);
    }
  }
}
