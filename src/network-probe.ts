import net from "node:net";
import { inspectNetworkAccess, type NetworkAccessStatus } from "./network-access.ts";
import { fetchWithOptionalProxy } from "./proxy-fetch.ts";

/** One bounded, explicit probe to a fixed SFL endpoint; never takes a user URL. */
export async function testNetworkAccess(): Promise<NetworkAccessStatus & { message: string }> {
  const status = await inspectNetworkAccess();
  if (status.useSystemProxy && !status.activeProxy) return { ...status, reachable: false, forwardingTested: false, message: "Enabled proxy has no usable local address" };
  if (status.activeProxy) {
    const proxy = new URL(status.activeProxy);
    status.reachable = await new Promise<boolean>(resolve => {
      const socket = net.connect({ host: "127.0.0.1", port: Number(proxy.port) || 80 });
      socket.setTimeout(1500);
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("timeout", () => { socket.destroy(); resolve(false); });
      socket.once("error", () => { socket.destroy(); resolve(false); });
    });
    if (!status.reachable) return { ...status, forwardingTested: false, message: "Configured local proxy is unreachable" };
  }
  try {
    const response = await fetchWithOptionalProxy("https://api.github.com/repos/xuzhougeng/ScientificFigureLibrary/releases/latest", {
      redirect: "error", signal: AbortSignal.timeout(8000), headers: { Accept: "application/vnd.github+json", "User-Agent": "ScientificFigureLibrary-network-test" },
    }, { proxy: status.activeProxy ?? undefined });
    status.forwardingTested = response.ok;
    await response.body?.cancel();
    return { ...status, message: response.ok ? "GitHub release endpoint responded" : `GitHub release endpoint returned HTTP ${response.status}` };
  } catch (error) {
    return { ...status, forwardingTested: false, message: error instanceof Error ? error.message : String(error) };
  }
}
