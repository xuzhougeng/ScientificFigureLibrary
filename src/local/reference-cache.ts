import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { MAX_LOCAL_GALLERY_PAGE_SIZE } from "./contracts.ts";
import { compareCanonicalStrings } from "../canonical-json.ts";
import type { ProviderContext, ProviderRegistry } from "../provider-registry.ts";
import type { FigureYaModule, TemplateCandidate } from "../types.ts";
import {
  assertLocalPublishedExactSelector,
  figureYaPreviewIdentity,
  FIGUREYA_PROVIDER_ID,
  PERSONAL_MODULE_PROVIDER_ID,
  LOCAL_LIBRARY_PROVIDER_ID,
} from "../providers.ts";
import { cacheFigureYaSourceArchive, inspectFigureYaSourcePack } from "../materialize.ts";
import { cacheModuleSourceArchive, inspectModuleSourcePack } from "../module-materialize.ts";
import { codeLanguage, extractCodeColors, type CodeColorReport } from "../color-palette.ts";
import { buildReferencePrompt, referenceHasCode } from "./reference-prompt.ts";
import { galleryCodeDirectory } from "./gallery-cache.ts";

export interface ReferencePackFiles {
  target: string;
  files: string[];
  hasCode: boolean;
  prompt: string;
}

export interface ReferenceCacheStatus {
  candidateId: string;
  image: "cached" | "missing";
  archive: "cached" | "missing" | "not_applicable";
  pack?: ReferencePackFiles;
  error?: string;
}

const selection = z.object({ resultSetId: z.string().min(1), candidateId: z.string().min(1) });
const MAX_COLOR_FILES = 24;
const MAX_COLOR_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Colours written in a reference's code. `reference_pack` reads the code
 * files already expanded on this machine; `catalog_text` falls back to the
 * module text bundled with the FigureYa catalog, which has no line structure
 * and may include commented-out colours. Nothing is downloaded or executed.
 */
export interface ReferenceCodeColors extends CodeColorReport {
  source: "reference_pack" | "catalog_text" | "unavailable";
  /** Code files that were scanned, relative to the reference pack. */
  files: string[];
  /** Whether a fixed-version reference pack can be fetched to get an exact result. */
  canCache: boolean;
}
const CACHE_JSON = "cache.json";
const MAX_PACK_FILES = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Reject redirected cache parents, including on read-only status requests. */
async function regularPath(root: string, target: string) {
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Reference path escapes the Library");
  let current = root;
  for (const part of ["", ...relative.split(path.sep)]) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error("Reference cache cannot traverse symbolic links");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

async function listRegularFiles(root: string) {
  const files: string[] = [];
  const walk = async (directory: string, prefix = ""): Promise<void> => {
    const entries = (await fs.readdir(directory, { withFileTypes: true })).sort((left, right) =>
      compareCanonicalStrings(left.name, right.name),
    );
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      const stat = await fs.lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error(`reference pack contains a symlink: ${relative}`);
      if (entry.isDirectory()) await walk(absolute, relative);
      else if (entry.isFile()) {
        if (files.length >= MAX_PACK_FILES) throw new Error("reference pack contains too many files");
        files.push(relative);
      } else throw new Error(`reference pack contains a non-regular entry: ${relative}`);
    }
  };
  await walk(root);
  return files;
}

function toPack(candidate: TemplateCandidate, target: string, files: string[]): ReferencePackFiles {
  const usable = files.filter((file) => file !== CACHE_JSON);
  return {
    target,
    files: usable,
    hasCode: referenceHasCode(usable),
    prompt: buildReferencePrompt(candidate, target, usable),
  };
}

