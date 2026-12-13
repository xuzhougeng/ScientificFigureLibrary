/**
 * Research-domain facet for catalog entries.
 *
 * A domain answers "what kind of data or study is this figure for", which is
 * independent of the figure type in `plot-family-groups.ts`: a single-cell
 * heatmap is both `single_cell` and `heatmap`. Domains are explicit metadata
 * (the bundled FigureYa taxonomy, or keywords a Provider entry declares); they are never guessed
 * from free text, so an entry without them simply has no domain.
 */
export const DOMAINS = [
  { id: "single_cell", label: "单细胞", labelEn: "single-cell" },
  { id: "spatial", label: "空间转录组", labelEn: "spatial transcriptomics" },
  { id: "bulk_transcriptome", label: "bulk 转录组", labelEn: "bulk transcriptome" },
  { id: "genomic_variation", label: "基因组变异", labelEn: "genomic variation (mutation/CNV)" },
  { id: "epigenomics", label: "表观组", labelEn: "epigenomics" },
  { id: "immune_microenvironment", label: "免疫微环境", labelEn: "immune microenvironment" },
  { id: "clinical_prognosis", label: "临床预后", labelEn: "clinical outcome and prognosis" },
  { id: "microbiome_evolution", label: "微生物与进化", labelEn: "microbiome and evolution" },
  { id: "other_omics", label: "其他组学", labelEn: "other omics" },
  { id: "general", label: "通用", labelEn: "general purpose" },
] as const;
export type DomainId = (typeof DOMAINS)[number]["id"];
export const DOMAIN_IDS = DOMAINS.map((domain) => domain.id) as [DomainId, ...DomainId[]];

const KNOWN = new Set<string>(DOMAIN_IDS);

export function isDomainId(value: unknown): value is DomainId {
  return typeof value === "string" && KNOWN.has(value);
}

/**
 * Keyword aliases for Providers whose entries carry author tags but no domain
 * field (Open Figure Modules, Local Published). Matching is on whole words of
 * the declared tags, plot family and module ID, never on prose, so `cell` (the
 * journal) is not single-cell and a style `variant` is not genomic variation.
 */
const KEYWORD_DOMAINS: Array<[DomainId, string[]]> = [
  ["single_cell", [
    "single cell", "sc", "scrna", "scrnaseq", "snrna", "umap", "tsne", "celltype",
    "cell composition", "cell proportion", "cell type", "seurat", "scanpy", "anndata",
    "scp", "scpubr", "scib", "hlca", "pseudotime", "trajectory", "monocle", "slingshot",
    "velocyto", "scvelo", "cellchat", "cellphonedb", "ligand receptor", "ligand",
    "communication", "milor", "nhood", "neighbourhood", "beeswarm", "tcell", "t cell",
    "bcell", "subcluster", "subtype", "scenic",
    "单细胞", "细胞通讯", "细胞互作", "配体", "细胞亚群", "细胞比例", "细胞占比", "拟时序", "邻域丰度",
  ]],
  ["spatial", ["spatial", "visium", "niche", "stereo seq", "xenium", "merfish", "spot", "deconvolution", "空间转录组", "空间组学", "空转"]],
  ["genomic_variation", [
    "mutation", "cnv", "snv", "snp", "oncoplot", "oncoprint", "maf", "gwas", "manhattan",
    "tmb", "somatic", "mutagenesis", "fusion",
    "突变", "体细胞突变", "拷贝数", "基因融合", "突变负荷",
  ]],
  ["epigenomics", [
    "methylation", "atac", "chip", "chipseq", "atacseq", "cut tag", "m6a", "histone",
    "chromatin", "enhancer", "promoter", "cis regulatory", "tf motif", "motif", "regulon",
    "甲基化", "表观", "染色质", "顺式调控", "增强子", "转录因子基序", "基因组覆盖度",
  ]],
  ["immune_microenvironment", [
    "immune", "tme", "infiltration", "tcr", "bcr", "checkpoint", "cytokine", "macrophage", "thymic",
    "免疫", "免疫浸润", "免疫微环境", "免疫组化", "免疫计数",
  ]],
  ["clinical_prognosis", [
    "survival", "km", "kaplan meier", "cox", "prognosis", "prognostic", "nomogram",
    "forest", "roc", "calibration", "dca", "hazard", "rcs", "clinical", "swimmer", "cohort", "lesion",
    "生存", "预后", "列线图", "校准曲线", "决策曲线", "风险比", "限制性立方样条", "临床", "病灶",
  ]],
  ["microbiome_evolution", [
    "microbiome", "mantel", "phylogeny", "phylogenetic", "phylogenomic", "ggtree",
    "taxonomy", "16s", "metagenome", "diversity", "otu", "asv", "ordination", "rda",
    "cca", "triplot", "whittaker", "biome", "plasmid", "antifungal", "conservation",
    "菌群", "微生物", "进化树", "系统发育", "生物群系", "群落组成", "跨物种保守性", "质粒",
  ]],
  ["other_omics", [
    "metabolome", "metabolomics", "metabolite", "proteome", "proteomics", "lipidome",
    "drug", "crispr", "antioxidant", "synaptic",
    "代谢组", "代谢物", "蛋白组", "组织蛋白", "抗氧化",
  ]],
  ["bulk_transcriptome", [
    "deg", "volcano", "gsea", "go", "kegg", "nes", "hallmark", "enrichment",
    "rnaseq", "rna seq", "bulk", "wgcna", "transcriptome", "fold change",
    "差异表达", "差异基因", "富集", "火山图", "倍数变化",
  ]],
];

function keywordText(values: readonly string[]) {
  const joined = values.join(" ").normalize("NFKC").toLocaleLowerCase("en-US");
  return {
    words: ` ${joined.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `,
    compact: joined,
  };
}

function matchesDomainAlias(text: ReturnType<typeof keywordText>, alias: string) {
  return /[\p{Script=Han}]/u.test(alias)
    ? text.compact.includes(alias)
    : text.words.includes(` ${alias} `);
}

/**
 * Domains named by an entry's declared keywords; `general` when none is named.
 * Single-cell and spatial entries reuse differential-expression and enrichment
 * vocabulary, so those keywords alone do not add `bulk_transcriptome` to them.
 */
export function domainsFromKeywords(values: readonly string[]): DomainId[] {
  const text = keywordText(values);
  const matched = KEYWORD_DOMAINS
    .filter(([, aliases]) => aliases.some((alias) => matchesDomainAlias(text, alias)))
    .map(([domain]) => domain);
  const cellular = matched.includes("single_cell") || matched.includes("spatial");
  const domains = matched.filter((domain) => domain !== "bulk_transcriptome" || (!cellular || text.words.includes(" bulk ")));
  return domains.length ? domains.slice(0, 3) : ["general"];
}

/** Declared domains of an entry, in the order its metadata lists them; unknown values are dropped. */
export function candidateDomains(candidate: { domains?: readonly string[] }): DomainId[] {
  return [...new Set((candidate.domains ?? []).filter(isDomainId))];
}
