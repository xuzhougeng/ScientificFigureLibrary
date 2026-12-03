import type { ClientUpdateResult } from "../../src/local/updates.ts";
import { api } from "./api.ts";

type CheckResult = ClientUpdateResult & { canSelfUpdate?: boolean; assetName?: string };
const phases = {
  idle: "当前没有进行中的更新。", checking: "正在检查安装条件…", downloading: "正在下载更新包…",
  verifying: "正在校验更新包…", installing: "正在安装更新…", restarting: "客户端正在重启，请在重新打开的窗口中继续。",
  error: "更新失败。",
};
type Snapshot = { phase: keyof typeof phases; downloadedBytes?: number; totalBytes?: number; message?: string; error?: string };
type UpdateApi = (path: "updates/install" | "updates/status", body?: Record<string, never>) => Promise<Snapshot>;

/** Checking is read-only; only the explicit install button may start a download/install. */
export function mountClientUpdates(document: Document, currentVersion: string, request: (force: boolean) => Promise<CheckResult>, call: UpdateApi = api) {
  const byId = (id: string) => document.getElementById(id)!;
  const button = byId("check-updates") as HTMLButtonElement;
  const install = byId("install-update") as HTMLButtonElement;
  const dismiss = byId("dismiss-update") as HTMLButtonElement;
  const status = byId("update-status"), banner = byId("update-banner"), message = byId("update-banner-message");
  const phase = byId("update-phase"), progress = byId("update-progress"), fill = byId("update-progress-fill"), progressText = byId("update-progress-text");
  const release = byId("update-release") as HTMLAnchorElement, bannerLink = byId("update-banner-release") as HTMLAnchorElement;
  byId("client-version").textContent = currentVersion;
  let checking = false, running = false, restarting = false;
  let dismissedVersion = "", latestVersion = "";
  const win = document.defaultView!;
  dismiss.addEventListener("click", () => { dismissedVersion = latestVersion; banner.hidden = true; });
  function announce(text: string) {
    if (phase.textContent !== text) phase.textContent = text; // Don't re-announce each poll.
  }
  function showProgress(state?: Snapshot) {
    const received = state?.downloadedBytes, total = state?.totalBytes;
    const downloading = state?.phase === "downloading" && typeof received === "number" && Number.isFinite(received) && received >= 0;
    const fraction = downloading && typeof total === "number" && Number.isFinite(total) && total > 0 ? Math.min(received / total, 1) : undefined;
    progress.hidden = fraction === undefined;
    progressText.hidden = !downloading;
    if (fraction !== undefined) {
      const percent = Math.floor(fraction * 100);
      fill.style.transform = `scaleX(${fraction})`;
      progress.setAttribute("aria-valuenow", String(percent));
      progressText.textContent = `${percent}%`;
    } else {
      progress.removeAttribute("aria-valuenow");
      fill.style.transform = "scaleX(0)";
      progressText.textContent = downloading ? `已下载 ${(received / 1048576).toFixed(1)} MiB` : "";
    }
  }
  function retry(text: string) {
    announce(`${text} 可重试，或从发布页面手动安装。`);
    install.textContent = "重试安装";
  }
  async function start() {
    if (checking || running || restarting || install.hidden) return;
    running = true;
    button.disabled = install.disabled = dismiss.disabled = true;
    announce(phases.checking);
    try {
      // The server chooses and verifies its immutable asset. No install URL/path comes from the page.
      let state = await call("updates/install", {});
      for (;;) {
        if (!state || !Object.hasOwn(phases, state.phase)) throw new Error("更新服务返回了未知状态。");
        showProgress(state);
        if (state.phase === "error") { retry(state.error || state.message || phases.error); break; }
        if (state.phase === "idle") { retry("未检测到进行中的安装。"); break; }
        announce(state.message || phases[state.phase]);
        // A closed connection by itself does not prove installation or restart. Only this
        // explicit terminal acknowledgement leaves controls locked and stops polling.
        if (state.phase === "restarting") { restarting = true; break; }
        await new Promise<void>(resolve => win.setTimeout(resolve, 250));
        state = await call("updates/status");
      }
    } catch {
      showProgress();
      retry("无法确认更新状态，请检查本地服务连接。");
    } finally {
      running = false;
      button.disabled = install.disabled = restarting;
      dismiss.disabled = false;
    }
  }
  async function check(force: boolean) {
    if (checking || running || restarting) return;
    checking = true;
    button.disabled = install.disabled = true;
    button.textContent = "检查中…";
    status.textContent = "正在检查更新…";
    try {
      const result = await request(force);
      release.href = result.releaseUrl;
      release.hidden = false;
      install.hidden = true;
      announce(""); showProgress();
      if (result.status === "error") { status.textContent = result.message; banner.hidden = true; return; }
      latestVersion = result.latestVersion;
      status.textContent = result.status === "available"
        ? `发现新版本 ${result.latestVersion}（当前 ${result.currentVersion}）。`
        : `当前 ${result.currentVersion} 已是最新版本（最新稳定版 ${result.latestVersion}）。`;
      if (force) dismissedVersion = "";
      banner.hidden = result.status !== "available" || dismissedVersion === latestVersion;
      message.textContent = `SFL ${result.latestVersion} 已发布，当前版本为 ${result.currentVersion}。`;
      bannerLink.href = result.releaseUrl;
      const eligible = result.status === "available" && result.canSelfUpdate === true;
      bannerLink.textContent = eligible ? "手动下载" : "查看更新";
      install.hidden = !eligible;
      install.textContent = "安装更新并重启";
      install.title = eligible && result.assetName ? `安装 ${result.assetName}` : "";
    } catch {
      banner.hidden = install.hidden = true;
      status.textContent = "无法检查更新，请检查本地服务、网络或系统代理后重试。";
    } finally {
      checking = false;
      button.disabled = install.disabled = false;
      button.textContent = "检查更新";
    }
  }
  button.addEventListener("click", () => { void check(true); });
  install.addEventListener("click", () => { void start(); });
  return { check };
}
