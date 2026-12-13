/**
 * Canonical figure-type groups for catalog facets and filters.
 *
 * Providers keep their own free-text `plotFamily` (Open Figure Modules alone
 * uses 70+ spellings and many FigureYa modules have none). Grouping is a
 * read-only projection: it never rewrites stored metadata, selectors or the
 * keyword search filters, and an unmatched value falls back to `other`.
 *
 * An entry may belong to several groups (a heatmap with an enrichment panel);
 * the first group is its primary one. `kind` separates figure forms from the
 * four analysis themes, whose members draw many different forms.
 */
export const PLOT_FAMILY_GROUPS = [
  { id: "embedding", kind: "form", label: "降维图", labelEn: "embedding (PCA/UMAP/tSNE)" },
  { id: "volcano", kind: "form", label: "火山图", labelEn: "volcano plot" },
  { id: "set_overlap", kind: "form", label: "集合交集图", labelEn: "set overlap (Venn/UpSet)" },
  { id: "flow", kind: "form", label: "流向图", labelEn: "flow (Sankey/alluvial)" },
  { id: "tree", kind: "form", label: "树与层级图", labelEn: "tree and hierarchy" },
  { id: "genome", kind: "theme", label: "基因组与突变图", labelEn: "genome and mutation" },
  { id: "survival", kind: "theme", label: "生存与预后图", labelEn: "survival and prognosis" },
  { id: "roc", kind: "theme", label: "ROC 与诊断图", labelEn: "ROC and diagnostics" },
  { id: "forest", kind: "form", label: "森林图", labelEn: "forest plot" },
  { id: "timeline", kind: "form", label: "时间线图", labelEn: "timeline (Gantt/swimmer)" },
  { id: "dot_range", kind: "form", label: "点距图", labelEn: "dumbbell and lollipop" },
  { id: "radar", kind: "form", label: "雷达图", labelEn: "radar chart" },
  { id: "distribution", kind: "form", label: "分布图", labelEn: "distribution (histogram/density/ridgeline)" },
  { id: "proportion", kind: "form", label: "比例构成图", labelEn: "proportion (stacked/percent/pie)" },
  { id: "heatmap", kind: "form", label: "热图", labelEn: "heatmap" },
  { id: "enrichment", kind: "theme", label: "富集分析图", labelEn: "enrichment" },
  { id: "correlation", kind: "form", label: "相关性图", labelEn: "correlation" },
  { id: "network", kind: "form", label: "网络与互作图", labelEn: "network and interaction" },
  { id: "circular", kind: "form", label: "环形图", labelEn: "circular (Circos/radial)" },
  { id: "violin", kind: "form", label: "小提琴图", labelEn: "violin plot" },
  { id: "boxplot", kind: "form", label: "箱线图", labelEn: "boxplot" },
  { id: "bubble", kind: "form", label: "气泡与点图", labelEn: "bubble and dot plot" },
  { id: "bar", kind: "form", label: "柱状图", labelEn: "bar chart" },
  { id: "scatter", kind: "form", label: "散点图", labelEn: "scatter plot" },
  { id: "line", kind: "form", label: "折线图", labelEn: "line chart" },
  { id: "table", kind: "form", label: "表格", labelEn: "table" },
  { id: "combo", kind: "form", label: "组合图", labelEn: "multi-panel combination" },
  { id: "other", kind: "form", label: "其他", labelEn: "other" },
  { id: "unclassified", kind: "form", label: "未分类", labelEn: "unclassified" },
] as const;
export type PlotFamilyGroup = (typeof PLOT_FAMILY_GROUPS)[number]["id"];
export const PLOT_FAMILY_GROUP_IDS = PLOT_FAMILY_GROUPS.map((group) => group.id) as [PlotFamilyGroup, ...PlotFamilyGroup[]];

