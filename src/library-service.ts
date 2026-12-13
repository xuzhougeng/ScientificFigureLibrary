import { legacyValidationState, type ValidationStateV1 } from "./validation-state.ts";
import { canonicalJsonSha256, sha256 as sha256Hex } from "./digests.ts";
import { createHash, randomBytes } from "node:crypto";
import { CustomTagStore, customTagKey } from "./local/custom-tags.ts";
import { FavoriteStore } from "./local/favorites.ts";
import { createGalleryCache } from "./local/gallery-cache.ts";
import fs from "node:fs/promises";
import path from "node:path";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CatalogIndex } from "./catalog.ts";
import { buildSearchIntent, normalizeSearchText, rankProviderCandidates } from "./search-ranking.ts";
import { defineBundleOperations } from "./bundle-tools.ts";
import { inspectLibraryWriteLock } from "./cross-runtime-lock.ts";
import {
  type CurrentLibraryContext,
  defineLibraryBindingOperations,
} from "./library-binding-tools.ts";
import { LibraryRuntime, readLibraryRootMarker } from "./library-runtime.ts";
import { WorkspaceRuntime } from "./workspace-runtime.ts";
import { firstRunSetupLines, firstRunSetupPayload, firstRunSetupStatus } from "./first-run-setup.ts";
import { definePublishOperations } from "./publish-tools.ts";
import { defineLifecycleOperations } from "./lifecycle-tools.ts";
import { defineMaterializationOperations } from "./materialization-tools.ts";
import { defineGitHubPublicationOperations } from "./github-publication-tools.ts";
import { defineOpenFigurePrOperations } from "./open-figure-pr-tools.ts";
import { definePublicationExportOperations } from "./publication-export-tools.ts";
import { defineProviderSourceOperations } from "./provider-source-tools.ts";
import { ProviderSourceManager } from "./provider-sources.ts";
import { createRuntimeProviderController } from "./provider-runtime.ts";
import {
  PublicCatalogProviderAdapter,
} from "./public-catalog-provider.ts";
import {
  DiagnosticsManager,
  UI_DIAGNOSTIC_EVENTS,
  type DiagnosticsExportInput,
} from "./diagnostics.ts";
import {
  PreviewConfirmationStore,
  PreviewProtocolError,
} from "./preview-confirmation.ts";
import { loadProviderPreview } from "./preview-service.ts";
import {
  SEARCH_MAX_PAGE_DATA_URL_BYTES,
  SEARCH_MAX_DATA_URL_BYTES,
  prepareThumbnailImage,
  prepareTransportImage,
  singlePreviewBudget,
} from "./transport-image.ts";
import { assertExactTemplateSelector, canonicalSelectorJson, exactSelectorDigest, FIGUREYA_PROVIDER_ID } from "./providers.ts";
import {
  PERSONAL_MODULE_PROVIDER_ID,
  LOCAL_LIBRARY_PROVIDER_ID,
} from "./providers.ts";
import {
  clearPreviewCache,
  inspectPreviewCache,
  prefetchPreviewCache,
  type PreviewCacheGallery,
} from "./preview-downloads.ts";
import { OFFICIAL_OPEN_FIGURE_MANIFEST_URL } from "./open-figure-official-channel.ts";
import { COMMUNITY_PROVIDER_ID } from "./public-catalog-provider.ts";
import {
  createDefaultProviderRegistry,
  createProviderContext,
  UnavailableProviderAdapter,
  type MutableProviderRegistry,
  libraryBindingDigest,
  type ProviderRegistry,
} from "./provider-registry.ts";
import { BundledProviderPreferenceStore } from "./bundled-provider-preferences.ts";
import { loadNetworkAccess } from "./network-access.ts";
import type {
  ExactTemplateSelector,
  SearchRequest,
  TemplateCandidate,
} from "./types.ts";
import { VersionedTemplateLibrary } from "./versioned-library.ts";
import { VERSION } from "./version.ts";
import { outcome, outcomeText, terminal } from "./tool-outcome.ts";
import { defineGuidanceOperations } from "./guidance.ts";
import { LOCAL_GALLERY_PAGE_SIZE, MAX_LOCAL_GALLERY_PAGE_SIZE, type LocalOperations } from "./local/contracts.ts";
import { createReferenceCache } from "./local/reference-cache.ts";
import { LocalThumbnailStore } from "./local/thumbnails.ts";
import { OperationRegistry, resourceTemplate } from "./service/operations.ts";
import {
  CANDIDATE_IMAGE_URI_TEMPLATE,
  MAX_CANDIDATE_IMAGES,
  defineCandidateImages,
  scopedCandidateId,
} from "./candidate-images.ts";
import { prepareCandidateImages, prepareCandidatePage, registerTransport } from "./candidate-thumbnails.ts";
import { closeTransportImagePool } from "./transport-image-pool.ts";
import { describeMetadata, candidateMetadata, catalogCandidateMetadata } from "./service/metadata.ts";
import { formatCodeInspectionLines, inspectTemplateCode } from "./code-inspection.ts";
import { defineCatalogListing, facet as facetCounts, type Facet } from "./catalog-listing.ts";
import { candidateDomains, DOMAIN_IDS, type DomainId } from "./domains.ts";
import { inPlotFamilyGroup, PLOT_FAMILY_GROUP_IDS, plotFamilyGroups, type PlotFamilyGroup } from "./plot-family-groups.ts";

export { VERSION };
export const MATERIALIZATION_PROTOCOL_VERSION = 3;
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
const RESOURCE_URI = `ui://figure-library/candidates-v${VERSION}.html`;
const APP_HTML = path.resolve(import.meta.dirname, "mcp-app.html");
const HASH = /^[a-f0-9]{64}$/u;

type ThumbnailMode = "url" | "lazy";
const thumbnailDelivery = z.enum(["inline", "url", "lazy"]);

const ExactSelectorSchema = z.record(z.string(), z.unknown());
const ProviderSelectionInput = z.object({
  providerId: z.string().min(1).max(200),
  exactSelector: ExactSelectorSchema,
});
export const DescribeInput = ProviderSelectionInput.extend({
  includeCode: z.boolean().optional().describe(
    "Read-only fast-lane: include the exact revision's canonical plotting script text without writing files to disk.",
  ),
  includeInputs: z.boolean().optional().describe(
    "Read-only fast-lane: include example input-table column names and first sample rows (defaults to true when includeCode is true).",
  ),
  allowNetwork: z.boolean().optional().describe(
    "Allow fetching and SHA-256-verifying a commit-pinned FigureYa or Open Figure Module archive in memory when not cached in the local Source Pack (default false).",
  ),
});
export const MetadataCatalogInput = z.object({
  providerIds: z.array(z.string().min(1).max(200)).min(1).max(16).optional(),
  familyGroup: z.enum(PLOT_FAMILY_GROUP_IDS).optional(),
  domain: z.enum(DOMAIN_IDS).optional(),
  plotFamily: z.string().min(1).max(200).optional(),
  language: z.string().min(1).max(100).optional(),
  assetKind: z.enum(["plot_template", "visual_reference"]).optional(),
  offset: z.number().int().min(0).optional().default(0),
  limit: z.number().int().min(0).max(100).optional().default(50),
  detail: z.enum(["compact", "full"]).optional().default("compact"),
  includeDuplicates: z.boolean().optional().default(false),
  includeAnalysisOnly: z.boolean().optional(),
}).strict();
const SearchInput = z.object({
  resultSetId: z.string().min(1).max(256).optional().describe("Present the exact cached result set returned by an Open Figure PR Plan; keep its query, filters, providers and limit unchanged."),
  query: z.string().min(1).max(2_000),
  dataProfile: z.string().max(2_000).optional(),
  visualProfile: z.string().max(2_000).optional(),
  assetKind: z.enum(["plot_template", "visual_reference"]).optional(),
  language: z.string().min(1).max(100).optional(),
  plotFamily: z.string().min(1).max(200).optional(),
  reviewStatus: z.enum(["not_reviewed", "draft", "approved", "archived"]).optional(),
  codeStatus: z.enum(["none", "scaffold", "provided", "reviewed"]).optional(),
  providerIds: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(16)
    .optional(),
  includeDuplicates: z.boolean().optional()
    .describe("Include Open Figure Modules entries whose templateId is already present in Local Published (default false)."),
  limit: z.number().int().min(1).max(12).optional().default(6),
});
export const MetadataSearchInput = SearchInput.omit({ resultSetId: true }).strict();
const SearchPageInput = z.object({
  resultSetId: z.string().min(1).max(256),
  cursor: z.string().min(1).max(256),
});
const ExactPreviewInput = ProviderSelectionInput.extend({
  resultSetId: z.string().min(1).max(256),
});
const ConfirmPreviewInput = z.object({
  previewChallenge: z.string().min(1).max(256),
});
const HeadlessPlotTaskInput = z.object({
  resultSetId: z.string().min(1).max(256),
  selections: z.array(ProviderSelectionInput).min(1).max(12),
});
const PreviewInput = ProviderSelectionInput.extend({
  destination: z.string().min(1).max(4_000).optional(),
});
const SourceStatusInput = z.object({
  sourcePackDir: z.string().min(1).max(4_000).optional(),
  moduleSourcePackDir: z.string().min(1).max(4_000).optional(),
});
const UiDiagnosticInput = z.object({
  event: z.enum(UI_DIAGNOSTIC_EVENTS),
  resultSetId: z.string().min(1).max(256),
  candidateId: z.string().min(1).max(256),
  correlationId: z.string().min(1).max(256).optional(),
  durationMs: z.number().finite().min(0).max(60 * 60 * 1_000).optional(),
  payloadBytes: z.number().int().min(0).max(16 * 1024 * 1024).optional(),
  previewBytes: z.number().int().min(0).max(16 * 1024 * 1024).optional(),
});
const DiagnosticsExportInputSchema = z.object({
  scope: z
    .enum(["last_operation", "current_session", "correlation_id", "time_range"])
    .optional()
    .default("current_session"),
  correlationId: z.string().min(1).max(256).optional(),
  since: z.string().min(1).max(64).optional(),
  until: z.string().min(1).max(64).optional(),
  detail: z
    .enum(["summary", "sanitized_bundle", "full_local"])
    .optional()
    .default("sanitized_bundle"),
  includeUserText: z.boolean().optional().default(false),
  includeAbsolutePaths: z.boolean().optional().default(false),
});

function failed(prefix: string, error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLocaleLowerCase("en-US");
  if (lower.includes("stale") || lower.includes("does not match exact")) {
    return terminal(outcome("conflict", "stale_selector", `${prefix}: ${message}`, "create_new_plan"));
  }
  if (lower.includes("unknown") || lower.includes("not found")) {
    return terminal(outcome("not_found", "selection_not_found", `${prefix}: ${message}`));
  }
  return terminal(outcome("failed", "operation_failed", `${prefix}: ${message}`));
}

function candidateValidationState(candidate: TemplateCandidate) {
  return candidate.validationState ?? legacyValidationState(candidate.executionStatus);
}

function sourcePackForProvider(providerId: string) {
  if (providerId === "org.figureya.module") return "global-figureya";
  if (providerId === PERSONAL_MODULE_PROVIDER_ID) return "global-open-modules";
  if (providerId === LOCAL_LIBRARY_PROVIDER_ID) return "global-store";
  return "provider-default";
}

function headlessPlotTaskItem(candidate: TemplateCandidate) {
  return {
    providerId: candidate.providerId,
    templateId: candidate.templateId,
    exactSelector: candidate.exactSelector,
    ...(candidate.materializationSelectors ? { materializationSelectors: candidate.materializationSelectors } : {}),
    ...(candidate.materializationModes ? { materializationModes: candidate.materializationModes } : {}),
    title: candidate.title,
    ...(candidate.titleEn ? { titleEn: candidate.titleEn } : {}),
    description: candidate.description,
    application: candidate.application ?? "",
    dataProfile: candidate.dataProfile ?? "",
    ...(candidate.visualProfile ? { visualProfile: candidate.visualProfile } : {}),
    validationState: candidateValidationState(candidate),
    warnings: candidate.warnings,
    inputFiles: candidate.inputFiles,
    codeFiles: candidate.codeFiles ?? [],
    packages: candidate.packages,
    ...(candidate.scientificQuestion ? { scientificQuestion: candidate.scientificQuestion } : {}),
    ...(candidate.previewSha256 ? { candidateThumbnailSha256: candidate.previewSha256 } : {}),
    previewState: { appPreviewViewed: "unknown", agentReviewRequired: true, previewReceipt: null },
    materialState: {
      status: "unknown",
      sourcePack: sourcePackForProvider(candidate.providerId),
      networkRequired: "unknown",
    },
    executionState: { status: "not_started" },
  };
}

function validationStateText(state: ValidationStateV1) {
  return [
    `plotExecution=${state.plotExecution.status} (scope=${state.plotExecution.scope})`,
    `upstreamWorkflow=${state.upstreamWorkflow.status} (scope=${
      state.upstreamWorkflow.scope ?? "unspecified"
    })`,
    `scientificValidation=${state.scientificValidation.status} (source=${
      state.scientificValidation.decisionSource ?? "unspecified"
    })`,
  ];
}

