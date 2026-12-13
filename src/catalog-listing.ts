import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { scopedCandidateId } from "./candidate-images.ts";
import { markdownPlainText } from "./figure-description.ts";
import { candidateDomains, DOMAIN_IDS, type DomainId } from "./domains.ts";
import { PLOT_FAMILY_GROUP_IDS, plotFamilyGroups, type PlotFamilyGroup } from "./plot-family-groups.ts";
import type { OperationRegistry } from "./service/operations.ts";
import { outcome, terminal } from "./tool-outcome.ts";
import type { TemplateCandidate } from "./types.ts";

export const CATALOG_LISTING_DEFAULT_LIMIT = 50;
export const CATALOG_LISTING_MAX_LIMIT = 100;
const SUMMARY_CHARS = { full: 100, compact: 60 } as const;
const MAX_FACET_VALUES = 60;

export const CatalogListingInput = z.object({
  resultSetId: z.string().min(1).max(256).optional().describe("Continue a listing returned by this tool; omit filters when continuing."),
  offset: z.number().int().min(0).optional().describe("Entry offset inside resultSetId; use the returned nextOffset."),
  providerIds: z.array(z.string().min(1).max(200)).min(1).max(16).optional(),
  plotFamily: z.string().min(1).max(200).optional().describe("Provider-specific family text; prefer familyGroup, which also covers entries without a family."),
  familyGroup: z.enum(PLOT_FAMILY_GROUP_IDS).optional().describe("Canonical figure-type group from the familyGroup facet; matches every entry that belongs to the group, not only its primary group."),
  domain: z.enum(DOMAIN_IDS).optional().describe("Research domain from the domain facet (single_cell, spatial, ...); entries without declared domains never match."),
  templates: z.array(z.object({ providerId: z.string().min(1).max(200), templateId: z.string().min(1).max(300) }).strict()).min(1).max(12).optional()
    .describe("Re-list only these entries (from an earlier listing) to get fresh candidateIds without reading the whole catalog again."),
  language: z.string().min(1).max(100).optional(),
  assetKind: z.enum(["plot_template", "visual_reference"]).optional(),
  includeDuplicates: z.boolean().optional()
    .describe("Include Open Figure Modules entries whose templateId is already present in Local Published (default false)."),
  includeAnalysisOnly: z.boolean().optional()
    .describe("Include data-preparation/analysis-only modules that draw no figure (default false)."),
  limit: z.number().int().min(0).max(CATALOG_LISTING_MAX_LIMIT).optional().default(CATALOG_LISTING_DEFAULT_LIMIT)
    .describe("Entries per page; 0 returns only Provider counts and facets."),
  detail: z.enum(["compact", "full"]).optional().default("compact")
    .describe("compact: candidateId, titles, plotFamily and a 60-character summary per line; full adds language, Provider and thumbnail columns with 100 characters."),
});
export type CatalogListingDetail = "compact" | "full";
export type CatalogListingRequest = z.infer<typeof CatalogListingInput>;

export interface CatalogListingSource {
  providerId: string;
  sourceLabel: string;
  matched: number;
  health: string;
  errorCode?: string;
  safeMessage?: string;
}

export interface CatalogListingSet {
  resultSetId: string;
  /** Changes whenever any listed Provider catalog or the Library binding changes. */
  catalogRevision: string;
  candidates: TemplateCandidate[];
  sources: CatalogListingSource[];
  /** Number of Open Figure Modules entries collapsed because Local Published already contains the same templateId. */
  deduplicatedCount?: number;
  /** Number of data-preparation/analysis-only entries hidden by default. */
  excludedAnalysisCount?: number;
}

export type Facet = Array<{ value: string; count: number }>;

interface ListedEntry {
  candidateId: string;
  providerId: string;
  templateId: string;
  title: string;
  titleEn?: string;
  /** Primary figure-type group. */
  familyGroup: PlotFamilyGroup;
  /** Every figure-type group the entry belongs to, primary first. */
  familyGroups: PlotFamilyGroup[];
  domains: DomainId[];
  plotFamily: string;
  language: string;
  assetKind: TemplateCandidate["assetKind"];
  thumbnailAvailable: boolean;
  summary: string;
}

/** Count candidates per facet value; a candidate with several values counts once under each. */
export function facet(candidates: TemplateCandidate[], pick: (candidate: TemplateCandidate) => string | readonly string[]): Facet {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const picked = pick(candidate);
    for (const value of typeof picked === "string" ? [picked] : picked) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value))
    .slice(0, MAX_FACET_VALUES);
}

