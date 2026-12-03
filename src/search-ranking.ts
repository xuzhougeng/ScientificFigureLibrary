import { markdownPlainText } from "./figure-description.ts";
import { familyWords, PLOT_FAMILY_GROUPS, type PlotFamilyGroup } from "./plot-family-groups.ts";
import { DOMAINS, type DomainId } from "./domains.ts";
import { correctSearchTypos, SEARCH_CONCEPTS } from "./search-vocabulary.ts";
import type { SearchMatchEvidence, SearchMatchField, SearchRequest, TemplateCandidate } from "./types.ts";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "by",
  "for",
  "from",
  "in",
  "include",
  "includes",
  "including",
  "into",
  "is",
  "not",
  "of",
  "on",
  "one",
  "or",
  "per",
  "row",
  "the",
  "then",
  "to",
  "top",
  "typically",
  "use",
  "used",
  "using",
  "versus",
  "with",
  "without",
]);

const GENERIC_TERMS = new Set([
  "analysis",
  "axis",
  "clean",
  "colored",
  "data",
  "expression",
  "feature",
  "features",
  "figure",
  "gene",
  "genes",
  "group",
  "label",
  "labels",
  "line",
  "lines",
  "plot",
  "points",
  "result",
  "results",
  "significant",
  "style",
  "table",
  "theme",
]);

const SHORT_DOMAIN_TERMS = new Set(["hr", "km"]);
const DOMAIN_PHRASES = [
  "adjusted p value",
  "differential expression",
  "fold change",
  "gene expression",
  "hazard ratio",
  "principal component",
  "single cell",
  "time status",
] as const;

const SPECIALIZED_VARIANTS = [
  {
    label: "多组/复合面板",
    idPatterns: ["multi"],
    triggers: ["multi", "multiple", "multi-panel", "multiple groups", "多组", "多层", "复杂"],
  },
  {
    label: "气泡编码",
    idPatterns: ["bubble"],
    triggers: ["bubble", "bubble plot", "point size", "size encoding", "气泡"],
  },
  {
    label: "交互式 Shiny",
    idPatterns: ["shiny"],
    triggers: ["shiny", "interactive", "交互"],
  },
  {
    label: "三维",
    idPatterns: ["3d"],
    triggers: ["3d", "three dimensional", "three-dimensional", "三维"],
  },
] as const;

const CANONICAL_FAMILY_IDS: Partial<Record<string, RegExp>> = {
  volcano: /^figureya\d+volcanov?\d*$/u,
};

