# 本地图片—代码知识库客户端

状态：0.8.0 提供 arm64 / x64 独立 macOS 包、Windows / Linux 本地网页 ZIP，以及按需下载预览；已实现原生 SwiftUI 客户端、独立本地网页和内置 Node 的打包入口，作为预览版分发。
安装步骤与签名限制见 [安装说明](INSTALL_LOCAL.md)，验证范围见 [实施记录](LOCAL_CLIENT_IMPLEMENTATION.md)。

## 产品定义

SFL 是本地图片—代码知识库客户端。用户在本机管理图片、代码、两者的关联及其说明、
来源和版本；外部 CLI/Desktop 通过 MCP 和一个核心 Skill 调用同一知识库，获取候选
图片列表、查看精确资产并使用相关代码。具体研究任务与代码执行由宿主 Agent 承担。

该定义遵循用户本次明确归纳，取代此前只把产品当作 MCP App 或要求双端原生 UI 的
设想。详细职责边界见 [产品原则](PRODUCT_PRINCIPLES.md)。

本地 App 保持简单：不内置 AI、模型调用、聊天助手或 Agent 任务编排。MCP 与 Skill
是外部 CLI/Desktop 的接入方式，本地界面直接调用共享业务服务，不经过内部 MCP Client
或 MCP 代理。

## 客户端与接入形态

| 部分 | 确定方向 | 责任 |
| --- | --- | --- |
| macOS 本地客户端 | SwiftUI 原生 App，必要时使用 AppKit | 本地知识库浏览、管理、搜索、预览、选择及系统交互 |
| Windows 本地客户端 | Go 桌面外壳 `SFL.exe` 启动内置 Node 的本地 HTTP 服务，在 WebView2 窗口中显示 Web 页面；缺少 WebView2 时改用默认浏览器 | 复用现有 Web UI，承接本地知识库操作；外壳只负责进程生命周期，不含业务逻辑；现阶段不开发 WinUI 3 |
| Linux 本地客户端 | 与 Windows 相同：内置 Node 启动本地 HTTP 服务，用系统浏览器打开 Web 页面 | 复用现有 Web UI；现阶段不开发 GTK/Qt 原生界面 |
| 共享后端 | 现有 TypeScript/Node 服务 | 图片—代码关联、元数据、Library、Provider、检索、精确身份和写入规则 |
| MCP | 面向外部 CLI/Desktop 的工具与资源接口 | 返回候选列表、图片与精确选择，提供知识库操作能力 |
| 核心 Skill | 一个 `figure-library/SKILL.md`，详细资料按需加载 | 指导宿主调用接口和衔接后续任务 |
| 简化 MCP App | 部分支持 MCP App 的宿主中的可选界面 | 候选浏览、简要预览、选择和交接 |

两种本地界面共用后端规则和用户明确指定的全局 Library。“共用后端”首先指共用实现
与数据契约，并不自动表示所有宿主共用一个进程或一组会话凭据。

```mermaid
flowchart LR
    Local[SwiftUI 或本地网页] --> API[本地接口]
    API --> Service[共享图库业务与会话状态]
    External[外部 CLI/Desktop 与 Skill] --> MCP[MCP Server 适配器]
    MCP --> Service
    Service --> Library[用户指定的全局 Library]
```

业务层负责查询、资产读取、计划与确认、写入以及结果集和凭据状态；接口适配器只负责
传入请求和返回结果。共享操作使用普通函数和输入校验，不进行内部 MCP 初始化、消息传输
或工具发现。本地客户端可以独立运行，外部 MCP 服务及其 SDK 继续保留。

## 安装与运行时

### 从源码开发网页客户端

使用 Node.js 22+，首次运行 `npm ci`，然后运行：

```sh
npm run dev
```

命令会先检查类型、构建网页和后端，再打开本地客户端。保存 `app/` 中的修改后会自动重新构建，刷新浏览器即可查看；当前不提供 HMR。保存 `src/`、`skills/`、`assets/` 或构建配置的修改后会重新构建并重启服务，自动打开新的连接地址；旧页面、会话和待确认计划不能继续使用。构建失败时终端会显示错误，修正并保存后自动重试。修改开发脚本本身或安装依赖后需重新运行命令。

使用 `npm run dev -- --no-open` 可禁止自动打开浏览器，改为从终端复制连接地址。按 `Ctrl+C` 关闭监听和本地服务。开发命令默认使用现有图库配置；需要隔离数据时，启动前设置 `FIGURE_LIBRARY_DIR` 和 `FIGURE_WORKSPACE_DIR` 指向开发专用目录。仅启动已构建版本仍使用 `npm run start:local`。