function oneLine(value: string) {
  return value.replace(/[\r\n\t|]+/gu, " ").replace(/\s+/gu, " ").trim();
}

const CATALOG_DISCLAIMER_CLAUSES: readonly RegExp[] = [
  /(?:canonical\s+|本条目\s*)?preview(?:\.png)?\s*(?:由|是|为)\s*[^。；\n]*/giu,
  /模板图为\s*organized\.[rR]\s*[^。；\n]*/gu,
  /数据(?:和\s*p\s*值)?(?:为|由)[^。；\n]*/giu,
  /[A-Za-z0-9_/]+\s*由\s*(?:runif|rnorm|rbinom|rpois|sample)\s*模拟[^。；\n]*/giu,
  /示例用[^。；\n]*不是论文[^。；\n]*/gu,
  /不是论文[^。；\n]*结果/gu,
  /已用合成[^。；\n]*?在\s*R\s*[0-9.]+[^。；\n]*/gu,
  /绘图层(?:按|已用)[^。；\n]*?(?:重建|渲染)[^。；\n]*/gu,
  /作者原代码已在\s*R\s*[0-9.]+[^。；\n]*/gu,
  /该结论只证明代码可执行[^。；\n]*/gu,
  /本仓库用[^。；\n]*?验证[^。；\n]*/gu,
  /不是\s*[^。；\n]*?\.(?:Rdata|rda|rds)\s*复现/giu,
  /授权未知，?\s*仅\s*private_reference/giu,
  /代码为线性脚本，?\s*无自定义函数/gu,
  /图内固定\s*P\s*值仅为排版示例[^。；\n]*/giu,
  /当前\s*Pixi\s*default\s*无[^。；\n]*/giu,
  /示例[^。；\n]*?已从[^。；\n]*?拷入\s*data\/[^\s。；\n]*/giu,
];