// Ordered: the first match wins, so specific forms precede generic ones
// (ridgeline_heatmap is a distribution, enrichment_bar is enrichment).
const RULES: Array<[Exclude<PlotFamilyGroup, "other" | "unclassified">, RegExp]> = [
  ["embedding", /\b(umap|tsne|t sne|pca|pcoa|nmds|rda|cca|ordination|triplot|biplot|embedding|dimensionality)\b/u],
  ["volcano", /\bvolcano\b/u],
  ["set_overlap", /\b(set overlap|venn|upset)\b/u],
  ["flow", /\b(flow|sankey|alluvial)\b/u],
  ["tree", /\b(ggtree|phylo\w*|tree|dendrogram|hierarch\w*|sunburst)\b/u],
  ["genome", /\b(genome|manhattan|ideogram|chromosome\w*|genom\w*|locus|synteny|karyotype|oncoplot|oncoprint|waterfall|mut\w*)\b/u],
  ["survival", /\b(survival|surv|km|kaplan|prognos\w*|risk|nomogram|cox|hazard|rcs|splines?)\b/u],
  ["roc", /\b(roc|auc|calibration|dca)\b/u],
  ["forest", /\bforest\b/u],
  ["timeline", /\b(Gantt|gantt|swimmer\w*|timeline)\b/u],
  ["dot_range", /\b(dot range|dumbbell|lollipop)\b/u],
  ["radar", /\bradar\b/u],
  ["distribution", /\b(ridgeline|ridge|density|histogram|distribution|raincloud|raindrop)\b/u],
  ["proportion", /\b(polar|rose|pie|stacked|percent|proportion|area|mosaic\w*|ternary)\b/u],
  ["heatmap", /\b(heatmap|heatmaps|clustermap|matrix)\b/u],
  ["enrichment", /\b(enrichment|enrich|gsea|gsva|nes|kegg|go)\b/u],
  ["correlation", /\b(correlation|corr\w*|correlogram|clustermap|mantel)\b/u],
  ["network", /\b(network|interaction|chord)\b/u],
  ["circular", /\b(circos|circular|radial|circle)\b/u],
  ["violin", /\bviolin\b/u],
  ["boxplot", /\b(boxplot|box)\b/u],
  ["bubble", /\b(bubble|bubbles|dotplot|beeswarm\w*|quasirandom)\b/u],
  ["bar", /\b(bar|barplot|barchart)\b/u],
  ["scatter", /\b(scatter|scatterplot|whittaker|biome)\b/u],
  ["line", /\bline\b/u],
  ["table", /\btable\b/u],
  ["combo", /\b(combo|combination|multipanel)\b/u],
];

const CJK_RULES: Array<[Exclude<PlotFamilyGroup, "other" | "unclassified">, RegExp]> = [
  ["embedding", /(降维|主成分|三序图|约束排序)/u],
  ["volcano", /火山图/u],
  ["set_overlap", /(韦恩图|维恩图|交集图)/u],
  ["flow", /(桑基图|冲积图|冲击图)/u],
  ["tree", /(进化树|系统发育树|树状图|聚类树|旭日图)/u],
  ["genome", /(曼哈顿图|瀑布图|突变景观|基因组覆盖|调控轨道)/u],
  ["survival", /(生存曲线|生存分析|列线图|诺莫图|立方样条)/u],
  ["roc", /(校准曲线|决策曲线)/u],
  ["forest", /森林图/u],
  ["timeline", /(甘特图|泳道图|游泳图)/u],
  ["dot_range", /(棒棒糖图|棒棒图|哑铃图)/u],
  ["radar", /(雷达图|蜘蛛图)/u],
  ["distribution", /(山峦图|山脊图|峰峦图|云雨图|直方图|密度图)/u],
  ["proportion", /(饼图|玫瑰图|南丁格尔|堆积柱|百分比柱|比例图|构成图|三元图)/u],
  ["heatmap", /热图/u],
  ["enrichment", /(富集|彗星图)/u],
  ["correlation", /相关性/u],
  ["network", /(网络图|互作网络|弦图|细胞通讯)/u],
  ["circular", /(环形图|环状|圈图)/u],
  ["violin", /(小提琴图|提琴图)/u],
  ["boxplot", /(箱线图|箱图|盒须图)/u],
  ["bubble", /(气泡图|气泡矩阵|点图|蜂群图)/u],
  ["bar", /(柱状图|条形图|柱形图)/u],
  ["scatter", /散点图/u],
  ["line", /折线图/u],
  ["table", /(三线表|表格)/u],
  ["combo", /组合图/u],
];