async function readCacheJson(file: string) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw new Error("Invalid reference cache marker");
    return JSON.parse(await fs.readFile(file, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function templateCacheMatches(
  value: unknown,
  expected: { schema: string; moduleId: string; sourceCommit: string; archiveCommit: string; archiveSha256?: string },
) {
  if (!isRecord(value) || value.schema !== expected.schema) return false;
  if (value.moduleId !== expected.moduleId) return false;
  if (value.sourceCommit !== expected.sourceCommit || value.archiveCommit !== expected.archiveCommit) return false;
  if (expected.archiveSha256 && value.archiveSha256 !== expected.archiveSha256) return false;
  return true;
}

async function readTemplatePack<Summary extends boolean = false>(
  libraryRoot: string,
  cacheRoot: string,
  candidate: TemplateCandidate,
  expected: { schema: string; moduleId: string; sourceCommit: string; archiveCommit: string; archiveSha256?: string },
  summary?: Summary,
): Promise<(Summary extends true ? true : ReferencePackFiles) | undefined> {
  await regularPath(libraryRoot, cacheRoot);
  let stat;
  try {
    stat = await fs.lstat(cacheRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return undefined;
  const metadata = await readCacheJson(path.join(cacheRoot, CACHE_JSON));
  if (!templateCacheMatches(metadata, expected)) return undefined;
  // Badges use only a matching marker. Never turn its contents into a copy prompt.
  return (summary ? true : toPack(candidate, cacheRoot, await listRegularFiles(cacheRoot))) as Summary extends true ? true : ReferencePackFiles;
}

export function createReferenceCache(options: {
  registry: ProviderRegistry;
  context(): Promise<ProviderContext>;
  /** Checks the result set once and returns the candidates in request order. */
  candidates(resultSetId: string, candidateIds: readonly string[]): Promise<TemplateCandidate[]>;
}) {
  const figureYaModule = (context: ProviderContext, candidate: TemplateCandidate) =>
    context.catalog.get(candidate.templateId);

  const openModule = (context: ProviderContext, candidate: TemplateCandidate) =>
    context.moduleCatalogs?.get(PERSONAL_MODULE_PROVIDER_ID)?.get(candidate.templateId);

  async function localPublishedPack<Summary extends boolean = false>(context: ProviderContext, candidate: TemplateCandidate, summary?: Summary): Promise<Summary extends true ? true : ReferencePackFiles> {
    assertLocalPublishedExactSelector(candidate.exactSelector);
    const identity = candidate.exactSelector.identity;
    const content = await context.library.versionedLibrary.getContent(
      identity.templateId,
      identity.revisionId,
      identity.contentDigest,
    );
    if (!content) throw new Error("Local Published content is unavailable");
    const target = path.join(
      context.library.versionedLibrary.templatesDirectory,
      identity.templateId,
      "revisions",
      identity.revisionId,
    );
    await regularPath(context.library.snapshot.root, target);
    return (summary ? true : toPack(candidate, target, content.assets.map((asset) => asset.file))) as Summary extends true ? true : ReferencePackFiles;
  }

  async function figureYaPack<Summary extends boolean = false>(
    context: ProviderContext,
    candidate: TemplateCandidate,
    module: FigureYaModule,
    sourcePackDir: string,
    summary?: Summary,
  ) {
    return readTemplatePack(context.library.snapshot.root, path.join(sourcePackDir, "templates", module.moduleId), candidate, {
      schema: "figure-library.figureya-cache.v1",
      moduleId: module.moduleId,
      sourceCommit: context.catalog.catalog.figureya.commit,
      archiveCommit: context.catalog.catalog.compressed.commit,
      ...(module.archiveSha256 ? { archiveSha256: module.archiveSha256 } : {}),
    }, summary);
  }

  async function openModulesPack<Summary extends boolean = false>(context: ProviderContext, candidate: TemplateCandidate, sourcePackDir: string, summary?: Summary) {
    const module = openModule(context, candidate);
    if (!module) return undefined;
    return readTemplatePack(context.library.snapshot.root, path.join(sourcePackDir, "templates", module.moduleId), candidate, {
      schema: "figure-library.open-modules-cache.v1",
      moduleId: module.moduleId,
      sourceCommit: module.source.commit,
      archiveCommit: module.archive.commit,
      archiveSha256: module.archive.sha256,
    }, summary);
  }

  async function sourcePackIds(context: ProviderContext, providerId: string, directory: string) {
    try {
      if (providerId === FIGUREYA_PROVIDER_ID) {
        return new Set((await inspectFigureYaSourcePack(context.catalog.catalog, directory, { verifyArchives: false })).availableTemplates);
      }
      if (providerId === PERSONAL_MODULE_PROVIDER_ID) {
        const index = context.moduleCatalogs?.get(providerId);
        if (!index) return new Set<string>();
        return new Set((await inspectModuleSourcePack(index, directory, { verifyArchives: false })).availableTemplates);
      }
    } catch {
      /* Status must not fail the whole page if a source pack is unreadable. */
    }
    return new Set<string>();
  }

  // A badge reports presence at a pinned path/size, not byte integrity. All
  // display, confirmation and copy paths continue through the provider verifier.
  async function presentFile(root: string, file: string, bytes: number) {
    await regularPath(root, file);
    const stat = await fs.lstat(file);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size === bytes;
  }
  async function cachedImage(context: ProviderContext, candidate: TemplateCandidate, summary = false): Promise<ReferenceCacheStatus["image"]> {
    const adapter = options.registry.get(candidate.providerId);
    try {
      const offline = { ...context, allowPreviewDownload: false };
      const resolved = await adapter.resolve(offline, candidate.exactSelector, "preview");
      if (summary) {
        const value = resolved.value;
        if (value.kind === "figureya") {
          const relative = value.module.primaryPreview ?? value.module.thumbnail;
          const identity = figureYaPreviewIdentity(value.module);
          if (!identity || !relative) return "missing";
          const present = context.catalog.previewDownloads
            ? await context.catalog.previewDownloads.present(relative)
            : await presentFile(context.catalog.assetsDir, path.resolve(context.catalog.assetsDir, relative), identity.bytes);
          return present ? "cached" : "missing";
        }
        if (value.kind === "module-catalog") {
          const identity = value.module.preview;
          const root = value.catalog.assetsDir;
          try { return await presentFile(root, path.resolve(root, identity.path), identity.bytes) ? "cached" : "missing"; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
          return await value.catalog.previewDownloads?.present(identity.path) ? "cached" : "missing";
        }
        if (value.kind === "local-published") {
          const content = value.content;
          const asset = content.assets.find(item => item.logicalPath === content.primaryPreview && item.role === "visual");
          if (!asset) return "missing";
          const file = path.join(context.library.versionedLibrary.templatesDirectory, content.templateId, "revisions", content.revisionId, asset.file);
          return await presentFile(context.library.snapshot.root, file, asset.bytes) ? "cached" : "missing";
        }
      }
      await adapter.loadPreview(offline, resolved);
      return "cached";
    } catch {
      return "missing";
    }
  }

  async function packStatus(
    context: ProviderContext,
    candidate: TemplateCandidate,
    packIds: (providerId: string, directory: string) => Promise<Set<string>>,
    summary = false,
  ): Promise<Pick<ReferenceCacheStatus, "archive" | "pack">> {
    if (candidate.providerId === LOCAL_LIBRARY_PROVIDER_ID) {
      try {
        const pack = await localPublishedPack(context, candidate, summary);
        return pack === true ? { archive: "cached" } : { archive: "cached", pack };
      } catch {
        return { archive: "missing" };
      }
    }
    if (candidate.providerId !== FIGUREYA_PROVIDER_ID && candidate.providerId !== PERSONAL_MODULE_PROVIDER_ID) {
      return { archive: "not_applicable" };
    }
    if (!candidate.materializable) return { archive: "not_applicable" };
    const directory = galleryCodeDirectory(context.library.snapshot.root, candidate.providerId);
    await regularPath(context.library.snapshot.root, directory);
    const pack =
      candidate.providerId === FIGUREYA_PROVIDER_ID
        ? await (async () => {
            const module = figureYaModule(context, candidate);
            return module ? figureYaPack(context, candidate, module, directory, summary) : undefined;
          })()
        : await openModulesPack(context, candidate, directory, summary);
    if (pack) return { archive: "cached", ...(pack === true ? {} : { pack }) };
    return { archive: (await packIds(candidate.providerId, directory)).has(candidate.templateId) ? "cached" : "missing" };
  }

  async function ensureProviderPack(context: ProviderContext, candidate: TemplateCandidate, allowNetwork: boolean) {
    if (candidate.providerId === LOCAL_LIBRARY_PROVIDER_ID) return localPublishedPack(context, candidate);
    const directory = galleryCodeDirectory(context.library.snapshot.root, candidate.providerId);
    if (candidate.providerId === FIGUREYA_PROVIDER_ID) {
      const module = figureYaModule(context, candidate);
      if (!module?.archiveAvailable) throw new Error("此参考没有可获取的固定版本参考包");
      const existing = await figureYaPack(context, candidate, module, directory);
      if (existing) return existing;
      await fs.rm(path.join(directory, "templates", module.moduleId), { recursive: true, force: true });
      await cacheFigureYaSourceArchive(context.catalog.catalog, module, directory, allowNetwork, true);
      const pack = await figureYaPack(context, candidate, module, directory);
      if (!pack) throw new Error("参考包已下载，但未能展开为可复制的文件");
      return pack;
    }
    if (candidate.providerId === PERSONAL_MODULE_PROVIDER_ID) {
      const index = context.moduleCatalogs?.get(PERSONAL_MODULE_PROVIDER_ID);
      const module = openModule(context, candidate);
      if (!index || !module) throw new Error("此参考没有可获取的固定版本参考包");
      const existing = await openModulesPack(context, candidate, directory);
      if (existing) return existing;
      await fs.rm(path.join(directory, "templates", module.moduleId), { recursive: true, force: true });
      await cacheModuleSourceArchive(index, module, directory, allowNetwork, true);
      const pack = await openModulesPack(context, candidate, directory);
      if (!pack) throw new Error("参考包已下载，但未能展开为可复制的文件");
      return pack;
    }
    throw new Error("此来源没有参考包缓存；请使用「保存到项目」导出，不要另建第三份缓存");
  }

  async function packCodeColors(pack: ReferencePackFiles): Promise<{ files: string[] } & CodeColorReport> {
    const names = pack.files.filter((file) => codeLanguage(file)).slice(0, MAX_COLOR_FILES);
    const sources: Array<{ path: string; text: string }> = [];
    for (const name of names) {
      const absolute = path.join(pack.target, ...name.split("/"));
      await regularPath(pack.target, absolute);
      const stat = await fs.lstat(absolute);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_COLOR_FILE_BYTES) continue;
      sources.push({ path: name, text: await fs.readFile(absolute, "utf8") });
    }
    return { files: sources.map((source) => source.path), ...extractCodeColors(sources) };
  }

  return {
    colors: async (raw: unknown): Promise<ReferenceCodeColors> => {
      const input = selection.strict().parse(raw);
      const [candidate] = await options.candidates(input.resultSetId, [input.candidateId]);
      if (!candidate) throw new Error("A candidate ID does not belong to this result set.");
      const context = await options.context();
      const canCache = candidate.materializable && candidate.providerId !== LOCAL_LIBRARY_PROVIDER_ID;
      let pack: ReferencePackFiles | undefined;
      try {
        // An unexpanded ZIP has no code files to inspect. Don't scan a gallery-wide inventory.
        pack = (await packStatus(context, candidate, async () => new Set<string>())).pack;
      } catch {
        /* An unreadable cache is reported as "not cached"; the user can fetch it again. */
      }
      if (pack) return { source: "reference_pack", canCache: false, ...(await packCodeColors(pack)) };
      if (candidate.providerId === FIGUREYA_PROVIDER_ID) {
        const module = figureYaModule(context, candidate);
        if (module?.fullText) {
          const report = extractCodeColors([{ path: `${module.moduleId}.Rmd`, text: module.fullText, flattened: true }]);
          return { source: "catalog_text", canCache, files: [], ...report };
        }
      }
      return { source: "unavailable", canCache, files: [], hex: [], named: [], palettes: [] };
    },
    status: async (raw: unknown) => {
      const input = z.object({
        resultSetId: z.string().min(1),
        candidateIds: z.array(z.string().min(1)).min(1).max(MAX_LOCAL_GALLERY_PAGE_SIZE),
        summary: z.boolean().optional(),
      }).strict().parse(raw);
      const candidateIds = [...new Set(input.candidateIds)];
      const candidates = await options.candidates(input.resultSetId, candidateIds);
      const context = await options.context();
      // Source-pack inventories are per Provider, not per card; inspect each once per request.
      const inventories = new Map<string, Promise<Set<string>>>();
      const packIds = (providerId: string, directory: string) => {
        const key = `${providerId}\0${directory}`;
        let inventory = inventories.get(key);
        if (!inventory) inventories.set(key, (inventory = sourcePackIds(context, providerId, directory)));
        return inventory;
      };
      const items = await Promise.all(
        candidates.map(async (candidate, index): Promise<ReferenceCacheStatus> => {
          const candidateId = candidateIds[index]!;
          const image = await cachedImage(context, candidate, input.summary);
          try {
            return { candidateId, image, ...(await packStatus(context, candidate, packIds, input.summary)) };
          } catch (error) {
            return {
              candidateId,
              image,
              archive: "missing",
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
      return { items };
    },
    ensure: async (raw: unknown) => {
      const input = selection.extend({ allowNetwork: z.boolean() }).strict().parse(raw);
      const [candidate] = await options.candidates(input.resultSetId, [input.candidateId]);
      if (!candidate) throw new Error("A candidate ID does not belong to this result set.");
      const context = await options.context();
      if (!candidate.materializable) throw new Error("此参考没有可获取的固定版本包");
      const pack = await ensureProviderPack(context, candidate, input.allowNetwork);
      return { archive: "cached" as const, pack };
    },
  };
}