function candidateText(candidates: Array<TemplateCandidate & { candidateId: string; thumbnailUri?: string }>) {
  if (!candidates.length) {
    return "No keyword match in the selected Providers. Keyword search misses descriptive wording; call figure_library_list_catalog and choose by meaning before telling the user the library lacks this figure type. Do not retry the same search.";
  }
  const publicationReview = candidates.some((candidate) => candidate.matchKind);
  return [
    ...(publicationReview ? ["PUBLICATION_REVIEW: compare these exact candidates and wait for explicit user confirmation; do not materialize or plot them. Retrieval scores are not duplication proof."] : []),
    "Present these candidates in the host or optional App. Use figure_library_get_candidate_images or the returned thumbnail URIs for host display, then wait for user selection.",
    ...candidates.flatMap((candidate, index) => [
      `${index + 1}. ${candidate.title}`,
      `   CANDIDATE_ID: ${candidate.candidateId}`,
      ...(candidate.thumbnailUri ? [`   THUMBNAIL_URI: ${candidate.thumbnailUri}`] : []),
      `   PROVIDER_ID: ${candidate.providerId}`,
      `   TEMPLATE_ID: ${candidate.templateId}`,
      `   EXACT_SELECTOR: ${JSON.stringify(candidate.exactSelector)}`,
      `   RETRIEVAL_SCORE: ${candidate.retrievalScore}/100`,
      ...(candidate.matchKind
        ? [`   MATCH_KIND: ${candidate.matchKind}; retrieval score is ranking evidence, not proof of duplication.`]
        : []),
      `   STATE: review=${candidate.reviewStatus}; code=${candidate.codeStatus}; ${validationStateText(
        candidateValidationState(candidate),
      ).join("; ")}`,
      ...(candidate.canonicalPreviewDecision
        ? [
            `   CANONICAL_PREVIEW: ${candidate.canonicalPreviewDecision.reason}; asset=${candidate.canonicalPreviewDecision.assetPath}`,
          ]
        : []),
      `   PREVIEW_AVAILABLE: ${candidate.previewAvailable}`,
      ...(candidate.materializationModes?.length
        ? [`   MATERIALIZATION_MODES: ${candidate.materializationModes.join(", ")}`]
        : []),
      ...(candidate.matchEvidence ? [`   MATCH_EVIDENCE: ${JSON.stringify(candidate.matchEvidence)}`] : []),
      `   REASONS: ${candidate.reasons.join("; ") || "catalog metadata match"}`,
      ...(candidate.warnings.length
        ? [`   WARNINGS: ${candidate.warnings.join("; ")}`]
        : []),
    ]),
    publicationReview ? "NEXT_STEP: wait for the user to confirm whether these publication candidates are duplicates. No Apply before confirmation." : "NEXT_STEP: wait for user selection. In an agent-only Host, call figure_library_create_plot_task_headless with only the explicitly selected candidates. In an Apps Host, wait for updateModelContext. When either path returns schema=figure-library.app-plot-task-handoff.v2 and handoffMode=agent_plot_task, process every taskItems entry in the current project. Otherwise do not call an exact-preview tool unless the user explicitly delegates headless visual review.",
  ].join("\n");
}

type ParsedSearchInput = Omit<z.infer<typeof SearchInput>, "providerIds" | "resultSetId"> & {
  providerIds: string[];
  browse?: boolean;
  /** Catalog listing only: canonical figure-type group applied after Provider search. */
  familyGroup?: PlotFamilyGroup;
  /** Catalog listing only: research domain applied after Provider search. */
  domain?: DomainId;
  /** Catalog listing only: exact Provider-qualified template keys to re-list. */
  templateKeys?: string[];
  /** Exclude data-preparation/analysis-only entries that draw no figure when false. */
  includeAnalysisOnly?: boolean;
};

/** Provider IDs and template IDs never contain a space, so it is a safe separator. */
const templateKey = (providerId: string, templateId: string) => `${providerId} ${templateId}`;
const ANALYSIS_QUERY_PATTERN =
  /\b(fpkm|tpm|count2|deseq2|limma|edger|combat|psm|geo2|reannotation|pubmed|viper|magic|ssea|ntppam|pmap|rmr|shiny)\b|(转换|批次效应|去批次|匹配|词频|重注释|数据下载)/iu;

function searchQueryDigest(input: ParsedSearchInput) {
  return canonicalJsonSha256({
    schema: "figure-library.search-query.v1",
    query: input.query,
    dataProfile: input.dataProfile ?? null,
    visualProfile: input.visualProfile ?? null,
    assetKind: input.assetKind ?? null,
    language: input.language ?? null,
    plotFamily: input.plotFamily ?? null,
    reviewStatus: input.reviewStatus ?? null,
    codeStatus: input.codeStatus ?? null,
    providerIds: [...input.providerIds].sort(),
    limit: input.limit,
    browse: input.browse === true,
    ...(input.familyGroup ? { familyGroup: input.familyGroup } : {}),
    ...(input.domain ? { domain: input.domain } : {}),
    ...(input.templateKeys ? { templateKeys: [...input.templateKeys].sort() } : {}),
    ...(input.includeDuplicates ? { includeDuplicates: true } : {}),
    ...(input.includeAnalysisOnly !== undefined ? { includeAnalysisOnly: input.includeAnalysisOnly } : {}),
  });
}