默认安装包让最终用户无需另行安装 Node.js 或 npm；另提供复用本机 Node.js 22+ 的 `no-node` 版：

- macOS App 携带经过验证、与目标架构匹配的私有 Node 运行时和已构建后端。
  SwiftUI 负责原生界面，后端继续运行 TypeScript 构建产物。
- Windows / Linux 包携带对应架构的 `node`、后端、Web 构建产物、核心 Skill 和必要资源。
  启动配置使用包内运行时的路径，打开本机服务提供的网页。
- `no-node` 版移除运行时，使用相同的已构建后端与界面，启动前检查本机 Node.js 22+；无需安装 npm 依赖。macOS 支持选择 Node 可执行文件，Windows 与 Linux 支持 PATH 和 `SFL_NODE_BINARY`。
- 按操作系统和处理器架构打包，记录运行时版本、来源、校验信息和许可。
  应用升级同时负责更新其内置运行时。
- 程序文件和运行时属于安装包，用户知识库位于用户指定目录；升级程序不迁移或
  覆盖权威 Library。绑定与定位继续使用现有规则，不能因新增客户端生成另一份图库。

默认本地客户端安装包使用内置 Node 22.23.2，`no-node` 版使用本机 Node.js 22+；通用的旧式 MCP 插件包仍保留系统 `node` 启动方式。
两种分发方式的配置不要混用，客户端设置可以复制实际运行时绝对路径的 MCP 配置。

### Windows 桌面外壳

`desktop/windows/shell/` 是 Go 编写的 `SFL.exe`，参照 Ollama、SyncTrayzor 等「后台服务 + Web 界面」
项目的做法：外壳只负责进程生命周期，业务逻辑全部留在共享 TypeScript 后端。

- 按 `runtime-mode.json` 使用包内 `runtime\node.exe`，或在 `no-node` 版中按 `SFL_NODE_BINARY`、PATH 查找并检查 Node.js 22+；
  与 `Start SFL.cmd` 一样移除 `NODE_OPTIONS`、`NODE_PATH`。
- 以 `--local --no-open` 无窗口启动后端，读取 stdout 上的 `figure-library.local-launch.v1` 握手（与 macOS App 相同），
  再在 WebView2 窗口中打开带一次性连接票据的地址。握手中的令牌不写入日志。
- 后端放入 kill-on-close 作业对象，外壳异常退出时不会遗留服务；关窗时先调用 `/api/shutdown`，超时才终止。
  页面内退出会结束服务并关闭窗口；服务意外退出时弹窗提示日志位置。
- 命名互斥量保证单实例；页面中离开本机来源的 http(s) 链接和 `window.open` 交给默认浏览器，本机地址和其他协议不外开。
- `SFL.exe --smoke` 不显示窗口，验证 Node 解析、握手、认证请求和正常退出，供打包 smoke 使用。

`desktop/windows/installer/sfl.iss` 把内置 Node 版打成按当前用户安装的 Inno Setup 安装包（`%LOCALAPPDATA%\Programs`，无需管理员）：
向导只保留桌面快捷方式选项；通过 `AppMutex` 与外壳的互斥量在 SFL 运行时暂停安装/卸载，升级前删除旧版本的顶层程序文件，卸载不触碰用户数据。
ZIP 继续作为免安装和插件目录分发形式。

外壳的进程监管按「一个服务 + 统一握手」抽象，便于将来接入其他本地服务；目前只运行 SFL 后端。
新增执行代码类服务属于产品边界调整，需先按 [产品原则](PRODUCT_PRINCIPLES.md) 决定。MCP 入口不经过外壳，
宿主继续通过 `MCP.cmd` 或插件配置直接启动 Node。macOS 继续使用 SwiftUI 客户端。

## 图片自定义标签

macOS 与本地网页的图库卡片、图片详情以及「我的图库」提供「编辑标签」。输入以英文或
中文逗号分隔的个人标签，点击「保存标签」；清空后保存可移除全部个人标签。每个图片条目
最多 20 个标签，每个最多 40 字符；会清理首尾空白、规范化 Unicode 并去除完全重复的标签。
标签名称区分大小写。图库和「我的图库」的「自定义标签」下拉框按完整标签筛选；图库筛选
在分页前完成，可与关键词和来源组合。切换回「全部自定义标签」恢复完整结果。

