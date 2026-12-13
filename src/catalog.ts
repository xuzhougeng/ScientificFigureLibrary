import { createHash } from "node:crypto";
import { sha256 } from "./digests.ts";
import { PreviewAvailability, regularPreviewFile } from "./preview-availability.ts";
import { PreviewDownloadStore, type PreviewDownloadOptions } from "./preview-downloads.ts";
import { isPlotFamilyGroup, PLOT_FAMILY_GROUPS, type PlotFamilyGroup } from "./plot-family-groups.ts";
import { DOMAINS, isDomainId, type DomainId } from "./domains.ts";
import { buildSearchIntent, compareSearchHits, keepSearchHit, normalizeSearchText, scoreSearchDocument, compileSearchDocument, type SearchDocument, browseEvidence, inferSearchFamilies } from "./search-ranking.ts";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  ExactTemplateSelector,
  FigureYaCatalog,
  FigureYaModule,
  SearchRequest,
  TemplateCandidate,
} from "./types.ts";
import {
  FIGUREYA_PROVIDER_ID,
  assertExactTemplateSelector,
  assertFigureYaExactSelector,
  assertFigureYaSelectorMatches,
  assertFigureYaSourceExactSelector,
  assertFigureYaSourceSelectorMatches,
  figureYaArchiveIdentity,
  figureYaCandidateSelector,
  figureYaPreviewIdentity,
} from "./providers.ts";
import { assertMcpImageBytes } from "./image-validation.ts";

