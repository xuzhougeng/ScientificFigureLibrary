import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  buildPlotTaskHandoff,
  updateModelContextForHeadlessReview,
  updateModelContextForPlotSet,
} from "./handoff.ts";
import {
  SFL_APP_DESCRIPTION,
  SFL_BRAND_ICON_DATA_URI,
  SFL_WEBSITE_URL,
} from "./brand.ts";
import { createIcon, setButtonContent } from "./icons.ts";
import {
  announceSelectionChange,
  openCandidateDetail,
  renderCandidateCards,
  renderPlotSetBar,
  mountExactPreviewImage,
  type DetailViewElements,
} from "./view.ts";
import { BrowsingSession } from "./browsing-session.ts";
import type { Candidate, SearchResult } from "./search-result.ts";
import { VERSION } from "../src/version.ts";
import {
  applyWorkbenchDisplayMode,
  compactWorkbenchSummary,
  hostSupportsMode,
  isDisplayMode,
  type WorkbenchDisplayMode,
} from "./display-mode.ts";
import "./styles.css";
import { mountPlottingTips } from "./plotting-tips.ts";
import { createSearchResultReceiver, parseSearchToolResult } from "./search-result-receiver.ts";

let preferenceStorage: Storage | undefined;
try { preferenceStorage = window.localStorage; } catch { /* Embedded host may deny storage. */ }
mountPlottingTips(document, document.getElementById("plotting-help")!, {
  storage: preferenceStorage,
  copy: (text) => navigator.clipboard.writeText(text),
});