个人标签按当前已绑定的 Library ID 隔离，身份为 `providerId + templateId`，跟随同一来源
中的图片条目，而非某一个修订。同名但来源不同的图片互不影响。标签作用于图片/模板条目，
不单独标注一个多图条目中的每个视觉文件；也不修改来源标签、草稿、不可变发布版本、精确
选择器或材料化内容。需要先绑定图库才能保存。

数据以独立 JSON 保存在本机配置目录的 `custom-tags/` 下（Windows 为
`%APPDATA%/ScientificFigureLibrary/`，macOS/Linux 为
`$XDG_CONFIG_HOME/scientific-figure-library/`，未配置时使用 `~/.config/scientific-figure-library/`）。
重启和程序升级会保留；本次不提供跨设备同步，现有 Library 备份/模板导出不包含这些本机个人
标签，需要迁移时另行备份该配置目录。保存使用跨进程锁、原子替换、图库绑定及旧标签校验。
冲突或配置损坏时保留原文件并报错，请重新打开编辑器确认最新状态。

## 现有 UI 的复用方式

[现有界面入口](../app/main.ts) 通过 `App.connect()`、宿主工具调用与
`updateModelContext` 接收候选、预览及交接。独立网页入口为 `app/local-app.html`，通过本地 API 直接调用共享业务服务。

网页使用本机中英文无衬线字体和固定浅色主题。搜索、来源筛选与常见图形集中在搜索面板；窄屏时导航变为两行，表单和设置卡片按可用宽度切换为单列，并提供键盘焦点提示。

- Windows / Linux：拆出独立网页入口，复用卡片、详情、样式和交互逻辑，以本地服务连接
  替换宿主桥接；补充独立搜索、图库浏览、我的图库、外部图库管理、目录绑定、预览图缓存
  和知识库管理的输入与状态。
- macOS：复用资产数据、图标、字段含义和交互规则，用 SwiftUI 实现界面。
  HTML/CSS 和 DOM 控件不作为原生控件直接复用。原生「外部图库」页管理签名来源，
  设置页提供预览图缓存以及与网页一致的目录绑定提示。
- MCP App：共享适用的候选交互组件，保持精简；不以它承载完整本地客户端。

本地界面应可独立浏览与管理知识库；只有请求 Agent 完成研究任务时才需要对应宿主。
普通检索与管理视图仍需遵循 Published 与 Working 的既有可见性边界。

### 本地缓存状态库

全局 Library 下的 `indexes/cache-state.sqlite` 保存可重建的缓存索引，不保存图片、代码压缩包或图库的权威内容。数据库使用 SQLite，当前 schema version 为 2；启动时自动迁移，删除数据库不会删除缓存文件，下一次访问会从缓存目录和来源清单重建状态。

状态库损坏时会保留带时间戳的 `.corrupt-*` 文件并创建干净数据库；这不会删除或重写任何图片、参考包或 Library 资产。

核心表为 `gallery_cache_state`，以 `(provider_id, cache_kind)` 区分图库和缓存类型（`preview` 或 `source-archive`），并记录来源身份、缓存目录、声明条目数、已缓存数、缺失数、字节数、最近扫描时间、最近缓存时间、最近校验时间、任务 ID/进度和最近错误。来源身份变化时旧状态自动失效，避免把一个图库的缓存计入另一个图库。

首页和设置页只读取与当前来源身份匹配的状态行；首次访问或来源版本变化时才扫描目录。完整的压缩包和选中图片校验仍在实际材料化、精确预览或显式校验时执行，状态库不会取代这些安全校验。

本地参考使用流程为：检索/浏览 → 选择参考并复制绘图提示词。卡片只显示两类缓存：预览图和参考包，均为「已缓存」或「待缓存」。整库「缓存参考包」下载固定版本压缩包；卡片「参考包 · 已缓存」表示该压缩包已在本地，复制提示词读取同一份参考包，不再另存展开副本。参考包未缓存时先下载固定版本再复制。多选表示一次复制多份参考提示词，不是为每个参考下达绘图任务。提示词列出真实缓存文件路径；不能读取本机文件的 AI 需要用户上传材料。原有「保存到项目」保留为独立导出流程，仍需精确预览确认。整库预览图或参考包仍在「连接外部图库」中按图库缓存。

### 领域与图型分面

`/api/gallery` 接受可选的 `familyGroup`（29 个规范图型组之一）和 `domain`（研究领域），可与 `query`、`providerIds`、`customTag` 叠加。`/api/gallery` 与 `/api/gallery-page` 的 `structuredContent` 额外返回：

