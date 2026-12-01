// ZIP-distributed hosts only. Pi and dsh use the npm package, not these manifests.
export const ZIP_PLUGIN_TARGETS = Object.freeze([
  {
    id: "wisp",
    rootVariable: "${WISP_PLUGIN_ROOT}",
    labelEn: "Wisp Science",
    labelZh: "Wisp Science",
    installEn: "Settings -> Plugins",
    installZh: "设置 -> 插件",
  },
  {
    id: "codex",
    rootVariable: null,
    labelEn: "Codex",
    labelZh: "Codex",
    installEn: "Install the host plugin from the ZIP",
    installZh: "按宿主插件方式安装 ZIP",
  },
  {
    id: "claude",
    rootVariable: "${CLAUDE_PLUGIN_ROOT}",
    labelEn: "Claude Code",
    labelZh: "Claude Code",
    installEn: "Install the host plugin from the ZIP",
    installZh: "按宿主插件方式安装 ZIP",
  },
  {
    id: "cursor",
    rootVariable: "${PLUGIN_ROOT}",
    labelEn: "Cursor",
    labelZh: "Cursor",
    installEn: "Unzip to `~/.cursor/plugins/local/figure-library/`",
    installZh: "解压到 `~/.cursor/plugins/local/figure-library/`",
  },
]);

export const pluginManifestPath = host => `.${host}-plugin/plugin.json`;
export const pluginZipName = (host, version) => `scientific-figure-library-${host}-${version}.zip`;
