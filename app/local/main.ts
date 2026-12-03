import { actionFeedback, bumpCount, cardImage, clearFeedback, motion, shiftIn } from "../motion.ts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SFL_BRAND_ICON_DATA_URI } from "../brand.ts";
import { bindModalScrollLock, mountExactPreviewImage, openCandidateDetail, renderCandidateCards, type DetailViewElements } from "../view.ts";
import { BrowsingSession } from "../browsing-session.ts";
import { LOCAL_GALLERY_PAGE_SIZE, MAX_REFERENCE_BATCH } from "../../src/local/contracts.ts";
import { parseSearchResult, type Candidate, type SearchResult } from "../search-result.ts";
import { renderMarkdown } from "../markdown.ts";
import { api, call, details, fetchExactImage, inlineExactImage, LocalHttpError, record, records, requireResult, upload } from "./api.ts";
import type { CustomTagSnapshot } from "../../src/local/custom-tags.ts";
import { mountImportFiles, syncSavedDirectory } from "./form-defaults.ts";
import { formatUserNetworkError } from "../../src/process-log.ts";
import { cacheReferences, planReferenceCopy, referenceStatuses, referenceStatusFacts, referenceStatusIcons, writeReferencePrompts } from "./reference-cache.ts";
import { setButtonContent } from "../icons.ts";
import { createCustomTagUI, LOCAL_TAG_PROVIDER } from "./custom-tags.ts";
import { refreshCacheTasks, watchCacheTasks } from "./cache-tasks.ts";
import { mountProxySettings } from "./proxy-settings.ts";
import { mountDetailNavigation } from "./detail-navigation.ts";
import { mountClientUpdates } from "./updates.ts";
import { PAGE_STORAGE_KEY, PAGE_TITLES, galleryCacheActionLabel, galleryMissingCount, isPageId, pageHash, prefetchButtonLabel, readSavedPage, type PageId } from "./ui-state.ts";
import { canonicalJson } from "../../src/canonical-json.ts";
import { appliedFilter, cardFacetChips, facetLabel, renderFacets, type FacetFilter } from "./facets.ts";
import type { ReferenceCodeColors } from "../../src/local/reference-cache.ts";
import { mountColorPanel } from "./colors.ts";
import "../styles.css";
import "./styles.css";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => el<HTMLInputElement>(id);
const button = (id: string) => el<HTMLButtonElement>(id);
const form = (id: string) => el<HTMLFormElement>(id);
const dialog = (id: string) => el<HTMLDialogElement>(id);
function openLockedModal(target: HTMLDialogElement) {
  target.showModal();
  bindModalScrollLock(document, target);
}
const titles = PAGE_TITLES;
let page: PageId = "discover";
let favorites: Array<Record<string, unknown>> = [];
let favoriteOpenRequest = 0;
let lastGalleryFocus: HTMLElement | undefined;
let galleryReturn: { result: SearchResult; scroll: number; focus?: HTMLElement } | undefined;
el("discover-page").addEventListener("focusin", event => {
  if (event.target instanceof HTMLElement) lastGalleryFocus = event.target;
});
let favoriteIndex = new Map<string, Record<string, unknown>>();
let favoriteRevision = 0;
let cardsById = new Map<string, HTMLElement>();
let badgeRequest = 0, libraryRequest = 0;
let sourceRows: Array<Record<string, unknown>> = [];
let bootstrapPromise: Promise<void> | undefined;
let bootstrapped = false;
const failedPrefetchIds = new Set<string>();
const browsing = new BrowsingSession(MAX_REFERENCE_BATCH);
let galleryRequest = 0;
/** Figure-type and domain filters; they persist across searches until cleared. */
let facetFilter: FacetFilter = {};
let editingTemplateId: string | undefined;
let importRevision = 0;
let planAction: { write: () => Promise<CallToolResult>; afterWrite: () => void | Promise<void> } | undefined;
let pendingMaterialize: { candidate: Candidate; receipt: string; resultSetId: string } | undefined;
let canShutdown = false;
let stopped = false;
let cacheGalleries: Array<Record<string, unknown>> = [];
let galleryCacheStatuses: Record<string, Record<string, unknown>> = {};
let statusLoaded = false;
let statusPromise: Promise<void> | undefined;
let noticeTimer = 0, noticeVersion = 0;
(el<HTMLImageElement>("local-logo")).src = SFL_BRAND_ICON_DATA_URI;

const tagUI = createCustomTagUI(document, api, async () => {
  notify("自定义标签已保存。");
  try {
    if (page === "library") await loadLibrary(false);
    else if (page === "discover" && el<HTMLSelectElement>("search-custom-tag").value) await search();
  } catch (error) { notify(`标签已保存，但刷新失败：${String(error)}`, true); }
});
async function refreshCustomTags() {
  try { await tagUI.refresh(); refreshFilterControls(); } catch (error) { notify(String(error), true); }
}
el("search-custom-tag").onchange = () => void run(search);
el("library-custom-tag").onchange = () => void run(loadLibrary);

function hideNotice() {
  window.clearTimeout(noticeTimer);
  noticeTimer = 0;
  const target = el("notice");
  const version = ++noticeVersion;
  const finish = () => { if (version === noticeVersion) target.hidden = true; };
  const exit = motion(target, [{ opacity: 1 }, { opacity: 0 }], "fast");
  if (exit) void exit.finished.then(finish, () => {}); else finish();
}

function notify(message: string, error = false) {
  const target = el("notice");
  ++noticeVersion;
  clearFeedback(button("notice-copy"));
  el("notice-message").textContent = message;
  target.classList.toggle("error", error);
  button("notice-copy").hidden = !error;
  button("notice-copy").textContent = "复制";
  target.hidden = false;
  motion(target, [{ opacity: .55, translate: `0 ${error ? -3 : 4}px` }, { opacity: 1, translate: "0 0" }], "fast");
  window.clearTimeout(noticeTimer);
  noticeTimer = 0;
  if (!error) noticeTimer = window.setTimeout(() => { if (!target.classList.contains("error")) hideNotice(); }, 4000);
}