function previewFailure(prefix: string, error: unknown): CallToolResult {
  if (error instanceof PreviewProtocolError) {
    return terminal(
      outcome(
        error.code === "preview_required" || error.code === "ui_confirmation_required"
          ? "blocked"
          : "conflict",
        error.code,
        `${prefix}: ${error.message}`,
        error.code === "search_results_stale" ? "preview_selected_candidate" : "ask_user",
      ),
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("preview_unavailable")) {
    return terminal(
      outcome("blocked", "preview_unavailable", `${prefix}: ${message}`, "ask_user"),
    );
  }
  if (message.includes("preview_stale")) {
    return terminal(
      outcome("conflict", "preview_stale", `${prefix}: ${message}`, "preview_selected_candidate"),
    );
  }
  return failed(prefix, error);
}

async function countLegacyFlat(root: string) {
  const directory = path.join(root, "templates");
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let count = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    try {
      const stat = await fs.lstat(path.join(directory, entry.name, "template.json"));
      if (stat.isFile() && !stat.isSymbolicLink()) count += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return count;
}

interface SearchSessionState {
  presented?: boolean;
  input: ParsedSearchInput;
  request: SearchRequest;
  candidates: TemplateCandidate[];
  queryDigest: string;
  catalogRevision: string;
  libraryBindingDigest: string;
  providerMatches: Record<string, number>;
  providerFailures: Record<
    string,
    { health: "degraded" | "corrupt"; errorCode: string; safeMessage: string }
  >;
  candidatesById: Map<string, TemplateCandidate>;
  /** Group and domain counts over the matches before the group/domain filters, so a client can offer them as facets. */
  facets: { familyGroup: Facet; domain: Facet };
  /** Created by figure_library_list_catalog; may be continued by offset. */
  catalogListing?: boolean;
  deduplicatedCount?: number;
  excludedAnalysisCount?: number;
}

export interface LibraryServiceOptions {
  /** One-shot metadata consumers use the locally installed snapshot, without automatic background refresh. */
  metadataOnly?: boolean;
  favoritesDirectory?: string;
  registry?: ProviderRegistry;
  providerSourceManager?: ProviderSourceManager;
  personalModuleRoot?: string;
  officialOpenFigure?: import("./open-figure-official-source.ts").OfficialOpenFigureSourceManager;
  /** Internal transport injection for deterministic publication integration tests. */
  openFigurePr?: { ghRunner: import("./github-client.ts").GhRunner; receiptDirectory: string };
}

export async function createLibraryService(options: LibraryServiceOptions = {}) {
  const operations = new OperationRegistry();
  const favorites = new FavoriteStore(options.favoritesDirectory);
  const localThumbnails = new LocalThumbnailStore();
  const diagnostics = new DiagnosticsManager();
  const [index, providerController] = await Promise.all([
    CatalogIndex.load(),
    options.registry ? undefined : createRuntimeProviderController({
      manager: options.providerSourceManager,
      personalModuleRoot: options.personalModuleRoot,
      officialOpenFigure: options.officialOpenFigure,
    }),
    !options.metadataOnly && loadNetworkAccess(),
    !options.metadataOnly && diagnostics.start(),
  ]);
  if (!options.metadataOnly) providerController?.officialOpenFigure?.refreshOnProcessStart();
  const registry = options.registry ?? providerController?.registry ?? createDefaultProviderRegistry();
  const bundledPreferences = providerController?.bundledPreferences ?? (
    "applyEnabledOverrides" in registry
      ? new BundledProviderPreferenceStore({ registry: registry as MutableProviderRegistry })
      : undefined
  );
  if (!providerController) await bundledPreferences?.load();
  const providerSourceManager =
    options.providerSourceManager ?? providerController?.manager ?? new ProviderSourceManager();
  const liveModuleCatalogs = () => providerController?.getModuleCatalogs();
  const runtime = new LibraryRuntime();
  const workspaceRuntime = new WorkspaceRuntime();
  const previewConfirmations = new PreviewConfirmationStore<SearchSessionState>();
  const contexts = new Map<string, CurrentLibraryContext>();
  const currentLibraries = async () => {
    const snapshot = await runtime.current();
    const existing = contexts.get(snapshot.contextKey);
    if (existing) return existing;
    const context: CurrentLibraryContext = {
      snapshot,
      versionedLibrary: new VersionedTemplateLibrary(snapshot),
    };
    contexts.set(snapshot.contextKey, context);
    if (contexts.size > 8) contexts.delete(contexts.keys().next().value as string);
    return context;
  };
  const customTags = new CustomTagStore(async () => (await currentLibraries()).snapshot);
  const providerContextFor = (context: CurrentLibraryContext, sourcePackDir?: string, moduleSourcePackDir?: string) =>
    createProviderContext(context, index, {
      ...(liveModuleCatalogs() ? { moduleCatalogs: liveModuleCatalogs() } : {}),
      ...(providerController?.officialOpenFigure
        ? { officialOpenFigure: providerController.officialOpenFigure }
        : {}),
      ...(sourcePackDir ? { sourcePackDir } : {}),
      ...(moduleSourcePackDir ? { moduleSourcePackDir } : {}),
    });
  const currentProviderContext = async (sourcePackDir?: string, moduleSourcePackDir?: string) =>
    providerContextFor(await currentLibraries(), sourcePackDir, moduleSourcePackDir);

  let providerStatusCache: {
    contextKey: string;
    statuses: Awaited<ReturnType<ProviderRegistry["status"]>>;
    cachedAt: number;
  } | undefined;
  const pendingProviderStatuses = new Map<string, ReturnType<ProviderRegistry["status"]>>();
  const invalidateProviderStatuses = () => { providerStatusCache = undefined; pendingProviderStatuses.clear(); };
  const currentProviderStatuses = async (options: { sourcePackDir?: string; moduleSourcePackDir?: string } = {}) => {
    const context = await currentProviderContext(options.sourcePackDir, options.moduleSourcePackDir);
    const contextKey = JSON.stringify([context.library.snapshot.contextKey, context.sourcePackDir, context.moduleSourcePackDir]);
    const cached = providerStatusCache;
    if (cached && cached.contextKey === contextKey && Date.now() - cached.cachedAt < 5_000) {
      return cached.statuses;
    }
    const pending = pendingProviderStatuses.get(contextKey);
    if (pending) return pending;
    const request = registry.status(context);
    pendingProviderStatuses.set(contextKey, request);
    try {
      const statuses = await request;
      if (pendingProviderStatuses.get(contextKey) === request) providerStatusCache = { contextKey, statuses, cachedAt: Date.now() };
      return statuses;
    } finally {
      if (pendingProviderStatuses.get(contextKey) === request) pendingProviderStatuses.delete(contextKey);
    }
  };

  const hostIntegrationCapabilities = {
    guidanceTool: "figure_library_get_skill",
    publicationPlanTool: "figure_library_plan_publish",
    publicationApplyTool: "figure_library_apply_publish",
    publicationProtocolVersion: 1,
    independentExecutionState: true,
    bilingualTemplateTitles: true,
    paginationTool: "figure_library_search_page",
    candidateImagesTool: "figure_library_get_candidate_images",
    candidateImageResourceTemplate: CANDIDATE_IMAGE_URI_TEMPLATE,
    maxCandidateImages: MAX_CANDIDATE_IMAGES,
    maxCandidateImageDataUrlBytes: SEARCH_MAX_DATA_URL_BYTES,
    maxCandidatePageDataUrlBytes: SEARCH_MAX_PAGE_DATA_URL_BYTES,
    sessionBoundImages: true,
    appOptional: true,
    materializationProtocolVersion: MATERIALIZATION_PROTOCOL_VERSION,
    planIncludesExactPreview: true,
    codeInspectionSupported: true,
    exactPreviewTool: "figure_library_preview_exact_headless",
    confirmSelectionTool: "figure_library_confirm_selection_headless",
    receiptRequired: true,
  };
  await defineGuidanceOperations(operations, hostIntegrationCapabilities);

  const downloadableGalleries = (): PreviewCacheGallery[] => {
    const galleries: PreviewCacheGallery[] = [];
    if (index.previewDownloads) {
      galleries.push({ providerId: FIGUREYA_PROVIDER_ID, sourceLabel: "FigureYa", store: index.previewDownloads });
    }
    for (const catalog of liveModuleCatalogs()?.values() ?? []) {
      if (!catalog.previewDownloads) continue;
      galleries.push({
        providerId: catalog.catalog.provider.providerId,
        sourceLabel: catalog.catalog.provider.displayName,
        store: catalog.previewDownloads,
      });
    }
    return galleries;
  };

  function registerSearchResults(
    results: Omit<SearchSessionState, "candidatesById">,
    selectorScope: "materialization_modes" | "primary_only",
  ) {
    const state: SearchSessionState = { ...results, candidatesById: new Map() };
    const resultSetId = previewConfirmations.registerResultSet({
      queryDigest: state.queryDigest,
      catalogRevision: state.catalogRevision,
      libraryBindingDigest: state.libraryBindingDigest,
      providerIds: state.input.providerIds,
      candidates: state.candidates.map(candidate => ({
        providerId: candidate.providerId,
        exactSelector: candidate.exactSelector,
        ...(selectorScope === "materialization_modes" ? {
          alternateSelectors: Object.values(candidate.materializationSelectors ?? {}).filter(
            (selector): selector is ExactTemplateSelector =>
              selector !== undefined && exactSelectorDigest(selector) !== exactSelectorDigest(candidate.exactSelector),
          ),
        } : {}),
      })),
    }, state);
    for (const candidate of state.candidates) state.candidatesById.set(scopedCandidateId(resultSetId, candidate), candidate);
    return { resultSetId, state };
  }

  const requireSearchState = async (resultSetId: string) => {
    const state = previewConfirmations.sessionForResultSet(resultSetId);
    if (!state) throw new PreviewProtocolError("search_results_stale", "This search result set is unavailable in this session; run a fresh search.");
    const context = await currentLibraries();
    const catalogRevision = await registry.catalogRevision(state.input.providerIds, providerContextFor(context));
    previewConfirmations.requireResultSet({ resultSetId, queryDigest: state.queryDigest, catalogRevision, libraryBindingDigest: libraryBindingDigest(context) });
    return { state, context };
  };
  function selectedCandidates(state: SearchSessionState, candidateIds: readonly string[]) {
    return candidateIds.map(id => {
      const candidate = state.candidatesById.get(id);
      if (!candidate) throw new PreviewProtocolError("preview_selection_mismatch", "A candidate ID does not belong to this result set.");
      return candidate;
    });
  }
  // Session-local keyed tokens never disclose the candidate and cannot be reused in another service.
  const thumbnailSalt = randomBytes(32);
  const lazyThumbnail = (resultSetId: string, candidateId: string) => {
    const token = createHash("sha256").update(thumbnailSalt).update(resultSetId).update("\0").update(candidateId).digest("hex");
    // Capture only the two short IDs: evicting a session must release its catalog-sized result array.
    return localThumbnails.registerLazy(token, async () => {
      try {
        const { state, context } = await requireSearchState(resultSetId);
        const candidate = state.candidatesById.get(candidateId);
        if (!candidate || !(candidate.searchPreviewAvailable ?? candidate.previewAvailable)) return;
        const preview = await searchThumbnailSource(context).load(candidate);
        const transport = await prepareThumbnailImage({ sourceBytes: preview.bytes, sourceSha256: preview.sha256, libraryRoot: context.snapshot.root });
        if (!transport.ok) return;
        await requireSearchState(resultSetId);
        await registerTransport(localThumbnails, transport, context.snapshot.root);
        return { bytes: transport.transportBytes, mimeType: transport.transportMime };
      } catch { return undefined; } // No successful or cacheable image for a stale/invalid selection.
    });
  };
  const referenceCache = createReferenceCache({
    registry, context: currentProviderContext,
    candidates: async (resultSetId, candidateIds) => {
      const { state } = await requireSearchState(resultSetId);
      return selectedCandidates(state, candidateIds);
    },
  });
  function searchThumbnailSource(context: CurrentLibraryContext) {
    const moduleCatalogs = liveModuleCatalogs();
    return {
      libraryRoot: context.snapshot.root,
      load: (candidate: TemplateCandidate) => loadProviderPreview({
        context, index, registry, moduleCatalogs, officialOpenFigure: providerController?.officialOpenFigure, purpose: "search",
        providerId: candidate.providerId, exactSelector: candidate.exactSelector,
      }),
    };
  }
  defineCandidateImages(operations, {
    failure: previewFailure,
    load: async (resultSetId, candidateIds) => {
      const { state, context } = await requireSearchState(resultSetId);
      const candidates = selectedCandidates(state, candidateIds);
      const hydrated = await prepareCandidateImages(candidates, searchThumbnailSource(context));
      // Catalog/binding changes during image loading must not produce a current-looking response.
      await requireSearchState(resultSetId);
      return hydrated;
    },
  });

  operations.define(
    "figure_library_open",
    {
      title: "Open Scientific Figure Library",
      description:
        "Open the read-only candidate workbench. New installs return setup_required until the global Library and Local workspace are bound; otherwise ask for an uploaded reference, data profile, or plotting goal before searching.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["model"] } },
    },
    async (): Promise<CallToolResult> => {
      const context = await currentLibraries();
      const workspace = await workspaceRuntime.current();
      const setup = firstRunSetupStatus({ library: context.snapshot, workspace });
      const responseEnvelope = setup.required
        ? outcome(
            "ok",
            setup.code,
            setup.summary,
            "ask_user",
            setup.missingConfirmations,
          )
        : outcome(
            "ok",
            "library_ready",
            `Scientific Figure Library ${VERSION} is ready. Standard core uses direct user-confirmed image/code intake; Web Capture and project pins are not registered. Ask for a plotting goal before searching.`,
            "ask_user",
          );
      return terminal(
        responseEnvelope,
        {
          query: setup.required ? "等待绑定本机目录" : "等待绘图目标",
          libraryVersion: VERSION,
          intentFamilies: [],
          reviewRequired: false,
          materializationProtocolVersion: MATERIALIZATION_PROTOCOL_VERSION,
          resultSetId: null,
          pagination: { total: 0, pageIndex: 0, pageSize: 6, hasMore: false, nextCursor: null },
          sources: registry.list().map(({ providerId, sourceLabel }) => ({
            providerId,
            sourceLabel,
            matched: 0,
          })),
          candidates: [],
          diagnosticsDegraded: diagnostics.degraded,
          setup: firstRunSetupPayload(setup),
        },
        firstRunSetupLines(setup),
      );
    },
  );

  const buildSearchPage = async (options: {
    resultSetId: string;
    state: SearchSessionState;
    offset: number;
    limit: number;
    correlationId: string;
    invocationSource: "agent" | "app" | "server";
    toolName: "figure_library_search" | "figure_library_search_page";
    operationStartedAt: number;
    thumbnailMode?: ThumbnailMode;
    /** Local clients only: include group/domain facets and the active filters. */
    facets?: boolean;
  }): Promise<CallToolResult> => {
    const context = await currentLibraries();
    const currentCatalogRevision = await registry.catalogRevision(
      options.state.input.providerIds,
      providerContextFor(context),
    );
    const currentBindingDigest = libraryBindingDigest(context);
    previewConfirmations.requireResultSet({
      resultSetId: options.resultSetId,
      queryDigest: options.state.queryDigest,
      catalogRevision: currentCatalogRevision,
      libraryBindingDigest: currentBindingDigest,
    });
    const rawPage = options.state.candidates.slice(
      options.offset,
      options.offset + options.limit,
    );
    const { visibleCandidates, candidatePreviews } = await prepareCandidatePage(
      options.resultSetId, rawPage, searchThumbnailSource(context),
      options.thumbnailMode === "url" ? localThumbnails : undefined,
      options.thumbnailMode === "lazy" ? lazyThumbnail : undefined,
    );
    const hasMore = options.offset + visibleCandidates.length < options.state.candidates.length;
    const nextCursor = hasMore
      ? previewConfirmations.createCursor({
          resultSetId: options.resultSetId,
          queryDigest: options.state.queryDigest,
          catalogRevision: currentCatalogRevision,
          libraryBindingDigest: currentBindingDigest,
          offset: options.offset + options.limit,
          limit: options.limit,
        })
      : null;
    const pageIndex = options.state.candidates.length
      ? Math.floor(options.offset / options.limit) + 1
      : 0;
    const responseEnvelope = outcome(
      "ok",
      visibleCandidates.length ? "search_candidates_ready" : "search_no_matches",
      visibleCandidates.length
        ? `Unified search returned page ${pageIndex} of ${options.state.candidates.length} complete ranked matches. Display this page in the host or optional App, then wait for user selection.`
        : "Unified keyword search found no match in the selected Providers; use figure_library_list_catalog for semantic selection before concluding the figure type is missing.",
      visibleCandidates.length ? "ask_user" : "none",
    );
    const structuredContent = {
      query: options.state.input.query,
      libraryVersion: VERSION,
      materializationProtocolVersion: MATERIALIZATION_PROTOCOL_VERSION,
      intentFamilies: options.state.request.browse ? [] : buildSearchIntent(options.state.request).families,
      reviewRequired: true,
      resultSetId: options.resultSetId,
      correlationId: options.correlationId,
      total: options.state.candidates.length,
      pageIndex,
      hasMore,
      nextCursor,
      pagination: {
        total: options.state.candidates.length,
        pageIndex,
        pageSize: options.limit,
        hasMore,
        nextCursor,
      },
      sources: registry.list().map(({ providerId, sourceLabel }) => {
        const failure = options.state.providerFailures[providerId];
        return {
          providerId,
          sourceLabel,
          matched: options.state.providerMatches[providerId] ?? 0,
          health: failure?.health ?? "ready",
          ...(failure
            ? { errorCode: failure.errorCode, safeMessage: failure.safeMessage }
            : {}),
        };
      }),
      candidates: visibleCandidates,
      diagnosticsDegraded: diagnostics.degraded,
      hostIntegrationCapabilities,
      ...(options.facets
        ? {
            facets: options.state.facets,
            filters: { familyGroup: options.state.input.familyGroup ?? null, domain: options.state.input.domain ?? null },
          }
        : {}),
    };
    const result = terminal(
      responseEnvelope,
      structuredContent,
      options.thumbnailMode ? [] : [`RESULT_SET_ID: ${options.resultSetId}`, `PAGINATION: ${JSON.stringify(structuredContent.pagination)}`, candidateText(visibleCandidates)],
      {
        candidatePreviews,
        diagnostics: {
          degraded: diagnostics.degraded,
          ...(diagnostics.degradationMessage
            ? { safeMessage: diagnostics.degradationMessage }
            : {}),
        },
      },
    );
    const previewBytes = visibleCandidates.reduce(
      (sum, candidate) => sum + (candidate.previewByteLength ?? 0),
      0,
    );
    const payloadBytes = options.thumbnailMode ? undefined : Buffer.byteLength(JSON.stringify(result));
    await diagnostics.record({
      event: "search.page_built",
      correlationId: options.correlationId,
      resultSetId: options.resultSetId,
      toolName: options.toolName,
      invocationSource: options.invocationSource,
      payloadBytes,
      previewBytes,
      catalogRevision: currentCatalogRevision,
      libraryRevision: currentBindingDigest,
    });
    await diagnostics.record({
      event: "search.completed",
      correlationId: options.correlationId,
      resultSetId: options.resultSetId,
      toolName: options.toolName,
      invocationSource: options.invocationSource,
      durationMs: performance.now() - options.operationStartedAt,
      payloadBytes,
      previewBytes,
      catalogRevision: currentCatalogRevision,
      libraryRevision: currentBindingDigest,
    });
    options.state.presented = true;
    return result;
  };

  async function searchPageFromCursor(options: {
    resultSetId: string;
    cursor: string;
    correlationId: string;
    invocationSource: "app" | "server";
    operationStartedAt: number;
    thumbnailMode?: ThumbnailMode;
    facets?: boolean;
  }) {
    const state = previewConfirmations.sessionForResultSet(options.resultSetId);
    if (!state) {
      throw new PreviewProtocolError(
        "search_results_stale",
        "The search result set is unavailable in this server session; run the search again.",
      );
    }
    const resolved = previewConfirmations.resolveCursor(options.cursor);
    if (resolved.resultSetId !== options.resultSetId) {
      throw new PreviewProtocolError(
        "search_results_stale",
        "The pagination cursor does not belong to this result set.",
      );
    }
    return await buildSearchPage({
      resultSetId: options.resultSetId,
      state,
      offset: resolved.offset,
      limit: resolved.limit,
      correlationId: options.correlationId,
      invocationSource: options.invocationSource,
      toolName: "figure_library_search_page",
      operationStartedAt: options.operationStartedAt,
      thumbnailMode: options.thumbnailMode,
      facets: options.facets,
    });
  }

  async function executeUnifiedSearch(options: {
    parsedInput: ParsedSearchInput;
    explicitlySelected: boolean;
    correlationId: string;
    invocationSource: "agent" | "app";
    toolName: "figure_library_search" | "figure_library_search_page";
    operationStartedAt: number;
    resultSetId?: string;
    customTag?: string;
    favoriteSelector?: ExactTemplateSelector;
    thumbnailMode?: ThumbnailMode;
    facets?: boolean;
  }) {
    const { parsedInput, explicitlySelected, correlationId, invocationSource, toolName, operationStartedAt } = options;
    if (options.resultSetId) {
      const state = previewConfirmations.sessionForResultSet(options.resultSetId);
      if (!state || state.queryDigest !== searchQueryDigest(parsedInput)) throw new Error("The cached publication search is missing or its query/filters changed; create a new Plan.");
      return await buildSearchPage({ resultSetId: options.resultSetId, state, offset: 0, limit: parsedInput.limit, correlationId, invocationSource, toolName, operationStartedAt, thumbnailMode: options.thumbnailMode, facets: options.facets });
    }
    const { resultSetId, state } = await createSearchResultSet(options);
    return await buildSearchPage({
      resultSetId,
      state,
      offset: 0,
      limit: parsedInput.limit,
      correlationId,
      invocationSource,
      toolName,
      operationStartedAt,
      thumbnailMode: options.thumbnailMode,
      facets: options.facets,
    });
  }

  type SearchOptions = {
    parsedInput: ParsedSearchInput;
    explicitlySelected: boolean;
    customTag?: string;
    favoriteSelector?: ExactTemplateSelector;
    catalogListing?: boolean;
    thumbnailMode?: ThumbnailMode;
  };
  type SearchTrace = { correlationId: string; invocationSource: "agent" | "app"; toolName: "figure_library_search" | "figure_library_search_page" | "figure_library_list_catalog" };
  async function collectSearch(options: SearchOptions, providerContext: Awaited<ReturnType<typeof currentProviderContext>>, metadataOnly = false) {
    const { parsedInput, explicitlySelected } = options;
    const context = providerContext.library;
    const request: SearchRequest = {
      ...(metadataOnly && { metadataOnly: true }),
      query: parsedInput.query,
      ...(!parsedInput.browse && !options.catalogListing && { exactQuery: normalizeSearchText(parsedInput.query) }),
      dataProfile: parsedInput.dataProfile,
      visualProfile: parsedInput.visualProfile,
      assetKind: parsedInput.assetKind,
      language: parsedInput.language,
      plotFamily: parsedInput.plotFamily,
      reviewStatus: parsedInput.reviewStatus,
      codeStatus: parsedInput.codeStatus,
      ...(parsedInput.browse ? { browse: true } : {}),
      ...(options.thumbnailMode === "lazy" ? { deferPreviewValidation: true } : {}),
    };
    const searched: Array<{ providerId: string; candidates: TemplateCandidate[] }> = [];
    const providerFailures: SearchSessionState["providerFailures"] = {};
    await Promise.all(
      parsedInput.providerIds.map(async (providerId) => {
        try {
          const candidates = await registry.get(providerId).search(providerContext, request);
          if (metadataOnly && candidates.some(item => item.providerId !== providerId || item.exactSelector.providerId !== providerId)) {
            throw new Error("provider_identity_mismatch: search result is not from the requested Provider");
          }
          searched.push({ providerId, candidates });
        } catch (error) {
          const raw = error instanceof Error ? error.message : String(error);
          const [possibleCode] = raw.split(":", 1);
          providerFailures[providerId] = {
            health: raw.includes("corrupt") ? "corrupt" : "degraded",
            errorCode: /^[a-z0-9_]+$/u.test(possibleCode ?? "")
              ? possibleCode!
              : "provider_search_failed",
            safeMessage: raw.replace(/[\r\n\t]+/gu, " ").slice(0, 500),
          };
        }
      }),
    );
    if (
      explicitlySelected &&
      parsedInput.providerIds.length === 1 &&
      providerFailures[parsedInput.providerIds[0]!]
    ) {
      const failure = providerFailures[parsedInput.providerIds[0]!]!;
      throw new Error(`${failure.errorCode}: ${failure.safeMessage}`);
    }
    if (options.customTag) {
      const annotations = await customTags.list();
      if (annotations.libraryContext !== context.snapshot.contextKey) throw new Error("图库绑定已变化，请重新筛选。");
      const matching = new Set(annotations.entries.filter(entry => entry.tags.includes(options.customTag!)).map(customTagKey));
      for (const result of searched) result.candidates = result.candidates.filter(candidate => matching.has(customTagKey(candidate)));
    }
    let deduplicatedCount = 0;
    if (!parsedInput.includeDuplicates && !parsedInput.templateKeys && !options.favoriteSelector) {
      const localEntry = searched.find(({ providerId }) => providerId === LOCAL_LIBRARY_PROVIDER_ID);
      if (localEntry) {
        const archivedSeries = await context.versionedLibrary.listSeries({ includeArchived: true }).catch(() => []);
        const localTemplateIds = new Set([
          ...localEntry.candidates.map((candidate) => candidate.templateId),
          ...archivedSeries.filter((series) => series.status === "archived").map((series) => series.templateId),
        ]);
        if (localTemplateIds.size > 0) {
          for (const result of searched) {
            if (result.providerId === LOCAL_LIBRARY_PROVIDER_ID) continue;
            const kind = registry.get(result.providerId).descriptor.kind;
            if (kind !== "module-catalog") continue;
            const before = result.candidates.length;
            result.candidates = result.candidates.filter((candidate) => !localTemplateIds.has(candidate.templateId));
            deduplicatedCount += before - result.candidates.length;
          }
        }
      }
    }
    let excludedAnalysisCount = 0;
    if (parsedInput.includeAnalysisOnly === false && !parsedInput.templateKeys && !options.favoriteSelector) {
      for (const result of searched) {
        const before = result.candidates.length;
        result.candidates = result.candidates.filter((candidate) => candidate.templateKind !== "analysis");
        excludedAnalysisCount += before - result.candidates.length;
      }
    }
    const unfiltered = searched.flatMap(({ candidates }) => candidates);
    const facets = {
      familyGroup: facetCounts(unfiltered, (candidate) => plotFamilyGroups(candidate)),
      domain: facetCounts(unfiltered, (candidate) => candidateDomains(candidate)),
    };
    if (parsedInput.familyGroup) {
      for (const result of searched) result.candidates = result.candidates.filter((candidate) => inPlotFamilyGroup(candidate, parsedInput.familyGroup!));
    }
    if (parsedInput.domain) {
      for (const result of searched) result.candidates = result.candidates.filter((candidate) => candidateDomains(candidate).includes(parsedInput.domain!));
    }
    if (parsedInput.templateKeys) {
      const wanted = new Set(parsedInput.templateKeys);
      for (const result of searched) result.candidates = result.candidates.filter((candidate) => wanted.has(templateKey(candidate.providerId, candidate.templateId)));
    }
    const providerMatches = Object.fromEntries(
      searched.map(({ providerId, candidates }) => [providerId, candidates.length]),
    );
    const favoriteDigest = options.favoriteSelector && exactSelectorDigest(options.favoriteSelector);
    const matched = searched.flatMap(({ candidates }) => candidates).filter(candidate =>
      !favoriteDigest || exactSelectorDigest(candidate.exactSelector) === favoriteDigest);
    if (options.favoriteSelector && !matched.length) {
      throw new Error("收藏的精确版本暂不可用，来源可能已更新或停用。收藏记录已保留；可在图库中查找并收藏新版本。");
    }
    const ranked = rankProviderCandidates(matched, registry.list(), request);
    const demoteAnalysis = !parsedInput.browse && !options.catalogListing && !ANALYSIS_QUERY_PATTERN.test(parsedInput.query);
    const normalized = demoteAnalysis
      ? [...ranked.filter((candidate) => candidate.templateKind !== "analysis"), ...ranked.filter((candidate) => candidate.templateKind === "analysis")]
      : ranked;
    return {
      input: parsedInput,
      request,
      candidates: normalized,
      providerMatches,
      providerFailures,
      facets,
      deduplicatedCount,
      excludedAnalysisCount,
      ...(options.catalogListing ? { catalogListing: true } : {}),
    };
  }

  async function createSearchResultSet(options: SearchOptions & SearchTrace) {
    const context = await currentLibraries();
    providerController?.officialOpenFigure?.maybeRefresh();
    const providerContext = providerContextFor(context);
    const binding = {
      queryDigest: searchQueryDigest(options.parsedInput),
      catalogRevision: await registry.catalogRevision(options.parsedInput.providerIds, providerContext),
      libraryBindingDigest: libraryBindingDigest(context),
    };
    const { correlationId, toolName, invocationSource } = options;
    await diagnostics.record({ event: "search.catalog_loaded", correlationId, toolName, invocationSource,
      catalogRevision: binding.catalogRevision, libraryRevision: binding.libraryBindingDigest });
    const collected = await collectSearch(options, providerContext);
    const { resultSetId, state } = registerSearchResults({ ...collected, ...binding }, "materialization_modes");
    await diagnostics.record({
      event: "search.matched",
      correlationId,
      resultSetId,
      toolName,
      invocationSource,
      catalogRevision: binding.catalogRevision,
      libraryRevision: binding.libraryBindingDigest,
      safeMessage: `Matched ${collected.candidates.length} candidates.`,
    });
    return { resultSetId, state };
  }

  const catalogListingSources = (state: Pick<SearchSessionState, "input" | "providerFailures" | "providerMatches">) =>
    registry.list().map(({ providerId, sourceLabel }) => {
      const failure = state.providerFailures[providerId];
      return {
        providerId,
        sourceLabel,
        matched: state.providerMatches[providerId] ?? 0,
        health: failure?.health ?? (state.input.providerIds.includes(providerId) ? "ready" : "not_selected"),
        ...(failure ? { errorCode: failure.errorCode, safeMessage: failure.safeMessage } : {}),
      };
    });
  defineCatalogListing(operations, {
    failure: previewFailure,
    list: async (input) => {
      const correlationId = diagnostics.createCorrelationId("catalog");
      const { resultSetId, state } = await createSearchResultSet({
        parsedInput: {
          query: "",
          browse: true,
          plotFamily: input.plotFamily,
          ...(input.familyGroup ? { familyGroup: input.familyGroup } : {}),
          ...(input.domain ? { domain: input.domain } : {}),
          ...(input.templates ? { templateKeys: input.templates.map((item) => templateKey(item.providerId, item.templateId)) } : {}),
          ...(input.includeDuplicates ? { includeDuplicates: true } : {}),
          includeAnalysisOnly: input.includeAnalysisOnly ?? (input.templates !== undefined || input.familyGroup === "other"),
          language: input.language,
          assetKind: input.assetKind,
          providerIds: input.providerIds ?? registry.defaultProviderIds(),
          limit: input.limit,
        },
        explicitlySelected: input.providerIds !== undefined,
        correlationId,
        invocationSource: "agent",
        toolName: "figure_library_list_catalog",
        catalogListing: true,
      });
      return {
        resultSetId,
        catalogRevision: state.catalogRevision,
        candidates: state.candidates,
        sources: catalogListingSources(state),
        deduplicatedCount: state.deduplicatedCount,
        excludedAnalysisCount: state.excludedAnalysisCount,
      };
    },
    continueListing: async (resultSetId) => {
      const { state } = await requireSearchState(resultSetId);
      if (!state.catalogListing) {
        throw new PreviewProtocolError("search_results_stale", "This resultSetId belongs to a search, not a catalog listing; use figure_library_search_page for it.");
      }
      return {
        resultSetId,
        catalogRevision: state.catalogRevision,
        candidates: state.candidates,
        sources: catalogListingSources(state),
        deduplicatedCount: state.deduplicatedCount,
        excludedAnalysisCount: state.excludedAnalysisCount,
      };
    },
  });

  operations.define(
    "figure_library_search",
    {
      title: "Search all matching scientific figure Providers",
      description:
        "Keyword search over Local Published, FigureYa, Open Figure Modules and opted-in personal Providers; best for named templates or chart types. For a described need (data, scientific question, look) or no/poor matches, use figure_library_list_catalog and choose by meaning. Present candidates using host thumbnail resources/image tools or the optional App, then wait for selection. Community is explicit-only; Working, Capture and flat-v1 entries are excluded.",
      inputSchema: SearchInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: RESOURCE_URI, visibility: ["model"] },
        "openai/outputTemplate": RESOURCE_URI,
      },
    },
    async (input): Promise<CallToolResult> => {
      const operationStartedAt = performance.now();
      const correlationId = diagnostics.createCorrelationId("search");
      await diagnostics.record({
        event: "search.started",
        correlationId,
        toolName: "figure_library_search",
        invocationSource: "agent",
      });
      try {
        return await executeUnifiedSearch({
          parsedInput: {
            ...input,
            providerIds: input.providerIds ?? registry.defaultProviderIds(),
          },
          explicitlySelected: input.providerIds !== undefined,
          correlationId,
          invocationSource: "agent",
          toolName: "figure_library_search",
          operationStartedAt,
          resultSetId: input.resultSetId,
        });
      } catch (error) {
        await diagnostics.record({
          level: "error",
          event: "tool.failed",
          correlationId,
          toolName: "figure_library_search",
          invocationSource: "agent",
          durationMs: performance.now() - operationStartedAt,
          errorCode: error instanceof PreviewProtocolError ? error.code : "search_failed",
          safeMessage: error instanceof Error ? error.message : String(error),
        });
        return previewFailure("Unified search failed", error);
      }
    },
  );

  operations.define(
    "figure_library_search_page",
    {
      title: "Load another candidate page",
      description:
        "Paginate an existing search result set for the host Agent or App. Keep the resultSetId and opaque cursor unchanged.",
      inputSchema: SearchPageInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app", "model"] } },
    },
    async ({ resultSetId, cursor }): Promise<CallToolResult> => {
      const operationStartedAt = performance.now();
      const correlationId = diagnostics.createCorrelationId("search-page");
      await diagnostics.record({
        event: "search.started",
        correlationId,
        resultSetId,
        toolName: "figure_library_search_page",
        invocationSource: "server",
      });
      try {
        return await searchPageFromCursor({ resultSetId, cursor, correlationId, invocationSource: "server", operationStartedAt });
      } catch (error) {
        await diagnostics.record({
          level: "error",
          event: "tool.failed",
          correlationId,
          resultSetId,
          toolName: "figure_library_search_page",
          invocationSource: "server",
          durationMs: performance.now() - operationStartedAt,
          errorCode: error instanceof PreviewProtocolError ? error.code : "search_page_failed",
          safeMessage: error instanceof Error ? error.message : String(error),
        });
        return previewFailure("Candidate pagination failed", error);
      }
    },
  );

  operations.defineResource(
    RESOURCE_URI,
    RESOURCE_URI,
    {
      mimeType: RESOURCE_MIME_TYPE,
      title: "Scientific Figure Library candidate workbench",
      description: "Paginate matches from the selected Providers, display verified search thumbnails, and confirm one exact preview.",
    },
    async (): Promise<ReadResourceResult> => ({
      contents: [
        {
          uri: RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: await fs.readFile(APP_HTML, "utf8"),
        },
      ],
    }),
  );

  const previewConfirmationCapabilities = {
    app: true,
    headless: true,
    receiptRequired: true,
    planIncludesExactPreview: true,
    directPlanSelectionBasis: ["user_selected", "delegated"] as const,
    appPaginationTool: "figure_library_search_page",
    appExactPreviewTool: "figure_library_preview_exact",
    headlessExactPreviewTool: "figure_library_preview_exact_headless",
    headlessPlotTaskTool: "figure_library_create_plot_task_headless",
    updateModelContextFallback: true,
    fallbackHandoffMode: "headless_exact_review",
    fallbackCandidateLimit: 1,
    plotTaskHandoffSchema: "figure-library.app-plot-task-handoff.v2",
    plotTaskItemsField: "taskItems",
    openModulesSourcePackDirectory: "source-packs/open-modules",
    modelVisibleSearchIncludesImageData: false,
    componentThumbnailMetaKey: "candidatePreviews",
  } as const;
  const diagnosticsExportCapabilities = {
    exportTool: "figure_library_export_diagnostics",
    defaultScope: "current_session",
    defaultDetail: "sanitized_bundle",
    resourceUriTemplate: "figure-library://diagnostics/{bundleId}",
    sessionBound: true,
  } as const;

  async function describeExact(providerId: string, raw: unknown, metadataOnly = false) {
    assertExactTemplateSelector(raw);
    if (raw.providerId !== providerId) throw new Error("providerId does not match exactSelector.providerId");
    const context = await currentProviderContext();
    const adapter = registry.get(providerId);
    const resolved = await adapter.resolve(context, raw, "describe");
    if (metadataOnly && (resolved.providerId !== providerId || canonicalSelectorJson(raw) !== canonicalSelectorJson(resolved.exactSelector))) {
      throw new Error("Resolved selector differs from the requested provider revision");
    }
    const description = await adapter.describe(context, resolved, { metadataOnly });
    return { context, exactSelector: raw, resolved, description };
  }

  operations.define(
    "figure_library_describe",
    {
      title: "Describe one provider-qualified exact template",
      description:
        "Describe an exact Local Published release, bundled/personal public template, or commit-pinned FigureYa module. Pass includeCode:true to read its canonical plotting script and example input-table columns directly without materializing files to disk. A bare templateId is deliberately insufficient.",
      inputSchema: DescribeInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ providerId, exactSelector: raw, includeCode, includeInputs, allowNetwork }): Promise<CallToolResult> => {
      try {
        const { context, exactSelector, resolved, description } = await describeExact(providerId, raw);
        const wantCode = includeCode === true;
        const wantInputs = includeInputs ?? wantCode;
        const codeInspection = wantCode || wantInputs
          ? await inspectTemplateCode({
              context,
              resolved,
              includeCode: wantCode,
              includeInputs: wantInputs,
              allowNetwork: allowNetwork === true,
            })
          : undefined;
        return terminal(
          outcome("ok", description.code, description.summary),
          {
            providerId,
            exactSelector,
            ...description.detail,
            ...(codeInspection ? { codeInspection } : {}),
            materializationProtocolVersion: MATERIALIZATION_PROTOCOL_VERSION,
            previewConfirmationCapabilities,
            hostIntegrationCapabilities,
            diagnosticsExportCapabilities,
          },
          [
            `PROVIDER_ID: ${providerId}`,
            `EXACT_SELECTOR: ${JSON.stringify(exactSelector)}`,
            ...description.lines,
            ...(codeInspection ? formatCodeInspectionLines(codeInspection) : []),
          ],
        );
      } catch (error) {
        return failed("Exact template description failed", error);
      }
    },
  );

  operations.define(
    "figure_library_preview",
    {
      title: "Preview one provider-qualified exact template",
      description:
        "Return one selected preview as standard MCP image content and optionally copy it to a trusted absolute directory. This compatibility tool does not authorize materialization.",
      inputSchema: PreviewInput.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ providerId, exactSelector: raw, destination }): Promise<CallToolResult> => {
      try {
        const exactSelector = raw as unknown as ExactTemplateSelector;
        assertExactTemplateSelector(exactSelector);
        if (exactSelector.providerId !== providerId) throw new Error("providerId does not match exactSelector.providerId");
        const context = await currentLibraries();
        const preview = await loadProviderPreview({
          context,
          index,
          providerId,
          exactSelector,
          registry,
          moduleCatalogs: liveModuleCatalogs(),
        });
        const sha256 = preview.sha256;
        const transport = await prepareTransportImage({
          sourceBytes: preview.bytes,
          sourceMime: preview.mimeType,
          sourceSha256: sha256,
          purpose: "CompatibilityPreview",
          maxDataUrlBytes: singlePreviewBudget(),
          libraryRoot: context.snapshot.root,
        });
        if (!transport.ok) {
          throw new Error(`preview_unavailable: transport adaptation failed (${transport.reason})`);
        }
        let outputPath: string | undefined;
        if (destination) {
          if (!path.isAbsolute(destination)) throw new Error("preview destination must be absolute");
          const directory = path.resolve(destination);
          await fs.mkdir(directory, { recursive: true });
          const safeId =
            preview.templateId.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[._-]+/gu, "") ||
            "template";
          outputPath = path.join(directory, `${safeId}-${sha256.slice(0, 12)}${preview.extension}`);
          try {
            await fs.writeFile(outputPath, preview.bytes, { flag: "wx" });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            const existing = new Uint8Array(await fs.readFile(outputPath));
            if (sha256Hex(existing) !== sha256) {
              throw new Error(`refusing to overwrite a different preview: ${outputPath}`);
            }
          }
        }
        const responseEnvelope = outcome(
          "ok",
          "preview_ready",
          `Verified one exact preview for ${preview.templateId}; inspect it once and report the visual verdict.`,
        );
        return {
          content: [
            {
              type: "text",
              text: outcomeText(responseEnvelope, [
                `PROVIDER_ID: ${providerId}`,
                `EXACT_SELECTOR: ${JSON.stringify(exactSelector)}`,
                `SHA256: ${sha256}`,
                `PATH: ${outputPath ?? "not copied"}`,
              ]),
            },
            {
              type: "image",
              data: Buffer.from(transport.transportBytes).toString("base64"),
              mimeType: transport.transportMime,
            },
          ],
          structuredContent: {
            envelope: responseEnvelope,
            providerId,
            exactSelector,
            templateId: preview.templateId,
            mimeType: preview.mimeType,
            bytes: preview.bytes.byteLength,
            sha256,
            path: outputPath,
          },
        };
      } catch (error) {
        return failed("Exact template preview failed", error);
      }
    },
  );

  const exactPreviewForConfirmation = async (options: {
    resultSetId: string;
    providerId: string;
    exactSelector: ExactTemplateSelector;
    invocationSource: "app" | "headless" | "local";
    delivery?: "inline" | "url";
    toolName: "figure_library_preview_exact" | "figure_library_preview_exact_headless" | "local_preview_exact";
  }): Promise<CallToolResult> => {
    const operationStartedAt = performance.now();
    const correlationId = diagnostics.createCorrelationId("exact-preview");
    await diagnostics.record({
      event: "exact_preview.requested",
      correlationId,
      resultSetId: options.resultSetId,
      toolName: options.toolName,
      invocationSource: options.invocationSource,
      providerId: options.providerId,
    });
    try {
      const context = await currentLibraries();
      const resultSet = previewConfirmations.getResultSet(options.resultSetId);
      const catalogRevision = await registry.catalogRevision(
        resultSet.providerIds,
        providerContextFor(context),
      );
      const bindingDigest = libraryBindingDigest(context);
      previewConfirmations.requireResultSet({
        resultSetId: options.resultSetId,
        catalogRevision,
        libraryBindingDigest: bindingDigest,
      });
      const preview = await loadProviderPreview({
        context,
        index,
        providerId: options.providerId,
        exactSelector: options.exactSelector,
        registry,
        moduleCatalogs: liveModuleCatalogs(),
        officialOpenFigure: providerController?.officialOpenFigure,
      });
      const transport = await prepareTransportImage({
        sourceBytes: preview.bytes,
        sourceMime: preview.mimeType,
        sourceSha256: preview.sha256,
        purpose: "ExactPreview",
        maxDataUrlBytes: singlePreviewBudget(),
        libraryRoot: context.snapshot.root,
      });
      if (!transport.ok) {
        throw new Error(`preview_unavailable: transport adaptation failed (${transport.reason})`);
      }
      const previewUrl = options.invocationSource === "local" && options.delivery === "url"
        ? await registerTransport(localThumbnails, transport, context.snapshot.root) : undefined;
      const previewChallenge = previewConfirmations.issueChallenge({
        resultSetId: options.resultSetId,
        providerId: options.providerId,
        exactSelector: options.exactSelector,
        exactSelectorDigest: preview.exactSelectorDigest,
        previewSha256: preview.sha256,
        catalogRevision,
        libraryBindingDigest: bindingDigest,
        transportRenditionSha256: transport.transportSha256,
        encoderPolicyVersion: "transport-image-v1",
        confirmationMode: options.invocationSource,
      });
      const responseEnvelope = outcome(
        "needs_user_confirmation",
        "exact_preview_ready",
        options.invocationSource === "app"
          ? `Loaded the exact preview for ${preview.templateId}. The image must visibly load in the App before confirmation.`
          : options.invocationSource === "local"
            ? `Loaded the exact preview for ${preview.templateId}. Display this image in the local client and wait for an explicit user confirmation.`
            : `Loaded the exact preview for ${preview.templateId}. Review only this image before headless confirmation; this path cannot prove user-visible App loading.`,
        "ask_user",
      );
      const text = {
        type: "text" as const,
        text: outcomeText(responseEnvelope, [
          `RESULT_SET_ID: ${options.resultSetId}`,
          `PROVIDER_ID: ${options.providerId}`,
          `EXACT_SELECTOR: ${JSON.stringify(options.exactSelector)}`,
          `SHA256: ${preview.sha256}`,
          ...(options.invocationSource === "headless" ? [`PREVIEW_CHALLENGE: ${previewChallenge}`] : []),
        ]),
      };
      const structuredContent = {
        envelope: responseEnvelope,
        resultSetId: options.resultSetId,
        correlationId,
        providerId: options.providerId,
        exactSelector: options.exactSelector,
        templateId: preview.templateId,
        mimeType: preview.mimeType,
        bytes: preview.byteLength,
        sha256: preview.sha256,
        previewSha256: preview.sha256,
        ...(options.invocationSource !== "app" ? { previewChallenge } : {}),
        ...(options.invocationSource === "local" ? { transportSha256: transport.transportSha256 } : {}),
        ...(previewUrl ? { previewUrl, transportMime: transport.transportMime } : {}),
      };
      const result: CallToolResult = previewUrl ? { content: [text], structuredContent } :
        options.invocationSource === "app"
          ? {
              content: [text],
              structuredContent,
              _meta: {
                exactPreview: {
                  previewDataUrl: transport.dataUrl,
                  previewChallenge,
                },
              },
            }
          : {
              content: [
                text,
                {
                  type: "image",
                  data: Buffer.from(transport.transportBytes).toString("base64"),
                  mimeType: transport.transportMime,
                },
              ],
              structuredContent,
            };
      await diagnostics.record({
        event: "exact_preview.completed",
        correlationId,
        resultSetId: options.resultSetId,
        toolName: options.toolName,
        invocationSource: options.invocationSource,
        providerId: options.providerId,
        selectorDigest: preview.exactSelectorDigest,
        durationMs: performance.now() - operationStartedAt,
        payloadBytes: Buffer.byteLength(JSON.stringify(result)),
        previewBytes: preview.byteLength,
        catalogRevision,
        libraryRevision: bindingDigest,
      });
      return result;
    } catch (error) {
      await diagnostics.record({
        level: "error",
        event: "tool.failed",
        correlationId,
        resultSetId: options.resultSetId,
        toolName: options.toolName,
        invocationSource: options.invocationSource,
        providerId: options.providerId,
        durationMs: performance.now() - operationStartedAt,
        errorCode: error instanceof PreviewProtocolError ? error.code : "exact_preview_failed",
        safeMessage: error instanceof Error ? error.message : String(error),
      });
      return previewFailure("Exact confirmation preview failed", error);
    }
  };

  const localOperations: LocalOperations = {
    preview: async (raw) => {
      const input = ExactPreviewInput.extend({ delivery: z.enum(["inline", "url"]).optional() }).parse(raw);
      return exactPreviewForConfirmation({
        ...input, exactSelector: input.exactSelector as unknown as ExactTemplateSelector,
        invocationSource: "local", toolName: "local_preview_exact",
      });
    },
    confirm: async (raw) => {
      const input = z.object({
        previewChallenge: z.string().min(1).max(256),
        displayedImageSha256: z.string().regex(HASH),
        imageLoaded: z.literal(true), confirmedBy: z.literal("user"),
      }).strict().parse(raw);
      try {
        const receipt = previewConfirmations.confirm(input.previewChallenge, "local", input.displayedImageSha256);
        return terminal(outcome("ok", "preview_confirmed_local", "The user confirmed an exact preview in the local client. Review the materialization plan before applying.", "review_plan"), {
          previewReceipt: receipt.previewReceipt, confirmationMode: "local",
          resultSetId: receipt.resultSetId, providerId: receipt.providerId,
          exactSelector: receipt.exactSelector, previewSha256: receipt.previewSha256,
        });
      } catch (error) { return previewFailure("Local preview confirmation failed", error); }
    },
    library: async () => {
      const { versionedLibrary: library } = await currentLibraries();
      const items = [];
      for (const series of await library.listSeries()) {
        const head = series.workingHead ?? series.publishedHead;
        if (!head) continue;
        const content = await library.getContent(series.templateId, head.revisionId, head.contentDigest);
        if (!content) throw new Error("Library entry cannot resolve its exact content");
        items.push({
          ...series, title: content.title, description: content.description, assetKind: content.assetKind,
          revisionId: head.revisionId, contentDigest: head.contentDigest, previewAvailable: Boolean(content.primaryPreview),
        });
      }
      return terminal(outcome("ok", "local_library_listed", "Local knowledge library entries."), { items });
    },
    gallery: async (raw) => {
      const input = z.object({
        providerIds: z.array(z.string().min(1).max(200)).min(1).max(16).optional(),
        limit: z.number().int().min(1).max(MAX_LOCAL_GALLERY_PAGE_SIZE).optional(),
        query: z.string().max(2000).optional(),
        dataProfile: z.string().max(2000).optional(),
        customTag: z.string().trim().min(1).max(40).optional(),
        familyGroup: z.enum(PLOT_FAMILY_GROUP_IDS).optional(),
        domain: z.enum(DOMAIN_IDS).optional(),
        /** "url": the local web client loads cached card thumbnails from /api/thumb instead of inline data URLs. */
        thumbnailDelivery: thumbnailDelivery.optional(),
      }).strict().parse(raw ?? {});
      const operationStartedAt = performance.now();
      const correlationId = diagnostics.createCorrelationId("gallery");
      try {
        return await executeUnifiedSearch({
          parsedInput: {
            query: input.query ?? "",
            browse: !input.query?.trim(),
            dataProfile: input.dataProfile,
            providerIds: input.providerIds ?? registry.defaultProviderIds(),
            limit: input.limit ?? LOCAL_GALLERY_PAGE_SIZE,
            ...(input.familyGroup ? { familyGroup: input.familyGroup } : {}),
            ...(input.domain ? { domain: input.domain } : {}),
          },
          facets: true,
          customTag: input.customTag?.normalize("NFC"),
          explicitlySelected: input.providerIds !== undefined,
          correlationId,
          invocationSource: "app",
          toolName: "figure_library_search",
          operationStartedAt,
          thumbnailMode: input.thumbnailDelivery === "inline" ? undefined : input.thumbnailDelivery,
        });
      } catch (error) {
        return previewFailure("Gallery listing failed", error);
      }
    },
    galleryPage: async (raw) => {
      const input = SearchPageInput.extend({ thumbnailDelivery: thumbnailDelivery.optional() }).strict().parse(raw);
      try {
        return await searchPageFromCursor({
          ...input, correlationId: diagnostics.createCorrelationId("gallery-page"),
          invocationSource: "app", operationStartedAt: performance.now(), thumbnailMode: input.thumbnailDelivery === "inline" ? undefined : input.thumbnailDelivery ?? "url", facets: true,
        });
      } catch (error) {
        return previewFailure("Gallery pagination failed", error);
      }
    },
    asset: async (raw) => {
      const input = z.object({ templateId: z.string().min(1), revisionId: z.string().min(1),
        contentDigest: z.string().regex(HASH), logicalPath: z.string().min(1).max(4_000) }).strict().parse(raw);
      const { versionedLibrary: library } = await currentLibraries();
      const content = await library.getContent(input.templateId, input.revisionId, input.contentDigest);
      if (!content) throw new Error("Exact library content not found");
      const asset = content.assets.find((entry) => entry.logicalPath === input.logicalPath);
      if (!asset || asset.bytes > 16 * 1024 * 1024) throw new Error("Asset unavailable or exceeds local preview limit");
      const { bytes } = await library.readAsset(input);
      return terminal(outcome("ok", "local_asset_ready", "Read verified reference bytes without executing code."), {
        mimeType: asset.mediaType, data: Buffer.from(bytes).toString("base64"), sha256: asset.sha256, logicalPath: asset.logicalPath,
      });
    },
  };

  operations.define(
    "figure_library_preview_exact",
    {
      title: "Load one exact preview for confirmation",
      description:
        "App-only exact preview. It returns image bytes only to the component and issues a session-bound confirmation challenge.",
      inputSchema: ExactPreviewInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } },
    },
    async ({ resultSetId, providerId, exactSelector: raw }): Promise<CallToolResult> =>
      exactPreviewForConfirmation({
        resultSetId,
        providerId,
        exactSelector: raw as unknown as ExactTemplateSelector,
        invocationSource: "app",
        toolName: "figure_library_preview_exact",
      }),
  );

  operations.define(
    "figure_library_preview_exact_headless",
    {
      title: "Load one exact preview for explicit headless review",
      description:
        "Model-visible exact preview. Call only after the user selects a candidate, explicitly delegates visual review, or an App updateModelContext handoff selects one candidate; do not iterate all results.",
      inputSchema: ExactPreviewInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async ({ resultSetId, providerId, exactSelector: raw }): Promise<CallToolResult> =>
      exactPreviewForConfirmation({
        resultSetId,
        providerId,
        exactSelector: raw as unknown as ExactTemplateSelector,
        invocationSource: "headless",
        toolName: "figure_library_preview_exact_headless",
      }),
  );

  operations.define(
    "figure_library_create_plot_task_headless",
    {
      title: "Create a plotting task from explicit headless selections",
      description:
        "Create the same v2 plotting-task handoff used by the App after the user selects candidates in an agent-only session. Selections must belong to the current cached result set. This read-only tool does not preview, materialize, execute code, or install dependencies.",
      inputSchema: HeadlessPlotTaskInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async ({ resultSetId, selections }): Promise<CallToolResult> => {
      try {
        const state = previewConfirmations.sessionForResultSet(resultSetId);
        if (!state) {
          throw new PreviewProtocolError(
            "search_results_stale",
            "The search result set is unavailable in this server session; run the search again.",
          );
        }
        const context = await currentLibraries();
        const currentCatalogRevision = await registry.catalogRevision(
          state.input.providerIds,
          providerContextFor(context),
        );
        previewConfirmations.requireResultSet({
          resultSetId,
          queryDigest: state.queryDigest,
          catalogRevision: currentCatalogRevision,
          libraryBindingDigest: libraryBindingDigest(context),
        });

        const seen = new Set<string>();
        const taskItems = selections.map(({ providerId, exactSelector: raw }) => {
          const exactSelector = raw as unknown as ExactTemplateSelector;
          assertExactTemplateSelector(exactSelector);
          if (exactSelector.providerId !== providerId) {
            throw new Error("providerId does not match exactSelector.providerId");
          }
          const key = `${providerId}:${exactSelectorDigest(exactSelector)}`;
          if (seen.has(key)) throw new Error("Duplicate plot-task selection");
          seen.add(key);
          const candidate = state.candidates.find(
            (item) => item.providerId === providerId && exactSelectorDigest(item.exactSelector) === exactSelectorDigest(exactSelector),
          );
          if (!candidate) {
            throw new PreviewProtocolError(
              "search_results_stale",
              "A selected candidate does not belong to this result set.",
            );
          }
          return headlessPlotTaskItem(candidate);
        });
        const plotTask = {
          schema: "figure-library.app-plot-task-handoff.v2",
          source: "Scientific Figure Library MCP Server",
          handoffMode: "agent_plot_task",
          userAction: "submitted_headless_plot_task",
          resultSetId,
          taskItems,
          authorization: {
            mustProcessAllSelected: true,
            mayInspectUnselected: false,
            mayApplyWithoutDestination: false,
            mayExecuteCode: false,
            mayInstallDependencies: false,
          },
        } as const;
        return terminal(
          outcome(
            "ok",
            "headless_plot_task_ready",
            `Created a session-bound plotting task with ${taskItems.length} explicitly selected item(s).`,
            "ask_user",
          ),
          { plotTask, ...plotTask },
          [
            `PLOT_TASK: ${JSON.stringify(plotTask)}`,
            "Preview and confirm each item before Materialize. Code execution and dependency installation still require separate approval.",
          ],
        );
      } catch (error) {
        return previewFailure("Headless plot task creation failed", error);
      }
    },
  );

  operations.define(
    "figure_library_confirm_selection",
    {
      title: "Confirm a visibly loaded exact preview",
      description:
        "App-only confirmation. The candidate workbench calls this only after the exact image load event and an explicit user click.",
      inputSchema: ConfirmPreviewInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } },
    },
    async ({ previewChallenge }): Promise<CallToolResult> => {
      const correlationId = diagnostics.createCorrelationId("confirmation");
      const operationStartedAt = performance.now();
      await diagnostics.record({
        event: "candidate.confirmation_requested",
        correlationId,
        toolName: "figure_library_confirm_selection",
        invocationSource: "app",
      });
      try {
        const receipt = previewConfirmations.confirm(previewChallenge, "app");
        await diagnostics.record({
          event: "candidate.confirmed",
          correlationId,
          resultSetId: receipt.resultSetId,
          toolName: "figure_library_confirm_selection",
          invocationSource: "app",
          providerId: receipt.providerId,
          selectorDigest: receipt.exactSelectorDigest,
          durationMs: performance.now() - operationStartedAt,
          previewBytes: undefined,
          catalogRevision: receipt.catalogRevision,
          libraryRevision: receipt.libraryBindingDigest,
        });
        return terminal(
          outcome(
            "ok",
            "preview_confirmed",
            "The App-confirmed exact preview is authorized for one materialization plan in this server session.",
            "review_plan",
          ),
          {
            previewReceipt: receipt.previewReceipt,
            confirmationMode: receipt.confirmationMode,
            resultSetId: receipt.resultSetId,
            providerId: receipt.providerId,
            exactSelector: receipt.exactSelector,
            previewSha256: receipt.previewSha256,
          },
          [`PREVIEW_RECEIPT: ${receipt.previewReceipt}`],
        );
      } catch (error) {
        await diagnostics.record({
          level: "error",
          event: "tool.failed",
          correlationId,
          toolName: "figure_library_confirm_selection",
          invocationSource: "app",
          durationMs: performance.now() - operationStartedAt,
          errorCode: error instanceof PreviewProtocolError ? error.code : "confirmation_failed",
          safeMessage: error instanceof Error ? error.message : String(error),
        });
        return previewFailure("App preview confirmation failed", error);
      }
    },
  );

  operations.define(
    "figure_library_confirm_selection_headless",
    {
      title: "Confirm an exact preview after headless Agent review",
      description:
        "Model-visible confirmation after figure_library_preview_exact_headless. Use only after a user selection, explicit delegation, or an App updateModelContext handoff when serverTools is unavailable; this call cannot prove UI visibility.",
      inputSchema: ConfirmPreviewInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ previewChallenge }): Promise<CallToolResult> => {
      const correlationId = diagnostics.createCorrelationId("confirmation-headless");
      const operationStartedAt = performance.now();
      await diagnostics.record({
        event: "candidate.confirmation_requested",
        correlationId,
        toolName: "figure_library_confirm_selection_headless",
        invocationSource: "headless",
      });
      try {
        const receipt = previewConfirmations.confirm(previewChallenge, "headless");
        await diagnostics.record({
          event: "candidate.confirmed",
          correlationId,
          resultSetId: receipt.resultSetId,
          toolName: "figure_library_confirm_selection_headless",
          invocationSource: "headless",
          providerId: receipt.providerId,
          selectorDigest: receipt.exactSelectorDigest,
          durationMs: performance.now() - operationStartedAt,
          catalogRevision: receipt.catalogRevision,
          libraryRevision: receipt.libraryBindingDigest,
        });
        return terminal(
          outcome(
            "ok",
            "preview_confirmed_headless",
            "The headless or updateModelContext-fallback confirmation sequence is authorized for one materialization plan. User visibility remains a Host/Skill boundary.",
            "review_plan",
          ),
          {
            previewReceipt: receipt.previewReceipt,
            confirmationMode: receipt.confirmationMode,
            resultSetId: receipt.resultSetId,
            providerId: receipt.providerId,
            exactSelector: receipt.exactSelector,
            previewSha256: receipt.previewSha256,
          },
          [`PREVIEW_RECEIPT: ${receipt.previewReceipt}`],
        );
      } catch (error) {
        await diagnostics.record({
          level: "error",
          event: "tool.failed",
          correlationId,
          toolName: "figure_library_confirm_selection_headless",
          invocationSource: "headless",
          durationMs: performance.now() - operationStartedAt,
          errorCode: error instanceof PreviewProtocolError ? error.code : "confirmation_failed",
          safeMessage: error instanceof Error ? error.message : String(error),
        });
        return previewFailure("Headless preview confirmation failed", error);
      }
    },
  );

  operations.define(
    "figure_library_record_ui_event",
    {
      title: "Record a bounded candidate-workbench event",
      description:
        "Internal App-only structured diagnostics. It accepts a fixed event enum and no arbitrary log text.",
      inputSchema: UiDiagnosticInput.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } },
    },
    async (input): Promise<CallToolResult> => {
      try {
        const state = previewConfirmations.sessionForResultSet(input.resultSetId);
        if (!state || !state.candidatesById.has(input.candidateId)) {
          throw new PreviewProtocolError(
            "search_results_stale",
            "The UI event does not belong to a current result set and candidate.",
          );
        }
        await diagnostics.recordUiEvent(input);
        return terminal(
          outcome("ok", "ui_event_recorded", "The bounded UI diagnostic event was recorded."),
          { accepted: true, diagnosticsDegraded: diagnostics.degraded },
        );
      } catch (error) {
        return previewFailure("UI diagnostic event rejected", error);
      }
    },
  );

  operations.define(
    "figure_library_export_diagnostics",
    {
      title: "Export Scientific Figure Library diagnostics",
      description:
        "Export a bounded, secret-safe diagnostic ZIP for the current server session. Defaults to sanitized_bundle, excludes user text and absolute paths, and never uploads data.",
      inputSchema: DiagnosticsExportInputSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async (input): Promise<CallToolResult> => {
      const correlationId = diagnostics.createCorrelationId("diagnostics-export");
      const operationStartedAt = performance.now();
      await diagnostics.record({
        event: "diagnostics.export_requested",
        correlationId,
        toolName: "figure_library_export_diagnostics",
        invocationSource: "agent",
      });
      try {
        const result = await diagnostics.exportBundle(input as DiagnosticsExportInput);
        await diagnostics.record({
          event: "diagnostics.export_completed",
          correlationId,
          toolName: "figure_library_export_diagnostics",
          invocationSource: "agent",
          durationMs: performance.now() - operationStartedAt,
          payloadBytes: result.byteLength,
        });
        const responseEnvelope = outcome(
          "ok",
          "diagnostics_exported",
          `Created the ${result.redacted ? "redacted" : "local"} diagnostic bundle ${result.fileName}.`,
        );
        return {
          content: [
            {
              type: "text",
              text: outcomeText(responseEnvelope, [
                `BUNDLE_ID: ${result.bundleId}`,
                `FILE_NAME: ${result.fileName}`,
                `BYTE_LENGTH: ${result.byteLength}`,
                `SHA256: ${result.sha256}`,
                `RESOURCE_URI: ${result.resourceUri}`,
                ...(result.localPath ? [`LOCAL_PATH: ${result.localPath}`] : []),
              ]),
            },
            {
              type: "resource_link",
              uri: result.resourceUri,
              name: result.fileName,
              description: "Sanitized Scientific Figure Library diagnostic ZIP",
              mimeType: "application/zip",
              size: result.byteLength,
            },
          ],
          structuredContent: {
            envelope: responseEnvelope,
            ...result,
            diagnosticsDegraded: diagnostics.degraded,
          },
        };
      } catch (error) {
        await diagnostics.record({
          level: "error",
          event: "tool.failed",
          correlationId,
          toolName: "figure_library_export_diagnostics",
          invocationSource: "agent",
          durationMs: performance.now() - operationStartedAt,
          errorCode: "diagnostics_export_failed",
          safeMessage: error instanceof Error ? error.message : String(error),
        });
        return failed("Diagnostics export failed", error);
      }
    },
  );

  operations.defineResource(
    "Scientific Figure Library diagnostic bundle",
    resourceTemplate("figure-library://diagnostics/{bundleId}"),
    {
      title: "Session-bound Scientific Figure Library diagnostic ZIP",
      description:
        "A generated diagnostic bundle is readable only while its originating MCP server session remains alive.",
      mimeType: "application/zip",
    },
    async (uri, variables): Promise<ReadResourceResult> => {
      const raw = variables.bundleId;
      const bundleId = Array.isArray(raw) ? raw[0] : raw;
      if (typeof bundleId !== "string" || !bundleId) {
        throw new Error("diagnostics bundleId is required");
      }
      const bundle = diagnostics.readBundle(bundleId);
      if (uri.href !== bundle.resourceUri) {
        throw new Error("diagnostics resource URI does not match this session bundle");
      }
      return {
        contents: [
          {
            uri: bundle.resourceUri,
            mimeType: "application/zip",
            blob: Buffer.from(bundle.bytes).toString("base64"),
          },
        ],
      };
    },
  );

  operations.define(
    "figure_library_source_status",
    {
      title: "Inspect global Library and Provider status",
      description:
        "Return complete text and structured status for the global portable Library, immutable lifecycle, write lock, and every registered Local, Community, FigureYa, or personal Provider. Community is reported as frozen and excluded from default search. Capture/project-pin status is intentionally absent. New installs report setup_required until both the global Library and Local workspace are bound.",
      inputSchema: SourceStatusInput.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ sourcePackDir, moduleSourcePackDir }): Promise<CallToolResult> => {
      try {
        const context = await currentLibraries();
        const workspace = await workspaceRuntime.current();
        const [library, marker, legacyFlat, providerStatuses, writeLock] = await Promise.all([
          context.versionedLibrary.status(),
          readLibraryRootMarker(context.snapshot.root),
          countLegacyFlat(context.snapshot.root),
          currentProviderStatuses({ sourcePackDir, moduleSourcePackDir }),
          inspectLibraryWriteLock(path.join(context.snapshot.root, "locks", "write")),
        ]);
        const providerStatusById = Object.fromEntries(
          providerStatuses.map((status) => [status.providerId, status]),
        );
        const localStatus = registry.list().find((item) => item.kind === "local-published");
        const figureYaStatus = registry.list().find((item) => item.kind === "figureya");
        if (!localStatus || !figureYaStatus) {
          throw new Error("default provider registry is missing Local Published or FigureYa");
        }
        const localProvider = providerStatusById[localStatus.providerId];
        const figureYaProvider = providerStatusById[figureYaStatus.providerId];
        const figureYa = figureYaProvider?.details.sourcePack as {
          configured: boolean;
          directory: string;
          manifestValid: boolean;
          ready: boolean;
          availableTemplates: string[];
          invalidTemplates: string[];
        };
        const structured = {
          serverVersion: VERSION,
          library: {
            ...library,
            root: context.snapshot.root,
            directorySource: context.snapshot.directorySource,
            locatorPath: context.snapshot.locatorPath,
            locatorConfigured: context.snapshot.configRevision !== null,
            markerDigest: context.snapshot.markerDigest,
            storageFormat: marker?.value.storageFormat,
            requiredCapabilities: marker?.value.requiredCapabilities ?? [],
            extensions: marker?.value.extensions ?? {},
            legacyFlatCount: legacyFlat,
          },
          providers: {
            local: localProvider?.details,
            figureYa: figureYaProvider?.details,
            personalModules: providerStatusById[PERSONAL_MODULE_PROVIDER_ID]
              ? {
                  health: providerStatusById[PERSONAL_MODULE_PROVIDER_ID]!.health,
                  ...providerStatusById[PERSONAL_MODULE_PROVIDER_ID]!.details,
                }
              : undefined,
            community: providerStatusById[COMMUNITY_PROVIDER_ID]
              ? {
                  health: providerStatusById[COMMUNITY_PROVIDER_ID]!.health,
                  ...providerStatusById[COMMUNITY_PROVIDER_ID]!.details,
                }
              : undefined,
            byId: providerStatusById,
          },
          writeLock,
          workspace: {
            root: workspace.directory ?? null,
            directorySource: workspace.directorySource,
            locatorPath: workspace.locatorPath,
            confirmed: workspace.confirmed,
            kind: workspace.inspection?.kind ?? (workspace.confirmed ? "unknown" : "unbound"),
            exists: workspace.inspection?.exists ?? false,
          },
          standardCore: {
            directIntake: true,
            materializationProtocolVersion: MATERIALIZATION_PROTOCOL_VERSION,
            appPreviewConfirmation: true,
            headlessConfirmation: true,
            captureToolsRegistered: false,
            projectPinToolsRegistered: false,
            flatEntriesInOrdinarySearch: false,
            diagnostics: {
              enabled: true,
              degraded: diagnostics.degraded,
              directorySource: process.env.SFL_DIAGNOSTICS_DIR ? "environment" : "system-temp",
              maxFileBytes: diagnostics.maxFileBytes,
              maxTotalBytes: diagnostics.maxTotalBytes,
              exportTool: "figure_library_export_diagnostics",
            },
          },
        };
        const setup = firstRunSetupStatus({ library: context.snapshot, workspace });
        const structuredWithSetup = { ...structured, setup: firstRunSetupPayload(setup) };
        return terminal(
          outcome(
            "ok",
            setup.required ? setup.code : "source_status_ready",
            setup.required ? setup.summary : "Complete source status follows; no files were written.",
            setup.required ? setup.nextAction : "none",
            setup.required ? setup.missingConfirmations : undefined,
          ),
          structuredWithSetup,
          [
            `SERVER_VERSION: ${VERSION}`,
            `LIBRARY_ROOT: ${context.snapshot.root}`,
            `LIBRARY_SOURCE: ${context.snapshot.directorySource}`,
            `LIBRARY_ID: ${context.snapshot.libraryId ?? "unbound"}`,
            `LOCATOR_PATH: ${context.snapshot.locatorPath}`,
            `CONFIG_REVISION: ${context.snapshot.configRevision ?? "none"}`,
            `WRITES_ENABLED: ${context.snapshot.writesEnabled}`,
            `LIBRARY_EXISTS: ${library.exists}`,
            `LIBRARY_READABLE: ${library.readable}`,
            `LIBRARY_WRITABLE: ${library.writable}`,
            `STORAGE_FORMAT: ${marker ? `${marker.value.storageFormat.major}.${marker.value.storageFormat.minor}/${marker.value.storageFormat.layout}` : "uninitialized"}`,
            `SERIES: ${library.seriesCount}`,
            `PUBLISHED: ${library.publishedCount}`,
            `WORKING: ${library.workingCount}`,
            `LEGACY_FLAT: ${legacyFlat} (excluded from ordinary search until explicit adoption)`,
            `WRITE_LOCK_EXISTS: ${writeLock.exists}`,
            `FIGUREYA_CATALOG: ${index.catalog.modules.length}`,
            `FIGUREYA_SOURCE_COMMIT: ${index.catalog.figureya.commit}`,
            `FIGUREYA_ARCHIVE_COMMIT: ${index.catalog.compressed.commit}`,
            `FIGUREYA_SOURCE_PACK_CONFIGURED: ${figureYa.configured}`,
            `FIGUREYA_SOURCE_PACK_ROOT: ${figureYa.directory || "none"}`,
            `FIGUREYA_SOURCE_PACK_MANIFEST_VALID: ${figureYa.manifestValid}`,
            `FIGUREYA_SOURCE_PACK_READY: ${figureYa.ready}`,
            `FIGUREYA_ARCHIVES_AVAILABLE: ${figureYa.availableTemplates.length}`,
            `FIGUREYA_ARCHIVES_INVALID: ${figureYa.invalidTemplates.length}`,
            ...(providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details
              ? [
                  `PERSONAL_MODULES_COUNT: ${providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.moduleCount ?? 0}`,
                  `PERSONAL_MODULES_PREVIEWS_AVAILABLE: ${providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.previewAvailableCount ?? 0}`,
                  `PERSONAL_MODULES_THUMBNAILS_AVAILABLE: ${providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.thumbnailAvailableCount ?? 0}`,
                  `PERSONAL_MODULES_ARCHIVES_AVAILABLE: ${providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.archiveAvailableCount ?? 0}`,
                  `PERSONAL_MODULES_SOURCE_COMMITS: ${JSON.stringify(providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.sourceCommits ?? [])}`,
                  `PERSONAL_MODULES_ARCHIVE_COMMITS: ${JSON.stringify(providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.archiveCommits ?? [])}`,
                  `PERSONAL_MODULES_DEFAULT_SEARCH: ${providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.includeInDefaultSearch ?? true}`,
                  `PERSONAL_MODULES_SOURCE_PACK_HEALTH: ${providerStatusById[PERSONAL_MODULE_PROVIDER_ID]?.details.sourcePackHealth ?? "not_configured"}`,
                ]
              : []),
            ...(providerStatusById[COMMUNITY_PROVIDER_ID]?.details
              ? [
                  `COMMUNITY_DEFAULT_SEARCH: ${providerStatusById[COMMUNITY_PROVIDER_ID]?.details.includeInDefaultSearch ?? false}`,
                  `COMMUNITY_FROZEN: ${providerStatusById[COMMUNITY_PROVIDER_ID]?.details.frozen ?? false}`,
                ]
              : []),
            ...providerStatuses.flatMap((status, providerIndex) => [
              `PROVIDER_${providerIndex + 1}_ID: ${status.providerId}`,
              `PROVIDER_${providerIndex + 1}_HEALTH: ${status.health}`,
            ]),
            `MATERIALIZATION_PROTOCOL_VERSION: ${MATERIALIZATION_PROTOCOL_VERSION}`,
            `CAPTURE_TOOLS_REGISTERED: false`,
            `PROJECT_PIN_TOOLS_REGISTERED: false`,
            `DIAGNOSTICS_DEGRADED: ${diagnostics.degraded}`,
            `DIAGNOSTICS_MAX_FILE_BYTES: ${diagnostics.maxFileBytes}`,
            `DIAGNOSTICS_MAX_TOTAL_BYTES: ${diagnostics.maxTotalBytes}`,
            `WORKSPACE_ROOT: ${workspace.directory ?? "unbound"}`,
            `WORKSPACE_SOURCE: ${workspace.directorySource}`,
            `WORKSPACE_CONFIRMED: ${workspace.confirmed}`,
            `WORKSPACE_KIND: ${workspace.inspection?.kind ?? "unbound"}`,
            `WORKSPACE_LOCATOR_PATH: ${workspace.locatorPath}`,
            ...firstRunSetupLines(setup),
          ],
        );
      } catch (error) {
        return failed("Source status failed", error);
      }
    },
  );

  defineLibraryBindingOperations({ operations, runtime, workspaceRuntime, currentLibraries });
  defineLifecycleOperations({
    operations,
    currentLibrary: async () => (await currentLibraries()).versionedLibrary,
  });
  defineMaterializationOperations({
    operations,
    index,
    registry,
    moduleCatalogs: liveModuleCatalogs(),
    officialOpenFigure: providerController?.officialOpenFigure,
    currentLibraries,
    previewConfirmations,
    diagnostics,
  });
  defineBundleOperations({ operations, currentLibraries });
  defineGitHubPublicationOperations({ operations });
  const publicPublication = defineOpenFigurePrOperations({
    ...options.openFigurePr,
    operations,
    currentLibraries,
    figureYa: async () => index,
    openFigure: async () => liveModuleCatalogs()?.get(PERSONAL_MODULE_PROVIDER_ID),
    lookupSearchSession: (resultSetId) => {
      const state = previewConfirmations.sessionForResultSet(resultSetId);
      if (!state) return undefined;
      return { queryDigest: state.queryDigest, providerIds: state.input.providerIds, presented: state.presented === true };
    },
    searchSimilar: async (request, matchKind) => {
      if (request.providerIds.includes(LOCAL_LIBRARY_PROVIDER_ID)) {
        throw new Error("Open Figure similar search cannot include Local Published");
      }
      const parsedInput: ParsedSearchInput = {
        query: request.query,
        plotFamily: request.plotFamily,
        language: request.language,
        providerIds: [...request.providerIds],
        limit: request.limit,
      };
      const searchRequest: SearchRequest = {
        query: request.query,
        plotFamily: request.plotFamily,
        language: request.language,
      };
      const context = await currentLibraries();
      const providerContext = providerContextFor(context);
      const searched: TemplateCandidate[] = [];
      for (const providerId of parsedInput.providerIds) {
        searched.push(...await registry.get(providerId).search(providerContext, searchRequest));
      }
      const candidates = rankProviderCandidates(searched, registry.list()).slice(0, parsedInput.limit).map((candidate) => ({ ...candidate, matchKind: matchKind(candidate) }));
      const queryDigest = searchQueryDigest(parsedInput);
      const catalogRevision = await registry.catalogRevision(parsedInput.providerIds, providerContext);
      const bindingDigest = libraryBindingDigest(context);
      const { resultSetId } = registerSearchResults({
        input: parsedInput, request: searchRequest, candidates, queryDigest, catalogRevision, libraryBindingDigest: bindingDigest,
        providerMatches: Object.fromEntries(parsedInput.providerIds.map((id) => [id, candidates.filter((c) => c.providerId === id).length])),
        providerFailures: {},
        facets: { familyGroup: [], domain: [] },
        presented: false,
      }, "primary_only");
      return { candidates, queryDigest, resultSetId };
    },
  });
  definePublishOperations({ operations, currentLibrary: async () => (await currentLibraries()).versionedLibrary, publicService: publicPublication });
  definePublicationExportOperations({ operations, currentLibraries });
  defineProviderSourceOperations({
    operations,
    manager: providerSourceManager,
    officialOpenFigure: providerController?.officialOpenFigure,
    bundledPreferences,
    builtInSources: async () => {
      const descriptors = registry
        .list()
        .filter((descriptor) =>
          ["local-published", "figureya", "module-catalog"].includes(descriptor.kind) || descriptor.bundled,
        );
      let statuses: Awaited<ReturnType<ProviderRegistry["status"]>> = [];
      try {
        statuses = await currentProviderStatuses();
      } catch {
        // A broken global locator must not turn this provider-registry listing
        // into a fallback Library binding. Built-in identities remain visible.
      }
      const byId = new Map(statuses.map((status) => [status.providerId, status]));
      return descriptors.map((descriptor) => {
        const status = byId.get(descriptor.providerId);
        const details = status?.details ?? {};
        const templateCount =
          typeof details.templateCount === "number"
            ? details.templateCount
            : typeof details.catalogTemplates === "number"
              ? details.catalogTemplates
              : undefined;
        const official = descriptor.kind === "module-catalog" && descriptor.providerId === PERSONAL_MODULE_PROVIDER_ID;
        return {
          sourceKind: official ? "official-signed-overlay" : descriptor.kind,
          providerId: descriptor.providerId,
          sourceLabel: descriptor.sourceLabel,
          enabled: descriptor.enabled !== false,
          includeInDefaultSearch: descriptor.includeInDefaultSearch !== false,
          bundled: descriptor.bundled,
          frozen: descriptor.frozen === true,
          health: status?.health ?? "degraded",
          ...(templateCount !== undefined ? { templateCount } : {}),
          ...(official ? { manifestUrl: typeof details.manifestUrl === "string" ? details.manifestUrl : OFFICIAL_OPEN_FIGURE_MANIFEST_URL, autoRefreshEnabled: details.autoRefreshEnabled === true } : {}),
          ...(status ? { details: status.details } : { errorCode: "library_context_unavailable" }),
        };
      });
    },
    personalSourceStatuses: async () => {
      const descriptors = registry
        .list()
        .filter((descriptor) => descriptor.kind === "public-catalog" && !descriptor.bundled);
      return Promise.all(descriptors.map(async (descriptor) => {
        const adapter = registry.get(descriptor.providerId);
        if (
          !(adapter instanceof PublicCatalogProviderAdapter) &&
          !(adapter instanceof UnavailableProviderAdapter)
        ) {
          return {
            providerId: descriptor.providerId,
            health: "degraded" as const,
            errorCode: "provider_runtime_status_unavailable",
            safeMessage: "The configured Provider runtime does not expose an offline snapshot status.",
          };
        }
        // Both personal runtime adapter variants derive their status entirely
        // from the immutable snapshot loaded at startup/Apply. Neither reads
        // the global Library or performs a network request.
        return adapter.status(undefined as never);
      }));
    },
    onApplied: providerController
      ? async () => {
          try { await providerController.refreshPersonalProviders?.(); }
          finally { invalidateProviderStatuses(); }
        }
      : undefined,
  });

  const galleryCache = createGalleryCache({ figureYa: index, modules: () => liveModuleCatalogs()?.get(PERSONAL_MODULE_PROVIDER_ID), library: async () => (await currentLibraries()).snapshot });
  return {
    operations,
    metadata: {
      search: (raw: unknown) => operations.run(async () => {
        const input = MetadataSearchInput.parse(raw);
        const providerIds = input.providerIds ?? registry.defaultProviderIds();
        if (providerIds.some(id => !registry.list().some(descriptor => descriptor.providerId === id && descriptor.enabled !== false))) throw new Error("Unknown or disabled search Provider.");
        const snapshot = await currentProviderContext().then(context => collectSearch({ parsedInput: { ...input, providerIds }, explicitlySelected: input.providerIds !== undefined }, context, true))
          .catch(() => { throw new Error("The selected Provider or Library metadata is unavailable. Check the local source state."); });
        const sources = catalogListingSources(snapshot).filter(source => source.health !== "not_selected")
          .map(({ providerId, sourceLabel, matched, health }) => ({ providerId, sourceLabel, matched, health }));
        return { query: input.query, total: snapshot.candidates.length, sources, candidates: snapshot.candidates.slice(0, input.limit).map(candidateMetadata) };
      }),
      catalog: (raw: unknown) => operations.run(async () => {
        const input = MetadataCatalogInput.parse(raw ?? {});
        const providerIds = input.providerIds ?? registry.defaultProviderIds();
        if (providerIds.some(id => !registry.list().some(descriptor => descriptor.providerId === id && descriptor.enabled !== false))) throw new Error("Unknown or disabled catalog Provider.");
        const context = await currentProviderContext();
        const catalogRevision = await registry.catalogRevision(providerIds, context);
        const snapshot = await collectSearch({
          parsedInput: {
            query: "",
            browse: true,
            ...(input.familyGroup ? { familyGroup: input.familyGroup } : {}),
            ...(input.domain ? { domain: input.domain } : {}),
            ...(input.plotFamily ? { plotFamily: input.plotFamily } : {}),
            ...(input.language ? { language: input.language } : {}),
            ...(input.assetKind ? { assetKind: input.assetKind } : {}),
            ...(input.includeDuplicates ? { includeDuplicates: true } : {}),
            includeAnalysisOnly: input.includeAnalysisOnly ?? (input.familyGroup === "other"),
            providerIds,
            limit: Math.max(input.limit, 1),
          },
          explicitlySelected: input.providerIds !== undefined,
          catalogListing: true,
        }, context, true).catch(() => {
          throw new Error("The selected Provider or Library metadata is unavailable. Check the local source state.");
        });
        if (input.offset > snapshot.candidates.length) {
          throw new Error(`Offset ${input.offset} is beyond the ${snapshot.candidates.length} entries of this catalog listing.`);
        }
        const total = snapshot.candidates.length;
        const page = snapshot.candidates.slice(input.offset, input.offset + input.limit);
        const nextOffset = input.offset + page.length < total ? input.offset + page.length : null;
        const sources = catalogListingSources(snapshot).filter(source => source.health !== "not_selected")
          .map(({ providerId, sourceLabel, matched, health }) => ({ providerId, sourceLabel, matched, health }));
        const facets = {
          providerId: facetCounts(snapshot.candidates, (candidate) => candidate.providerId),
          familyGroup: facetCounts(snapshot.candidates, (candidate) => plotFamilyGroups(candidate)),
          domain: facetCounts(snapshot.candidates, (candidate) => candidateDomains(candidate)),
          language: facetCounts(snapshot.candidates, (candidate) => candidate.language || "unknown"),
        };
        return {
          catalogRevision,
          total,
          offset: input.offset,
          limit: input.limit,
          nextOffset,
          deduplicatedCount: snapshot.deduplicatedCount ?? 0,
          excludedAnalysisCount: snapshot.excludedAnalysisCount ?? 0,
          sources,
          facets,
          entries: page.map((candidate) => catalogCandidateMetadata(candidate, input.detail)),
        };
      }),
      describe: (raw: unknown) => operations.run(async () => {
        const { providerId, exactSelector, includeCode, includeInputs, allowNetwork } = DescribeInput.strict().parse(raw);
        if (providerId !== exactSelector.providerId) throw new Error("providerId does not match exactSelector.providerId");
        try {
          if (!registry.list().some(source => source.providerId === providerId && source.enabled !== false)) throw new Error("Provider unavailable");
          if (allowNetwork) await loadNetworkAccess();
          const { context, resolved, description } = await describeExact(providerId, exactSelector, true);
          const wantCode = includeCode === true;
          const wantInputs = includeInputs ?? wantCode;
          const codeInspection = wantCode || wantInputs
            ? await inspectTemplateCode({
                context,
                resolved,
                includeCode: wantCode,
                includeInputs: wantInputs,
                allowNetwork: allowNetwork === true,
              })
            : undefined;
          return describeMetadata(resolved, description, registry.get(providerId).descriptor.sourceLabel, codeInspection);
        } catch {
          throw new Error("The exact reference is unavailable or no longer matches the selected Provider. No newer or similarly named asset was substituted.");
        }
      }),
    },
    local: {
      bootstrap: () => operations.run(async () => {
        const [status, sources, tags, items] = await Promise.all([
          operations.execute("figure_library_source_status"), operations.execute("figure_library_list_provider_sources"),
          customTags.list(), favorites.list(),
        ]);
        return { status, sources, customTags: tags, favorites: { items } };
      }),
      customTags: () => operations.run(() => customTags.list()),
      setCustomTags: (raw: unknown) => operations.run(async () => {
        const input = z.object({
          target: z.union([
            z.object({ resultSetId: z.string().min(1).max(256), candidateId: z.string().min(1).max(256) }).strict(),
            z.object({ templateId: z.string().min(1).max(500) }).strict(),
          ]),
          tags: z.array(z.string()).max(20), expectedTags: z.array(z.string()).max(20),
          libraryContext: z.string().min(1).max(4000),
        }).strict().parse(raw);
        let identity: { providerId: string; templateId: string };
        if ("resultSetId" in input.target) {
          const { state } = await requireSearchState(input.target.resultSetId);
          const candidate = state.candidatesById.get(input.target.candidateId);
          if (!candidate) throw new Error("图片不属于当前结果集，请重新搜索。");
          identity = { providerId: candidate.providerId, templateId: candidate.templateId };
        } else {
          const { versionedLibrary } = await currentLibraries();
          const series = await versionedLibrary.getSeries(input.target.templateId);
          if (!series || (!series.workingHead && !series.publishedHead)) throw new Error("图片条目不存在，请刷新我的图库。");
          identity = { providerId: LOCAL_LIBRARY_PROVIDER_ID, templateId: series.templateId };
        }
        return customTags.set(identity, input);
      }),
      favorites: () => operations.run(async () => ({ items: await favorites.list() })),
      changeFavorite: (raw: unknown) => operations.run(async () => {
        const input = z.discriminatedUnion("action", [
          z.object({ action: z.literal("add"), resultSetId: z.string().min(1), candidateId: z.string().min(1) }).strict(),
          z.object({ action: z.literal("remove"), id: z.string().regex(HASH) }).strict(),
          z.object({ action: z.literal("open"), id: z.string().regex(HASH), thumbnailDelivery: thumbnailDelivery.optional() }).strict(),
        ]).parse(raw);
        if (input.action === "remove") await favorites.remove(input.id);
        else if (input.action === "add") {
          const state = previewConfirmations.sessionForResultSet(input.resultSetId);
          previewConfirmations.getResultSet(input.resultSetId);
          if (!state || state.libraryBindingDigest !== libraryBindingDigest(await currentLibraries())) {
            throw new Error("图库已切换，请刷新候选后再收藏。");
          }
          const candidate = state.candidatesById.get(input.candidateId);
          if (!candidate) throw new Error("候选已失效，请重新打开图库后收藏。");
          await favorites.add(candidate);
        } else {
          const favorite = await favorites.get(input.id);
          if (!favorite) throw new Error("这条收藏已被移除。");
          if (!registry.list().some(source => source.providerId === favorite.providerId && source.enabled !== false)) {
            throw new Error("收藏的来源暂不可用或已停用。收藏记录已保留，可在连接外部图库中恢复来源。");
          }
          return executeUnifiedSearch({
            parsedInput: { query: "", browse: true, providerIds: [favorite.providerId], limit: 1 },
            favoriteSelector: favorite.exactSelector, explicitlySelected: true,
            thumbnailMode: input.thumbnailDelivery === "inline" ? undefined : input.thumbnailDelivery,
            correlationId: diagnostics.createCorrelationId("favorite"), invocationSource: "app",
            toolName: "figure_library_search", operationStartedAt: performance.now(),
          });
        }
        return { items: await favorites.list() };
      }),
      planGalleryCache: (input: unknown) => operations.run(() => galleryCache.plan(input)),
      startGalleryCache: (input: unknown) => operations.run(async () => galleryCache.start(input)),
      galleryCacheTasks: () => operations.run(async () => galleryCache.tasks()),
      galleryCacheStatus: () => operations.run(() => galleryCache.status()),
      applyGalleryCache: (input: unknown) => operations.run(() => galleryCache.apply(input)),
      referenceStatus: (input: unknown) => operations.run(() => referenceCache.status(input)),
      ensureReference: (input: unknown) => operations.run(() => referenceCache.ensure(input)),
      referenceColors: (input: unknown) => operations.run(() => referenceCache.colors(input)),
      preview: (input: unknown) => operations.run(() => localOperations.preview(input)),
      confirm: (input: unknown) => operations.run(() => localOperations.confirm(input)),
      library: () => operations.run(() => localOperations.library()),
      asset: (input: unknown) => operations.run(() => localOperations.asset(input)),
      previewCache: () => operations.run(() => inspectPreviewCache({ galleries: downloadableGalleries() })),
      gallery: (input: unknown) => operations.run(() => localOperations.gallery(input)),
      galleryPage: (input: unknown) => operations.run(() => localOperations.galleryPage(input)),
      thumbnail: (sha256: string) => operations.run(() => localThumbnails.resolve(sha256)),
      lazyThumbnail: (token: string) => operations.run(async () => localThumbnails.resolveLazy(token)),
      libraryThumbnail: (raw: unknown) => operations.run(async () => {
        const input = z.object({ templateId: z.string().min(1).max(500), revisionId: z.string().min(1).max(200),
          contentDigest: z.string().regex(HASH) }).strict().parse(raw);
        const context = await currentLibraries();
        const content = await context.versionedLibrary.getContent(input.templateId, input.revisionId, input.contentDigest);
        const asset = content?.primaryPreview ? content.assets.find((entry) => entry.logicalPath === content.primaryPreview) : undefined;
        if (!content || !asset || asset.bytes > 16 * 1024 * 1024) return undefined;
        const { bytes } = await context.versionedLibrary.readAsset({ ...input, logicalPath: asset.logicalPath });
        const thumbnail = await prepareThumbnailImage({ sourceBytes: bytes, sourceSha256: asset.sha256, libraryRoot: context.snapshot.root });
        return thumbnail.ok ? { bytes: thumbnail.transportBytes, mimeType: thumbnail.transportMime } : undefined;
      }),
      prefetchPreviewCache: (providerId: string) => operations.run(() => prefetchPreviewCache(providerId, downloadableGalleries())),
      clearPreviewCache: () => operations.run(async () => {
        const cleared = await clearPreviewCache();
        return { ...await inspectPreviewCache({ galleries: downloadableGalleries(), refreshAll: true }), removed: cleared.removed, bytesFreed: cleared.bytesFreed };
      }),
    },
    execute: (name: string, input: unknown = {}) => operations.execute(name, input),
    readResource: (uri: string) => operations.readResource(uri),
    close: async () => {
      try { await operations.close(); }
      finally {
        providerController?.officialOpenFigure?.dispose();
        await closeTransportImagePool();
      }
    },
  };
}

export type LibraryService = Awaited<ReturnType<typeof createLibraryService>>;
