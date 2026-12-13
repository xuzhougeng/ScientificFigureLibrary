# 工程地图：从哪一层改

本页是代码导航，不另定义协议或持久化格式。[产品原则](PRODUCT_PRINCIPLES.md)、[工具协议](PROTOCOL.md)、[图库与身份](GLOBAL_LIBRARY_0.6.md) 分别回答“该不该做”“调用方能看到什么”“哪些数据是权威记录”。[治理记录](ARCHITECTURE_WORK.md) 记录取舍、验证和待办。

```mermaid
flowchart TD
  agent[宿主 Agent / Skill / 可选 MCP App] --> mcp[server + mcp-adapter]
  ui[Web / SwiftUI] --> http[local/http 白名单]
  mcp --> service[library-service / OperationRegistry]
  shell[仅有 shell 的 Agent] --> cli[metadata-cli: catalog / search / describe]
  cli --> service
  shell --> session[session-cli: 按行读写 JSON，临时展示图像]
  session --> allow[cli-core: 显式命令清单]
  allow --> service
  http --> service
  service --> search[ProviderRegistry / catalog / search]
  service --> commands[按业务划分的 define*Operations]
  service --> confirm[PreviewConfirmationStore]
  commands --> lifecycle[VersionedTemplateLibrary / LibraryRuntime]
  commands --> transfer[材料化 / 备份还原 / 发布]
  search --> sources[内置快照 / 已注册 Provider / Local Published]
  sources --> io[校验过的缓存 / 受限下载]
  lifecycle --> library[用户选择的全局 Library]
  transfer --> library
  io --> network[网络设置和固定代理快照]
```

箭头表示调用/依赖，不表示复制同一份状态。精确到文件的静态图可用 `node scripts/architecture.mjs --json` 生成；键是仓库文件，边标明 `target` 和 `typeOnly`。覆盖检入和未忽略的 JS/TS、构建脚本、插件、测试。只解析字面量 import/export、import()、require 和 import 类型，不推断字符串生成的路径、跨进程 HTTP、原生调用、第三方包内部依赖或运行时反射。

## 模块、接口与状态所有权

| 修改什么 | 先看哪个所有者 | 不应在哪儿另写一份 |
|---|---|---|
| 进程启动/关闭、stdio 与本地 HTTP 共存 | [CLI](../src/index.ts)、[本地启动器](../src/local/launch.ts)。`--local --stdio` 挂载两个外部入口，不是 App 内部的 MCP 客户端 | 宿主插件只定位并启动包；不实现图库逻辑 |
| 参数校验、命令及资源注册、在途请求关闭 | [OperationRegistry](../src/service/operations.ts) 保存每个实例的定义；[组合根](../src/library-service.ts) 连接领域操作；[MCP 适配](../src/mcp-adapter.ts) 投影 schema、资源和可见性 | 领域命令不注册 MCP Server；类型层复用 SDK 返回形状不等于运行时装载 SDK |
| 检索、目录和选择 | [Provider 注册表](../src/provider-registry.ts) 组合候选；[检索规则](../src/search-ranking.ts) 评分；[规范身份](../src/providers.ts) 区分 Provider、精确版本。分类和图型族分别在 `domains` 和 `plot-family-groups` | 页面展示分面，不能用标题/裸 ID 代替 selector；默认可搜索和显式-only 不能混同 |
| 会话、预览和材料化 | [预览确认](../src/preview-confirmation.ts) 维护 result set、挑战和回执；[材料化操作](../src/materialization-tools.ts) 使用会话上下文验证 plan/apply，再按 Provider 分派具体复制/下载 | App 选择仅为交互状态，不产生有效凭证；传输缩略图不是精确预览；材料化不执行代码 |
| 绑定与本地发布 | [LibraryRuntime](../src/library-runtime.ts) 解析显式选择与 locator；[WorkspaceRuntime](../src/workspace-runtime.ts) 管工作目录；[VersionedTemplateLibrary](../src/versioned-library.ts) 管 Working/Published、版本、事务与重放 | 全局图库、用户级配置、项目目录是三种不同状态。旧格式兼容不成为另一可写权威 |
| Provider 获取与缓存 | [源配置](../src/provider-sources.ts)、[官方源管理](../src/open-figure-official-source.ts) 和 [运行时选择](../src/provider-runtime.ts) 管注册/固定快照；[预览下载](../src/preview-downloads.ts)、[参考包](../src/local/reference-cache.ts) 和 [SQLite 缓存索引](../src/local/cache-state-db.ts) 各管一种衍生数据 | 不能用缓存状态赋予来源可信、内容已发布或科学已验证等含义；品牌资源和图库预览不是同一种分发物 |
| 机器/用户设置 | [用户路径](../src/user-state-paths.ts) 分开漫游配置与本地数据；[网络设置](../src/network-access.ts) 管文件及 revision，[代理传输](../src/proxy-fetch.ts) 管一次操作内的连接，[固定探针](../src/network-probe.ts) 组合两者 | 不从另一个配置文件的 dirname 反推根目录，不在每次重定向重新选择代理 |
| 本地授权与对外发布身份 | [本地 HTTP](../src/local/http.ts) 管 loopback、会话凭证、一次性入口、允许的操作及上传临时目录；GitHub 发布操作分别检查计划、账户、仓库和回执 | 进程可访问文件 ≠ 用户批准写入；本地会话、Provider 身份、GitHub 账号不是同一权限模型 |
| 错误、重试和观测 | [tool-outcome](../src/tool-outcome.ts) 生成机器可读终态；[diagnostics](../src/diagnostics.ts) 管诊断导出；[process-log](../src/process-log.ts) 管用户提示与 stderr；网络截止时间、写锁争用和 plan 重放由各自操作控制 | 不给有写入副作用的调用加通用自动重试；不要向 MCP stdout 写日志或归档用户私有状态 |
| UI 数据流与设计 | [搜索页解码](../app/search-result.ts) → [共享候选视图](../app/view.ts)；[MCP App](../app/main.ts) 负责宿主交接，[本地 Web](../app/local/main.ts) 负责管理流程；品牌源在 `design/brand`，Web/Swift 原生样式分别适配 | 私有预览元数据只描述图片，不覆盖候选身份；SwiftUI、Windows Go/WebView2 和 Linux 启动脚本不是三套后端 |
| 审阅证据的含义 | [validation-state](../src/validation-state.ts) 是存储、Provider、服务及浏览器共用的三个独立维度。生命周期适配器把输入的资产 ID 解析到逻辑路径；存储层负责检查证据路径与当前 revision | 历史 `executionStatus: passed` 只说明绘图执行状态；不得据此推断上游流程通过或科学有效 |
| 发行和测试 | [package.json](../package.json) 是版本源；[CI](CI.md) 组合锁文件、Node 测试、两个 Vite 页面、esbuild 后端及包门禁；[Skill](../skills/figure-library/SKILL.md) 是唯一宿主操作指南 | 构建产物、插件清单、私有 Node 和 no-node 安装包是特定目标的投影；包内 smoke 不能代替真实宿主验收 |