function copiedNotice(count: number, extra = "") {
  notify(`已复制 ${count} 条绘图提示词。AI 无法访问本机路径时，请上传列出的材料。${extra}`);
}
async function run(action: () => Promise<void>, control?: HTMLButtonElement) {
  if (control) control.disabled = true;
  try { await action(); } catch (error) { if (!stopped) notify(formatUserNetworkError(error), true); }
  finally { if (control) control.disabled = false; }
}
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function action(text: string, handler: () => Promise<void>, quiet = false) {
  const control = node("button", text, quiet ? "quiet" : undefined);
  control.type = "button";
  control.addEventListener("click", () => void run(handler, control));
  return control;
}
function safeLink(url: string) {
  if (!/^https?:\/\//iu.test(url)) throw new Error("只允许打开 HTTP(S) 链接");
  window.open(url, "_blank", "noopener,noreferrer");
}
function persistPage(next: PageId) {
  page = next;
  try { sessionStorage.setItem(PAGE_STORAGE_KEY, next); } catch { /* Embedded or private mode may deny storage. */ }
  history.replaceState(null, "", `${location.pathname}${pageHash(location.hash, next)}`);
}
function storedPage() {
  try { return sessionStorage.getItem(PAGE_STORAGE_KEY); } catch { return null; }
}
function updateSetupBanner() {
  const banner = el("setup-banner");
  banner.hidden = banner.dataset.needsLibrary !== "true" || !(page === "import" || page === "library");
}
async function showPage(next: string) {
  if (!isPageId(next)) return;
  const previous = page;
  if (next !== page) {
    favoriteOpenRequest++;
    libraryRequest++;
    if (page === "discover") { galleryRequest++; el("cards").setAttribute("aria-busy", "false"); }
    if (page === "discover" && next === "favorites" && browsing.current) {
      galleryReturn = { result: browsing.current, scroll: window.scrollY, focus: lastGalleryFocus };
    } else if (next !== "discover") galleryReturn = undefined;
  }
  if (page === "import" && next !== page) importRevision++;
  persistPage(next);
  updateSetupBanner();
  for (const key of Object.keys(titles)) el(`${key}-page`).hidden = key !== page;
  el("page-title").textContent = page === "import" && editingTemplateId ? "更新参考图" : titles[page];
  document.querySelectorAll<HTMLButtonElement>(".local-sidebar button[data-page]").forEach((item) => item.classList.toggle("active", item.dataset.page === page));
  if (previous === "favorites" && next === "discover") {
    const saved = galleryReturn;
    galleryReturn = undefined;
    if (saved && browsing.current === saved.result) {
      if (saved.focus?.isConnected) saved.focus.focus({ preventScroll: true });
      window.scrollTo(0, saved.scroll);
    }
  }
  if (next === "discover") {
    await Promise.all([loadBootstrap(), !browsing.current ? search() : undefined]);
    return;
  }
  const hydrated = bootstrapped;
  await loadBootstrap();
  if (page !== next) return;
  if (next === "library") await loadLibrary(hydrated);
  if (next === "favorites" && hydrated) await loadFavorites();
  if (next === "settings" || next === "galleries") await loadStatus();
  if (next === "integrations") await loadIntegrations();
}
function setFavorites(response: unknown) {
  favorites = records(record(response).items);
  favoriteIndex = new Map(favorites.map(item => [canonicalJson(item.exactSelector), item]));
  favoriteRevision++;
  refreshFavoriteButtons();
  if (page === "favorites") renderFavorites();
}
function refreshFavoriteButtons() {
  document.querySelectorAll<HTMLButtonElement>("button[data-favorite-selector]").forEach(control => {
    const active = favoriteIndex.has(control.dataset.favoriteSelector!);
    control.textContent = active ? "★" : "☆";
    control.setAttribute("aria-pressed", String(active));
    control.setAttribute("aria-label", active ? "取消收藏" : "收藏模板");
    if (control.classList.contains("reference-icon-action")) {
      control.dataset.tooltip = active ? "取消收藏" : "收藏模板";
      control.removeAttribute("title");
    } else control.title = active ? "取消收藏" : "收藏模板";
  });
}
async function loadFavorites() {
  const revision = ++favoriteRevision;
  const response = await api("favorites");
  if (revision === favoriteRevision) setFavorites(response);
}
function favoriteButton(candidate: Candidate, resultSetId: string) {
  const key = canonicalJson(candidate.exactSelector);
  const control = action("☆", async () => {
    await loadBootstrap();
    const existing = favoriteIndex.get(key);
    const response = await api("favorites", existing
      ? { action: "remove", id: existing.id }
      : { action: "add", resultSetId, candidateId: candidate.candidateId });
    setFavorites(response);
    actionFeedback(control, existing ? "removed" : "saved");
  }, true);
  control.classList.add("favorite-toggle");
  control.dataset.favoriteSelector = key;
  control.addEventListener("click", event => event.stopPropagation());
  const active = favoriteIndex.has(key);
  control.textContent = active ? "★" : "☆";
  control.setAttribute("aria-pressed", String(active));
  control.setAttribute("aria-label", active ? "取消收藏" : "收藏模板");
  control.title = active ? "取消收藏" : "收藏模板";
  return control;
}
function renderFavorites() {
  const query = input("favorites-query").value.trim().toLocaleLowerCase();
  const matches = favorites.filter(item => [item.title, item.sourceLabel, item.application]
    .some(value => String(value ?? "").toLocaleLowerCase().includes(query)));
  const list = el("favorites-list"); list.replaceChildren();
  el("favorites-count").textContent = `${matches.length} / ${favorites.length} 个收藏`;
  if (!matches.length) {
    list.append(node("p", favorites.length ? "没有匹配的收藏。" : "还没有收藏。在图库卡片或详情页点击 ☆ 即可添加。", "local-empty"));
  }
  for (const item of matches) {
    const card = node("article", undefined, "favorite-card");
    card.append(node("h2", String(item.title)), node("p", String(item.sourceLabel), "favorite-source"), node("p", String(item.application)));
    const controls = node("div", undefined, "favorite-actions");
    const open: HTMLButtonElement = action("查看模板", async () => {
      const request = ++favoriteOpenRequest;
      const current = () => request === favoriteOpenRequest && page === "favorites" && open.isConnected;
      try {
        const response = await api("favorites", { action: "open", id: item.id, thumbnailDelivery: "lazy" });
        if (!current()) return;
        const result = readSearchPage(response);
        const candidate = result.candidates[0];
        if (!candidate || result.candidates.length !== 1 || canonicalJson(candidate.exactSelector) !== canonicalJson(item.exactSelector)) {
          throw new Error("这条收藏的固定版本不可用。");
        }
        // This one-item result owns its preview/confirmation; it is not gallery navigation.
        openLocalDetail(result, candidate, open, () => {
          if (page === "favorites" && !open.isConnected && !document.querySelector("dialog[open]")) {
            const replacement = [...list.querySelectorAll<HTMLButtonElement>("[data-open-favorite]")].find(button => button.dataset.openFavorite === item.id);
            (replacement ?? input("favorites-query")).focus();
          }
        });
      } catch (error) { if (current()) throw error; }
    });
    open.dataset.openFavorite = String(item.id);
    controls.append(open);
    controls.append(action("取消收藏", async () => {
      setFavorites(await api("favorites", { action: "remove", id: item.id }));
    }, true));
    card.append(controls); list.append(card);
  }
}
input("favorites-query").addEventListener("input", renderFavorites);

function refreshSelection() {
  el("selection-bar").hidden = browsing.selection.size === 0;
  const count = el("selection-count"), value = String(browsing.selection.size);
  if (count.dataset.count !== value) {
    count.dataset.count = value; count.textContent = `已选择 ${value} 张参考`;
    if (browsing.selection.size) bumpCount(count);
  }
}
async function refreshReferenceCards(current: SearchResult) {
  const id = ++badgeRequest;
  const states = await referenceStatuses(current.resultSetId, current.candidates, true);
  if (id !== badgeRequest || browsing.current !== current) return;
  const byId = new Map(states.map(state => [state.candidateId, state]));
  for (const candidate of current.candidates) {
    const card = cardsById.get(candidate.candidateId);
    const state = byId.get(candidate.candidateId);
    if (!card || !state) continue;
    card.querySelector(".reference-card-state")?.remove();
    const area = node("div", undefined, "reference-card-state");
    area.append(referenceStatusIcons(state, candidate));
    area.append(referenceStatusFacts(state, candidate));
    const control = action("复制绘图提示词", async () => {
      if (await copyOrCacheReferences([candidate], current.resultSetId) === "copied") actionFeedback(control, "copied");
    });
    control.addEventListener("click", (event) => event.stopPropagation());
    setButtonContent(control, "copy", "复制绘图提示词", { iconOnly: true });
    control.classList.add("reference-icon-action");
    control.disabled = state.archive === "not_applicable" || !candidate.materializable;
    area.append(control); card.querySelector(".content")?.append(area);
  }
}
function referenceChanged(onChanged?: () => void) {
  const current = browsing.current;
  if (current) void run(() => refreshReferenceCards(current));
  onChanged?.();
}
async function openReferenceCache(candidates: Candidate[], resultSetId = browsing.current?.resultSetId, onChanged?: () => void) {
  if (!resultSetId) throw new Error("请先检索参考");
  await cacheReferences({ resultSetId, candidates, onChanged: () => referenceChanged(onChanged) });
}
async function copyOrCacheReferences(candidates: Candidate[], resultSetId = browsing.current?.resultSetId, onChanged?: () => void, stillOpen = () => true) {
  if (!resultSetId) throw new Error("请先检索参考");
  if (!candidates.length || candidates.length > MAX_REFERENCE_BATCH) throw new Error(`请选择 1–${MAX_REFERENCE_BATCH} 个参考。`);
  const plan = planReferenceCopy(candidates, await referenceStatuses(resultSetId, candidates));
  if (!stillOpen()) return;
  if (plan.needsCache.length) {
    await cacheReferences({
      resultSetId,
      candidates: plan.needsCache,
      copyWhenReady: true,
      copyCandidates: candidates,
      onChanged: () => referenceChanged(onChanged),
      onCopied: (count) => copiedNotice(count),
    });
    return "caching" as const;
  }
  if (!plan.ready.length) throw new Error(plan.blocked[0]?.reason ?? "没有可复制的绘图提示词。");
  await writeReferencePrompts(plan.ready.map((item) => item.prompt));
  const extra = plan.blocked.length ? ` ${plan.blocked.length} 个参考无法复制。` : "";
  copiedNotice(plan.ready.length, extra);
  return "copied" as const;
}
function openLocalDetail(parsed: SearchResult, candidate: Candidate, opener: HTMLButtonElement, onClosed?: () => void) {
  const view = openCandidateDetail({ document, candidate, opener, serverToolsAvailable: true, updateModelContextAvailable: false, purpose: "save", onClosed,
    onOpenLink: async (url) => safeLink(url),
    onRequestExactPreview: view => void exactPreview(candidate, parsed.resultSetId, view, copyImage, refreshDetailState).catch(error => {
      if (view.dialog.open) view.status.textContent = `无法加载精确图片：${formatUserNetworkError(error)}`;
    }),
    onRequestAgentReview: () => {},
  });
  view.dialog.append(tagUI.widget(candidate, { resultSetId: parsed.resultSetId, candidateId: candidate.candidateId }, candidate.title));
  const colors = mountColorPanel({
    document,
    preview: view.preview,
    hasCode: candidate.codeStatus !== "none",
    loadCodeColors: () => api<ReferenceCodeColors>("reference-colors", { resultSetId: parsed.resultSetId, candidateId: candidate.candidateId }),
    onCacheCode: (done) => void run(async () => {
      await openReferenceCache([candidate], parsed.resultSetId, () => { refreshDetailState(); done(); });
    }),
  });
  view.dialog.addEventListener("close", () => { colors.dispose(); tagUI.prune(); }, { once: true });
  const actions = view.dialog.querySelector(".detail-toolbar-actions")!;
  const cache = action("下载代码", async () => { await openReferenceCache([candidate], parsed.resultSetId, refreshDetailState); }, true);
  setButtonContent(cache, "download", "下载代码", { iconOnly: true });
  cache.disabled = !candidate.materializable;
  const copy = action("复制提示词", async () => {
    try {
      const outcome = await copyOrCacheReferences([candidate], parsed.resultSetId, refreshDetailState, () => view.dialog.open);
      if (!view.dialog.open) return;
      if (outcome === "copied") actionFeedback(copy, "copied");
      view.status.textContent = outcome === "copied"
        ? "已复制提示词。AI 无法读取本机文件时，请上传提示词列出的材料。"
        : "未缓存的参考包需要先下载固定版本，完成后会复制提示词。";
    } catch (error) {
      view.status.textContent = error instanceof Error ? error.message : String(error);
      cache.focus();
    }
  }, true);
  setButtonContent(copy, "copy", "复制提示词", { iconOnly: true });
  const copyImage = action("复制图片", async () => {
    try {
      const image = view.preview.querySelector<HTMLImageElement>("img[data-exact-preview]");
      if (!image?.complete || !image.naturalWidth || !image.naturalHeight || copyImage.dataset.ready !== "true") throw new Error("请等待精确图片加载完成后再复制。");
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("当前浏览器不支持复制图片。");
      context.drawImage(image, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("图片转换失败")), "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      actionFeedback(copyImage, "copied");
      view.status.textContent = "已复制图片，可直接粘贴到其他应用。";
    } catch (error) { view.status.textContent = error instanceof Error ? error.message : String(error); }
  }, true);
  copyImage.disabled = true;
  setButtonContent(copyImage, "image", "复制图片", { iconOnly: true });
  const light = node("span", undefined, "reference-detail-status");
  light.setAttribute("aria-live", "polite");
  light.textContent = "…";
  actions.prepend(favoriteButton(candidate, parsed.resultSetId), light, cache, copy);
  actions.insertBefore(copyImage, view.closeButton);
  for (const control of actions.querySelectorAll<HTMLButtonElement>("button")) {
    control.classList.add("reference-icon-action");
    control.dataset.tooltip = control.getAttribute("aria-label") ?? control.title;
    control.removeAttribute("title");
  }
  let detailStatusRequest = 0;
  function refreshDetailState() {
    const id = ++detailStatusRequest;
    void (async () => {
      try {
        const state = (await referenceStatuses(parsed.resultSetId, [candidate], true))[0];
        if (state && view.dialog.open && id === detailStatusRequest) {
          light.replaceChildren(referenceStatusIcons(state, candidate));
          if ((state.pack || state.archive === "cached") && view.status.textContent === "图片可复制或保存到项目。参考包已缓存时可直接复制提示词。") {
            view.status.textContent = "图片与参考包已在本地，可复制提示词交给 AI，或将参考保存到项目。";
          }
        }
      } catch { if (view.dialog.open && id === detailStatusRequest) { light.textContent = "?"; light.title = "本地状态暂时无法读取"; } }
    })();
  }
  refreshDetailState();
  return view;
}
function openGalleryDetail(parsed: SearchResult, candidate: Candidate, opener: HTMLButtonElement, offset = 0) {
  const view = openLocalDetail(parsed, candidate, opener, () => queueMicrotask(() => {
    if (!document.querySelector("dialog[open]") && page === "discover" && opener.isConnected) {
      opener.scrollIntoView?.({ block: "nearest" });
    }
  }));
  const currentIndex = parsed.candidates.indexOf(candidate);
  if (offset) {
    view.dialog.dataset.stepped = "true";
    shiftIn(view.dialog.querySelector<HTMLElement>(".detail-main")!, offset);
  }
  mountDetailNavigation(view.dialog, currentIndex, parsed.candidates.length, index => {
    if (page !== "discover" || !browsing.isShowing(parsed)) return;
    const next = parsed.candidates[index];
    const card = next && cardsById.get(next.candidateId);
    const nextOpener = card?.querySelector<HTMLButtonElement>(".preview-button");
    if (!next || !nextOpener) return;
    // Retire the old DOM and its candidate-bound callbacks first. The target
    // opens a fresh preview; a late receipt cannot become its save action.
    view.dialog.addEventListener("close", () => {
      if (page === "discover" && browsing.isShowing(parsed) && nextOpener.isConnected && !document.querySelector("dialog[open]")) {
        openGalleryDetail(parsed, next, nextOpener, index > currentIndex ? 8 : -8);
      }
    }, { once: true });
    view.dialog.close();
  });
}
function display(parsed: SearchResult) {
  browsing.show(parsed);
  cardsById = renderCandidateCards({ document, cards: el("cards"), empty: el("empty"), result: parsed, selectionPurpose: "复制绘图提示词", showDetailAction: false, showSelectionControl: false, selectedIds: browsing.selection,
    allowSelect: () => {
      if (browsing.selection.size < MAX_REFERENCE_BATCH) return true;
      notify(`一次最多选择 ${MAX_REFERENCE_BATCH} 张参考。`, true); return false;
    },
    onToggleSelect: (candidate, checked) => {
      browsing.setSelected(candidate, checked);
      refreshSelection();
    },
    onDetail: (candidate, _elements, opener) => openGalleryDetail(parsed, candidate, opener),
  });
  for (const candidate of parsed.candidates) {
    const card = cardsById.get(candidate.candidateId);
    card?.querySelector(".topline > div")?.append(favoriteButton(candidate, parsed.resultSetId));
    const facets = cardFacetChips({ document, candidate, onPick: (filter) => applyFacetFilter({ ...facetFilter, ...filter }) });
    if (facets.childElementCount) card?.querySelector(".content")?.append(facets);
    card?.append(tagUI.widget(candidate, { resultSetId: parsed.resultSetId, candidateId: candidate.candidateId }, candidate.title));
  }
  facetFilter = appliedFilter(parsed);
  renderFacets({ document, container: el("facets"), result: parsed, onChange: applyFacetFilter });
  const scope = [facetFilter.domain ? facetLabel("domain", facetFilter.domain) : "", facetFilter.familyGroup ? facetLabel("familyGroup", facetFilter.familyGroup) : ""].filter(Boolean).join(" · ");
  el("results-title").textContent = parsed.query ? `“${parsed.query}”的搜索结果` : scope || "参考图";
  el("results-count").textContent = `${parsed.pagination.total} 个结果`;
  refreshFilterControls();
  const filtered = Boolean(parsed.query || scope || el<HTMLSelectElement>("search-provider").value || el<HTMLSelectElement>("search-custom-tag").value);
  el("empty-heading").textContent = filtered ? "没有找到匹配的参考图" : "当前图库还没有参考图";
  const hasFilters = !button("clear-filters").hidden;
  button("reset-gallery").hidden = !filtered;
  button("reset-gallery").textContent = hasFilters ? (parsed.query ? "清除筛选，保留关键词" : "清除筛选") : "修改关键词";
  button("browse-all").hidden = !parsed.query;
  button("empty-import").hidden = filtered;
  el("gallery-error").hidden = true;
  const label = `第 ${parsed.pagination.pageIndex} / ${Math.max(1, Math.ceil(parsed.pagination.total / parsed.pagination.pageSize))} 页`;
  const prevDisabled = !browsing.previousPage;
  const nextDisabled = !parsed.pagination.nextCursor;
  document.querySelectorAll<HTMLElement>(".gallery-pagination").forEach((nav) => {
    nav.hidden = parsed.pagination.pageIndex <= 1 && !parsed.pagination.hasMore;
    const pageLabel = nav.querySelector(".page-label");
    const previous = nav.querySelector<HTMLButtonElement>(".page-previous");
    const next = nav.querySelector<HTMLButtonElement>(".page-next");
    if (pageLabel) pageLabel.textContent = label;
    if (previous) previous.disabled = prevDisabled;
    if (next) next.disabled = nextDisabled;
  });
  el("gallery-loading").hidden = true;
  refreshSelection();
  tagUI.prune();
  if (parsed.candidates.length) void run(() => refreshReferenceCards(parsed));
}
function readSearchPage(value: CallToolResult) {
  requireResult(value);
  const parsed = parseSearchResult(value.structuredContent, value._meta);
  if (!parsed) throw new Error("无法读取候选图片列表");
  return parsed;
}
function displayResult(value: CallToolResult) { display(readSearchPage(value)); }
function galleryArgs() {
  const provider = el<HTMLSelectElement>("search-provider").value;
  const customTag = el<HTMLSelectElement>("search-custom-tag").value;
  return { limit: LOCAL_GALLERY_PAGE_SIZE, thumbnailDelivery: "lazy", ...(provider ? { providerIds: [provider] } : {}), ...(customTag ? { customTag } : {}), ...facetFilter };
}
function refreshFilterControls() {
  const query = input("search-query").value.trim();
  const provider = el<HTMLSelectElement>("search-provider");
  const tags = el<HTMLSelectElement>("search-custom-tag");
  el("data-filter").hidden = !query;
  el("custom-tag-filter").hidden = tags.options.length <= 1;
  const labels = [provider.value && provider.selectedOptions[0]?.textContent, tags.value,
    facetFilter.domain && facetLabel("domain", facetFilter.domain),
    facetFilter.familyGroup && facetLabel("familyGroup", facetFilter.familyGroup),
    query && input("search-data").value.trim()].filter(Boolean);
  el("filter-summary").textContent = labels.length ? ` · ${labels.join("、")}` : "";
  button("clear-filters").hidden = !labels.length;
}
function resetFilters() {
  el<HTMLSelectElement>("search-provider").value = "";
  el<HTMLSelectElement>("search-custom-tag").value = "";
  input("search-data").value = "";
  facetFilter = {};
  refreshFilterControls();
}
function applyFacetFilter(filter: FacetFilter) {
  facetFilter = filter;
  void run(search);
}
async function search() {
  const request = ++galleryRequest;
  const query = input("search-query").value.trim();
  refreshFilterControls();
  el("gallery-error").hidden = true;
  el("empty").hidden = true;
  el("gallery-loading").hidden = el("cards").childElementCount > 0;
  el("results-count").textContent = "正在查找…";
  el("cards").setAttribute("aria-busy", "true");
  try {
    const response = await api("gallery", { ...galleryArgs(), ...(query && { query }),
      ...(query && input("search-data").value.trim() && { dataProfile: input("search-data").value.trim() }) });
    if (request === galleryRequest) displayResult(response);
  } catch (error) {
    if (request === galleryRequest) {
      el("results-count").textContent = browsing.current?.candidates.length ? "仍显示上次结果" : "";
      el("gallery-error-message").textContent = `图库未能加载：${formatUserNetworkError(error)}`;
      el("gallery-error").hidden = false;
    }
  } finally {
    if (request === galleryRequest) {
      el("gallery-loading").hidden = true;
      el("cards").setAttribute("aria-busy", "false");
    }
  }
}
const previewRequests = new WeakMap<HTMLDialogElement, AbortController>();
async function exactPreview(candidate: Candidate, resultSetId: string, view: DetailViewElements, copy: HTMLButtonElement, onLoaded: () => void) {
  if (!view.dialog.open) return;
  previewRequests.get(view.dialog)?.abort();
  const controller = new AbortController();
  previewRequests.set(view.dialog, controller);
  const active = () => view.dialog.open && !controller.signal.aborted;
  let url: string | undefined;
  const dispose = () => { if (url?.startsWith("blob:")) URL.revokeObjectURL(url); url = undefined; };
  controller.signal.addEventListener("abort", dispose, { once: true });
  view.dialog.addEventListener("close", () => controller.abort(), { once: true });
  const disable = () => {
    copy.disabled = true; copy.dataset.ready = "false";
    view.confirmButton.disabled = true; view.confirmButton.onclick = null;
  };
  disable();
  try {
    const response = requireResult(await api("preview", { resultSetId, providerId: candidate.providerId, exactSelector: candidate.exactSelector, delivery: "url" }, controller.signal));
    const preview = details(response);
    if (!active()) return;
    if (typeof preview.previewChallenge !== "string" || !preview.previewChallenge) throw new Error("精确预览缺少确认凭据");
    // Only legacy responses without a URL can use inline bytes. Never fall back on failed verification.
    const transport = preview.previewUrl === undefined ? await inlineExactImage(response) : await fetchExactImage(preview, controller.signal);
    if (!active()) return;
    const { sha256 } = transport;
    url = "blob" in transport ? URL.createObjectURL(transport.blob) : transport.url;
    const image = mountExactPreviewImage({ document, elements: view, dataUrl: url, alt: candidate.title,
      onLoaded: () => {
        if (!active() || !image.complete || !image.naturalWidth || !image.naturalHeight || image.parentNode !== view.preview) { disable(); return; }
        copy.disabled = false; copy.dataset.ready = "true";
        view.confirmButton.disabled = false;
        view.status.textContent = "图片可复制或保存到项目。参考包已缓存时可直接复制提示词。";
        onLoaded();
        view.confirmButton.onclick = () => void run(async () => {
          if (!active() || !url || image.parentNode !== view.preview || copy.dataset.ready !== "true") return;
          view.confirmButton.disabled = true;
          try {
            const confirmed = requireResult(await api("confirm", { previewChallenge: preview.previewChallenge, displayedImageSha256: sha256, imageLoaded: true, confirmedBy: "user" }));
            if (!active()) return;
            pendingMaterialize = { candidate, receipt: String(details(confirmed).previewReceipt), resultSetId };
            view.dialog.close();
            const localOnly = candidate.exactSelector.kind === "local-published.v1";
            input("allow-network").disabled = localOnly;
            input("allow-network").closest("label")!.hidden = localOnly;
            openLockedModal(dialog("materialize-dialog"));
          } finally { if (active() && url) view.confirmButton.disabled = false; }
        });
      },
      onError: () => { disable(); dispose(); view.status.textContent = "图片加载失败，无法确认。"; },
    });
  } catch (error) {
    dispose();
    if (active()) {
      disable();
      view.preview.classList.remove("detail-preview-pending");
      view.preview.querySelector("p")?.remove();
      view.status.textContent = `无法加载精确图片：${formatUserNetworkError(error)}`;
    }
  }
}
function planLine(label: string, value: unknown) {
  if (value === undefined || value === null || value === "") return;
  const line = node("div", undefined, "plan-line");
  line.append(node("strong", label), node("span", typeof value === "string" ? value : JSON.stringify(value)));
  el("plan-summary").append(line);
}
function reviewPlan(
  title: string, response: CallToolResult, command: string, expected: Record<string, unknown>, afterWrite: () => void | Promise<void>, displayTitle?: string,
) {
  if (dialog("plan-dialog").open) throw new Error("有另一项操作正在确认。请关闭后重新生成需要的计划。");
  const data = details(requireResult(response));
  const plan = record(data.plan);
  if (typeof plan.planDigest !== "string") throw new Error(String(record(data.envelope).summary ?? "没有生成可执行的计划"));
  el("plan-title").textContent = title;
  el("plan-summary").replaceChildren();
  button("plan-apply").textContent = `确认：${title}`;
  button("plan-apply").disabled = false;
  button("plan-cancel").textContent = "取消";
  el("plan-feedback").textContent = "";
  const content = record(plan.content);
  planLine("资产名称", displayTitle || content.title || plan.templateId);
  if (command === "figure_library_apply_working_revision" && Array.isArray(content.assets)) {
    const assets = records(content.assets);
    planLine("本次草稿", `图片 ${assets.filter(asset => asset.role === "visual").length} 张，代码 ${assets.filter(asset => asset.role === "code").length} 份`);
    if (content.language && content.language !== "none") planLine("代码语言", content.language);
    planLine("执行", "仅保存文件，不运行代码。");
  }
  planLine("图库来源", plan.providerId);
  planLine("清单地址", plan.manifestUrl);
  planLine("目标目录", plan.target ?? plan.libraryDirectory ?? plan.workspaceDirectory ?? plan.directory);
  planLine("网络下载", plan.allowNetwork === undefined ? undefined : plan.allowNetwork ? "允许下载所选固定版本" : "仅使用本地内容");
  if (command === "figure_library_apply_publish_working_revision") planLine("发布后", "这个版本不可修改；以后仍可编辑草稿，另发新版。");
  if (command === "figure_library_apply_bind_global" && "expectedTargetMarkerDigest" in plan) {
    planLine("目录检查", plan.expectedTargetMarkerDigest ? "已识别为现有图库。确认后将使用这个图库。" :
      "确认后在此登记图库，不会搬移其他目录中的资产。");
  }
  if (command === "figure_library_apply_discard_working_revision") planLine("影响", "当前未发布的修改将被丢弃，已发布版本不受影响。");
  const review = record(data.reviewSummary);
  for (const warning of records(review.warnings)) planLine("注意事项", warning.message);
  el("plan-json").textContent = JSON.stringify(data, null, 2);
  const args = { ...expected, planDigest: plan.planDigest, operationId: crypto.randomUUID() };
  planAction = { write: () => call(command, args, true), afterWrite };
  openLockedModal(dialog("plan-dialog"));
  button("plan-cancel").focus();
}
let clientVersion = "";
interface Bootstrap { version: string; canShutdown: boolean; status: CallToolResult; sources: CallToolResult; customTags: CustomTagSnapshot; favorites: { items: unknown[] } }
async function bootstrapSnapshot(): Promise<Bootstrap> {
  let snapshot: Partial<Bootstrap> = {};
  try { snapshot = await api<Partial<Bootstrap>>("bootstrap"); }
  catch (error) { if (!(error instanceof LocalHttpError && error.status === 404)) throw error; }
  // Older local adapters may implement only part of bootstrap. Fetch only missing sections;
  // authorization failures and failed service results must not trigger retries through another route.
  const [state, status, sources, customTags, favorites] = await Promise.all([
    snapshot.version === undefined || snapshot.canShutdown === undefined ? api<Pick<Bootstrap, "version" | "canShutdown">>("state") : undefined,
    snapshot.status ?? call("figure_library_source_status"), snapshot.sources ?? call("figure_library_list_provider_sources"),
    snapshot.customTags ?? api<CustomTagSnapshot>("custom-tags"), snapshot.favorites ?? api<Bootstrap["favorites"]>("favorites"),
  ]);
  return { version: snapshot.version ?? state?.version ?? "", canShutdown: snapshot.canShutdown ?? state?.canShutdown ?? false, status, sources, customTags, favorites };
}
async function loadBootstrap() {
  if (bootstrapped) return;
  if (bootstrapPromise) return bootstrapPromise;
  const id = statusGeneration;
  const tagsAtStart = tagUI.generation, favoritesAtStart = favoriteRevision;
  bootstrapPromise = bootstrapSnapshot().then(state => {
    if (stopped || id !== statusGeneration) return;
    const data = details(requireResult(state.status));
    const library = record(data.library), workspace = record(data.workspace);
    const setup = record(data.setup);
    updateBinding("library", library.directorySource === "legacy-default" ? "" : String(library.root ?? ""), library.directorySource, setup.libraryBound === true);
    updateBinding("workspace", String(workspace.root ?? ""), workspace.directorySource, setup.workspaceBound === true);
    el("setup-banner").dataset.needsLibrary = String(setup.libraryBound === false);
    updateSetupBanner();
    canShutdown = state.canShutdown; button("shutdown").hidden = !canShutdown;
    clientVersion = state.version;
    el("connection-state").textContent = `本地服务 · ${clientVersion}`;
    sourceRows = listedSources(details(requireResult(state.sources)));
    renderSearchProviders(sourceRows);
    if (tagsAtStart === tagUI.generation) { tagUI.apply(state.customTags); refreshFilterControls(); }
    if (favoritesAtStart === favoriteRevision) setFavorites(state.favorites);
    bootstrapped = true;
  }).finally(() => { if (id === statusGeneration) bootstrapPromise = undefined; });
  return bootstrapPromise;
}
let statusGeneration = 0;
let networkLoaded = false;
let networkPromise: Promise<void> | undefined;
async function loadStatus(force = false) {
  if (force) {
    ++statusGeneration;
    statusLoaded = networkLoaded = bootstrapped = false;
    statusPromise = networkPromise = bootstrapPromise = undefined;
    await loadBootstrap();
  }
  const id = statusGeneration;
  if (page !== "settings" && page !== "galleries") return;
  if (!statusLoaded && !statusPromise) statusPromise = refreshCacheStatus(id).finally(() => { if (id === statusGeneration) statusPromise = undefined; });
  if (page === "settings" && !networkLoaded && !networkPromise) networkPromise = refreshNetworkStatus(id).finally(() => { if (id === statusGeneration) networkPromise = undefined; });
  await Promise.all([statusPromise, networkPromise]);
}
const refreshProxySettings = mountProxySettings(document, api);
async function refreshNetworkStatus(id: number) {
  await refreshProxySettings();
  if (!stopped && id === statusGeneration) networkLoaded = true;
}
async function refreshCacheStatus(id: number) {
  const [cache, cacheStatus] = await Promise.all([
    api<Record<string, unknown>>("preview-cache"), api<{ providers: Record<string, Record<string, unknown>> }>("gallery-cache/status"),
  ]);
  if (stopped || id !== statusGeneration) return;
  galleryCacheStatuses = cacheStatus.providers ?? {};
  el("preview-cache-directory").textContent = String(cache.directory ?? "");
  const cacheBytes = Number(cache.bytes ?? 0);
  const cacheCount = Number(cache.fileCount ?? 0);
  button("clear-cache").hidden = cacheCount <= 0;
  button("copy-cache-path").hidden = !cache.directory;
  cacheGalleries = records(cache.galleries);
  el("preview-cache-summary").textContent = cache.exists === true && cacheCount > 0
    ? `已缓存 ${cacheCount} 张图片 · ${formatBytes(cacheBytes)}`
    : cache.exists === true
      ? "缓存目录已创建，当前没有图片。"
      : "尚未缓存在线预览图。请前往「连接外部图库」选择图库并点击「缓存图片」；也可以在搜索或精确预览时按需缓存。";
  renderPreviewCacheGalleries(cacheGalleries);
  renderProviderSources(sourceRows);
  refreshSelection();
  statusLoaded = true;
}
function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, bytes | 0)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function cacheGallery(providerId: string) {
  return cacheGalleries.find((gallery) => String(gallery.providerId) === providerId);
}
function galleryCacheLabel(gallery: Record<string, unknown>) {
  const declared = Number(gallery.declared ?? 0);
  const cached = Number(gallery.cached ?? 0);
  const missing = galleryMissingCount(gallery);
  if (declared === 0) return "没有可下载的预览图";
  if (missing <= 0) return `已缓存 ${cached} / ${declared} 张 · ${formatBytes(Number(gallery.bytesCached ?? 0))}`;
  return `可下载 ${declared} 张 · 已缓存 ${cached} 张 · 约 ${formatBytes(Number(gallery.bytesDeclared ?? 0))}`;
}
function prefetchConfirmMessage(sourceLabel: string, gallery: Record<string, unknown> | undefined) {
  const declared = Number(gallery?.declared ?? 0);
  const cached = Number(gallery?.cached ?? 0);
  const missing = galleryMissingCount(gallery);
  const bytes = Number(gallery?.bytesDeclared ?? 0);
  if (cached > 0 && missing > 0) {
    return `继续缓存「${sourceLabel}」剩余的 ${missing} 张预览图？已缓存的 ${cached} 张会跳过，不会执行代码。`;
  }
  return `缓存「${sourceLabel}」的 ${declared} 张预览图（约 ${formatBytes(bytes)}）？只下载该图库的固定图片，不会执行代码。`;
}
async function prefetchGallery(providerId: string, sourceLabel: string, gallery: Record<string, unknown> | undefined) {
  if (["org.figureya.module", "io.github.jarxunlai.personal-figures"].includes(providerId)) {
    await manageGalleryCache(providerId, sourceLabel, "images");
    return;
  }
  if (!window.confirm(prefetchConfirmMessage(sourceLabel, gallery))) return;
  const result = await api<Record<string, unknown>>("preview-cache", { action: "prefetch", providerId });
  const prefetch = record(result.prefetch);
  const failed = Number(prefetch.failed ?? 0);
  if (failed > 0) failedPrefetchIds.add(providerId);
  else failedPrefetchIds.delete(providerId);
  if (Array.isArray(result.galleries)) cacheGalleries = records(result.galleries);
  await loadStatus(true);
  const downloaded = Number(prefetch.downloaded ?? 0);
  const already = Number(prefetch.alreadyCached ?? 0);
  notify(failed > 0
    ? `「${sourceLabel}」已下载 ${downloaded} 张，已有 ${already} 张，失败 ${failed} 张。可检查系统代理后重试。`
    : downloaded > 0
      ? `「${sourceLabel}」已缓存 ${downloaded + already} 张预览图。`
      : `「${sourceLabel}」的预览图已在缓存中。`);
}
function appendPrefetchAction(target: HTMLElement, providerId: string, sourceLabel: string, gallery: Record<string, unknown> | undefined, quiet = false) {
  const label = prefetchButtonLabel(gallery, failedPrefetchIds.has(providerId));
  if (!label) return false;
  target.append(action(label, () => prefetchGallery(providerId, sourceLabel, gallery ?? cacheGallery(providerId)), quiet));
  return true;
}
function renderPreviewCacheGalleries(galleries: Array<Record<string, unknown>>) {
  const target = el("preview-cache-galleries");
  target.replaceChildren();
  if (!galleries.length) {
    target.append(node("p", "当前安装已包含图库图片，或尚未出现可下载清单。轻量安装包里的 FigureYa 与 Open Figure 需要在这里按图库下载。"));
    return;
  }
  for (const gallery of galleries) {
    const providerId = String(gallery.providerId ?? "");
    const label = String(gallery.sourceLabel ?? providerId);
    const row = node("article", undefined, "cache-gallery");
    const info = node("div");
    info.append(node("h3", label), node("p", galleryCacheLabel(gallery)));
    row.append(info);
    if (!appendPrefetchAction(row, providerId, label, gallery, true)) row.append(node("p", "已缓存"));
    target.append(row);
  }
}
function listedSources(providerData: Record<string, unknown>) {
  const result = record(providerData.result);
  return records(result.sources ?? providerData.sources ?? providerData.providers);
}
function sourceKindLabel(source: Record<string, unknown>) {
  const kind = String(source.sourceKind ?? "");
  if (kind === "local-published") return "本机已发布";
  if (kind === "figureya") return "内置 FigureYa";
  if (kind === "official-signed-overlay") return "官方频道";
  if (kind === "signed-personal") return "个人来源";
  if (source.frozen === true) return "冻结兼容";
  if (source.bundled === true) return "内置";
  return kind || "来源";
}
function sourceAddress(source: Record<string, unknown>) {
  const details = record(source.details);
  return String(source.manifestUrl ?? details.manifestUrl ?? "");
}
function sourceHealth(source: Record<string, unknown>) {
  if (source.enabled === false) return "未启用";
  const health = String(source.health ?? "ready");
  if (health === "ready") return "可用";
  if (health === "degraded") return "降级";
  if (health === "corrupt") return "损坏";
  return health;
}
function renderSearchProviders(sources: Array<Record<string, unknown>>) {
  const picker = el<HTMLSelectElement>("search-provider");
  const current = picker.value;
  picker.replaceChildren();
  const all = node("option", "全部默认来源") as HTMLOptionElement;
  all.value = "";
  picker.append(all);
  for (const source of sources) {
    if (source.enabled === false) continue;
    const option = node("option", String(source.sourceLabel ?? source.providerId)) as HTMLOptionElement;
    option.value = String(source.providerId);
    picker.append(option);
  }
  if ([...picker.options].some((option) => option.value === current)) picker.value = current;
}
async function manageGalleryCache(providerId: string, sourceLabel: string, mode: "images" | "code" | "update") {
  const { plan } = await api<{ plan: { planDigest: string; images: number; archives: number; imageDirectory: string; codeDirectory: string } }>("gallery-cache/plan", { providerId, mode });
  const modal = node("dialog", undefined, "local-dialog");
  const title = galleryCacheActionLabel(mode);
  modal.append(node("h2", `${sourceLabel} · ${title}`), node("p", `将校验并准备 ${plan.images} 张预览图、${plan.archives} 个固定版本参考包。已有且校验通过的参考包会复用。不会执行代码，也不会自动切换目录版本。`));
  modal.append(node("p", `预览图：${plan.imageDirectory}`), node("p", `参考包：${plan.codeDirectory}`));
  const status = node("p", "确认后在后台联网获取缺失文件，可继续浏览，右下角显示任务进度。");
  status.setAttribute("role", "status");
  const close = action("取消", async () => modal.close(), true);
  let busy = false;
  const confirm = action("确认并后台缓存", async () => {
    busy = true; close.disabled = true; status.textContent = "正在启动后台任务…";
    try {
      await api("gallery-cache/start", { planDigest: plan.planDigest, confirmedBy: "user" });
      modal.close();
      notify(`「${sourceLabel}」正在后台${title}，可在右下角查看进度。`);
      await refreshCacheTasks(true);
    } catch (error) { status.textContent = String(error); }
    finally { busy = false; close.disabled = false; }
  });
  modal.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  modal.addEventListener("close", () => modal.remove());
  const controls = node("div", undefined, "dialog-actions"); controls.append(close, confirm);
  modal.append(status, controls); document.body.append(modal); openLockedModal(modal);
}
function renderProviderSources(sources: Array<Record<string, unknown>>) {
  const target = el("provider-list");
  target.replaceChildren();
  const external = sources.filter((source) => source.providerId !== "org.scientificfigurelibrary.local" && source.sourceKind !== "local-published");
  if (!external.length) {
    target.append(node("p", "尚未列出外部图库。绑定本机目录后可查看内置图库，也可添加已签名图库。"));
    return;
  }
  for (const source of external) {
    const providerId = String(source.providerId ?? "");
    const personal = source.sourceKind === "signed-personal";
    const official = source.sourceKind === "official-signed-overlay";
    const card = node("article", undefined, "provider-source");
    card.append(node("h3", String(source.sourceLabel ?? providerId)));
    card.append(node("p", `${sourceKindLabel(source)} · ${sourceHealth(source)}${source.templateCount === undefined ? "" : ` · ${String(source.templateCount)} 个模板`}`));
    card.append(node("p", `图库 ID：${providerId}`));
    const address = sourceAddress(source);
    card.append(node("p", address ? `清单地址：${address}` : official || personal ? "清单地址未返回" : "安装包内置目录"));
    if (source.enabled === false) card.append(node("p", "已从普通搜索中移除，可恢复。"));
    else if (source.includeInDefaultSearch === true) card.append(node("p", "已加入默认搜索"));
    else card.append(node("p", "不参与默认搜索"));
    const autoRefresh = source.autoRefreshEnabled === true || record(source.details).autoRefreshEnabled === true;
    if (official && autoRefresh && source.enabled !== false) card.append(node("p", "官方频道自动刷新已开启"));
    const gallery = cacheGallery(providerId);
    if (gallery) card.append(node("p", galleryCacheLabel(gallery)));
    const cacheStatus = galleryCacheStatuses[providerId];
    if (cacheStatus) {
      const task = record(cacheStatus.task);
      const state = String(task.state ?? "");
      const suffix = state ? ` · ${state === "running" ? "后台缓存中" : state === "completed" ? "最近任务已完成" : "最近任务失败"}` : "";
      const cachedAt = typeof cacheStatus.lastCachedAt === "string" ? ` · 最近缓存 ${new Date(cacheStatus.lastCachedAt).toLocaleString()}` : "";
      card.append(node("p", `缓存状态：预览图 ${Number(cacheStatus.imageFiles ?? 0)} 个文件 · 参考包 ${Number(cacheStatus.codeFiles ?? 0)} 个${cachedAt}${suffix}`));
    }
    const actions = node("div", undefined, "provider-actions");
    if (["org.figureya.module", "io.github.jarxunlai.personal-figures"].includes(providerId)) {
      for (const mode of ["images", "code", "update"] as const) {
        actions.append(action(galleryCacheActionLabel(mode), () => manageGalleryCache(providerId, String(source.sourceLabel ?? providerId), mode), true));
      }
      card.append(node("p", "可分别在后台准备预览图和参考包；更新缓存会校验并补齐当前目录版本。"));
    } else appendPrefetchAction(actions, providerId, String(source.sourceLabel ?? providerId), gallery);
    if (personal) {
      actions.append(action("检查更新", () => changeProvider("检查图库更新", { action: "update", providerId }), true));
      actions.append(action(source.includeInDefaultSearch === true ? "移出默认搜索" : "加入默认搜索", () => changeProvider("更改默认搜索", { action: "configure", providerId, includeInDefaultSearch: source.includeInDefaultSearch !== true }), true));
      const replace = node("div", undefined, "provider-replace");
      const url = node("input") as HTMLInputElement;
      url.placeholder = "新的签名清单 HTTPS 地址";
      url.value = address;
      replace.append(url, action("更换地址", async () => {
        const manifestUrl = url.value.trim();
        if (!manifestUrl) throw new Error("请填写新的清单地址");
        await changeProvider("更换图库地址", { action: "configure", providerId, manifestUrl });
      }, true));
      card.append(replace);
    } else if (official && source.enabled !== false) {
      actions.append(action("检查更新", () => changeProvider("检查官方 Open Figure Modules", { action: "update", providerId }), true));
      actions.append(action(autoRefresh ? "关闭自动刷新" : "开启自动刷新", () => changeProvider("更改官方自动刷新", { action: "configure", providerId, autoRefresh: !autoRefresh }), true));
    }
    if (source.enabled === false && !personal) {
      actions.append(action("恢复", () => changeProvider("恢复图库", { action: "configure", providerId, enabled: true }), true));
    } else {
      actions.append(action("删除", async () => {
        const message = personal
          ? `删除 ${String(source.sourceLabel ?? providerId)}？这会取消注册，不会删除已下载快照或已物化项目。`
          : `移除 ${String(source.sourceLabel ?? providerId)}？普通搜索将不再包含它。安装文件仍保留，可随时恢复。已物化模板不受影响。`;
        if (!window.confirm(message)) return;
        await changeProvider(personal ? "删除图库" : "移除图库", { action: "remove", providerId });
      }, true));
    }
    if (actions.childNodes.length) card.append(actions);
    target.append(card);
  }
}
async function changeProvider(title: string, args: Record<string, unknown>) {
  const planned = await call("figure_library_plan_provider_source_change", args);
  const data = details(planned);
  const envelope = record(data.envelope);
  if (envelope.outcome === "ok") {
    notify(String(envelope.summary ?? "来源已是最新，无需 Apply。"));
    await loadStatus(true);
    return;
  }
  reviewPlan(title, planned, "figure_library_apply_provider_source_change", { expectedAction: args.action, expectedProviderId: args.expectedProviderId ?? args.providerId }, async () => {
    notify("来源配置已更新。");
  });
}
type BindingKind = "library" | "workspace";
function bindingChanged(kind: BindingKind) {
  const field = input(kind + "-directory");
  form(kind + "-binding-form").querySelector<HTMLButtonElement>('button[type="submit"]')!.hidden =
    field.readOnly || !field.value.trim() || (field.dataset.bound === "true" && field.value.trim() === field.defaultValue);
}
function updateBinding(kind: BindingKind, saved: string, source: unknown, bound: boolean) {
  const field = input(kind + "-directory");
  syncSavedDirectory(field, saved);
  const fixed = source === "FIGURE_LIBRARY_DIR" || source === "FIGURE_WORKSPACE_DIR" || source === "argument";
  field.readOnly = fixed;
  field.dataset.bound = String(bound);
  button("pick-" + kind + "-directory").hidden = fixed;
  el(kind + "-binding-state").textContent = fixed ? (bound ? "位置由启动配置指定。" : "启动配置指定的目录不可用，请检查目录后重新启动。") : bound ? "已设置" : saved ? "之前保存的目录不可用，请检查位置。" : "尚未设置";
  bindingChanged(kind);
}
async function bindDirectory(kind: BindingKind) {
  const directory = input(kind + "-directory").value.trim();
  const global = kind === "library";
  const scope = global ? "global" : "workspace";
  const planned = await call("figure_library_plan_bind_" + scope, global ? { libraryDirectory: directory, migrationMode: "none" } : { workspaceDirectory: directory });
  reviewPlan(global ? "使用这个图库位置" : "使用这个工作区", planned, "figure_library_apply_bind_" + scope, {}, async () => {
    const field = input(kind + "-directory");
    if (field.value.trim() === directory) field.defaultValue = field.value;
    notify(global ? "图库位置已保存。" : "工作区位置已保存。");
  });
}
let libraryLayout = "gallery";
try { libraryLayout = localStorage.getItem("sfl-library-layout") === "list" ? "list" : "gallery"; } catch { /* Storage may be unavailable. */ }
function applyLibraryLayout() {
  if (el("library-items").dataset.layout && el("library-items").dataset.layout !== libraryLayout) shiftIn(el("library-items"));
  el("library-items").dataset.layout = libraryLayout;
  button("library-gallery").setAttribute("aria-pressed", String(libraryLayout === "gallery"));
  button("library-list").setAttribute("aria-pressed", String(libraryLayout === "list"));
  if (libraryLayout === "gallery") el("library-items").querySelectorAll<HTMLElement>(".library-preview[data-pending]").forEach(mountLibraryThumbnail);
}
for (const layout of ["gallery", "list"]) button(`library-${layout}`).onclick = () => {
  libraryLayout = layout;
  try { localStorage.setItem("sfl-library-layout", layout); } catch { /* Keep the current session usable. */ }
  applyLibraryLayout();
};
// Thumbnails are exact-content URLs with immutable caching, so the browser reuses them across visits.
function mountLibraryThumbnail(preview: HTMLElement) {
  if (!preview.dataset.pending || !preview.dataset.thumbnail) return;
  delete preview.dataset.pending;
  const image = node("img"); image.loading = "lazy"; image.decoding = "async";
  image.alt = preview.getAttribute("aria-label")?.replace(/^查看 /u, "") ?? "";
  image.onerror = () => { preview.textContent = "图片无法显示，点击查看与管理"; };
  preview.replaceChildren(image);
  cardImage(image, preview.dataset.thumbnail, preview.dataset.thumbnail);
}
async function loadLibrary(refreshTags = true) {
  const id = ++libraryRequest;
  const customTag = el<HTMLSelectElement>("library-custom-tag").value;
  const [response] = await Promise.all([api("library"), refreshTags ? refreshCustomTags() : undefined]);
  if (id !== libraryRequest) return;
  const items = records(details(requireResult(response)).items).filter(item => !customTag || tagUI.tagsFor({ providerId: LOCAL_TAG_PROVIDER, templateId: String(item.templateId) }).includes(customTag));
  const target = el("library-items");
  target.replaceChildren();
  tagUI.prune();
  applyLibraryLayout();
  if (!items.length) { target.append(node("div", customTag ? "没有符合此自定义标签的图片。" : "我的图库还没有资产。用「创建参考图」收入图片和代码。", "local-empty")); return; }
  for (const item of items) {
    const row = node("article", undefined, "library-row");
    const info = node("div");
    info.className = "library-info";
    info.append(node("h3", String(item.title)), node("p", item.workingHead ? "有待审阅草稿" : "已发布"));
    const preview = action("加载预览…", () => showLibraryDetail(String(item.templateId)), true);
    preview.classList.add("library-preview");
    preview.setAttribute("aria-label", `查看 ${String(item.title)}`);
    preview.dataset.templateId = String(item.templateId);
    if (item.previewAvailable === false) preview.textContent = "暂无预览图片";
    else {
      preview.dataset.pending = "true";
      preview.dataset.thumbnail = `/api/library-thumb?${new URLSearchParams({ templateId: String(item.templateId), revisionId: String(item.revisionId), contentDigest: String(item.contentDigest) })}`;
    }
    info.append(tagUI.widget({ providerId: LOCAL_TAG_PROVIDER, templateId: String(item.templateId) }, { templateId: String(item.templateId) }, String(item.title)));
    row.append(preview, info, action("查看与管理", () => showLibraryDetail(String(item.templateId))));
    target.append(row);
    if (libraryLayout === "gallery" && preview.dataset.pending) mountLibraryThumbnail(preview);
  }
}
async function showLibraryDetail(templateId: string) {
  const response = await call("figure_library_review_open", { templateId });
  const data = details(response);
  const content = record(data.workingContent ?? data.publishedContent);
  const modal = node("dialog", undefined, "local-dialog");
  const close = action("关闭", async () => modal.close(), true);
  modal.append(close, node("h2", String(content.title)), renderMarkdown(document, String(content.description ?? ""), async (url) => safeLink(url)));
  if (content.primaryPreview) {
    const asset = requireResult(await api("asset", { templateId, revisionId: content.revisionId, contentDigest: content.contentDigest, logicalPath: content.primaryPreview }));
    const assetData = details(asset);
    const image = node("img");
    image.src = `data:${String(assetData.mimeType)};base64,${String(assetData.data)}`;
    image.alt = String(content.title);
    image.style.maxWidth = "100%";
    modal.append(image);
  }
  modal.append(tagUI.widget({ providerId: LOCAL_TAG_PROVIDER, templateId }, { templateId }, String(content.title)));
  const review = record(data.workingReview ?? data.publishedReview);
  for (const finding of [...records(review.validationErrors), ...records(review.blockingGates), ...records(review.warnings)]) modal.append(node("p", String(finding.message)));
  for (const asset of records(content.assets).filter((item) => item.role === "code")) {
    const path = String(asset.logicalPath);
    const preview = node("pre");
    preview.hidden = true;
    const toggle = action(`查看代码：${path}`, async () => {
      if (!preview.hidden) {
        preview.hidden = true;
      } else {
        if (!preview.hasAttribute("data-loaded")) {
          const response = requireResult(await api("asset", { templateId, revisionId: content.revisionId, contentDigest: content.contentDigest, logicalPath: path }));
          const raw = Uint8Array.from(atob(String(details(response).data)), char => char.charCodeAt(0));
          preview.textContent = new TextDecoder().decode(raw);
          preview.dataset.loaded = "true";
        }
        preview.hidden = false;
      }
      toggle.setAttribute("aria-expanded", String(!preview.hidden));
      toggle.textContent = `${preview.hidden ? "查看" : "收起"}代码：${path}`;
    }, true);
    toggle.setAttribute("aria-expanded", "false");
    modal.append(toggle, preview);
  }
  const actions = node("div", undefined, "dialog-actions");
  actions.append(action("更新图片与代码", async () => {
    if (form("import-form").querySelector<HTMLInputElement>('[name="title"]')!.value || form("import-form").querySelector<HTMLInputElement>('[name="image"]')!.files?.length) {
      if (!window.confirm("打开这份参考图进行更新？当前还未提交的表单将被替换。")) return;
    }
    form("import-form").reset();
    editingTemplateId = templateId;
    el("import-mode").textContent = `正在更新「${String(content.title)}」。选择本次完整的图片与代码；之前发布的版本会保留。`;
    button("cancel-import-edit").hidden = false;
    for (const key of ["title", "description", "application", "dataProfile", "license", "language"]) {
      const field = form("import-form").elements.namedItem(key) as HTMLInputElement | null;
      if (field) field.value = String(content[key] ?? "");
    }
    modal.close();
    (form("import-form").elements.namedItem("tags") as HTMLInputElement).value = Array.isArray(content.tags) ? content.tags.join(", ") : "";
    await showPage("import");
  }, true));
  if (data.workingContent) {
    actions.append(action("发布草稿", async () => {
      const planned = await call("figure_library_plan_publish_working_revision", { templateId });
      const plan = record(details(planned).plan);
      modal.close();
      reviewPlan("发布为不可变版本", planned, "figure_library_apply_publish_working_revision", { expectedTemplateId: templateId, expectedSeriesDigest: plan.expectedSeriesDigest }, async () => {
        await loadLibrary();
        notify("已发布，普通搜索可以检索到这个版本。");
      }, String(content.title ?? ""));
    }));
    actions.append(action("丢弃草稿", async () => {
      const planned = await call("figure_library_plan_discard_working_revision", { templateId });
      const plan = record(details(planned).plan);
      modal.close();
      reviewPlan("丢弃当前草稿", planned, "figure_library_apply_discard_working_revision", { expectedTemplateId: templateId, expectedSeriesDigest: plan.expectedSeriesDigest }, async () => {
        await loadLibrary();
      }, String(content.title ?? ""));
    }, true));
  }
  const history = node("details");
  history.append(node("summary", "查看版本历史与审阅记录"), node("pre", JSON.stringify(data.history, null, 2)));
  modal.append(history, actions);
  modal.addEventListener("close", () => modal.remove());
  document.body.append(modal);
  openLockedModal(modal);
}
mountImportFiles(form("import-form"));
function resetImport() {
  editingTemplateId = undefined;
  form("import-form").reset();
  el("import-mode").textContent = "先选一张图，可附上对应代码。保存后是草稿，不会执行代码。";
  button("cancel-import-edit").hidden = true;
  if (page === "import") el("page-title").textContent = titles.import;
}
button("cancel-import-edit").onclick = () => {
  if (window.confirm("取消这次更新？表单中尚未保存的内容将被清空，图库中的版本不会改变。")) resetImport();
};
// A replacement, reset, edit or navigation invalidates any unfinished uploads/plan for the old draft.
for (const event of ["input", "change", "reset"]) form("import-form").addEventListener(event, () => { importRevision++; });
async function importAsset() {
  const revision = ++importRevision, templateId = editingTemplateId;
  const stillCurrent = () => importRevision === revision && page === "import";
  const fields = new FormData(form("import-form"));
  const image = fields.get("image");
  const code = fields.get("code");
  if (!(image instanceof File) || !image.size || fields.get("confirmed") !== "on") throw new Error("请选择图片并确认资产边界与关联");
  const imagePath = await upload(image);
  if (!stillCurrent()) return;
  const codePath = code instanceof File && code.size ? await upload(code) : undefined;
  if (!stillCurrent()) return;
  const language = codePath ? String(fields.get("language") || "") : "";
  const planned = await call("figure_library_plan_working_revision", {
    mode: templateId ? "update" : "create", ...(templateId ? { templateId: templateId } : {}),
    title: fields.get("title"), description: fields.get("description"), application: fields.get("application"),
    dataProfile: fields.get("dataProfile"), license: fields.get("license"), ...(language ? { language } : {}),
    tags: String(fields.get("tags") ?? "").split(/[,，]/u).map((tag) => tag.trim()).filter(Boolean),
    assetKind: codePath ? "plot_template" : "visual_reference", codeStatus: codePath ? "scaffold" : "none", executionStatus: "not_run",
    visualAssets: [{ assetId: "reference", sourcePath: imagePath, visualRole: "source_reference" }],
    codeAssets: codePath ? [{ assetId: "code", sourcePath: codePath, codeOrigin: "user_supplied", ...(language ? { language } : {}) }] : [],
    ...(codePath ? { canonicalCodeAssetId: "code", figureCodeLinks: [{ visualAssetId: "reference", codeAssetIds: ["code"], relationship: "user_supplied_pair", confirmedBy: "user", evidence: "用户在本地客户端提供图片与代码并明确确认关联。" }] } : {}),
    confirmations: { createOrUpdate: true, figureUnitBoundary: true, multiImageGrouping: true, primaryPreview: true, assetKind: true, canonicalImplementation: true, codeRelationships: true, codeOrigin: true, executionClaim: true, duplicateDecision: templateId ? "update_exact" : "create_new" },
  });
  if (!stillCurrent()) return;
  const plan = record(details(planned).plan);
  reviewPlan(templateId ? "更新参考图" : "创建参考图", planned, "figure_library_apply_working_revision", { expectedAction: plan.action, expectedTemplateId: plan.templateId, expectedSeriesDigest: plan.expectedSeriesDigest }, async () => {
    if (stillCurrent()) {
      resetImport();
      await showPage("library");
    }
    notify("资产已保存为草稿。审阅后可发布为可检索版本。");
  });
}

