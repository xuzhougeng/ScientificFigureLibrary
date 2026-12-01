import type { NetworkAccessStatus } from "../../src/network-access.ts";
import { formatUserNetworkError } from "../../src/process-log.ts";

/** Background cache refreshes must never replace an unsaved address or its
 * optimistic-concurrency revision. Only saving or discarding adopts a new one. */
export function mountProxySettings(document: Document, request: <T>(endpoint: string, body?: unknown) => Promise<T>) {
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  const control = (id: string) => document.getElementById(id) as HTMLButtonElement;
  const enabled = field("use-system-proxy"), address = field("https-proxy");
  const save = control("save-proxy"), discard = control("discard-proxy"), test = control("test-proxy");
  const detail = document.getElementById("network-access-test")!;
  const summary = document.getElementById("network-access-summary")!;
  let saved: NetworkAccessStatus | undefined, latest: NetworkAccessStatus | undefined;
  let saving = false, testing = false, generation = 0;
  const dirty = () => saved && (enabled.checked !== saved.useSystemProxy || enabled.checked && address.value.trim() !== saved.httpsProxy);
  function render() {
    const changed = Boolean(dirty());
    // Undoing the edit by toggling back is also a discard. Once nothing is
    // dirty, show the latest observed revision, not the draft's old base.
    if (!changed && latest && saved?.revision !== latest.revision) { adopt(latest); return; }
    document.getElementById("proxy-address")!.hidden = !enabled.checked;
    const conflict = changed && saved?.revision !== latest?.revision;
    enabled.disabled = address.disabled = !saved || saving;
    save.hidden = discard.hidden = !changed;
    save.disabled = saving || conflict;
    discard.disabled = saving;
    test.disabled = !saved || changed || saving || testing;
    summary.textContent = conflict ? "其他客户端已更改设置。放弃本页修改可载入最新设置。"
      : changed ? "修改尚未保存。" : !saved ? "正在读取设置…"
      : !saved.useSystemProxy ? "当前直连 GitHub。"
      : saved.activeProxy ? `当前代理：${saved.activeProxy}` : "已启用，但未检测到可用的本机代理。";
  }
  function adopt(status: NetworkAccessStatus) {
    const different = saved?.revision !== status.revision;
    latest = saved = status;
    enabled.checked = status.useSystemProxy;
    address.value = status.httpsProxy;
    address.placeholder = status.detectedProxy ? `自动检测：${status.detectedProxy}` : "例如 http://127.0.0.1:7897";
    if (different) detail.textContent = status.configurationError ?? "";
    render();
  }
  for (const item of [enabled, address]) item.addEventListener("input", () => { detail.textContent = ""; render(); });
  enabled.addEventListener("change", render);
  discard.onclick = () => { if (latest) { detail.textContent = ""; adopt(latest); enabled.focus(); } };
  save.onclick = async () => {
    if (!saved || !dirty() || saving) return;
    saving = true; generation++; render();
    try {
      const status = await request<NetworkAccessStatus>("network-access", {
        useSystemProxy: enabled.checked, ...(enabled.checked && { httpsProxy: address.value.trim() }), revision: saved.revision,
      });
      adopt(status); detail.textContent = "已保存。";
    } catch (error) {
      detail.textContent = formatUserNetworkError(error);
      // Keep the draft; a save rejected by revision needs an explicit discard.
      try { latest = await request<NetworkAccessStatus>("network-access"); } catch { /* retain last snapshot */ }
    } finally { saving = false; render(); }
  };
  test.onclick = async () => {
    if (testing || dirty()) return;
    testing = true; render(); detail.textContent = "正在测试 GitHub 连接…";
    const revision = saved?.revision;
    try {
      const result = await request<NetworkAccessStatus & { message: string }>("network-access/test", {});
      if (!dirty() && revision === saved?.revision) {
        const route = result.useSystemProxy
          ? !result.configured ? "未配置可用代理" : result.reachable ? "本机代理端口可达" : "本机代理端口不可达"
          : "直连";
        detail.textContent = result.forwardingTested ? `${route} · 已连接 GitHub。` : `${route} · GitHub 连接失败：${result.message}`;
      }
    } catch (error) { if (!dirty()) detail.textContent = formatUserNetworkError(error); }
    finally { testing = false; render(); }
  };
  render();
  return async () => {
    if (saving) return;
    const id = ++generation;
    const status = await request<NetworkAccessStatus>("network-access");
    if (id !== generation || saving) return;
    if (!dirty()) adopt(status);
    else { latest = status; render(); }
  };
}