export function isMcpImagePath(file: string | undefined) {
  if (!file) return false;
  return [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(
    path.extname(file).toLocaleLowerCase(),
  );
}

const DEFAULT_ASSETS_DIR = path.resolve(import.meta.dirname, "..", "assets");
const PREVIEW_MANIFEST = "figureya-preview.manifest.json";
const TAXONOMY_FILE = "figureya-taxonomy.json";
const TAXONOMY_SCHEMA = "figure-library.figureya-taxonomy.v1";

/** Reviewed figure-type groups and research domains of one FigureYa module. */
export interface FigureYaTaxonomyEntry {
  groups: PlotFamilyGroup[];
  domains: DomainId[];
  kind?: "analysis";
}

/**
 * Read the bundled taxonomy. It is optional metadata: a missing file or an
 * entry with unknown values degrades to rule-based grouping, never to a load
 * failure, so external catalogs without a taxonomy stay usable.
 */
export function parseFigureYaTaxonomy(value: unknown): Map<string, FigureYaTaxonomyEntry> {
  const entries = new Map<string, FigureYaTaxonomyEntry>();
  if (!value || typeof value !== "object" || (value as { schema?: unknown }).schema !== TAXONOMY_SCHEMA) return entries;
  const modules = (value as { modules?: unknown }).modules;
  if (!modules || typeof modules !== "object") return entries;
  for (const [moduleId, raw] of Object.entries(modules as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as { groups?: unknown; domains?: unknown; kind?: unknown };
    const groups = Array.isArray(record.groups) ? [...new Set(record.groups.filter(isPlotFamilyGroup))] : [];
    const domains = Array.isArray(record.domains) ? [...new Set(record.domains.filter(isDomainId))] : [];
    if (!groups.length && !domains.length) continue;
    entries.set(moduleId, { groups, domains, ...(record.kind === "analysis" ? { kind: "analysis" as const } : {}) });
  }
  return entries;
}
const SHA256 = /^[a-f0-9]{64}$/u;

function previewMediaType(file: string) {
  const extension = path.extname(file).toLocaleLowerCase("en-US");
  if (extension === ".png") return "image/png" as const;
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg" as const;
  if (extension === ".gif") return "image/gif" as const;
  if (extension === ".webp") return "image/webp" as const;
  return undefined;
}

export function figureYaDisplayTitle(module: Pick<FigureYaModule, "moduleId" | "title">): string {
  const raw = module.title.trim();
  if (!raw || raw.toLocaleLowerCase("en-US") === "index") return module.moduleId;
  return raw.replace(/^FIgureYa(?=\d)/u, "FigureYa");
}

export function figureYaDisplayDescription(module: Pick<FigureYaModule, "moduleId" | "requirement" | "application" | "inputSummary" | "fullText">): string {
  const requirement = module.requirement.trim();
  if (requirement) return module.requirement;
  const application = module.application.trim();
  if (application) return application;
  const inputSummary = module.inputSummary.trim();
  if (inputSummary) return inputSummary;
  const line = module.fullText
    .split(/\r?\n/u)
    .map((item) => item.replace(/^[#>*\-\s]+/u, "").trim())
    .find((item) => item.length > 6 && item !== module.moduleId && !/^title\s*:/iu.test(item));
  return line ?? "";
}

function excerpt(module: FigureYaModule, terms: string[]): string {
  const fallback = figureYaDisplayDescription(module).slice(0, 420);
  if (!terms.length) return fallback;
  const text = module.fullText;
  const lower = normalizeSearchText(text);
  let matchIndex = -1;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index >= 0 && (matchIndex < 0 || index < matchIndex)) matchIndex = index;
  }
  if (matchIndex < 0) return fallback;
  const start = Math.max(0, matchIndex - 120);
  const end = Math.min(text.length, matchIndex + 320);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function figureYaLanguages(module: FigureYaModule) {
  const extensions = new Set(module.codeFiles.map((file) => path.extname(file).toLocaleLowerCase()));
  const languages = [];
  if (extensions.has(".r") || extensions.has(".rmd") || extensions.has(".qmd")) languages.push("R");
  if (extensions.has(".py") || extensions.has(".ipynb")) languages.push("Python");
  if (extensions.has(".jl")) languages.push("Julia");
  if (extensions.has(".m")) languages.push("MATLAB");
  if (extensions.has(".sh")) languages.push("Shell");
  return languages.length ? languages : ["none"];
}

function figureYaFamilies(module: FigureYaModule) {
  return inferSearchFamilies(`${module.moduleId} ${module.title} ${module.requirement} ${module.application}`);
}

function matchesFigureYaFilters(module: FigureYaModule, request: SearchRequest, requested: string[], families: string[], languages: string[]) {
  if (request.assetKind && request.assetKind !== "plot_template") return false;
  if (request.reviewStatus && request.reviewStatus !== "not_reviewed") return false;
  if (request.codeStatus) {
    const status = module.codeFiles.length ? "provided" : "none";
    if (request.codeStatus !== status) return false;
  }
  if (
    request.language &&
    !languages.some(
      (language) => language.toLocaleLowerCase() === request.language?.toLocaleLowerCase(),
    )
  ) {
    return false;
  }
  if (request.plotFamily) {
    if (requested.length) return requested.some((family) => families.includes(family));
    return normalizeSearchText(module.fullText).includes(normalizeSearchText(request.plotFamily));
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function catalogPath(value: unknown, field: string): string {
  if (typeof value !== "string" || !value || value.includes("\0")) {
    throw new Error(`${field} must be a non-empty portable path`);
  }
  const normalized = value.replaceAll("\\", "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/u.test(normalized) ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(`${field} is not a portable relative path: ${value}`);
  }
  return normalized;
}

function stringArray(value: unknown, field: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${field} must be an array of strings`);
  }
}

function validateFigureYaCatalog(value: unknown): asserts value is FigureYaCatalog {
  if (!isRecord(value)) throw new Error("FigureYa catalog must be an object");
  if (
    value.schema !== "figure-library.figureya-catalog.v1" &&
    value.schema !== "figure-library.figureya-catalog.v2"
  ) {
    throw new Error(`unsupported catalog schema: ${String(value.schema)}`);
  }
  if (!isRecord(value.figureya) || !isRecord(value.compressed)) {
    throw new Error("FigureYa catalog repository identities are missing");
  }
  for (const [name, repository] of [
    ["figureya", value.figureya],
    ["compressed", value.compressed],
  ] as const) {
    if (typeof repository.repository !== "string" || !repository.repository) {
      throw new Error(`${name}.repository is missing`);
    }
    if (typeof repository.commit !== "string" || !repository.commit) {
      throw new Error(`${name}.commit is missing`);
    }
  }
  if (!Array.isArray(value.modules)) throw new Error("FigureYa catalog modules are missing");
  const ids = new Set<string>();
  for (const [index, item] of value.modules.entries()) {
    if (!isRecord(item) || typeof item.moduleId !== "string" || !item.moduleId) {
      throw new Error(`modules[${index}].moduleId is missing`);
    }
    if (ids.has(item.moduleId)) throw new Error(`duplicate FigureYa moduleId: ${item.moduleId}`);
    ids.add(item.moduleId);
    for (const field of ["codeFiles", "inputFiles", "packages"] as const) {
      stringArray(item[field], `${item.moduleId}.${field}`);
    }
    if (!Array.isArray(item.files)) throw new Error(`${item.moduleId}.files must be an array`);
    for (const [fileIndex, file] of item.files.entries()) {
      if (!isRecord(file)) throw new Error(`${item.moduleId}.files[${fileIndex}] is invalid`);
      catalogPath(file.name, `${item.moduleId}.files[${fileIndex}].name`);
      if (!Number.isSafeInteger(file.size) || Number(file.size) < 0) {
        throw new Error(`${item.moduleId}.files[${fileIndex}].size is invalid`);
      }
    }
    if (item.thumbnail !== undefined) catalogPath(item.thumbnail, `${item.moduleId}.thumbnail`);
    if (item.primaryPreview !== undefined) {
      catalogPath(item.primaryPreview, `${item.moduleId}.primaryPreview`);
    }
    if (item.canonicalCode !== undefined) {
      catalogPath(item.canonicalCode, `${item.moduleId}.canonicalCode`);
    }
    if (item.requiredFiles !== undefined) {
      stringArray(item.requiredFiles, `${item.moduleId}.requiredFiles`);
      item.requiredFiles.forEach((file, fileIndex) =>
        catalogPath(file, `${item.moduleId}.requiredFiles[${fileIndex}]`),
      );
    }
    if (item.archiveAvailable !== true && item.archiveAvailable !== false) {
      throw new Error(`${item.moduleId}.archiveAvailable must be boolean`);
    }
    if (item.archiveAvailable) {
      figureYaArchiveIdentity(item as unknown as FigureYaModule);
      if (value.schema === "figure-library.figureya-catalog.v2") {
        if (!item.archiveSha256 || item.archiveIdentity !== "sha256") {
          throw new Error(`${item.moduleId} lacks required v2 SHA-256 archive identity`);
        }
        if (!Array.isArray(item.requiredFiles)) {
          throw new Error(`${item.moduleId} lacks required v2 requiredFiles`);
        }
      }
    }
    figureYaPreviewIdentity(item as unknown as FigureYaModule);
  }
}

function applyPreviewManifest(catalog: FigureYaCatalog, value: unknown) {
  if (
    !isRecord(value) ||
    value.schema !== "figure-library.figureya-preview-manifest.v1" ||
    value.providerId !== FIGUREYA_PROVIDER_ID ||
    value.sourceRepository !== catalog.figureya.repository ||
    value.sourceCommit !== catalog.figureya.commit ||
    !Array.isArray(value.previews)
  ) {
    throw new Error("FigureYa preview manifest identity is invalid");
  }
  const modules = new Map(catalog.modules.map((module) => [module.moduleId, module]));
  const seen = new Set<string>();
  let previous = "";
  for (const [index, raw] of value.previews.entries()) {
    if (
      !isRecord(raw) ||
      typeof raw.moduleId !== "string" ||
      !raw.moduleId ||
      typeof raw.file !== "string" ||
      !Number.isSafeInteger(raw.bytes) ||
      Number(raw.bytes) <= 0 ||
      typeof raw.sha256 !== "string" ||
      !SHA256.test(raw.sha256) ||
      typeof raw.mediaType !== "string"
    ) {
      throw new Error(`FigureYa preview manifest entry ${index} is invalid`);
    }
    if (previous && previous >= raw.moduleId) {
      throw new Error("FigureYa preview manifest is not canonically ordered");
    }
    previous = raw.moduleId;
    if (seen.has(raw.moduleId)) throw new Error(`duplicate FigureYa preview: ${raw.moduleId}`);
    seen.add(raw.moduleId);
    const module = modules.get(raw.moduleId);
    if (!module) throw new Error(`preview manifest references unknown module: ${raw.moduleId}`);
    const declared = module.primaryPreview ?? module.thumbnail;
    if (!declared || catalogPath(raw.file, `${raw.moduleId}.preview.file`) !== declared) {
      throw new Error(`preview manifest path disagrees with the Catalog: ${raw.moduleId}`);
    }
    const expectedMediaType = previewMediaType(declared);
    if (!expectedMediaType || raw.mediaType !== expectedMediaType) {
      throw new Error(`preview manifest media type disagrees with its path: ${raw.moduleId}`);
    }
    module.previewBytes = Number(raw.bytes);
    module.previewSha256 = raw.sha256;
    module.previewMediaType = expectedMediaType;
    figureYaPreviewIdentity(module);
  }
  const missing = catalog.modules
    .filter((module) => (module.primaryPreview ?? module.thumbnail) && !seen.has(module.moduleId))
    .map((module) => module.moduleId);
  if (missing.length) {
    throw new Error(`FigureYa preview manifest is incomplete: ${missing.slice(0, 5).join(", ")}`);
  }
}

export class CatalogIndex {
  readonly catalog: FigureYaCatalog;
  readonly assetsDir: string;

  readonly sourceIdentity: string;
  private readonly byId: Map<string, FigureYaModule>;
  private readonly documents = new Map<string, SearchDocument>();
  private readonly facets = new Map<string, { languages: string[]; families: string[] }>();
  private readonly availability = new PreviewAvailability();
  private readonly downloads?: PreviewDownloadStore;
  private readonly taxonomy: Map<string, FigureYaTaxonomyEntry>;
  private constructor(
    catalog: FigureYaCatalog,
    assetsDir: string,
    sourceIdentity: string,
    downloads?: PreviewDownloadStore,
    taxonomy = new Map<string, FigureYaTaxonomyEntry>(),
  ) {
    this.catalog = catalog;
    this.byId = new Map(catalog.modules.map(module => [module.moduleId, module]));
    this.sourceIdentity = sourceIdentity;
    this.assetsDir = assetsDir;
    this.downloads = downloads;
    this.taxonomy = taxonomy;
  }
  /** Reviewed groups and domains of a module, when the bundled taxonomy lists it. */
  taxonomyEntry(moduleId: string) { return this.taxonomy.get(moduleId); }
  get previewDownloads() { return this.downloads; }

  static async load(assetsDir = process.env.FIGUREYA_ASSETS_DIR ?? DEFAULT_ASSETS_DIR, downloadOptions: PreviewDownloadOptions = {}) {
    const raw = await fs.readFile(path.join(assetsDir, "catalog.json"), "utf8");
    const catalog: unknown = JSON.parse(raw);
    validateFigureYaCatalog(catalog);
    const hash = createHash("sha256").update(raw);
    try {
      const manifest = await fs.readFile(path.join(assetsDir, PREVIEW_MANIFEST), "utf8");
      hash.update("\0preview\0").update(manifest);
      applyPreviewManifest(
        catalog,
        JSON.parse(manifest) as unknown,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Legacy/external catalogs remain readable, but their unpinned previews
      // are deliberately unavailable until an identity manifest is supplied.
    }
    const expected = catalog.modules.flatMap(module => {
      const identity = figureYaPreviewIdentity(module);
      const file = module.primaryPreview ?? module.thumbnail;
      return identity && file ? [{ path: file, bytes: identity.bytes, sha256: identity.digest, mediaType: identity.mediaType }] : [];
    });
    const downloads = await PreviewDownloadStore.load(assetsDir, FIGUREYA_PROVIDER_ID, expected, downloadOptions);
    let taxonomy = new Map<string, FigureYaTaxonomyEntry>();
    try {
      const metadata = await fs.readFile(path.join(assetsDir, TAXONOMY_FILE), "utf8");
      hash.update("\0taxonomy\0").update(metadata);
      taxonomy = parseFigureYaTaxonomy(JSON.parse(metadata) as unknown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (downloads) hash.update("\0downloads\0").update(downloads.cacheIdentity);
    return new CatalogIndex(catalog, assetsDir, hash.digest("hex"), downloads, taxonomy);
  }

  private async loadPreview(module: FigureYaModule, allowDownload = true) {
    const previewPath = module.primaryPreview ?? module.thumbnail;
    if (!previewPath) return undefined;
    const identity = figureYaPreviewIdentity(module);
    if (!identity) throw new Error(`preview has no pinned SHA-256 identity for ${module.moduleId}`);
    if (!isMcpImagePath(previewPath)) {
      throw new Error(
        `preview format ${path.extname(previewPath) || "unknown"} cannot be returned as an MCP image`,
      );
    }
    if (this.downloads) {
      const bytes = await this.downloads.read(previewPath, allowDownload);
      const mimeType = previewMediaType(previewPath);
      if (!mimeType || mimeType !== identity.mediaType) throw new Error("Downloaded preview MIME disagrees with the catalog");
      return { bytes, mimeType, extension: path.posix.extname(previewPath).toLowerCase() };
    }
    const { file } = await regularPreviewFile(this.assetsDir, previewPath);
    const bytes = new Uint8Array(await fs.readFile(file));
    const extension = path.extname(file).toLocaleLowerCase();
    const mimeType = previewMediaType(file);
    if (!mimeType || identity.mediaType !== mimeType) {
      throw new Error(`preview MIME identity disagrees with its path for ${module.moduleId}`);
    }
    if (
      bytes.byteLength !== identity.bytes ||
      sha256(bytes) !== identity.digest
    ) {
      throw new Error(`preview bytes disagree with the pinned SHA-256 identity for ${module.moduleId}`);
    }
    assertMcpImageBytes({ bytes, mimeType, extension });
    return { bytes, extension, mimeType };
  }

  async previewAvailable(module: FigureYaModule) {
    if (this.downloads) return this.downloads.has(module.primaryPreview ?? module.thumbnail ?? "");
    try {
      const file = module.primaryPreview ?? module.thumbnail;
      const identity = figureYaPreviewIdentity(module);
      if (!file || !identity) return false;
      const pin = `${identity.digest}:${identity.bytes}:${identity.mediaType}`;
      await this.availability.validate(this.assetsDir, file, pin, () => this.loadPreview(module, false));
      return true;
    } catch {
      return false;
    }
  }

  get(moduleId: string) {
    return this.byId.get(moduleId);
  }

  private moduleFacets(module: FigureYaModule) {
    let facets = this.facets.get(module.moduleId);
    if (!facets) this.facets.set(module.moduleId, facets = { languages: figureYaLanguages(module), families: figureYaFamilies(module) });
    return facets;
  }

  private searchDocument(module: FigureYaModule) {
    const existing = this.documents.get(module.moduleId);
    if (existing) return existing;
    const taxonomy = this.taxonomy.get(module.moduleId);
    const document = compileSearchDocument({
      templateId: module.moduleId,
      title: figureYaDisplayTitle(module),
      description: figureYaDisplayDescription(module),
      application: module.application,
      dataProfile: module.inputSummary,
      inputFiles: module.inputFiles,
      codeFiles: module.codeFiles,
      packages: module.packages,
      ...(taxonomy
        ? {
            // The reviewed groups and domains are searchable by their Chinese labels as well.
            derivedTags: true,
            tags: [
              ...taxonomy.groups.map((group) => PLOT_FAMILY_GROUPS.find((item) => item.id === group)?.label ?? group),
              ...taxonomy.domains.map((domain) => DOMAINS.find((item) => item.id === domain)?.label ?? domain),
            ],
            familyGroups: taxonomy.groups,
            domains: taxonomy.domains,
          }
        : {}),
    });
    this.documents.set(module.moduleId, document);
    return document;
  }

  async searchAll(request: SearchRequest): Promise<TemplateCandidate[]> {
    const intent = request.browse ? undefined : buildSearchIntent(request);
    const requested = request.plotFamily ? inferSearchFamilies(request.plotFamily) : [];
    const matches = this.catalog.modules
      .filter(module => {
        if (!request.plotFamily && !request.language) return matchesFigureYaFilters(module, request, requested, [], []);
        const { families, languages } = this.moduleFacets(module);
        return matchesFigureYaFilters(module, request, requested, families, languages);
      })
      .map(module => ({ module, evidence: intent ? scoreSearchDocument(this.searchDocument(module), intent) : browseEvidence }))
      .filter(({ evidence }) => keepSearchHit(evidence.score, request))
      .sort(
        (left, right) =>
          compareSearchHits(left.module.moduleId, left.evidence.score, right.module.moduleId, right.evidence.score, request),
      );
    return Promise.all(
      matches.map(async ({ module, evidence }) => {
        const warnings = [];
        if (module.inputFiles.length === 0) warnings.push("目录中未识别到示例输入文件");
        if (!module.archiveAvailable) warnings.push("固定版本压缩包不可用，将无法自动完整下载");
        if (module.archiveAvailable && !module.archiveSha256) {
          warnings.push("归档使用旧版 Git blob SHA-1 身份；获取后会计算并锁定 SHA-256");
        }
        const previewAvailable = !request.metadataOnly && (request.deferPreviewValidation
          ? Boolean((module.primaryPreview ?? module.thumbnail) && figureYaPreviewIdentity(module))
          : await this.previewAvailable(module));
        if ((module.primaryPreview ?? module.thumbnail) && !previewAvailable) {
          warnings.push("目录声明的预览未通过路径、SHA-256、格式或图像结构完整性校验");
        }
        warnings.push("上游代码尚未经过本地审核，也未由 ScientificFigureLibrary 执行");
        const exactSelector = figureYaCandidateSelector(this.catalog, module, "template");
        const taxonomy = this.taxonomy.get(module.moduleId);
        const facets = this.moduleFacets(module);
        return {
          templateId: module.moduleId,
          providerId: FIGUREYA_PROVIDER_ID,
          exactSelector,
          sourceLabel: "FigureYa",
          title: figureYaDisplayTitle(module),
          retrievalScore: request.browse ? 1 : evidence.score,
          ...(evidence.matchEvidence ? { matchEvidence: evidence.matchEvidence } : {}),
          matchedTerms: request.browse ? [] : evidence.matchedTerms.slice(0, 12),
          reasons: request.browse ? ["图库浏览"] : evidence.reasons,
          warnings,
          excerpt: excerpt(module, evidence.matchedTerms),
          description: figureYaDisplayDescription(module),
          application: module.application,
          dataProfile: module.inputSummary,
          inputFiles: module.inputFiles,
          codeFiles: module.codeFiles,
          packages: module.packages,
          materializable: module.archiveAvailable,
          previewAvailable,
          ...(this.downloads ? { previewDelivery: "download" as const, searchPreviewAvailable: previewAvailable } : {}),
          previewRef: previewAvailable
            ? {
                schema: "figure-library.provider-preview-ref.v1" as const,
                providerId: FIGUREYA_PROVIDER_ID,
                exactSelector,
              }
            : undefined,
          assetKind: "plot_template" as const,
          language: facets.languages[0] ?? "none",
          plotFamily: facets.families[0] ?? "",
          ...(taxonomy?.groups.length ? { familyGroups: taxonomy.groups } : {}),
          ...(taxonomy?.domains.length ? { domains: taxonomy.domains } : {}),
          ...(taxonomy?.kind ? { templateKind: taxonomy.kind } : {}),
          reviewStatus: "not_reviewed" as const,
          codeStatus: module.codeFiles.length ? ("provided" as const) : ("none" as const),
          executionStatus: "not_run" as const,
          upstreamStatus: module.archiveAvailable ? ("published" as const) : ("available" as const),
          license: "CC BY-NC-SA 4.0",
          sourceUrl: module.sourceUrl,
          reportUrl: module.reportUrl,
          management: {
            templateId: module.moduleId,
            canArchive: false,
            canUpdate: false,
          },
        };
      }),
    );
  }

  async search(request: SearchRequest): Promise<TemplateCandidate[]> {
    const limit = Math.min(Math.max(request.limit ?? 6, 1), 12);
    return (await this.searchAll(request)).slice(0, limit);
  }

  async preview(templateIdOrSelector: string | ExactTemplateSelector, allowDownload = true) {
    let templateId: string;
    if (typeof templateIdOrSelector === "string") {
      templateId = templateIdOrSelector;
    } else {
      assertExactTemplateSelector(templateIdOrSelector);
      if (templateIdOrSelector.providerId !== FIGUREYA_PROVIDER_ID) return;
      if (
        templateIdOrSelector.kind !== "figureya-module.v1" &&
        templateIdOrSelector.kind !== "figureya-source-module.v1"
      ) {
        return;
      }
      if (templateIdOrSelector.kind === "figureya-module.v1") {
        assertFigureYaExactSelector(templateIdOrSelector);
      } else {
        assertFigureYaSourceExactSelector(templateIdOrSelector);
      }
      const moduleId = templateIdOrSelector.identity.moduleId;
      const sourceCommit = templateIdOrSelector.identity.sourceCommit;
      if (typeof moduleId !== "string" || sourceCommit !== this.catalog.figureya.commit) return;
      templateId = moduleId;
      const selectedModule = this.get(templateId);
      if (!selectedModule) return;
      if (templateIdOrSelector.kind === "figureya-module.v1") {
        assertFigureYaSelectorMatches(
          templateIdOrSelector,
          this.catalog,
          selectedModule,
          templateIdOrSelector.identity.mode,
        );
      } else {
        assertFigureYaSourceSelectorMatches(
          templateIdOrSelector,
          this.catalog,
          selectedModule,
        );
      }
    }
    const module = this.get(templateId);
    if (!module) return;
    return this.loadPreview(module, allowDownload);
  }

  /**
   * Compatibility shim for older hosts.  It intentionally does not inline
   * image bytes; callers must preview one selected candidate explicitly.
   */
  async withPreviews(candidates: TemplateCandidate[]) {
    return candidates;
  }

}