for (const control of document.querySelectorAll<HTMLButtonElement>("button[data-page]")) control.addEventListener("click", () => void run(() => showPage(control.dataset.page!)));
form("search-form").addEventListener("submit", (event) => { event.preventDefault(); void run(search); });
for (const field of [input("search-query"), input("search-data")]) field.addEventListener("input", refreshFilterControls);
input("search-query").addEventListener("input", () => {
  if (!input("search-query").value.trim() && (browsing.current?.query || el("cards").getAttribute("aria-busy") === "true")) void run(search);
});
button("clear-filters").onclick = () => { resetFilters(); void run(search); };
button("reset-gallery").onclick = () => {
  const query = input("search-query");
  if (!button("clear-filters").hidden) { resetFilters(); void run(search); }
  else { query.focus(); query.select(); }
};
button("browse-all").onclick = () => {
  input("search-query").value = "";
  resetFilters();
  input("search-query").focus();
  void run(search);
};
button("retry-gallery").onclick = () => void run(search);
button("clear-selection").onclick = () => {
  browsing.clearSelection();
  if (browsing.current) {
    display(browsing.current);
    el("cards").querySelector<HTMLButtonElement>(".candidate-title")?.focus({ preventScroll: true });
  }
};
el("discover-page").addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest("button") : null;
  if (!(target instanceof HTMLButtonElement)) return;
  if (target.classList.contains("page-next")) {
    void run(async () => {
      const result = browsing.current;
      if (!result?.pagination.nextCursor || el("cards").getAttribute("aria-busy") === "true") return;
      const request = galleryRequest;
      const nextButtons = [...document.querySelectorAll<HTMLButtonElement>(".page-next")];
      el("cards").setAttribute("aria-busy", "true");
      nextButtons.forEach(control => { control.disabled = true; });
      try {
        const response = await api("gallery-page", { resultSetId: result.resultSetId, cursor: result.pagination.nextCursor, thumbnailDelivery: "lazy" });
        if (request !== galleryRequest || !browsing.isShowing(result)) return;
        displayResult(response);
        el("results-heading").scrollIntoView({ block: "start" });
      } finally {
        if (request === galleryRequest) el("cards").setAttribute("aria-busy", "false");
        nextButtons.forEach(control => { control.disabled = !browsing.current?.pagination.nextCursor; });
      }
    });
  }
  if (target.classList.contains("page-previous")) {
    if (el("cards").getAttribute("aria-busy") === "true") return;
    const previous = browsing.previousPage;
    if (previous) {
      galleryRequest++;
      display(previous);
      el("results-heading").scrollIntoView({ block: "start" });
    }
  }
});
el<HTMLSelectElement>("search-provider").addEventListener("change", () => void run(search));
for (const kind of ["library", "workspace"] as const) {
  const binding = form(kind + "-binding-form");
  binding.onsubmit = event => { event.preventDefault(); if (!binding.querySelector<HTMLButtonElement>('button[type="submit"]')!.hidden) void run(() => bindDirectory(kind), binding.querySelector<HTMLButtonElement>('button[type="submit"]')!); };
  input(kind + "-directory").oninput = () => bindingChanged(kind);
}
form("add-provider-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void run(async () => {
    await changeProvider("添加图库", {
      action: "add",
      expectedProviderId: input("add-provider-id").value.trim(),
      manifestUrl: input("add-provider-manifest").value.trim(),
      publicKeyBase64: input("add-provider-key").value.trim(),
      includeInDefaultSearch: input("add-provider-default-search").checked,
    });
  });
});
form("import-form").addEventListener("submit", (event) => { event.preventDefault(); void run(importAsset, form("import-form").querySelector<HTMLButtonElement>("button[type=submit]")!); });
button("copy-selection").onclick = () => void run(async () => {
  if (await copyOrCacheReferences([...browsing.selection.values()]) === "copied") actionFeedback(button("copy-selection"), "copied");
}, button("copy-selection"));
const planDialog = dialog("plan-dialog");
planDialog.addEventListener("cancel", event => { if (planDialog.getAttribute("aria-busy") === "true") event.preventDefault(); });
button("plan-apply").onclick = async () => {
  const pending = planAction;
  if (!pending) return;
  planAction = undefined; // One explicit confirmation, one Apply. Never retry an uncertain write.
  button("plan-apply").disabled = true;
  const closeControls = planDialog.querySelectorAll<HTMLButtonElement>(".dialog-close, #plan-cancel");
  planDialog.setAttribute("aria-busy", "true");
  closeControls.forEach(control => { control.disabled = true; });
  el("plan-feedback").textContent = "正在保存…";
  try { await pending.write(); }
  catch (error) {
    el("plan-feedback").textContent = `${formatUserNetworkError(error)}。请关闭并刷新核对当前状态，再决定是否生成新计划。不会自动重试。`;
    button("plan-cancel").textContent = "关闭";
    return;
  } finally {
    planDialog.removeAttribute("aria-busy");
    closeControls.forEach(control => { control.disabled = false; });
  }
  planDialog.close();
  try { await pending.afterWrite(); await loadStatus(true); }
  catch (error) { notify(`操作已保存，但页面未能更新：${formatUserNetworkError(error)}。请刷新查看，不要重复保存。`, true); }
};
button("plan-cancel").onclick = () => { planAction = undefined; dialog("plan-dialog").close(); };
button("materialize-cancel").onclick = () => { pendingMaterialize = undefined; dialog("materialize-dialog").close(); };
for (const target of ["library-directory", "workspace-directory", "materialize-directory"]) button("pick-" + target).onclick = () => void run(async () => {
  const picked = await api<Record<string, unknown>>("pick-directory", {});
  if (picked.cancelled === true) return;
  if (picked.error) throw new Error(String(picked.error));
  const directory = String(picked.directory ?? "").trim();
  if (!directory) throw new Error("没有选到目录");
  input(target).value = directory;
  input(target).dispatchEvent(new Event("input", { bubbles: true }));
}, button("pick-" + target));
form("materialize-form").addEventListener("submit", event => {
  event.preventDefault();
  const control = form("materialize-form").querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const request = pendingMaterialize;
  if (!request || control.disabled) return;
  void run(async () => {
    const { candidate, receipt } = request;
    const planned = await call("figure_library_plan_materialize", { providerId: candidate.providerId, exactSelector: candidate.exactSelector, previewReceipt: receipt, destination: input("materialize-directory").value.trim(), allowNetwork: candidate.exactSelector.kind !== "local-published.v1" && input("allow-network").checked });
    const plan = record(details(planned).plan);
    if (pendingMaterialize !== request || !dialog("materialize-dialog").open) return;
    pendingMaterialize = undefined;
    dialog("materialize-dialog").close();
    reviewPlan("保存精确模板到项目", planned, "figure_library_apply_materialize", { expectedProviderId: candidate.providerId, expectedTarget: plan.target }, async () => {
      notify(`模板已保存到 ${String(plan.target)}。未执行绘图代码。`);
    }, candidate.title);
  }, control);
});
button("copy-mcp").onclick = () => void run(async () => {
  await navigator.clipboard.writeText(JSON.stringify(await api("connection"), null, 2));
  actionFeedback(button("copy-mcp"), "copied");
  notify("已复制使用当前运行时的 MCP 配置。");
}, button("copy-mcp"));
button("notice-close").onclick = (event) => {
  event.preventDefault();
  event.stopPropagation();
  hideNotice();
};
button("notice-copy").onclick = (event) => {
  event.preventDefault();
  event.stopPropagation();
  const text = el("notice-message").textContent ?? "";
  const control = button("notice-copy"), version = noticeVersion;
  const restore = () => { control.textContent = "复制"; };
  void navigator.clipboard.writeText(text).then(() => {
    if (version !== noticeVersion) return;
    control.textContent = "已复制"; actionFeedback(control, "copied", restore);
  }).catch(() => {
    if (version !== noticeVersion) return;
    control.textContent = "复制失败"; actionFeedback(control, "error", restore);
  });
};
button("copy-cache-path").onclick = () => void run(async () => {
  const directory = el("preview-cache-directory").textContent?.trim();
  if (!directory) throw new Error("还没有缓存目录");
  await navigator.clipboard.writeText(directory);
  actionFeedback(button("copy-cache-path"), "copied");
  notify("已复制缓存路径。");
}, button("copy-cache-path"));
button("clear-cache").onclick = () => void run(async () => {
  if (!window.confirm("清除已下载的在线预览图？之后需要重新对某个图库执行「缓存图片」，或再次查看当前页。已确认图片需要重新预览后再保存模板。")) return;
  const cleared = await api<Record<string, unknown>>("preview-cache", { action: "clear" });
  await loadStatus(true);
  notify(`已清除 ${Number(cleared.removed ?? 0)} 张缓存图片。`);
}, button("clear-cache"));
button("shutdown").onclick = () => void run(async () => {
  const { tasks } = await api<{ tasks: Array<{ state: string }> }>("gallery-cache/tasks");
  if (tasks.some(task => task.state === "running") &&
      !window.confirm("后台缓存尚未完成。现在退出会中断下载，仍要退出吗？")) return;
  stopped = true;
  try { await api("shutdown", {}); }
  catch (error) { stopped = false; throw error; }
  document.querySelectorAll<HTMLButtonElement>("button").forEach((control) => { control.disabled = true; });
  el("connection-state").textContent = "本地服务已退出";
  notify("本地客户端已退出，可以关闭这个页面。");
});

