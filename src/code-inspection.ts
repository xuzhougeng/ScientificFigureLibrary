import path from "node:path";
import { sha256 } from "./digests.ts";
import { readFigureYaArchiveFiles } from "./materialize.ts";
import { readModuleArchiveFiles } from "./module-materialize.ts";
import {
  defaultProviderSourcePackDirectory,
  type ProviderContext,
  type ResolvedProviderTemplate,
} from "./provider-registry.ts";

const MAX_CODE_FILES = 6;
const MAX_CODE_FILE_BYTES = 96 * 1024;
const MAX_TOTAL_CODE_BYTES = 160 * 1024;
const MAX_INPUT_FILES = 6;
const MAX_INPUT_PREVIEW_BYTES = 64 * 1024;
const MAX_SAMPLE_LINES = 4;
const MAX_LINE_CHARS = 320;

export interface InspectedCodeFile {
  path: string;
  runtimePath?: string;
  language: string;
  bytes: number;
  sha256: string;
  isCanonical: boolean;
  text?: string;
  truncated?: boolean;
}

export interface InspectedInputPreview {
  path: string;
  runtimePath?: string;
  bytes: number;
  format: "delimited_text" | "text" | "binary";
  columns?: string[];
  sampleLines?: string[];
  truncated?: boolean;
}

export interface TemplateCodeInspection {
  availability: "ready" | "source_pack_or_network_required" | "not_available";
  source?: "versioned-library" | "source-pack" | "network";
  reason?: string;
  canonicalCodePath?: string;
  codeFiles: InspectedCodeFile[];
  inputPreviews?: InspectedInputPreview[];
}

function inferLanguage(filePath: string, fallback = "unknown"): string {
  const ext = path.posix.extname(filePath).toLocaleLowerCase("en-US");
  if (ext === ".r" || ext === ".rmd" || ext === ".qmd") return "R";
  if (ext === ".py" || ext === ".ipynb") return "Python";
  if (ext === ".jl") return "Julia";
  if (ext === ".m") return "MATLAB";
  if (ext === ".sh") return "Shell";
  return fallback;
}

function decodeUtf8Prefix(bytes: Uint8Array, limit: number): { text: string; truncated: boolean } | undefined {
  const slice = bytes.byteLength > limit ? bytes.subarray(0, limit) : bytes;
  if (slice.includes(0)) return undefined;
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(slice),
      truncated: bytes.byteLength > limit,
    };
  } catch {
    if (bytes.byteLength <= limit) return undefined;
    // A multi-byte UTF-8 sequence may have been split right at `limit`; trim up to 3 trailing bytes.
    for (let trim = 1; trim <= 3 && slice.byteLength > trim; trim += 1) {
      try {
        return {
          text: new TextDecoder("utf-8", { fatal: true }).decode(slice.subarray(0, slice.byteLength - trim)),
          truncated: true,
        };
      } catch {
        // try trimming one more byte
      }
    }
    return undefined;
  }
}

function splitHeaderColumns(headerLine: string, ext: string): string[] | undefined {
  const delimiter = ext === ".tsv" ? "\t" : ext === ".csv" ? "," : headerLine.includes("\t") ? "\t" : headerLine.includes(",") ? "," : undefined;
  if (!delimiter) return undefined;
  const cols = headerLine
    .split(delimiter)
    .map((col) => col.trim().replace(/^"(.*)"$/u, "$1"))
    .filter((col) => col.length > 0);
  return cols.length > 0 ? cols.slice(0, 40) : undefined;
}

function buildInputPreview(
  filePath: string,
  bytes: Uint8Array,
  runtimePath?: string,
): InspectedInputPreview {
  const ext = path.posix.extname(filePath).toLocaleLowerCase("en-US");
  const binaryExt = new Set([".rds", ".rda", ".rdata", ".xlsx", ".xls", ".h5", ".h5ad", ".loom", ".parquet", ".gz", ".zip", ".bam", ".png", ".jpg", ".pdf"]);
  if (binaryExt.has(ext)) {
    return { path: filePath, ...(runtimePath ? { runtimePath } : {}), bytes: bytes.byteLength, format: "binary" };
  }
  const decoded = decodeUtf8Prefix(bytes, MAX_INPUT_PREVIEW_BYTES);
  if (!decoded) {
    return { path: filePath, ...(runtimePath ? { runtimePath } : {}), bytes: bytes.byteLength, format: "binary" };
  }
  const allLines = decoded.text.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  const sampleLines = allLines.slice(0, MAX_SAMPLE_LINES).map((line) =>
    line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line,
  );
  const columns = allLines[0] ? splitHeaderColumns(allLines[0], ext) : undefined;
  return {
    path: filePath,
    ...(runtimePath ? { runtimePath } : {}),
    bytes: bytes.byteLength,
    format: columns ? "delimited_text" : "text",
    ...(columns ? { columns } : {}),
    sampleLines,
    truncated: decoded.truncated || allLines.length > MAX_SAMPLE_LINES,
  };
}