const root = document.getElementById("app")!;
const cards = document.getElementById("cards")!;
const empty = document.getElementById("empty")!;
const query = document.getElementById("query")!;
const status = document.getElementById("status-text")!;
const previous = document.getElementById("previous-page") as HTMLButtonElement;
const next = document.getElementById("next-page") as HTMLButtonElement;
const pageStatus = document.getElementById("page-status")!;
const plotSetBar = document.getElementById("plot-set-bar")!;
const plotSetCount = document.getElementById("plot-set-count")!;
const plotSetSubmit = document.getElementById("plot-set-submit") as HTMLButtonElement;
const toastRegion = document.getElementById("toast-region")!;
const displayControls = document.getElementById("display-controls")!;
const expandBrowse = document.getElementById("expand-browse") as HTMLButtonElement;
const keepVisible = document.getElementById("keep-visible") as HTMLButtonElement;
const reexpand = document.getElementById("reexpand") as HTMLButtonElement;
const pipSummary = document.getElementById("pip-summary")!;
const brandLogo = document.getElementById("brand-logo") as HTMLImageElement;
const emptyIcon = document.getElementById("empty-icon")!;
const statusIcon = document.getElementById("status-icon")!;
const displayElements = {
  root,
  controls: displayControls,
  expandButton: expandBrowse,
  keepVisibleButton: keepVisible,
  reexpandButton: reexpand,
  pipSummary,
};
const app = new App(
  {
    name: "Scientific Figure Library",
    title: "Scientific Figure Library",
    version: VERSION,
    description: SFL_APP_DESCRIPTION,
    websiteUrl: SFL_WEBSITE_URL,
    icons: [
      {
        src: SFL_BRAND_ICON_DATA_URI,
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ],
  },
  { availableDisplayModes: ["inline", "fullscreen", "pip"] },
);

brandLogo.src = SFL_BRAND_ICON_DATA_URI;
emptyIcon.replaceChildren(createIcon(document, "image", "sfl-icon state-icon-svg"));
statusIcon.replaceChildren(createIcon(document, "layers", "sfl-icon"));
setButtonContent(previous, "chevron-left", "上一页");
setButtonContent(next, "chevron-right", "下一页");
setButtonContent(plotSetSubmit, "send", "交给 Agent 绘制（0）");
setButtonContent(expandBrowse, "expand", "展开浏览", {
  title: "以全屏模式展开候选工作台",
});
setButtonContent(keepVisible, "pip", "保持可见", {
  title: "将候选工作台保持为画中画窗口",
});
setButtonContent(reexpand, "expand", "重新展开", {
  title: "从画中画重新展开候选工作台",
});

let browsing = new BrowsingSession();
type ScopedSelection = { resultSetId: string; candidate: Candidate };
let activeDetail: DetailViewElements | undefined;

const heading = document.querySelector<HTMLElement>("#app h1")!;
const hint = document.querySelector<HTMLElement>(".hint")!;
const emptyText = empty.querySelector<HTMLElement>("span:last-child")!;
const welcomeTitle = heading.textContent!;
const welcomeHint = hint.textContent!;
const welcomeMessage = emptyText.textContent!;
const pagination = document.getElementById("pagination")!;

function parseSetup(content: unknown) {
  if (!content || typeof content !== "object") return undefined;
  const record = content as Record<string, unknown>;
  const setup = record.setup;
  if (setup && typeof setup === "object") {
    const value = setup as Record<string, unknown>;
    return {
      required: value.required === true,
      missingConfirmations: Array.isArray(value.missingConfirmations)
        ? value.missingConfirmations.filter((item): item is string => typeof item === "string")
        : [],
    };
  }
  const envelope = record.envelope;
  if (envelope && typeof envelope === "object" && (envelope as { code?: string }).code === "setup_required") {
    const missing = (envelope as { missingConfirmations?: unknown }).missingConfirmations;
    return {
      required: true,
      missingConfirmations: Array.isArray(missing)
        ? missing.filter((item): item is string => typeof item === "string")
        : [],
    };
  }
  return undefined;
}

// Setup information may arrive after search via the background status probe.
// Only an explicit welcome result can take an already-browsed page back to setup.
function showWelcome(setup: NonNullable<ReturnType<typeof parseSetup>>) {
  root.dataset.setupRequired = String(setup.required);
  const missing = setup.missingConfirmations;
  const directories = missing.length === 1 && missing[0] === "globalLibraryDirectory" ? "全局图库目录"
    : missing.length === 1 && missing[0] === "localWorkspaceDirectory" ? "本地工作区目录"
    : "全局图库与本地工作区";
  heading.textContent = setup.required ? "设置本机图库" : welcomeTitle;
  hint.textContent = setup.required ? "请回到对话指定目录" : welcomeHint;
  emptyText.textContent = setup.required
    ? `请在对话中给出${directories}的完整路径。助手会先列出绑定计划，只有你确认后才会保存。`
    : welcomeMessage;
  query.textContent = setup.required ? "尚未完成目录绑定" : "等待对话中的搜索";
  status.textContent = setup.required ? "不会自动选择当前项目目录。" : "搜索结果会显示在这里。浏览不会选择模板，也不会写入项目。";
  empty.hidden = false;
  pagination.hidden = true;
  plotSetBar.hidden = true;
}

function refreshPlotSetBar(animateCount = false) {
  renderPlotSetBar({
    bar: plotSetBar,
    submit: plotSetSubmit,
    countLabel: plotSetCount,
    selectedCount: browsing.selection.size,
    canSubmit: Boolean(browsing.current) && updateModelContextAvailable(),
    animateCount,
  });
  plotSetBar.hidden = !browsing.current?.candidates.length && browsing.selection.size === 0;
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function structured(result: CallToolResult) {
  return record(result.structuredContent);
}

function resultMeta(result: CallToolResult) {
  return record(result._meta);
}

function exactPreviewMeta(result: CallToolResult) {
  const exact = record(resultMeta(result)?.exactPreview);
  const previewDataUrl = exact?.previewDataUrl;
  const previewChallenge = exact?.previewChallenge;
  if (typeof previewDataUrl !== "string" || typeof previewChallenge !== "string") return;
  return { previewDataUrl, previewChallenge };
}

function serverToolsAvailable() {
  return Boolean(app.getHostCapabilities()?.serverTools);
}

function updateModelContextAvailable() {
  return Boolean(app.getHostCapabilities()?.updateModelContext?.text);
}

async function recordUiEvent(
  event:
    | "exact_preview.image_loaded"
    | "exact_preview.image_error"
    | "model_context.updated",
  { resultSetId, candidate }: ScopedSelection,
  extra: {
    correlationId?: string;
    durationMs?: number;
    payloadBytes?: number;
    previewBytes?: number;
  } = {},
) {
  if (!serverToolsAvailable()) return;
  try {
    await app.callServerTool({
      name: "figure_library_record_ui_event",
      arguments: {
        event,
        resultSetId,
        candidateId: candidate.candidateId,
        ...extra,
      },
    });
  } catch (error) {
    console.warn("Structured UI diagnostics unavailable", error);
  }
}

function updatePagination(result: SearchResult) {
  const pageCount = Math.max(1, Math.ceil(result.pagination.total / result.pagination.pageSize));
  pageStatus.textContent = `第 ${result.pagination.pageIndex || 1} / ${pageCount} 页 · 共 ${result.pagination.total} 个匹配`;
  previous.disabled = result.pagination.pageIndex <= 1;
  next.disabled = !result.pagination.hasMore || !serverToolsAvailable();
  pagination.hidden = pageCount === 1;
}

function render(result: SearchResult, change: "page" | "thumbnails" = "page") {
  if (change === "page" && activeDetail?.dialog.open) activeDetail.dialog.close();
  if (change === "page") cards.setAttribute("aria-busy", "false");
  browsing.show(result);
  root.dataset.setupRequired = "false";
  heading.textContent = welcomeTitle;
  hint.textContent = result.candidates.length ? welcomeHint : "可以回到对话调整搜索";
  emptyText.textContent = "没有找到匹配的模板。试试更短的图形名称，或请助手列出图库目录供你挑选。";
  query.textContent = `“${result.query}” · 共 ${result.pagination.total} 个匹配`;
  updatePagination(result);
  renderCandidateCards({
    document,
    cards,
    empty,
    result,
    showSelectionControl: false,
    selectedIds: browsing.selection,
    onToggleSelect: (candidate, selected) => {
      if (browsing.setSelected(candidate, selected) !== "applied") return;
      refreshPlotSetBar(true);
      announceSelectionChange({
        document,
        region: toastRegion,
        message: selected
          ? `已选择「${candidate.title}」，共 ${browsing.selection.size} 项`
          : `已取消选择「${candidate.title}」，剩余 ${browsing.selection.size} 项`,
      });
    },
    onDetail: (candidate, _elements, opener) => {
      const selection = { resultSetId: result.resultSetId, candidate };
      activeDetail = openCandidateDetail({
        document,
        candidate,
        opener,
        serverToolsAvailable: serverToolsAvailable(),
        updateModelContextAvailable: updateModelContextAvailable(),
        onOpenLink: async (url) => {
          const result = await app.openLink({ url });
          if (result.isError) throw new Error("Host could not open documentation link");
        },
        onClosed: () => {
          activeDetail = undefined;
          // Late thumbnails replaced the original card, not the user’s focused detail.
          if (!opener.isConnected && browsing.isShowing(result)) {
            const card = Array.from(cards.querySelectorAll<HTMLElement>(".card")).find(item => item.dataset.candidateId === candidate.candidateId);
            card?.querySelector<HTMLButtonElement>(".candidate-action")?.focus();
          }
        },
        onRequestExactPreview: (detail) => void loadExactPreview(selection, detail),
        onRequestAgentReview: (detail) => void handoffForHeadlessReview(selection, detail),
      });
    },
  });
  if (change === "thumbnails") return; // Do not reset an in-flight handoff or replace its feedback.
  status.textContent = serverToolsAvailable()
    ? "点击标题或空白处选择，查看详情用于浏览。以已选标记和计数为准；工具审批不代表已选模板。"
    : updateModelContextAvailable()
      ? "当前 Host 未提供 serverTools；点击卡片或标题勾选 1 到 8 个模板交给 Agent 绘制，或打开详情做单张审核。"
      : "当前 Host 既未提供 serverTools，也未提供 updateModelContext；只能浏览当前页基础详情。";
  if (!result.candidates.length) status.textContent = "这次关键词搜索没有匹配，不代表图库没有这种图。";
  if (result.diagnosticsDegraded) {
    status.textContent += " 诊断日志处于降级状态。";
  }
  refreshPlotSetBar();
}

async function submitPlotSet() {
  if (!browsing.current || !updateModelContextAvailable()) {
    status.textContent = "当前 Host 无法通过 updateModelContext 交接多选结果。";
    return;
  }
  const chosen = [...browsing.selection.values()];
  if (chosen.length < 1 || chosen.length > 8) {
    status.textContent = "请选择 1 到 8 个模板后再交给 Agent 绘制。";
    return;
  }
  plotSetSubmit.disabled = true;
  setButtonContent(plotSetSubmit, "loader", "正在交给 Agent…", { spinning: true });
  try {
    await updateModelContextForPlotSet({
      resultSetId: browsing.current.resultSetId,
      candidates: chosen,
      updateModelContext: (input) => app.updateModelContext(input),
    });
    status.textContent = `已把 ${chosen.length} 个模板交给 Agent 绘制；请在当前课题项目中逐张出图。`;
    setButtonContent(plotSetSubmit, "check", `已交给 Agent（${chosen.length}）`);
  } catch (error) {
    console.error(error);
    status.textContent = "多选交接失败；请重试或在对话中列出要画的模板。";
    refreshPlotSetBar();
  }
}

async function handoffForHeadlessReview(
  { resultSetId, candidate }: ScopedSelection,
  elements: DetailViewElements,
) {
  if (serverToolsAvailable() || !updateModelContextAvailable()) {
    elements.confirmButton.disabled = true;
    elements.status.textContent =
      "当前 Host 无法通过 updateModelContext 交接选择；未启动 Agent 审核。";
    return;
  }
  elements.confirmButton.disabled = true;
  setButtonContent(elements.confirmButton, "loader", "正在交给 Agent…", { spinning: true });
  elements.status.textContent =
    "正在交接这个候选；不会在 App 内伪装精确预览，也不会授权 Apply。";
  try {
    await updateModelContextForHeadlessReview({
      resultSetId,
      candidate,
      updateModelContext: (input) => app.updateModelContext(input),
    });
    setButtonContent(elements.confirmButton, "check", "已选择并交给 Agent");
    elements.confirmButton.setAttribute("aria-pressed", "true");
    elements.status.textContent =
      "已交给 Agent 对这个候选执行一次 headless 精确审核；该路径不代表精确图片已在 App 内加载。";
    status.textContent = `已选择 ${candidate.templateId} 并交给 Agent 审核；尚未授权 Apply。`;
  } catch (error) {
    console.error(error);
    elements.confirmButton.disabled = false;
    setButtonContent(elements.confirmButton, "retry", "重试交给 Agent 审核");
    elements.status.textContent = "Host 上下文更新失败；没有启动 Agent 审核。";
    status.textContent = "选择交接失败；请重试或在对话中明确指定候选。";
  }
}

async function publishSelection(
  selection: ScopedSelection,
  previewReceipt: string,
  confirmationMode: string,
  previewSha256: string,
) {
  const { resultSetId, candidate } = selection;
  const markdown = buildPlotTaskHandoff({
    resultSetId,
    candidates: [candidate],
    preview: {
      previewReceipt,
      confirmationMode,
      previewSha256,
    },
  });
  if (app.getHostCapabilities()?.updateModelContext?.text) {
    await app.updateModelContext({ content: [{ type: "text", text: markdown }] });
    await recordUiEvent("model_context.updated", selection, {
      payloadBytes: new TextEncoder().encode(markdown).byteLength,
    });
    status.textContent = `已确认 ${candidate.templateId}，并把一次性选择凭证交给 Agent。`;
    return true;
  } else {
    status.textContent = `已确认 ${candidate.templateId}，但 Host 不支持上下文更新。一次性凭证：${previewReceipt}`;
    return false;
  }
}

async function confirmCandidate(
  selection: ScopedSelection,
  elements: DetailViewElements,
  previewChallenge: string,
  previewSha256: string,
) {
  elements.confirmButton.disabled = true;
  setButtonContent(elements.confirmButton, "loader", "正在确认…", { spinning: true });
  let previewReceipt: string;
  let confirmationMode: string;
  try {
    const result = await app.callServerTool({
      name: "figure_library_confirm_selection",
      arguments: { previewChallenge },
    });
    const value = structured(result);
    const returnedReceipt = value?.previewReceipt;
    const returnedMode = value?.confirmationMode;
    if (typeof returnedReceipt !== "string" || typeof returnedMode !== "string") {
      throw new Error("confirmation tool omitted previewReceipt");
    }
    previewReceipt = returnedReceipt;
    confirmationMode = returnedMode;
  } catch (error) {
    console.error(error);
    elements.confirmButton.disabled = false;
    setButtonContent(elements.confirmButton, "retry", "重新确认并交给 Agent");
    elements.status.textContent = "确认失败；未签发 materialize 凭证，请重新加载精确预览。";
    status.textContent = "确认失败；未签发 materialize 凭证。";
    return;
  }
  setButtonContent(elements.confirmButton, "check", "已确认并交给 Agent");
  elements.confirmButton.setAttribute("aria-pressed", "true");
  try {
    const handedOff = await publishSelection(
      selection,
      previewReceipt,
      confirmationMode,
      previewSha256,
    );
    elements.status.textContent = handedOff
      ? "确认完成；Agent 现在可以创建 materialize plan。"
      : "确认凭证已签发，但 Host 不支持上下文更新。请复制侧栏状态中的凭证交给 Agent。";
  } catch (error) {
    console.error(error);
    elements.status.textContent =
      "确认凭证已签发，但 Host 上下文更新失败。不要重复确认；请复制侧栏状态中的凭证交给 Agent。";
    status.textContent = `已确认 ${selection.candidate.templateId}，但 Host 上下文更新失败。一次性凭证：${previewReceipt}`;
  }
}

async function loadExactPreview(selection: ScopedSelection, elements: DetailViewElements) {
  const { resultSetId, candidate } = selection;
  if (!serverToolsAvailable()) {
    elements.status.textContent = "当前 Host 不支持 App→Server Tool，无法形成用户可见确认。";
    return;
  }
  const operationStartedAt = performance.now();
  elements.exactPreviewButton.disabled = true;
  elements.confirmButton.disabled = true;
  setButtonContent(elements.exactPreviewButton, "loader", "正在加载精确预览…", {
    spinning: true,
  });
  elements.status.textContent = `正在读取 ${candidate.templateId} 的精确预览；不会写文件或下载模板。`;
  status.textContent = `正在 App 内读取 ${candidate.templateId} 的精确预览。`;
  try {
    const result = await app.callServerTool({
      name: "figure_library_preview_exact",
      arguments: {
        resultSetId,
        providerId: candidate.providerId,
        exactSelector: candidate.exactSelector,
      },
    });
    const value = structured(result);
    const correlationId = value?.correlationId;
    const previewSha256 = value?.previewSha256;
    const previewBytes = value?.bytes;
    const exact = exactPreviewMeta(result);
    if (
      !exact ||
      typeof correlationId !== "string" ||
      typeof previewSha256 !== "string" ||
      typeof previewBytes !== "number"
    ) {
      throw new Error("exact preview omitted component image metadata or challenge");
    }
    mountExactPreviewImage({
      document,
      elements,
      dataUrl: exact.previewDataUrl,
      alt: `${candidate.title} 精确预览`,
      onLoaded: () => {
        void recordUiEvent("exact_preview.image_loaded", selection, {
          correlationId,
          durationMs: performance.now() - operationStartedAt,
          previewBytes,
        });
        setButtonContent(elements.exactPreviewButton, "check", "精确预览已加载");
        setButtonContent(elements.confirmButton, "send", "确认并交给 Agent");
        elements.confirmButton.onclick = () =>
          void confirmCandidate(selection, elements, exact.previewChallenge, previewSha256);
        elements.status.textContent = `精确预览已在侧栏加载。检查图像后再确认 ${candidate.templateId}。`;
        status.textContent = "精确预览已加载；等待用户在详情中确认。";
      },
      onError: () => {
        void recordUiEvent("exact_preview.image_error", selection, {
          correlationId,
          durationMs: performance.now() - operationStartedAt,
          previewBytes,
        });
        setButtonContent(elements.exactPreviewButton, "warning", "精确预览加载失败");
        elements.status.textContent = "精确预览未在侧栏加载成功，因此不能确认或 materialize。";
        status.textContent = "精确预览加载失败；未形成确认。";
      },
    });
  } catch (error) {
    console.error(error);
    elements.confirmButton.disabled = true;
    setButtonContent(elements.exactPreviewButton, "warning", "精确预览不可用");
    elements.status.textContent = "精确预览读取或校验失败；该候选不能确认或 materialize。";
    status.textContent = "精确预览读取失败；未形成确认。";
  }
}

async function loadNextPage() {
  const from = browsing.current;
  if (!from?.pagination.nextCursor || !serverToolsAvailable()) return;
  next.disabled = true;
  cards.setAttribute("aria-busy", "true");
  status.textContent = "正在 App 内加载下一页候选缩略图…";
  try {
    const result = await app.callServerTool({
      name: "figure_library_search_page",
      arguments: {
        resultSetId: from.resultSetId,
        cursor: from.pagination.nextCursor,
      },
    });
    if (!browsing.isShowing(from)) return;
    const parsed = parseSearchToolResult(result);
    if (!parsed) throw new Error("unrecognized search page");
    render(parsed);
  } catch (error) {
    if (!browsing.isShowing(from)) return;
    console.error(error);
    next.disabled = false;
    status.textContent = "下一页加载失败或结果集已变化；请回到对话重新搜索。";
  } finally { if (browsing.isShowing(from)) cards.setAttribute("aria-busy", "false"); }
}

function loadPreviousPage() {
  const cached = browsing.previousPage;
  if (cached) render(cached);
}

function pipSummaryText() {
  const pageCount = browsing.current
    ? Math.max(1, Math.ceil(browsing.current.pagination.total / browsing.current.pagination.pageSize))
    : undefined;
  return compactWorkbenchSummary({
    query: browsing.current?.query ?? query.textContent ?? "",
    pageIndex: browsing.current?.pagination.pageIndex,
    pageCount,
    selectedTitles: [...browsing.selection.values()].map((candidate) => candidate.title),
  });
}

function refreshDisplayChrome(mode?: WorkbenchDisplayMode) {
  const context = app.getHostContext();
  const requested =
    mode ??
    (isDisplayMode(context?.displayMode) ? context.displayMode : isDisplayMode(root.dataset.displayMode) ? root.dataset.displayMode : "inline");
  return applyWorkbenchDisplayMode({
    elements: displayElements,
    mode: requested,
    available: context?.availableDisplayModes,
    summary: pipSummaryText(),
  });
}

async function requestWorkbenchMode(mode: WorkbenchDisplayMode) {
  const context = app.getHostContext();
  if (!hostSupportsMode(context?.availableDisplayModes, mode)) {
    refreshDisplayChrome();
    return;
  }
  try {
    const result = await app.requestDisplayMode({ mode });
    const applied = isDisplayMode(result.mode) ? result.mode : mode;
    refreshDisplayChrome(applied);
    if (applied !== mode) {
      status.textContent = `Host 将工作台放在 ${applied}，而不是请求的 ${mode}。`;
    }
  } catch (error) {
    console.warn("Display mode request failed", error);
    refreshDisplayChrome();
    status.textContent = "当前 Host 未能切换展示模式。";
  }
}

function applyHostContext(context: NonNullable<ReturnType<App["getHostContext"]>>) {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
  if (context.safeAreaInsets) {
    root.style.paddingTop = `${context.safeAreaInsets.top + 20}px`;
    root.style.paddingRight = `${context.safeAreaInsets.right + 20}px`;
    root.style.paddingBottom = `${context.safeAreaInsets.bottom + 20}px`;
    root.style.paddingLeft = `${context.safeAreaInsets.left + 20}px`;
  }
  refreshDisplayChrome(isDisplayMode(context.displayMode) ? context.displayMode : undefined);
}

previous.addEventListener("click", loadPreviousPage);
next.addEventListener("click", () => void loadNextPage());
plotSetSubmit.addEventListener("click", () => void submitPlotSet());
expandBrowse.addEventListener("click", () => void requestWorkbenchMode("fullscreen"));
keepVisible.addEventListener("click", () => void requestWorkbenchMode("pip"));
reexpand.addEventListener("click", () => void requestWorkbenchMode("fullscreen"));

const receivePages = () => createSearchResultReceiver({ current: () => browsing.current, render });
let searchResults = receivePages();
let receivedWelcome = false;

function hydrateInitialHostResult() {
  // A fresh explicit welcome supersedes any initial globals left by a previous search.
  if (receivedWelcome && !browsing.current) return;
  const host = window as unknown as { openai?: unknown };
  let globals: unknown;
  try { globals = host.openai; } catch { return; }
  searchResults.legacy(globals);
}

// Feature-detected compatibility for Hosts exposing initial result globals.
// This only renders validated data; it never calls a tool or grants approval.
window.addEventListener("openai:set_globals", hydrateInitialHostResult);

app.ontoolinput = (input) => {
  const request = input.arguments as Record<string, unknown>;
  if (typeof request.query === "string") query.textContent = `“${request.query}”`;
};
app.ontoolresult = (result) => {
  if (searchResults.notification(result) || result.isError) return;
  const setup = parseSetup(result.structuredContent);
  if (!setup) return;
  receivedWelcome = true;
  if (activeDetail?.dialog.open) activeDetail.dialog.close();
  browsing = new BrowsingSession();
  searchResults = receivePages();
  cards.replaceChildren();
  refreshPlotSetBar();
  showWelcome(setup);
};
app.onhostcontextchanged = applyHostContext;

window.addEventListener("error", (event) => {
  console.error(event.error);
  status.textContent = "MCP App 发生错误；未完成侧栏确认，不能 materialize。";
});
window.addEventListener("unhandledrejection", (event) => {
  console.error(event.reason);
  status.textContent = "MCP App 发生错误；未完成侧栏确认，不能 materialize。";
});

app
  .connect()
  .then(() => {
    hydrateInitialHostResult();
    const context = app.getHostContext();
    if (context) applyHostContext(context);
    else refreshDisplayChrome();
    if (serverToolsAvailable()) {
      void app
        .callServerTool({ name: "figure_library_source_status", arguments: {} })
        .then((result) => {
          const setup = parseSetup(result.structuredContent);
          if (setup && !browsing.current && !receivedWelcome && !result.isError) showWelcome(setup);
        })
        .catch((error: unknown) => console.warn("first-run status failed", error));
    } else {
      status.textContent = updateModelContextAvailable()
        ? "当前 Host 未授权 serverTools；仍可查看当前页详情并选择一个候选交给 Agent 审核。"
        : "当前 Host 未授权 serverTools 或 updateModelContext；只能查看已返回的基础详情。";
    }
  })
  .catch((error: unknown) => {
    console.error(error);
    status.textContent = "无法连接 MCP Host；仍可读取已返回的基础候选数据，但不能确认或 materialize。";
  });