const BROAD_GROUPS = new Set<PlotFamilyGroup>(["scatter", "bar", "line", "combo"]);

/** Split camelCase, digits and separators so `FigureYa102multipanelROC` yields `figure ya 102 multipanel roc`. */
export function familyWords(value: string) {
  return value
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .replace(/([A-Za-z])(?=\d)|(\d)(?=[A-Za-z])/gu, "$1$2 ")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function matchGroups(value: string): PlotFamilyGroup[] {
  const words = familyWords(value);
  const ascii = words ? RULES.filter(([, pattern]) => pattern.test(words)).map(([group]) => group) : [];
  if (ascii.length) return ascii;
  if (!/[\p{Script=Han}]/u.test(value)) return [];
  return CJK_RULES.filter(([, pattern]) => pattern.test(value)).map(([group]) => group);
}

const KNOWN_GROUPS = new Set<string>(PLOT_FAMILY_GROUP_IDS);

export function isPlotFamilyGroup(value: unknown): value is PlotFamilyGroup {
  return typeof value === "string" && KNOWN_GROUPS.has(value);
}

export interface PlotFamilyGroupSource {
  plotFamily?: string;
  templateId?: string;
  title?: string;
  titleEn?: string;
  /** Explicit groups from Provider metadata or a curated taxonomy; they win over every rule. */
  familyGroups?: readonly string[];
}

/**
 * Every group a template belongs to, primary first. Explicit `familyGroups`
 * are authoritative. Otherwise the stored `plotFamily` is matched against the
 * rules; when that is empty, only a domain label (for example FigureYa's
 * `single-cell`), or only a broad container form (`scatter`/`bar`/`line`/`combo`)
 * while the template ID or title names a specific chart type (for example a
 * volcano plot or UMAP imported from a scatter album), hints refine the result.
 */
export function plotFamilyGroups(candidate: PlotFamilyGroupSource): PlotFamilyGroup[] {
  const explicit = [...new Set((candidate.familyGroups ?? []).filter(isPlotFamilyGroup))];
  if (explicit.length) return explicit;
  const fromFamily = matchGroups(candidate.plotFamily ?? "");
  const hintText = `${candidate.templateId ?? ""} ${candidate.titleEn ?? ""} ${candidate.title ?? ""}`.trim();
  if (fromFamily.length) {
    if (!hintText || fromFamily.some((group) => !BROAD_GROUPS.has(group))) return fromFamily;
    const fromHints = matchGroups(hintText);
    const specificHints = fromHints.filter((group) => !BROAD_GROUPS.has(group));
    return specificHints.length ? [...new Set([...specificHints, ...fromHints, ...fromFamily])] : fromFamily;
  }
  const fromHints = matchGroups(hintText);
  if (fromHints.length) return fromHints;
  return [candidate.plotFamily?.trim() ? "other" : "unclassified"];
}

/** Primary group of a template; see `plotFamilyGroups`. */
export function plotFamilyGroup(candidate: PlotFamilyGroupSource): PlotFamilyGroup {
  return plotFamilyGroups(candidate)[0]!;
}

export function inPlotFamilyGroup(candidate: PlotFamilyGroupSource, group: PlotFamilyGroup) {
  return plotFamilyGroups(candidate).includes(group);
}