function buildCodeFileEntry(
  filePath: string,
  bytes: Uint8Array,
  options: { isCanonical: boolean; language: string; includeText: boolean; remainingBudget: number; runtimePath?: string },
): { entry: InspectedCodeFile; usedBytes: number } {
  const digest = sha256(bytes);
  if (!options.includeText || options.remainingBudget <= 0) {
    return {
      entry: {
        path: filePath,
        ...(options.runtimePath ? { runtimePath: options.runtimePath } : {}),
        language: options.language,
        bytes: bytes.byteLength,
        sha256: digest,
        isCanonical: options.isCanonical,
        truncated: options.includeText,
      },
      usedBytes: 0,
    };
  }
  const budget = Math.min(MAX_CODE_FILE_BYTES, options.remainingBudget);
  const decoded = decodeUtf8Prefix(bytes, budget);
  if (!decoded) {
    return {
      entry: {
        path: filePath,
        ...(options.runtimePath ? { runtimePath: options.runtimePath } : {}),
        language: options.language,
        bytes: bytes.byteLength,
        sha256: digest,
        isCanonical: options.isCanonical,
      },
      usedBytes: 0,
    };
  }
  const usedBytes = Buffer.byteLength(decoded.text, "utf8");
  return {
    entry: {
      path: filePath,
      ...(options.runtimePath ? { runtimePath: options.runtimePath } : {}),
      language: options.language,
      bytes: bytes.byteLength,
      sha256: digest,
      isCanonical: options.isCanonical,
      text: decoded.text,
      ...(decoded.truncated ? { truncated: true } : {}),
    },
    usedBytes,
  };
}

function findArchiveEntry(files: ReadonlyMap<string, Uint8Array>, declaredPath: string): { path: string; bytes: Uint8Array } | undefined {
  const normalized = declaredPath.replaceAll("\\", "/");
  const exact = files.get(normalized);
  if (exact) return { path: normalized, bytes: exact };
  const base = path.posix.basename(normalized);
  for (const [key, bytes] of files) {
    if (key.endsWith(`/${normalized}`) || path.posix.basename(key) === base) {
      return { path: key, bytes };
    }
  }
  return undefined;
}

/**
 * Read-only inspection of an exact template revision's plotting code and example
 * input-table structure. Never writes to project directories and never executes code.
 */