const FIGURE_FAMILIES = [
  {
    id: "volcano",
    label: "volcano / 火山图",
    triggers: ["volcano", "火山图"],
    idPatterns: ["volcano"],
  },
  {
    id: "survival",
    label: "survival / 生存曲线",
    triggers: ["survival", "survival curve", "kaplan meier", "kaplan-meier", "km curve", "生存曲线", "生存"],
    idPatterns: ["surv", "survival", "kaplan", "km"],
  },
  {
    id: "heatmap",
    label: "heatmap / 热图",
    triggers: ["heatmap", "pheatmap", "complexheatmap", "热图"],
    idPatterns: ["heatmap"],
  },
  {
    id: "pca",
    label: "PCA / 主成分图",
    triggers: ["pca", "principal component", "主成分"],
    idPatterns: ["pca"],
  },
  {
    id: "roc",
    label: "ROC",
    triggers: ["roc", "receiver operating characteristic"],
    idPatterns: ["roc", "auc"],
  },
  {
    id: "boxplot",
    label: "boxplot / 箱线图",
    triggers: ["boxplot", "box plot", "箱线图", "箱图"],
    idPatterns: ["box"],
  },
  {
    id: "violin",
    label: "violin / 小提琴图",
    triggers: ["violin", "小提琴图"],
    idPatterns: ["violin"],
  },
  {
    id: "scatter",
    label: "scatter / 散点图",
    triggers: ["scatter plot", "scatter", "散点图"],
    idPatterns: ["scatter"],
  },
  {
    id: "bar",
    label: "bar chart / 柱状图",
    triggers: ["barplot", "bar chart", "柱状图", "条形图"],
    idPatterns: ["bar"],
  },
  {
    id: "bubble",
    label: "bubble / 气泡图",
    triggers: ["bubble plot", "bubble", "气泡图"],
    idPatterns: ["bubble"],
  },
  {
    id: "forest",
    label: "forest plot / 森林图",
    triggers: ["forest plot", "森林图"],
    idPatterns: ["forest", "hrtable"],
  },
  {
    id: "venn",
    label: "Venn / 韦恩图",
    triggers: ["venn", "韦恩图"],
    idPatterns: ["venn"],
  },
  {
    id: "circos",
    label: "Circos / 圈图",
    triggers: ["circos", "circos plot", "圈图", "环形图"],
    idPatterns: ["circos", "circ"],
  },
  {
    id: "sankey",
    label: "Sankey / 桑基图",
    triggers: ["sankey", "桑基图"],
    idPatterns: ["sankey"],
  },
  {
    id: "correlation",
    label: "correlation / 相关图",
    triggers: ["correlation", "相关性", "相关图"],
    idPatterns: ["correlation", "corrgram", "corplot"],
  },
  {
    id: "network",
    label: "network / 网络图",
    triggers: ["network", "网络图"],
    idPatterns: ["network", "interaction"],
  },
  {
    id: "enrichment",
    label: "enrichment / 富集图",
    triggers: ["gsea", "enrichment", "富集分析", "富集图"],
    idPatterns: ["gsea", "enrich"],
  },
  {
    id: "mutation",
    label: "mutation / 突变图",
    triggers: ["mutation", "oncoplot", "oncoprint", "突变"],
    idPatterns: ["mutation", "oncoplot", "oncoprint", "mutsig"],
  },
  {
    id: "single-cell",
    label: "single-cell / 单细胞",
    triggers: ["single cell", "single-cell", "scrna", "单细胞"],
    idPatterns: [
      "singlecell",
      "scrna",
      "scatac",
      "sccell",
      "sccnv",
      "scenic",
      "scgsva",
      "scheatmap",
      "scmarker",
      "scmetabolism",
      "scscore",
      "scviolin",
    ],
  },
  {
    id: "embedding",
    label: "UMAP/tSNE / 降维图",
    triggers: ["umap", "tsne", "t-sne", "降维", "dimensionality reduction"],
    idPatterns: ["umap", "tsne"],
  },
] as const;

// Domain labels describe the data, not the figure form, so they must not
// outrank a template whose identifier names the requested chart.
const DOMAIN_FAMILY_SCALE: Partial<Record<string, number>> = { "single-cell": 0.25 };

/** Two-letter terms (km, hr) only match whole words of an identifier, never inside FPKM or THR. */
function matchesIdentifier(identifier: string, identifierWords: string, value: string) {
  if (value.length >= 3) return identifier.includes(value);
  // identifierWords holds only space-separated [a-z0-9] words.
  return ` ${identifierWords} `.includes(` ${value} `);
}

export interface SearchIntent {
  exactQuery?: string;
  /** Unexpanded terms actually supplied for ordinary search; absent for browsing/similarity. */
  directTerms?: ReadonlySet<string>;
  families: string[];
  /** Figure-type groups the query names, matched against an entry's declared groups. */
  groups: PlotFamilyGroup[];
  /** Research domains the query names, matched against an entry's declared domains. */
  domains: DomainId[];
  /**
   * `weak` terms are two-character slices of a long Chinese phrase. One of
   * them alone ("细胞") is too common to mean anything, so they only count for
   * an entry that matches at least two different ones.
   */
  terms: Array<{ value: string; weight: number; weak?: boolean }>;
}