async function connect() {
  const params = new URLSearchParams(location.hash.slice(1));
  const ticket = params.get("connect");
  const initial = readSavedPage(location.hash, storedPage());
  if (ticket) {
    await api("connect", { ticket });
    persistPage(initial);
  }
  await showPage(initial);
  const updates = mountClientUpdates(document, clientVersion, force => api("updates/check", { force }));
  const afterPaint = () => {
    if (stopped) return;
    void updates.check(false);
    watchCacheTasks(async () => {
      statusLoaded = false;
      await loadStatus();
      if (page === "discover" && browsing.current) await refreshReferenceCards(browsing.current);
    });
  };
  if (window.requestIdleCallback) window.requestIdleCallback(afterPaint, { timeout: 1500 });
  else window.setTimeout(afterPaint, 0);
}
void run(connect);


function copyBlock(title: string, value: string, format = "") {
  const block = node("section", "", "integration-code");
  block.append(node("h3", title + (format ? ` · ${format}` : "")), node("pre", value));
  const copy = action("复制", async () => { await navigator.clipboard.writeText(value); actionFeedback(copy, "copied"); notify(`已复制${title}。`); }, true);
  block.append(copy);
  return block;
}
async function loadIntegrations() {
  const guide = await api<Record<string, unknown>>("integrations");
  const hosts = records(guide.hosts), snippets = records(guide.snippets);
  const picker = el<HTMLSelectElement>("integration-host");
  const previous = picker.value;
  picker.replaceChildren(...hosts.map(host => { const option = node("option", String(host.title)); option.value = String(host.id); return option; }));
  if (hosts.some(host => host.id === previous)) picker.value = previous;
  const render = () => {
    const host = hosts.find(item => item.id === picker.value) ?? hosts[0]!;
    const steps = node("ol", "");
    for (const step of host.steps as string[]) steps.append(node("li", step));
    el("integration-instructions").replaceChildren(steps);
    if (typeof host.documentationUrl === "string") el("integration-instructions").append(action("查看官方说明", async () => safeLink(String(host.documentationUrl)), true));
    el("integration-snippets").replaceChildren(...snippets.filter(item => (host.snippetIds as string[]).includes(String(item.id))).map(item => {
      const block = copyBlock(String(item.title), String(item.content), String(item.format));
      block.prepend(node("p", String(item.description)));
      return block;
    }));
    if (host.id === "other") el("integration-snippets").append(copyBlock("命令", String(guide.command)), copyBlock("参数（JSON 数组）", JSON.stringify(guide.args, null, 2)));
  };
  picker.onchange = render;
  render();
  el("integration-skill-help").textContent = String(guide.skillInstructions);
  el("integration-skill").replaceChildren(copyBlock("Skill 文件夹", String(guide.skillDirectory)), copyBlock("SKILL.md 路径", String(guide.skillPath)));
  el("integration-verify").replaceChildren(copyBlock("验证指令", String(guide.verificationPrompt)));
  el("integration-notes").replaceChildren(...(guide.notes as string[]).map(note => node("p", note)));
}