- `facets.familyGroup`、`facets.domain`：`{ value, count }` 列表，统计的是应用图型/领域筛选**之前**的匹配结果，所以选中一个值后其余选项和数量保持不变。一个条目属于多个图型组或领域时在每一项下各计一次。
- `filters`：本次实际应用的 `familyGroup` 与 `domain`（未应用为 `null`）。

Windows / Linux 本地网页把它们渲染为「研究领域」「图型」「分析主题」三行可点击标签，卡片上的领域和图型标签点击后按该值筛选。这两个字段只出现在本地客户端接口中，MCP 的 `figure_library_search` 返回体不含分面。macOS 原生客户端收到同样的数据，但尚未提供对应界面。

条目的图型组与领域来源：FigureYa 取自随包的 [figureya-taxonomy.json](../assets/figureya-taxonomy.json)（由 `scripts/draft-figureya-taxonomy.mjs` 根据各模块的绘图调用和依赖包起草，并经人工校对）；Open Figure Modules 与本地已发布模板的图型组由 `plotFamily` 归并，领域由作者标签、`plotFamily` 和模块 ID 中的整词按固定词表映射，未命中任何词时为「通用」。

### 配色

详情页的「配色」面板完全在本机运行，不调用模型，也不执行模板代码：

- **图片主色**与**点击取色**在浏览器中对当前显示的预览图取像素完成（[color-palette.ts](../src/color-palette.ts)）。主色只统计局部均匀区域的像素，以排除抗锯齿边缘和压缩晕色；占比是相对彩色区域的面积比例。连续渐变没有离散调色板，得到的是色带上的若干代表色。只有细线的图会退回到统计全部像素。
- **代码中的颜色**来自 `POST /api/reference-colors`（`{ resultSetId, candidateId }`，需本地会话认证）。返回 `source`：
  - `reference_pack`：参考包已在本机展开，逐文件解析 `.R`、`.Rmd`、`.qmd`、`.py`（R Markdown 只读代码块，注释被忽略），给出带文件名和行号的十六进制色值、命名色和调色板调用；
  - `catalog_text`：FigureYa 参考包未缓存时，改用目录随包收录的模块正文。正文没有行结构，无法区分注释，结果可能包含被注释掉的颜色；
  - `unavailable`：本机没有可解析的代码，`canCache` 表示是否可以下载固定版本参考包后重试。
- 调色板调用（`ggsci`、`RColorBrewer`、viridis 系列、matplotlib/seaborn）只有在内置对照表中的才附带具体色值，其余只显示名称。解析是纯文本的，运行时计算出的颜色不会出现。

该接口只读取已在本机的文件，不触发下载；下载仍通过「下载代码」走既有的参考包缓存流程。

### 卡片缩略图

Windows / Linux 本地网页的图库卡片、收藏打开结果和「我的图库」使用宽度不超过 480 px 的缩略图，以 `<img loading="lazy">` 从同源 URL 加载，不再把原图以 base64 内嵌在列表 JSON 中：

- 图库与收藏：`/api/gallery`、`/api/gallery-page` 和收藏 `open` 传入 `thumbnailDelivery: "url"` 时，`_meta.candidatePreviews[candidateId].previewUrl` 为 `/api/thumb/<sha256>`，其中 SHA-256 是缩略图字节本身的哈希。只有本服务会话生成过的缩略图可取，服务重启后需重新检索。
- 我的图库：`/api/library` 条目附带 `revisionId`、`contentDigest` 和 `previewAvailable`；卡片直接请求 `/api/library-thumb?templateId=…&revisionId=…&contentDigest=…`，由精确内容摘要定位主预览图，不再为每张卡片调用 `review_open` 和 `asset`。
- 两个端点都需要本地会话认证（Cookie 或 Bearer），成功响应使用 `Cache-Control: private, max-age=31536000, immutable`，翻页和重新打开页面时由浏览器缓存复用；错误响应保持 `no-store`。缩略图在全局 Library 的 `indexes/transport-images/v1/` 下按源图哈希缓存，可删除重建。
- 缩略图只用于浏览。详情中的精确预览、复制图片和「保存到项目」确认仍使用精确预览返回的图片字节及其 `transportSha256`。
- 未传 `thumbnailDelivery: "url"` 的调用方（macOS 原生客户端）和 MCP 工具/App 继续使用内嵌 Data URL，契约不变。

## 客户端更新