## 并行开发约定

1. 以一项规则和它的所有调用方为工作单元，而非按文件行数拆工。先运行对应的行为测试，定位持久化、跨进程及外部协议边界。
2. 改领域定义和命令的 Agent 拥有相应领域文件；改入口/跨域组合的 Agent 单独认领组合根。UI 优先改展示和交互，不复制检索/授权规则。跨域变更点先协调，按明确路径提交。
3. `npm run architecture:check` 防止产品源码初始化循环、后端反向导入 UI/开发代码、核心依赖外层适配器、浏览器经共享代码引入 Node 内置模块。CI 的 `npm test` 同时验证真实树和故意违反规则的小图；新增入口需解释依赖方向，不用豁免列表掩盖循环。
4. 真正对外的格式、检索身份、历史库读取、缓存或宿主行为有变化时，先修改对应协议/契约测试。大文件本身不是提取新层的理由。

## 不在 TypeScript 导入图内的边界

| 实现/技术 | 与主体怎样连接 | 状态/验证边界 |
|---|---|---|
| [SwiftUI 模型](../desktop/macos/Sources/LibraryModel.swift)、[Backend](../desktop/macos/Sources/Backend.swift) | 原生模型 → 私有启动通道 / 子进程 → 本地 HTTP → 同一业务层 | 页面、选择及本机 Node 偏好可留在进程/系统偏好；不可据此确认 Library 写入。Swift 编译、签名及窗口不能用 tsc 替代 |
| [Go/WebView2 外壳](../desktop/windows/shell/main.go)、[Windows 启动脚本](../desktop/windows/Launch-SFL.ps1)、[Linux 启动脚本](../desktop/linux/Launch-SFL.sh) | 外壳/脚本选择运行时并管理本地进程 → 受限 HTTP 页面 | 区分启动记录、进程退出和网页状态；Go 解析测试、安装器验收、窗口中的人工操作是不同层次 |
| [Pi](../.pi-plugin/extension.js)、[dsh](../.dsh-plugin/index.js)、其他宿主清单 | 包定位与宿主启动契约 → MCP stdio；按宿主能力加载唯一 Skill | 保留变量替换、cwd、清单布局的真实差异。不为每个宿主维护一套业务规则 |
| [资源快照](../assets)、[生成/校验脚本](../scripts)、[品牌源](../design/brand)、[静态站点](../docs/index.html) | 快照/清单、说明、品牌资产 → 构建、分发或示例站点；Vite 生成两份独立 HTML，esbuild 生成 Node 入口 | 已安装快照、在线来源、权威本地 Release 不可互换；站点不是第三个管理后端 |
| [验证工作流](../.github/workflows/ci.yml)、[包验证](../.github/workflows/package-validation.yml)、[发布](../.github/workflows/release.yml)、[评论机器人](COMMENT_BOT.md) | 工作流显式调用本地脚本或受限 GitHub 接口，不属于客户端依赖 | CI 验证与远端发布的授权不同；机器人权限、真实宿主登录与账户秘密不通过客户端测试模拟证明 |

## 容易混淆的实现

- [普通文件替换](../src/atomic-file.ts) 不代表多文件事务，也不承诺 fsync；[Source Pack 写入](../src/source-pack-cache.ts) 面向可重建缓存，Windows 的替换回退不能用于权威状态。
- [摘要](../src/digests.ts) 区分原始字节与规范 JSON；[Git 对象](../src/git-blob.ts) 有独立的 blob header。[目标路径](../src/native-target.ts) 的词法等价不是“两个对象实际在同一文件系统位置”的证明。
- [终态信封](../src/tool-outcome.ts) 是对外数据定义，文本宿主仍有三种已发布布局；[发行期望清单](../scripts/standard-tool-inventory.mjs) 是独立的兼容性基准，而非另一个命令注册表。
- [ZIP 目标](../scripts/plugin-zip-targets.mjs) 和[验证流水线](../scripts/package-host-plugin.mjs)只覆盖四种 ZIP 插件；Pi/dsh 走 npm，本地 App 另有平台运行时。比较两份**同产品版本**的构建可用 `node scripts/compare-mcp-surface.mjs <旧 dist/index.js> <新 dist/index.js>`，逐 profile 比较真实 stdio 声明；不执行这些工具。