export interface SearchableTemplate {
  templateId: string;
  /** Local asset IDs are identities, not plot-style hints (UUIDs can contain "3d"). */
  opaqueTemplateId?: boolean;
  title: string;
  titleEn?: string;
  description: string;
  scientificQuestion?: string;
  visualProfile?: string;
  application: string;
  dataProfile: string;
  inputFiles: string[];
  codeFiles: string[];
  packages: string[];
  tags?: string[];
  /** FigureYa uses inferred taxonomy labels as search tags, not source quotations. */
  derivedTags?: true;
  /** Every figure-type group the entry belongs to, primary first. */
  familyGroups?: readonly string[];
  domains?: readonly string[];
}

export interface SearchEvidence {
  matchEvidence?: SearchMatchEvidence;
  score: number;
  matchedTerms: string[];
  familyMatches: string[];
  reasons: string[];
}

export function normalizeSearchText(value: string): string {
  // NFKC folds full-width letters and digits ("ＵＭＡＰ") into their ASCII forms.
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[‐‑‒–—]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

type LookupIdentity = Pick<TemplateCandidate, "templateId"> & Partial<Pick<TemplateCandidate, "title" | "titleEn">>;
function exactMatch(needle: string | undefined, item: LookupIdentity) {
  if (!needle) return;
  if (needle === normalizeSearchText(item.templateId)) return "标识完全匹配";
  if ([item.title, item.titleEn].some(title => title && normalizeSearchText(title) === needle)) return "标题完全匹配";
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

// Static vocabulary and repeated query terms share bounded, non-stateful matchers.
const phraseMatchers = new Map<string, RegExp | string>();
function containsPhrase(text: string, phrase: string) {
  let matcher = phraseMatchers.get(phrase);
  if (matcher === undefined) {
    const normalized = normalizeSearchText(phrase);
    matcher = /^[a-z0-9][a-z0-9 ._+-]*$/u.test(normalized)
      ? new RegExp(`(?:^|[^a-z0-9])${escapeRegex(normalized).replace(/ /gu, "\\s+")}(?=$|[^a-z0-9])`, "u")
      : normalized;
    if (phraseMatchers.size >= 2048) phraseMatchers.clear();
    phraseMatchers.set(phrase, matcher);
  }
  return typeof matcher === "string" ? text.includes(matcher) : matcher.test(text);
}

function tokens(value: string) {
  const matches =
    normalizeSearchText(value).match(/[a-z0-9][a-z0-9_.+-]*|[\p{Script=Han}]{2,}/gu) ?? [];
  return matches
    .map((token) => token.replace(/^[._+-]+|[._+-]+$/gu, ""))
    .filter((token) => {
      if (!token || STOP_WORDS.has(token)) return false;
      if (/^[a-z0-9]/u.test(token) && token.length < 3 && !SHORT_DOMAIN_TERMS.has(token)) {
        return false;
      }
      return true;
    });
}

/** Particles that make a two-character slice meaningless as a search term. */
const HAN_PARTICLES = /[的和与及或在用把对中了是有为图]/u;
const COMMON_HAN_PAIRS = new Set(["分析", "基因", "数据", "结果", "表达", "样本", "展示", "绘制", "画出", "不同", "之间", "进行", "研究"]);

/** Overlapping two-character slices of Chinese phrases of four characters or more. */
function hanPairs(value: string) {
  const pairs = new Set<string>();
  for (const run of normalizeSearchText(value).match(/[\p{Script=Han}]{4,}/gu) ?? []) {
    for (let index = 0; index + 2 <= run.length; index += 1) {
      const pair = run.slice(index, index + 2);
      if (!HAN_PARTICLES.test(pair) && !COMMON_HAN_PAIRS.has(pair)) pairs.add(pair);
    }
  }
  return [...pairs];
}

function matchingFamilies(familyText: string) {
  const families = FIGURE_FAMILIES.filter(family => family.triggers.some(trigger => containsPhrase(familyText, trigger)));
  return families.some(family => family.id === "volcano") ? families.filter(family => family.id !== "scatter") : families;
}

/** The family-only projection of buildSearchIntent, without tokens, concepts or ranking. */
export function inferSearchFamilies(text: string) {
  return matchingFamilies(correctSearchTypos(normalizeSearchText(text))).map(family => family.id as string);
}

export function buildSearchIntent(request: SearchRequest): SearchIntent {
  const weighted = new Map<string, number>();
  const add = (value: string, weight: number) => {
    const normalized = normalizeSearchText(value);
    if (!normalized || STOP_WORDS.has(normalized)) return;
    weighted.set(normalized, Math.max(weighted.get(normalized) ?? 0, weight));
  };
  // Misspelt figure names are corrected before anything else reads the query.
  const query = correctSearchTypos(normalizeSearchText(request.query ?? ""));
  const addText = (value: string | undefined, weight: number) => {
    if (!value) return;
    for (const token of tokens(value).slice(0, 18)) add(token, weight);
    const normalized = normalizeSearchText(value);
    for (const phrase of DOMAIN_PHRASES) {
      if (containsPhrase(normalized, phrase)) add(phrase, weight * 1.5);
    }
  };

  addText(query, 5);
  addText(request.visualProfile, 2);
  addText(request.dataProfile, 1);

  const familyText = normalizeSearchText(
    [query, request.visualProfile].filter(Boolean).join(" "),
  );
  const families = matchingFamilies(familyText);
  for (const family of families) {
    add(family.id, 12);
    for (const trigger of family.triggers) add(trigger, 8);
  }

  // A named concept brings its other names as terms, and its group and domain as facets to match.
  let concepts = SEARCH_CONCEPTS.filter((concept) => concept.aliases.some((alias) => containsPhrase(familyText, alias)));
  if (concepts.some((concept) => concept.group === "volcano")) concepts = concepts.filter((concept) => concept.group !== "scatter");
  for (const concept of concepts) for (const alias of concept.aliases) add(alias, 4);
  const groups = [...new Set(concepts.flatMap((concept) => (concept.group ? [concept.group] : [])))];
  const domains = [...new Set(concepts.flatMap((concept) => (concept.domain ? [concept.domain] : [])))];

  const strong = [...weighted.entries()]
    .map(([value, weight]) => ({ value, weight }))
    .sort((left, right) => right.weight - left.weight || right.value.length - left.value.length)
    .slice(0, 48);
  const weak = hanPairs(query)
    .filter((pair) => !weighted.has(pair))
    .slice(0, 12)
    .map((value) => ({ value, weight: 1.5, weak: true }));
  // Never quote a spelling correction, family alias or generated Chinese bigram as user-supplied text.
  const inputTexts = request.exactQuery && !request.browse
    ? [request.query, request.dataProfile ?? "", request.visualProfile ?? ""].map(normalizeSearchText)
    : undefined;
  return {
    ...(request.exactQuery && { exactQuery: request.exactQuery }),
    ...(inputTexts && { directTerms: new Set(strong.filter(term => !GENERIC_TERMS.has(term.value) &&
      inputTexts.some(text => containsPhrase(text, term.value))).map(term => term.value)) }),
    families: families.map((family) => family.id),
    groups,
    domains,
    terms: [...strong, ...weak],
  };
}

function includesTerm(field: string, term: string, allowEmbedded = false) {
  return allowEmbedded ? field.includes(term) : containsPhrase(field, term);
}

export function keepSearchHit(score: number, request: SearchRequest) {
  return request.browse === true || score > 0;
}

export function compareSearchHits(leftId: string, leftScore: number, rightId: string, rightScore: number, request: SearchRequest) {
  if (request.browse) return leftId.localeCompare(rightId);
  return rightScore - leftScore || leftId.localeCompare(rightId);
}

/** Slice the original field, never using offsets from normalized Markdown/NFKC.
 * Keep the quote on one original line and do not cut a surrogate pair in half. */
function literalSnippet(raw: string, visible: string, term: string, embedded: boolean): string | undefined {
  const boundary = !embedded && /^[a-z0-9][a-z0-9 ._+-]*$/u.test(term);
  const re = new RegExp((boundary ? "(?<![a-z0-9])" : "") + escapeRegex(term) + (boundary ? "(?![a-z0-9])" : ""), "iu");
  const match = re.exec(visible);
  if (!match) return;
  let start = Math.max(0, match.index - 42, visible.lastIndexOf("\n", match.index) + 1);
  const eol = visible.indexOf("\n", match.index);
  let end = Math.min(visible.length, start + 160, eol === -1 ? Infinity : eol);
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(visible[start]!)) start++;
  if (end < visible.length && /[\uDC00-\uDFFF]/u.test(visible[end]!)) end--;
  const snippet = visible.slice(start, end).trim();
  // Markdown parsing may collapse spaces or hide a link URL. Never return reconstructed text as a quote.
  if (snippet && raw.includes(snippet)) return snippet;
  return match[0].length <= 160 && raw.includes(match[0]) ? match[0] : undefined;
}

function explainMatch(
  template: SearchableTemplate, intent: SearchIntent, exact: string | undefined,
  fields: readonly { name: string; keys: readonly SearchMatchField[]; embedded: boolean }[],
  matches: ReadonlyMap<string, string[]>, category: string | undefined, prose: Partial<Record<SearchMatchField, string>>,
): SearchMatchEvidence {
  if (exact && intent.exactQuery) {
    for (const field of ["templateId", "title", "titleEn"] as const) {
      const raw = template[field];
      if (raw && normalizeSearchText(raw) === intent.exactQuery) {
        const text = literalSnippet(raw, raw, intent.exactQuery, true);
        if (text) return { kind: "literal", field, text };
      }
    }
  }
  for (const { name, keys, embedded } of fields) {
    const terms = (matches.get(name) ?? []).filter(term => intent.directTerms!.has(term));
    if (!terms.length) continue;
    for (const field of keys) {
      if (field === "tags" && template.derivedTags) continue;
      const value = template[field];
      for (const raw of Array.isArray(value) ? value : value ? [value] : []) {
        for (const term of terms) {
          const text = literalSnippet(raw, prose[field] ?? raw, term, embedded && term.length >= 3);
          if (text) return { kind: "literal", field, text };
        }
      }
    }
  }
  const first = matches.entries().next().value;
  const reason = exact ?? category ?? (first ? `相关检索词命中${first[0]}：${first[1][0]}` : "相关检索词匹配");
  return { kind: "inferred", reason: reason.slice(0, 160).replace(/[\uD800-\uDBFF]$/u, "") };
}

/** Pure snapshot preparation: retain original fields for literal evidence alongside normalized scoring text. */
export function compileSearchDocument(template: SearchableTemplate) {
  const prose = {
    description: markdownPlainText(template.description),
    application: markdownPlainText(template.application),
    dataProfile: markdownPlainText(template.dataProfile),
    visualProfile: markdownPlainText(template.visualProfile ?? ""),
  };
  const title = [template.title, template.titleEn].filter(Boolean).join(" ");
  const fields = [
    {
      name: "标题/标识", keys: ["title", "titleEn", "templateId"],
      value: normalizeSearchText(`${template.templateId} ${title}`),
      weight: 10,
      embedded: true,
    },
    {
      name: "标签", keys: ["tags"],
      value: normalizeSearchText(template.tags?.join(" ") ?? ""),
      weight: 8,
      embedded: false,
    },
    {
      name: "主要说明", keys: ["description"],
      value: normalizeSearchText(prose.description),
      weight: 5,
      embedded: false,
    },
    {
      name: "科学问题", keys: ["scientificQuestion"],
      value: normalizeSearchText(template.scientificQuestion ?? ""),
      weight: 7,
      embedded: false,
    },
    {
      name: "应用场景", keys: ["application"],
      value: normalizeSearchText(prose.application),
      weight: 3,
      embedded: false,
    },
    {
      name: "数据需求", keys: ["dataProfile", "inputFiles", "codeFiles"],
      value: normalizeSearchText(
        `${prose.dataProfile} ${template.inputFiles.join(" ")} ${template.codeFiles.join(" ")}`,
      ),
      weight: 3,
      embedded: false,
    },
    {
      name: "依赖包", keys: ["packages"],
      value: normalizeSearchText(template.packages.join(" ")),
      weight: 1,
      embedded: false,
    },
    {
      name: "视觉特征", keys: ["visualProfile"],
      value: normalizeSearchText(prose.visualProfile),
      weight: 3,
      embedded: false,
    },
  ] as const;

  const identifierWords = familyWords(`${template.templateId} ${title}`);
  const compactTemplateId = template.opaqueTemplateId ? "" : normalizeSearchText(template.templateId).replace(/[^a-z0-9]+/gu, "");
  return { template, prose, fields, identifierWords, compactTemplateId };
}

export type SearchDocument = ReturnType<typeof compileSearchDocument>;
export const browseEvidence: SearchEvidence = { score: 1, matchedTerms: [], familyMatches: [], reasons: ["图库浏览"] };

export function scoreSearchableTemplate(template: SearchableTemplate, intent: SearchIntent): SearchEvidence {
  return scoreSearchDocument(compileSearchDocument(template), intent);
}

export function scoreSearchDocument(document: SearchDocument, intent: SearchIntent): SearchEvidence {
  const { template, prose, fields, identifierWords, compactTemplateId } = document;
  let score = 0;
  let specificMatch = false;
  const matchedTerms = new Set<string>();
  const fieldMatches = new Map<string, string[]>();

  const weakHits: Array<{ term: string; field: string; score: number }> = [];
  for (const term of intent.terms) {
    const generic = GENERIC_TERMS.has(term.value);
    const specificity = generic ? 0.15 : 1;
    for (const field of fields) {
      if (!field.value) continue;
      const matched = field.embedded
        ? matchesIdentifier(field.value, identifierWords, term.value)
        : includesTerm(field.value, term.value, false);
      if (!matched) continue;
      if (term.weak) {
        weakHits.push({ term: term.value, field: field.name, score: term.weight * field.weight });
        continue;
      }
      if (!generic) specificMatch = true;
      score += term.weight * field.weight * specificity;
      matchedTerms.add(term.value);
      const matches = fieldMatches.get(field.name) ?? [];
      matches.push(term.value);
      fieldMatches.set(field.name, matches);
    }
  }
  if (new Set(weakHits.map((hit) => hit.term)).size >= 2) {
    specificMatch = true;
    for (const hit of weakHits) {
      score += hit.score;
      matchedTerms.add(hit.term);
      fieldMatches.set(hit.field, [...(fieldMatches.get(hit.field) ?? []), hit.term]);
    }
  }

  // Declared groups and domains are reviewed metadata, so a named group that an entry
  // lists first outranks a family word that merely appears in an identifier.
  const facetNotes: string[] = [];
  for (const group of intent.groups) {
    const index = template.familyGroups?.indexOf(group) ?? -1;
    if (index < 0) continue;
    score += index === 0 ? 650 : 300;
    facetNotes.push(`图型分组匹配：${PLOT_FAMILY_GROUPS.find((item) => item.id === group)?.label ?? group}`);
  }
  for (const domain of intent.domains) {
    if (!template.domains?.includes(domain)) continue;
    score += 120;
    facetNotes.push(`研究领域匹配：${DOMAINS.find((item) => item.id === domain)?.label ?? domain}`);
  }

  const identifier = fields[0].value;

  const description = fields[2].value;
  const application = `${fields[4].value} ${fields[7].value}`;
  const familyMatches = [];
  for (const familyId of intent.families) {
    const family = FIGURE_FAMILIES.find((item) => item.id === familyId);
    if (!family) continue;
    const scale = DOMAIN_FAMILY_SCALE[family.id] ?? 1;
    if (family.idPatterns.some((pattern) => matchesIdentifier(identifier, identifierWords, pattern))) {
      score += 600 * scale;
      familyMatches.push(family.label);
    } else if (family.triggers.some((trigger) => containsPhrase(description, trigger))) {
      score += 120 * scale;
      familyMatches.push(family.label);
    } else if (family.triggers.some((trigger) => containsPhrase(application, trigger))) {
      score += 60 * scale;
      familyMatches.push(family.label);
    }

    const canonicalPattern = CANONICAL_FAMILY_IDS[family.id];
    if (canonicalPattern?.test(compactTemplateId)) {
      score += 160;
      familyMatches.push(`${family.label}（通用版本）`);
    }
  }

  const intentText = intent.terms.map((term) => term.value).join(" ");
  const variantNotes = [];
  // The FigureYa serial number is not part of the name: "33" + "DCA" must not read as "3d".
  const variantId = compactTemplateId.replace(/^figureya\d+/u, "");
  for (const variant of SPECIALIZED_VARIANTS) {
    if (!variant.idPatterns.some((pattern) => variantId.includes(pattern))) continue;
    const requested = variant.triggers.some((trigger) => containsPhrase(intentText, trigger));
    if (requested) {
      score += 350;
      variantNotes.push(`特化需求匹配：${variant.label}`);
    } else {
      score -= 220;
      variantNotes.push(`未请求的特化形式：${variant.label}`);
    }
  }

  // A hit made only of generic words ("plot", "figure", "gene") is not a match.
  if (!specificMatch && !familyMatches.length && !facetNotes.length) score = 0;

  const lookup = exactMatch(intent.exactQuery, template);
  const reasons = lookup ? [lookup] : [];
  if (familyMatches.length) reasons.push(`图表家族匹配：${familyMatches.join("、")}`);
  reasons.push(...facetNotes);
  reasons.push(...variantNotes);
  for (const field of fields) {
    const matches = fieldMatches.get(field.name);
    if (matches?.length) {
      reasons.push(`${field.name}匹配：${[...new Set(matches)].slice(0, 4).join("、")}`);
    }
  }
  return {
    // A deliberately named template can have a short or generic title whose
    // tokens alone would be discarded. Only an explicit exact lookup admits it.
    score: Math.max(score, lookup ? 1 : 0),
    ...(intent.directTerms && (lookup || score > 0) ? {
      matchEvidence: explainMatch(template, intent, lookup, fields, fieldMatches,
        familyMatches.length ? reasons[0] : facetNotes[0], prose),
    } : {}),
    matchedTerms: [...matchedTerms],
    familyMatches,
    reasons: reasons.slice(0, 3),
  };
}

/** Merge independently scored providers into one ordered list, normalizing before pagination. */
export function rankProviderCandidates<T extends LookupIdentity & Pick<TemplateCandidate, "providerId" | "retrievalScore">>(
  candidates: readonly T[], providers: readonly { providerId: string }[],
  { browse, exactQuery }: Pick<SearchRequest, "browse" | "exactQuery"> = {},
) {
  const order = new Map(providers.map(({ providerId }, index) => [providerId, index]));
  const ranked = candidates.toSorted((left, right) => {
    const score = browse ? 0 : right.retrievalScore - left.retrievalScore;
    if (score) return score;
    if (left.providerId !== right.providerId) {
      return (order.get(left.providerId) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.providerId) ?? Number.MAX_SAFE_INTEGER);
    }
    return left.templateId.localeCompare(right.templateId);
  });
  const top = Math.max(ranked[0]?.retrievalScore ?? 1, 0.0001);
  const normalized = ranked.map(candidate => ({
    ...candidate, retrievalScore: browse ? 1 : Math.round((candidate.retrievalScore / top) * 100),
  }));
  if (!exactQuery || browse) return normalized;
  const exact = [], similar = [];
  for (const candidate of normalized) {
    if (exactMatch(exactQuery, candidate)) exact.push({ ...candidate, retrievalScore: 100 });
    else similar.push(candidate);
  }
  return [...exact, ...similar];
}