function stripCatalogBoilerplate(raw: string): string {
  let text = oneLine(markdownPlainText(raw));
  for (const pattern of CATALOG_DISCLAIMER_CLAUSES) {
    text = text.replace(pattern, " ");
  }
  return text
    .replace(/(?:[。；;，,]\s*){2,}/gu, "。")
    .replace(/^[。；;，,\s]+|[；;，,\s]+$/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function comparableHeading(value: string | undefined): string {
  return (value ?? "").normalize("NFKC").toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, "");
}

function isRedundantHeading(text: string, candidate: Pick<TemplateCandidate, "templateId" | "title" | "titleEn">): boolean {
  const key = comparableHeading(text);
  if (!key) return true;
  return (
    key === comparableHeading(candidate.title) ||
    key === comparableHeading(candidate.titleEn) ||
    key === comparableHeading(candidate.templateId)
  );
}

function cleanVisualAnchor(candidate: Pick<TemplateCandidate, "visualProfile" | "plotFamily" | "title" | "titleEn" | "templateId">): string {
  if (!candidate.visualProfile) return "";
  let text = stripCatalogBoilerplate(candidate.visualProfile);
  if (candidate.plotFamily) {
    const escaped = candidate.plotFamily.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    text = text.replace(new RegExp(`^${escaped}\\s*[；;,:：\\-]?\\s*`, "iu"), "");
  }
  text = text
    .replace(/^见\s*preview\.[a-z0-9]+$/giu, " ")
    .replace(/见\s*preview\.[a-z0-9]+/giu, " ")
    .replace(/保留来源的完整图形单位[^。；\n]*/gu, " ")
    .replace(/多幅独立图分别保存[^。；\n]*/gu, " ")
    .replace(/主预览为\s*[^\s。；\n]+/gu, " ")
    .replace(/^参考\s+[^：:。；\n]{3,36}?\s*的\s*/gu, "")
    .replace(/(?:[。；;，,]\s*){2,}/gu, "；")
    .replace(/^[。；;，,\s]+|[。；;，,\s]+$/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!text || text.length < 4) return "";
  if (comparableHeading(text) === comparableHeading(candidate.plotFamily) || isRedundantHeading(text, candidate)) {
    return "";
  }
  return text;
}

export function catalogEntrySummary(candidate: TemplateCandidate, detail: CatalogListingDetail = "full") {
  const max = SUMMARY_CHARS[detail];
  const cleanedDescription = stripCatalogBoilerplate(candidate.description || "");
  const questionAndApp = stripCatalogBoilerplate(
    [candidate.scientificQuestion, candidate.application].filter(Boolean).join(" "),
  );
  let primary = !isRedundantHeading(cleanedDescription, candidate)
    ? cleanedDescription
    : !isRedundantHeading(questionAndApp, candidate)
      ? questionAndApp
      : stripCatalogBoilerplate(candidate.excerpt || "") || cleanedDescription || oneLine(markdownPlainText(candidate.description || candidate.excerpt || ""));
  const visual = cleanVisualAnchor(candidate);
  if (visual && !primary.includes(visual.slice(0, Math.min(8, visual.length))) && primary.length + 3 < max - 8) {
    primary = primary ? `${primary}；${visual}` : visual;
  }
  return primary.length > max ? `${primary.slice(0, max)}…` : primary;
}

export function buildCatalogListing(set: CatalogListingSet, offset: number, limit: number, detail: CatalogListingDetail = "full") {
  const total = set.candidates.length;
  const page = set.candidates.slice(offset, offset + limit);
  const nextOffset = offset + page.length < total ? offset + page.length : null;
  const entries: ListedEntry[] = page.map((candidate) => {
    const familyGroups = plotFamilyGroups(candidate);
    return {
      candidateId: scopedCandidateId(set.resultSetId, candidate),
      providerId: candidate.providerId,
      templateId: candidate.templateId,
      title: oneLine(candidate.title),
      ...(candidate.titleEn ? { titleEn: oneLine(candidate.titleEn) } : {}),
      familyGroup: familyGroups[0]!,
      familyGroups,
      domains: candidateDomains(candidate),
      plotFamily: candidate.plotFamily || "unclassified",
      language: candidate.language || "unknown",
      assetKind: candidate.assetKind,
      thumbnailAvailable: candidate.searchPreviewAvailable ?? candidate.previewAvailable,
      summary: catalogEntrySummary(candidate, detail),
    };
  });
  const facets = {
    providerId: facet(set.candidates, (candidate) => candidate.providerId),
    familyGroup: facet(set.candidates, (candidate) => plotFamilyGroups(candidate)),
    domain: facet(set.candidates, (candidate) => candidateDomains(candidate)),
    plotFamily: facet(set.candidates, (candidate) => candidate.plotFamily || "unclassified"),
    language: facet(set.candidates, (candidate) => candidate.language || "unknown"),
    assetKind: facet(set.candidates, (candidate) => candidate.assetKind),
  };
  const facetLine = (name: string, values: Facet) =>
    `FACET ${name}: ${values.map(({ value, count }) => `${value}=${count}`).join(", ") || "(none)"}`;
  const deduplicatedCount = set.deduplicatedCount ?? 0;
  const excludedAnalysisCount = set.excludedAnalysisCount ?? 0;
  const lines = [
    `RESULT_SET_ID: ${set.resultSetId}`,
    `CATALOG_REVISION: ${set.catalogRevision}`,
    `PAGINATION: ${JSON.stringify({ total, offset, returned: entries.length, nextOffset })}`,
    ...(deduplicatedCount > 0 || excludedAnalysisCount > 0
      ? [`CURATION_FILTER: deduplicatedMirrorEntries=${deduplicatedCount}; excludedAnalysisOnlyEntries=${excludedAnalysisCount} (pass includeDuplicates:true or includeAnalysisOnly:true to include them)`]
      : []),
    ...set.sources.map((source) =>
      `SOURCE ${source.providerId} (${source.sourceLabel}): ${source.matched} entries; health=${source.health}${source.errorCode ? `; ${source.errorCode}` : ""}`),
    facetLine("familyGroup", facets.familyGroup),
    facetLine("domain", facets.domain),
    facetLine("plotFamily", facets.plotFamily),
    facetLine("language", facets.language),
    facetLine("assetKind", facets.assetKind),
    ...entryLines(entries, detail),
    !total
      ? "No catalog entries matched these Provider filters. Report the empty filters; do not claim the whole library lacks the figure type unless the default Providers were listed without filters."
      : !entries.length
        ? "Facets only. Narrow with familyGroup, domain, providerIds, language or assetKind when they clearly match the user's need (other/unclassified hold analysis-only and unlabelled templates), then continue with this resultSetId and offset to read entries."
        : "Choose relevant entries by meaning, not by exact wording. Show them with figure_library_get_candidate_images (same resultSetId, at most 12 candidateIds), then wait for user selection. An absent keyword hit is not evidence that the library lacks a figure type. Keep these entries for later requests in this session; re-read the catalog only when a limit:0 call reports a different catalogRevision.",
  ];
  return {
    structured: {
      resultSetId: set.resultSetId,
      catalogRevision: set.catalogRevision,
      total,
      offset,
      limit,
      nextOffset,
      deduplicatedCount,
      excludedAnalysisCount,
      sources: set.sources,
      facets,
      entries,
    },
    lines,
  };
}

function entryLines(entries: ListedEntry[], detail: CatalogListingDetail) {
  if (!entries.length) return [];
  if (detail === "full") {
    return [
      "ENTRIES: candidateId | title | titleEn | familyGroup | plotFamily | language | providerId | thumbnail | summary",
      ...entries.map((entry) =>
        [entry.candidateId, entry.title, entry.titleEn ?? "-", entry.familyGroup, entry.plotFamily, entry.language, entry.providerId, entry.thumbnailAvailable ? "thumbnail" : "no-thumbnail", entry.summary].join(" | ")),
    ];
  }
  // Compact lines group by Provider and only flag the rare entry without a thumbnail.
  const lines = ["ENTRIES: candidateId | title | titleEn | familyGroup/plotFamily | summary"];
  let provider = "";
  for (const entry of entries) {
    if (entry.providerId !== provider) lines.push(`PROVIDER ${(provider = entry.providerId)}`);
    const family = entry.plotFamily === entry.familyGroup || entry.plotFamily === "unclassified" ? entry.familyGroup : `${entry.familyGroup}/${entry.plotFamily}`;
    lines.push([entry.candidateId, entry.title, entry.titleEn ?? "-", family, entry.summary].join(" | ") + (entry.thumbnailAvailable ? "" : " [no-thumbnail]"));
  }
  return lines;
}

export function defineCatalogListing(operations: OperationRegistry, options: {
  /** Create a fresh browse result set for the requested Provider filters. */
  list: (input: CatalogListingRequest) => Promise<CatalogListingSet>;
  /** Re-validate an existing listing result set before another page is read. */
  continueListing: (resultSetId: string) => Promise<CatalogListingSet>;
  failure: (prefix: string, error: unknown) => CallToolResult;
}) {
  operations.define(
    "figure_library_list_catalog",
    {
      title: "List the scientific figure catalog for semantic selection",
      description:
        "Return a compact, paginated catalog of the default (or selected) Providers: per-Provider counts, familyGroup/domain/language facets and one line per template. An entry can belong to several familyGroups and domains, so facet counts may add up to more than the total. Use it before concluding that a figure type is missing, or when keyword search returns nothing; match entries by meaning, then display chosen candidateIds with figure_library_get_candidate_images. Read-only; no images, previews or receipts.",
      inputSchema: CatalogListingInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input): Promise<CallToolResult> => {
      const invalid = (message: string) =>
        terminal(outcome("failed", "catalog_listing_invalid_input", `Catalog listing failed: ${message}`));
      const offset = input.offset ?? 0;
      if (input.resultSetId && (input.providerIds || input.plotFamily || input.familyGroup || input.domain || input.templates || input.language || input.assetKind || input.includeDuplicates !== undefined || input.includeAnalysisOnly !== undefined)) {
        return invalid("filters cannot change while continuing a listing; start a new listing without resultSetId.");
      }
      if (!input.resultSetId && offset !== 0) {
        return invalid("offset requires the resultSetId returned by an earlier catalog listing.");
      }
      try {
        const set = input.resultSetId
          ? await options.continueListing(input.resultSetId)
          : await options.list(input);
        if (offset > set.candidates.length) {
          return invalid(`offset ${offset} is beyond the ${set.candidates.length} entries of this listing.`);
        }
        const listing = buildCatalogListing(set, offset, input.limit, input.detail);
        return terminal(
          outcome(
            "ok",
            listing.structured.total ? "catalog_listing_ready" : "catalog_listing_empty",
            listing.structured.total
              ? listing.structured.entries.length
                ? `Catalog listing returned entries ${offset + 1}-${offset + listing.structured.entries.length} of ${listing.structured.total}.`
                : `Catalog facets for ${listing.structured.total} entries; no entries were requested.`
              : "The selected Providers returned no catalog entries.",
            listing.structured.total ? "ask_user" : "none",
          ),
          listing.structured,
          listing.lines,
        );
      } catch (error) {
        return options.failure("Catalog listing failed", error);
      }
    },
  );
}