export async function inspectTemplateCode(options: {
  context: ProviderContext;
  resolved: ResolvedProviderTemplate;
  includeCode: boolean;
  includeInputs: boolean;
  allowNetwork: boolean;
}): Promise<TemplateCodeInspection> {
  const { context, resolved, includeCode, includeInputs, allowNetwork } = options;

  if (resolved.value.kind === "local-published") {
    const { content } = resolved.value;
    const canonicalPath = content.canonicalImplementation?.assetPath ?? content.runtime?.entrypoint;
    const runtimeCodeMap = new Map<string, string>();
    if (content.runtime) {
      runtimeCodeMap.set(content.runtime.entrypoint, content.runtime.entrypoint);
      for (const dep of content.runtime.dependencies ?? []) runtimeCodeMap.set(dep.assetPath, dep.codePath);
    }
    const runtimeInputMap = new Map<string, string>();
    for (const input of content.runtime?.inputs ?? []) runtimeInputMap.set(input.assetPath, input.codePath);

    const codeAssets = content.assets
      .filter((asset) => asset.role === "code")
      .sort((left, right) =>
        Number(right.logicalPath === canonicalPath) - Number(left.logicalPath === canonicalPath) ||
        left.logicalPath.localeCompare(right.logicalPath),
      )
      .slice(0, MAX_CODE_FILES);

    if (!codeAssets.length) {
      return { availability: "not_available", reason: "This Local Published entry has no code assets.", codeFiles: [] };
    }

    let remaining = MAX_TOTAL_CODE_BYTES;
    const codeFiles: InspectedCodeFile[] = [];
    for (const asset of codeAssets) {
      const { bytes } = await context.library.versionedLibrary.readAsset({
        templateId: content.templateId,
        revisionId: content.revisionId,
        contentDigest: content.contentDigest,
        logicalPath: asset.logicalPath,
      });
      const built = buildCodeFileEntry(asset.logicalPath, bytes, {
        isCanonical: asset.logicalPath === canonicalPath || (!canonicalPath && codeFiles.length === 0),
        language: asset.language ?? inferLanguage(asset.logicalPath, content.language),
        includeText: includeCode,
        remainingBudget: remaining,
        runtimePath: runtimeCodeMap.get(asset.logicalPath),
      });
      remaining -= built.usedBytes;
      codeFiles.push(built.entry);
    }

    let inputPreviews: InspectedInputPreview[] | undefined;
    if (includeInputs) {
      const referenceAssets = content.assets
        .filter((asset) =>
          asset.role === "reference" &&
          (runtimeInputMap.has(asset.logicalPath) ||
            /\.(?:csv|tsv|txt|rds|rda|rdata|xlsx|xls)$/iu.test(asset.logicalPath) &&
              !/provenance|generated-pdf/iu.test(asset.logicalPath)),
        )
        .sort((left, right) =>
          Number(runtimeInputMap.has(right.logicalPath)) - Number(runtimeInputMap.has(left.logicalPath)) ||
          left.logicalPath.localeCompare(right.logicalPath),
        )
        .slice(0, MAX_INPUT_FILES);
      inputPreviews = [];
      for (const asset of referenceAssets) {
        const { bytes } = await context.library.versionedLibrary.readAsset({
          templateId: content.templateId,
          revisionId: content.revisionId,
          contentDigest: content.contentDigest,
          logicalPath: asset.logicalPath,
        });
        inputPreviews.push(buildInputPreview(asset.logicalPath, bytes, runtimeInputMap.get(asset.logicalPath)));
      }
    }

    return {
      availability: "ready",
      source: "versioned-library",
      ...(canonicalPath ? { canonicalCodePath: canonicalPath } : codeFiles[0] ? { canonicalCodePath: codeFiles[0].path } : {}),
      codeFiles,
      ...(inputPreviews ? { inputPreviews } : {}),
    };
  }

  if (resolved.value.kind === "module-catalog") {
    const { module, catalog } = resolved.value;
    const sourcePackDir =
      context.moduleSourcePackDir ??
      defaultProviderSourcePackDirectory(resolved.providerId, context.library.snapshot.root);
    let archive;
    try {
      archive = await readModuleArchiveFiles({ index: catalog, module, sourcePackDir, allowNetwork });
    } catch (error) {
      return {
        availability: "source_pack_or_network_required",
        reason: allowNetwork
          ? `Could not fetch verified module archive: ${error instanceof Error ? error.message : String(error)}`
          : "Module archive is not cached in the local Source Pack; pass allowNetwork:true (or --allow-network in CLI) to fetch and verify it in memory.",
        canonicalCodePath: module.canonicalCode,
        codeFiles: module.codeFiles.map((filePath) => {
          const meta = module.files.find((item) => item.path === filePath);
          return {
            path: filePath,
            language: inferLanguage(filePath, module.language),
            bytes: meta?.bytes ?? 0,
            sha256: meta?.sha256 ?? "",
            isCanonical: filePath === module.canonicalCode,
          };
        }),
      };
    }

    const orderedCodePaths = [...module.codeFiles].sort((left, right) =>
      Number(right === module.canonicalCode) - Number(left === module.canonicalCode) ||
      left.localeCompare(right),
    ).slice(0, MAX_CODE_FILES);

    let remaining = MAX_TOTAL_CODE_BYTES;
    const codeFiles: InspectedCodeFile[] = [];
    for (const filePath of orderedCodePaths) {
      const found = findArchiveEntry(archive.files, filePath);
      if (!found) continue;
      const built = buildCodeFileEntry(found.path, found.bytes, {
        isCanonical: filePath === module.canonicalCode || found.path === module.canonicalCode,
        language: inferLanguage(found.path, module.language),
        includeText: includeCode,
        remainingBudget: remaining,
      });
      remaining -= built.usedBytes;
      codeFiles.push(built.entry);
    }

    let inputPreviews: InspectedInputPreview[] | undefined;
    if (includeInputs) {
      inputPreviews = [];
      for (const filePath of module.inputFiles.slice(0, MAX_INPUT_FILES)) {
        const found = findArchiveEntry(archive.files, filePath);
        if (found) inputPreviews.push(buildInputPreview(found.path, found.bytes));
      }
    }

    return {
      availability: "ready",
      source: archive.source,
      canonicalCodePath: module.canonicalCode,
      codeFiles,
      ...(inputPreviews ? { inputPreviews } : {}),
    };
  }

  if (resolved.value.kind === "figureya") {
    const { module } = resolved.value;
    if (!module.codeFiles.length) {
      return { availability: "not_available", reason: "This FigureYa module declares no code files.", codeFiles: [] };
    }
    if (!module.archiveAvailable) {
      return { availability: "not_available", reason: "Pinned FigureYa archive is unavailable for this module.", codeFiles: [] };
    }
    const sourcePackDir =
      context.sourcePackDir ??
      defaultProviderSourcePackDirectory(resolved.providerId, context.library.snapshot.root);
    let archive;
    try {
      archive = await readFigureYaArchiveFiles({
        catalog: context.catalog.catalog,
        module,
        sourcePackDir,
        allowNetwork,
      });
    } catch (error) {
      return {
        availability: "source_pack_or_network_required",
        reason: allowNetwork
          ? `Could not fetch verified FigureYa archive: ${error instanceof Error ? error.message : String(error)}`
          : "FigureYa module archive is not cached in the local Source Pack; pass allowNetwork:true (or --allow-network in CLI) to fetch and verify it in memory.",
        ...(module.canonicalCode ? { canonicalCodePath: module.canonicalCode } : {}),
        codeFiles: module.codeFiles.map((filePath) => {
          const meta = module.files.find((item) => item.name === filePath);
          return {
            path: filePath,
            language: inferLanguage(filePath, "R"),
            bytes: meta?.size ?? 0,
            sha256: "",
            isCanonical: filePath === module.canonicalCode,
          };
        }),
      };
    }

    const orderedCodePaths = [...module.codeFiles].sort((left, right) =>
      Number(right === module.canonicalCode) - Number(left === module.canonicalCode) ||
      left.localeCompare(right),
    ).slice(0, MAX_CODE_FILES);

    let remaining = MAX_TOTAL_CODE_BYTES;
    const codeFiles: InspectedCodeFile[] = [];
    for (const filePath of orderedCodePaths) {
      const found = findArchiveEntry(archive.files, filePath);
      if (!found) continue;
      const built = buildCodeFileEntry(found.path, found.bytes, {
        isCanonical: filePath === module.canonicalCode || (!module.canonicalCode && codeFiles.length === 0),
        language: inferLanguage(found.path, "R"),
        includeText: includeCode,
        remainingBudget: remaining,
      });
      remaining -= built.usedBytes;
      codeFiles.push(built.entry);
    }

    let inputPreviews: InspectedInputPreview[] | undefined;
    if (includeInputs) {
      inputPreviews = [];
      for (const filePath of module.inputFiles.slice(0, MAX_INPUT_FILES)) {
        const found = findArchiveEntry(archive.files, filePath);
        if (found) inputPreviews.push(buildInputPreview(found.path, found.bytes));
      }
    }

    return {
      availability: "ready",
      source: archive.source,
      ...(module.canonicalCode ? { canonicalCodePath: module.canonicalCode } : codeFiles[0] ? { canonicalCodePath: codeFiles[0].path } : {}),
      codeFiles,
      ...(inputPreviews ? { inputPreviews } : {}),
    };
  }

  return {
    availability: "not_available",
    reason: "Direct code inspection is not supported for this legacy Provider kind; use materialization.",
    codeFiles: [],
  };
}