macOS 原生 App 和 Windows / Linux 本地网页在连接本地服务后，后台检查官方 GitHub
最新稳定 Release。发现更高版本时显示包含当前版本和最新版本的提示；点击「查看更新」
打开对应 Release，选择适合操作系统、处理器架构及 Node 运行时方式的安装包。
点击「稍后」可在当前窗口/网页会话隐藏提示；设置 →「客户端更新」仍可手动检查。

设置页显示当前运行的客户端版本，并提供「检查更新」和发布页面入口。手动检查区分
检查中、已是最新版本、发现新版本和检查失败。自动检查失败不会弹窗或阻塞图库操作；
失败原因保留在设置页，检查网络或保存系统代理设置后可以重试。

检查仅请求公开的官方 Release 元数据，使用已有的代理设置，不使用 GitHub 登录凭据。
请求及响应解析限时 10 秒；同一本地服务的并发检查合并为一次请求，自动检查成功结果
缓存 1 小时、失败结果缓存 1 分钟，手动检查绕过缓存。检查仅由本地界面发起，不增加
MCP 或宿主插件的启动轮询。这里只检查并链接到发布页面，不自动下载安装、不迁移图库。

## 调用、会话和确认

外部 Agent 检索后，候选图片可在宿主、本地客户端或简化 MCP App 中展示。无论在哪个
界面选择，都保留 `providerId` 和 `exactSelector`，并把结果对应到发起选图的会话。

现有 `resultSetId`、challenge、receipt 和待应用计划有会话边界。浏览器或原生窗口
不能复制另一个会话的凭据来继续操作。独立界面的直接预览确认，以及用户选择回传
外部 Agent 的机制，已提供 `local` 确认契约与隔离测试；复制模板信息不转移其他会话的凭据。不能伪造 Agent 看图或 App 加载事实。

精确预览、明确选择、一次性确认、Plan/Apply、过期检查和重放语义继续适用。
SFL 不执行用户或模板代码，材料化成功不代表绘图执行或科学验证成功。

Windows 网页连接本机服务，需要限定本机监听、来源和会话访问范围，并只暴露获准的
资产与操作入口。首次打开、重复打开、浏览器关闭、MCP 断开及服务退出的行为应明确定义。
当前本地 API 使用 loopback、一次性连接凭据和会话认证；页面退出会关闭其本地服务。

## 实现与后续验收范围

1. 抽离共享服务入口与界面连接层，补充独立客户端的会话及确认契约。
2. Windows 实现内置运行时、独立 Web 页面和插件启动流程。
3. macOS 实现 SwiftUI 客户端、私有运行时启动及原生安装分发。
4. 将 MCP App 收敛为简化候选交互入口，并同步核心 Skill 和宿主配置。
5. 在未预装 Node 的目标系统验证安装、首次绑定、选图、交接、材料化、退出和升级；
   本地临时测试通过与真实宿主验收分别报告。

预览版已提供 DMG、Windows ZIP 和 Linux ZIP 的构建与平台 smoke。正式签名分发、完整人工体验验收及
更丰富的知识库编辑交互仍需继续完善；以每次发布附带的验证报告为准。


## 模板收藏

macOS 与本地 Web 客户端提供卡片/详情星标和独立「收藏」页（名称、来源、用途搜索）。收藏属于机器本地用户偏好，与 Published/Working 资产及可重建缓存分开。数据位于 `providerSourcePaths().configRoot/favorites/<exact-selector-sha256>.json`；以来源限定的精确选择器区分版本，每条记录原子写入，避免两个客户端收藏不同模板时互相覆盖。此目录不属于 Library bundle 备份；迁移本机偏好时需另外保留该目录。

`GET /api/favorites` 返回记录；`POST /api/favorites` 支持 `add`（本会话 `resultSetId`、`candidateId`）、`remove`（收藏 `id`）和 `open`（收藏 `id`）。这些私有接口继续使用本地 HTTP 的来源和会话认证，不新增 MCP 工具。收藏只保存服务端候选的名称、用途、来源与精确身份，不保存搜索会话、challenge 或 receipt。

打开收藏会从当前启用来源查找相同精确选择器，创建新的本会话结果集；不自动追踪新版。版本不再可用时保留记录并提示，取消收藏始终可用。正常预览、确认和材料化契约继续生效，星标不产生预览确认或执行授权。

在本地网页，「查看模板」直接在收藏页打开这条固定版本的详情，不替换图库中的搜索、筛选、分页或勾选。图库详情的「上一张／下一张」（或左右方向键）只浏览当前已加载页；输入框仍保留自己的方向键。关窗返回最后查看的卡片。翻图不代表选择、确认或保存，新图不能使用上一张图的确认凭证。