export function formatCodeInspectionLines(inspection: TemplateCodeInspection): string[] {
  const lines = [
    `CODE_INSPECTION: availability=${inspection.availability}${inspection.source ? `; source=${inspection.source}` : ""}${inspection.canonicalCodePath ? `; canonical=${inspection.canonicalCodePath}` : ""}`,
  ];
  if (inspection.reason) lines.push(`CODE_INSPECTION_NOTE: ${inspection.reason}`);
  for (const input of inspection.inputPreviews ?? []) {
    const label = input.runtimePath && input.runtimePath !== input.path ? `${input.runtimePath} (${input.path})` : input.path;
    const cols = input.columns?.length ? ` columns=[${input.columns.join(", ")}]` : "";
    lines.push(`INPUT_PREVIEW ${label}: format=${input.format}; bytes=${input.bytes}${cols}`);
    for (const sample of (input.sampleLines ?? []).slice(0, 2)) {
      lines.push(`  ${sample}`);
    }
  }
  for (const code of inspection.codeFiles) {
    const label = code.runtimePath && code.runtimePath !== code.path ? `${code.path} (runtime: ${code.runtimePath})` : code.path;
    lines.push(`CODE_FILE ${label}: language=${code.language}; bytes=${code.bytes}; canonical=${code.isCanonical}${code.truncated ? "; truncated=true" : ""}`);
    if (code.text !== undefined) {
      lines.push(`--- BEGIN ${code.path} ---`, code.text.trimEnd(), `--- END ${code.path} ---`);
    }
  }
  return lines;
}
