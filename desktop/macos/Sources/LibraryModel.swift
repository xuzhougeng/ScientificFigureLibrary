import SwiftUI
import AppKit

enum Section: String, CaseIterable, Identifiable, Hashable {
    case discover = "图库", favorites = "收藏", library = "我的图库", add = "创建参考图", galleries = "连接外部图库", integrations = "连接外部工具", settings = "设置"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .discover: return "square.grid.2x2"
        case .favorites: return "star"
        case .library: return "books.vertical"
        case .galleries: return "photo.on.rectangle"
        case .add: return "plus.square.on.square"
        case .integrations: return "link"
        case .settings: return "gearshape"
        }
    }
}
func friendlyNetworkError(_ error: Error) -> String {
    let raw = error.localizedDescription
    if raw.contains("timed out") { return "访问 GitHub 超时。请在设置打开系统代理并保存，或在连接外部图库关闭自动刷新。" }
    if raw.contains("ECONNRESET") { return "与 GitHub 的连接被重置。请检查网络或系统代理。" }
    if raw.contains("Provider source change plan failed") { return "图库来源更新失败。请检查网络或系统代理后，在连接外部图库重试。" }
    if raw.contains("archive unavailable") || raw.contains("Open Figure Modules archive unavailable") {
        if raw.contains("network access is disabled") { return "这个模板的代码包还没下载到本机。请打开「从 GitHub 下载该模板的固定版本」后再保存。" }
        if raw.contains("timed out") { return "下载模板代码包时访问 GitHub 超时。请在设置打开系统代理并保存后重试。" }
        if raw.contains("ECONNRESET") { return "下载模板代码包时连接被重置。请检查网络或系统代理。" }
        return "无法下载该模板的固定版本代码包。请检查网络，或在设置打开系统代理后重试。不会下载整个图库。"
    }
    return raw
}

struct PendingPlan: Identifiable {
    let id = UUID()
    let title: String
    let value: JSON
    let operation: String
    let arguments: [String: JSON]
    var after: (() async throws -> Void)? = nil
}

// A detail owns its result scope. An exact favorite is a separate server result,
// not a replacement for the gallery's query, checked rows or cached pages.
struct CandidateDetailPage: Identifiable {
    private(set) var id = UUID()
    let resultSetId: String
    let candidates: [JSON]
    let thumbnails: JSON
    private(set) var index: Int
    var candidate: JSON { candidates[index] }

    init?(result: JSON, thumbnails: JSON, candidateId: JSON) {
        let rows = result["candidates"].array
        guard !result["resultSetId"].string.isEmpty, !candidateId.string.isEmpty,
              let start = rows.firstIndex(where: { $0["candidateId"] == candidateId }) else { return nil }
        self.resultSetId = result["resultSetId"].string
        self.candidates = rows
        self.thumbnails = thumbnails
        self.index = start
    }
    func neighbor(_ offset: Int) -> Self? {
        let target = index + offset
        guard candidates.indices.contains(target), target != index else { return nil }
        var next = self
        next.index = target
        next.id = UUID()
        return next
    }
}
enum Sheet: Identifiable {
    case candidate(CandidateDetailPage), library(JSON), plan(PendingPlan), code(String, String), references([JSON], String), galleryCache(JSON)
    var id: String { switch self { case .candidate(let page): return page.id.uuidString; case .library(let v): return "library-" + v["templateId"].string; case .plan(let p): return p.id.uuidString; case .code(let name, _): return "code-" + name; case .references(_, let resultSetId): return "references-" + resultSetId; case .galleryCache(let plan): return "gallery-cache-" + plan["planDigest"].string } }
}

// Draft input is not the saved binding. In particular a status refresh must not erase an edit.
struct DirectoryBindingDraft {
    var path = ""
    private(set) var saved = ""
    private(set) var bound: Bool?
    private(set) var fixed = false
    init() {}
    mutating func receive(path next: String, bound nextBound: JSON, source: String) {
        if path == saved { path = next }
        saved = next
        if case let .bool(value) = nextBound { bound = value } else { bound = nil }
        fixed = ["argument", "FIGURE_LIBRARY_DIR", "FIGURE_WORKSPACE_DIR"].contains(source)
    }
    var canReview: Bool {
        bound != nil && !fixed && !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (path != saved || bound == false)
    }
    var explanation: String {
        if fixed { return bound == false ? "启动配置指定的目录不可用，请检查位置。" : "位置由启动配置指定。" }
        if bound == nil { return "尚未取得目录状态。" }
        if bound == true { return "已设置。" }
        return saved.isEmpty ? "尚未设置。" : "之前保存的目录不可用，请检查位置。"
    }
}
enum DirectoryBindingKind: Equatable { case library, workspace }

@MainActor final class LibraryModel: ObservableObject {
    let backend = Backend()
    @Published var clientVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    @Published var clientUpdate: JSON = .null
    @Published var checkingUpdates = false
    @Published var updateCheckError = ""
    @Published var dismissedUpdateVersion = ""
    var showUpdateBanner: Bool {
        clientUpdate["status"].string == "available" && clientUpdate["latestVersion"].string != dismissedUpdateVersion
    }
    var updateStatusText: String {
        if checkingUpdates { return "正在检查更新…" }
        if !updateCheckError.isEmpty { return updateCheckError }
        switch clientUpdate["status"].string {
        case "available": return "发现新版本 \(clientUpdate["latestVersion"].string)（当前 \(clientVersion)）。"
        case "current": return "当前 \(clientVersion) 已是最新版本（最新稳定版 \(clientUpdate["latestVersion"].string)）。"
        case "error": return clientUpdate["message"].string
        default: return "尚未检查更新。"
        }
    }
    @Published var section: Section? = Section(rawValue: UserDefaults.standard.string(forKey: "SFLSelectedSection") ?? "") ?? .discover {
        didSet { if let section { UserDefaults.standard.set(section.rawValue, forKey: "SFLSelectedSection") } }
    }
    @Published var customTagState: JSON = .null
    @Published var customTagFilter = ""
    @Published var libraryTagFilter = ""
    var allCustomTags: [String] {
        Array(Set(jsonStrings(customTagState["tags"]) + [customTagFilter, libraryTagFilter].filter { !$0.isEmpty })).sorted()
    }
    func customTags(providerId: String, templateId: String) -> [String] {
        jsonStrings(customTagState["entries"].array.first { $0["providerId"].string == providerId && $0["templateId"].string == templateId }?["tags"] ?? .null)
    }
    func refreshCustomTags() async throws { customTagState = try await backend.request("custom-tags") }
    @Published var ready = false
    @Published var busy = false
    @Published var message = ""
    @Published var error: String?
    @Published var sheet: Sheet?
    @Published var query = ""
    @Published var dataProfile = ""
    @Published var provider = ""
    @Published var result: JSON = .null
    @Published var thumbnails: JSON = .null
    @Published var selectedReferences: [String: JSON] = [:]
    @Published var referenceStates: [String: JSON] = [:]
    var pendingCopyAfterCache: [JSON] = []
    @Published var favorites: [JSON] = []
    @Published var library: [JSON] = []
    @Published var libraryBinding = DirectoryBindingDraft()
    @Published var workspaceBinding = DirectoryBindingDraft()
    @Published var connectionConfiguration = ""
    @Published var integrations: JSON = .null
    @Published var previewCache: JSON = .null
    @Published var networkAccess: JSON = .null
    @Published var providers: [JSON] = []
    @Published var syncingGallery = false
    @Published var failedPrefetchIds: Set<String> = []
    private var pages: [Int: (JSON, JSON)] = [:]
    private var starting = false
    private let thumbnailImages: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 48
        cache.totalCostLimit = 24 * 1024 * 1024
        return cache
    }()

    func perform(_ task: @escaping () async throws -> Void) {
        if busy { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await task() } catch { self.error = friendlyNetworkError(error) }
        }
    }
    func start() async {
        if starting || ready { return }
        starting = true
        defer { starting = false }
        do {
            try await backend.start()
            syncingGallery = section == .discover
            ready = true
            // The native packaging smoke binds its isolated Library before
            // asking for cache/provider status. Those status endpoints create
            // derived cache directories, which would make the unbound target
            // look like an unrelated non-empty directory.
            if ProcessInfo.processInfo.environment["SFL_NATIVE_SMOKE"] == "1" {
                return
            }
            if let state = try? await backend.request("state") { clientVersion = state["version"].string }
            Task { await checkForUpdates() }
            try await status()
            try await loadFavorites()
            if section == .discover {
                do { try await gallery() } catch { self.error = friendlyNetworkError(error) }
            } else if section == .library {
                do { try await loadLibrary() } catch { self.error = friendlyNetworkError(error) }
            }
            syncingGallery = false
        } catch { self.error = friendlyNetworkError(error); syncingGallery = false }
    }
    func checkForUpdates(manual: Bool = false) async {
        guard ready, !checkingUpdates else { return }
        checkingUpdates = true
        updateCheckError = ""
        defer { checkingUpdates = false }
        do {
            let result = try await backend.request("updates/check", object(["force": .bool(manual)]))
            clientVersion = result["currentVersion"].string
            // Keep a previously discovered update visible if a subsequent check fails.
            if result["status"].string == "error" { updateCheckError = result["message"].string }
            else {
                clientUpdate = result
                if manual { dismissedUpdateVersion = "" }
            }
        } catch {
            updateCheckError = "无法检查更新，请检查本地服务、网络或系统代理后重试。"
        }
    }
    func status() async throws {
        try? await refreshCustomTags()
        let value = try await backend.call("figure_library_source_status")
        let library = value["library"], workspace = value["workspace"], setup = value["setup"]
        let source = library["directorySource"].string
        libraryBinding.receive(path: source == "legacy-default" ? "" : library["root"].string, bound: setup["libraryBound"], source: source)
        workspaceBinding.receive(path: workspace["root"].string, bound: setup["workspaceBound"], source: workspace["directorySource"].string)
        if let connection = try? await backend.request("connection") { connectionConfiguration = connection.pretty }
        if let cache = try? await backend.request("preview-cache") { previewCache = cache }
        if let network = try? await backend.request("network-access") { networkAccess = network }
        let listed = try await backend.call("figure_library_list_provider_sources")
        let sources = listed["result"]["sources"].array
        providers = sources.isEmpty ? listed["sources"].array : sources
    }
    func changeProvider(title: String, _ arguments: [String: JSON]) async throws {
        let value = try await backend.call("figure_library_plan_provider_source_change", arguments)
        if value["envelope"]["outcome"].string == "ok" {
            message = value["envelope"]["summary"].string.isEmpty ? "来源已是最新，无需确认。" : value["envelope"]["summary"].string
            try await status()
            return
        }
        let plan = value["plan"]
        sheet = .plan(PendingPlan(title: title, value: value, operation: "figure_library_apply_provider_source_change", arguments: [
            "planDigest": plan["planDigest"],
            "operationId": text(UUID().uuidString),
            "expectedAction": arguments["action"] ?? plan["action"],
            "expectedProviderId": arguments["expectedProviderId"] ?? arguments["providerId"] ?? plan["providerId"],
        ], after: { [weak self] in try await self?.status(); self?.message = "来源配置已更新。" }))
    }
    func clearPreviewCache() async throws {
        previewCache = try await backend.request("preview-cache", object(["action": text("clear")]))
        message = "已清除 \(previewCache["removed"].int) 张缓存图片。"
    }
    func prefetchPreviewCache(_ providerId: String) async throws {
        previewCache = try await backend.request("preview-cache", object(["action": text("prefetch"), "providerId": text(providerId)]))
        let prefetch = previewCache["prefetch"]
        let label = previewCache["galleries"].array.first { $0["providerId"].string == providerId }?["sourceLabel"].string ?? providerId
        if prefetch["failed"].int > 0 {
            failedPrefetchIds.insert(providerId)
            message = "「\(label)」已下载 \(prefetch["downloaded"].int) 张，已有 \(prefetch["alreadyCached"].int) 张，失败 \(prefetch["failed"].int) 张。可检查系统代理后重试。"
        } else if prefetch["downloaded"].int > 0 {
            failedPrefetchIds.remove(providerId)
            message = "「\(label)」已缓存 \(prefetch["downloaded"].int + prefetch["alreadyCached"].int) 张预览图。"
        } else {
            failedPrefetchIds.remove(providerId)
            message = "「\(label)」的预览图已在缓存中。"
        }
    }
    func cacheGallery(_ providerId: String) -> JSON? {
        previewCache["galleries"].array.first { $0["providerId"].string == providerId }
    }
    func saveNetworkAccess(useSystemProxy: Bool, httpsProxy: String) async throws {
        networkAccess = try await backend.request("network-access", object(["useSystemProxy": .bool(useSystemProxy), "httpsProxy": text(httpsProxy)]))
        let active = networkAccess["activeProxy"].string
        message = useSystemProxy
            ? (active.isEmpty ? "已启用系统代理，但未检测到本机回环代理。" : "已启用系统代理：\(active)")
            : "已关闭系统代理，将直连 GitHub。"
    }
    func revealPreviewCache() {
        let directory = previewCache["directory"].string
        guard !directory.isEmpty else { return }
        if FileManager.default.fileExists(atPath: directory) {
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: directory)])
        } else {
            message = "缓存目录尚未创建；请先对某个图库执行「缓存图片」。"
        }
    }
    func display(_ response: JSON) throws {
        let next = try backend.check(response)
        if result["resultSetId"] != next["resultSetId"] { pages.removeAll(); selectedReferences.removeAll(); referenceStates.removeAll() }
        result = next
        thumbnails = response["_meta"]["candidatePreviews"]
        pages[next["pageIndex"].int] = (next, thumbnails)
    }
    func gallery() async throws {
        query = ""
        let showSync = result == .null || result["candidates"].array.isEmpty
        if showSync { syncingGallery = true }
        defer { if showSync { syncingGallery = false } }
        var arguments: [String: JSON] = ["limit": .integer(12)]
        if !customTagFilter.isEmpty { arguments["customTag"] = text(customTagFilter) }
        if !provider.isEmpty { arguments["providerIds"] = .array([text(provider)]) }
        try display(await backend.request("gallery", object(arguments)))
    }
    func search() async throws {
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { try await gallery(); return }
        let showSync = result == .null || result["candidates"].array.isEmpty
        if showSync { syncingGallery = true }
        defer { if showSync { syncingGallery = false } }
        var arguments: [String: JSON] = ["query": text(query), "limit": .integer(12)]
        if !customTagFilter.isEmpty { arguments["customTag"] = text(customTagFilter) }
        if !provider.isEmpty { arguments["providerIds"] = .array([text(provider)]) }
        if !dataProfile.isEmpty { arguments["dataProfile"] = text(dataProfile) }
        try display(await backend.request("gallery", object(arguments)))
    }
    func nextPage() async throws {
        let cursor = result["pagination"]["nextCursor"]
        guard !cursor.string.isEmpty else { return }
        try display(await backend.request("call", object(["name": text("figure_library_search_page"), "arguments": object(["resultSetId": result["resultSetId"], "cursor": cursor]) ])))
    }
    func previousPage() {
        if let previous = pages[result["pageIndex"].int - 1] { result = previous.0; thumbnails = previous.1 }
    }
    func thumbnail(_ candidate: JSON, from scopedThumbnails: JSON? = nil) -> NSImage? {
        let id = candidate["candidateId"].string
        let preview = (scopedThumbnails ?? thumbnails)[id]
        let value = preview["previewDataUrl"].string
        guard !value.isEmpty else { return nil }
        // The candidate ID already includes its result scope (also for favorite details).
        let digest = preview["previewSha256"].string
        let key = (digest.isEmpty ? "candidate:\(id)" : "sha256:\(digest)") as NSString
        if let cached = thumbnailImages.object(forKey: key) { return cached }
        guard let payload = value.split(separator: ",", maxSplits: 1).last,
              let data = Data(base64Encoded: String(payload)), let image = NSImage(data: data) else { return nil }
        let decodedBytes = image.representations.reduce(0.0) { cost, rep in
            cost + Double(max(0, rep.pixelsWide)) * Double(max(0, rep.pixelsHigh)) * 4
        }
        let cost = Double(data.count) + decodedBytes
        if cost <= Double(thumbnailImages.totalCostLimit) {
            thumbnailImages.setObject(image, forKey: key, cost: Int(cost))
        }
        return image
    }
    func loadFavorites() async throws { favorites = try await backend.request("favorites")["items"].array }
    func favorite(_ candidate: JSON) -> JSON? {
        favorites.first { $0["exactSelector"] == candidate["exactSelector"] }
    }
    func toggleFavorite(_ candidate: JSON, resultSetId: String) async throws {
        let arguments: [String: JSON]
        if let existing = favorite(candidate) { arguments = ["action": text("remove"), "id": existing["id"]] }
        else { arguments = ["action": text("add"), "resultSetId": text(resultSetId), "candidateId": candidate["candidateId"]] }
        favorites = try await backend.request("favorites", object(arguments))["items"].array
    }
    func removeFavorite(_ entry: JSON) async throws {
        favorites = try await backend.request("favorites", object(["action": text("remove"), "id": entry["id"]]))["items"].array
    }
    func openFavorite(_ entry: JSON) async throws {
        let response = try await backend.request("favorites", object(["action": text("open"), "id": entry["id"]]))
        let favoriteResult = try backend.check(response)
        guard let row = favoriteResult["candidates"].array.first(where: { $0["exactSelector"] == entry["exactSelector"] }),
              let detail = CandidateDetailPage(result: favoriteResult, thumbnails: response["_meta"]["candidatePreviews"], candidateId: row["candidateId"]) else {
            throw LocalError(message: "暂时无法打开收藏的精确版本，已保留原搜索结果。")
        }
        guard section == .favorites else { return }
        sheet = .candidate(detail)
    }
    func openGalleryCandidate(_ candidate: JSON) {
        if let page = CandidateDetailPage(result: result, thumbnails: thumbnails, candidateId: candidate["candidateId"]) {
            sheet = .candidate(page)
        }
    }
    func loadLibrary() async throws { try? await refreshCustomTags(); library = try backend.check(await backend.request("library"))["items"].array }
    func inspect(_ templateID: String) async throws { sheet = .library(try await backend.call("figure_library_review_open", ["templateId": text(templateID)])) }
    func chooseDirectory() -> String? {
        let panel = NSOpenPanel(); panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.canCreateDirectories = true
        return panel.runModal() == .OK ? panel.url?.path : nil
    }
    func chooseFile(_ types: [String]) -> URL? {
        let panel = NSOpenPanel(); panel.canChooseDirectories = false; panel.canChooseFiles = true; panel.allowedFileTypes = types
        return panel.runModal() == .OK ? panel.url : nil
    }
    func planBinding(_ kind: DirectoryBindingKind) async throws {
        let isLibrary = kind == .library
        let draft = isLibrary ? libraryBinding : workspaceBinding
        guard draft.canReview else { return }
        let scope = isLibrary ? "global" : "workspace"
        let args = isLibrary ? ["libraryDirectory": text(draft.path), "migrationMode": text("none")] : ["workspaceDirectory": text(draft.path)]
        let value = try await backend.call("figure_library_plan_bind_" + scope, args)
        guard (isLibrary ? libraryBinding.path : workspaceBinding.path) == draft.path else {
            message = "输入的目录已更改，请重新检查当前路径。"; return
        }
        sheet = .plan(PendingPlan(title: isLibrary ? "设置图库存储位置" : "设置本地工作区", value: value, operation: "figure_library_apply_bind_" + scope,
            arguments: ["planDigest": value["plan"]["planDigest"], "operationId": text(UUID().uuidString)], after: { [weak self] in
                guard let self = self else { return }
                if isLibrary, self.libraryBinding.path == draft.path { self.libraryBinding.path = self.libraryBinding.saved }
                if !isLibrary, self.workspaceBinding.path == draft.path { self.workspaceBinding.path = self.workspaceBinding.saved }
                self.message = isLibrary ? "图库位置已保存。" : "工作区位置已保存。"
            }))
    }
    func apply(_ plan: PendingPlan) async throws {
        _ = try await backend.call(plan.operation, plan.arguments, approve: true)
        sheet = nil
        try await status()
        if section == .library { try await loadLibrary() }
        await Task.yield()
        try await plan.after?()
    }
    func lifecycle(_ templateID: String, _ action: String) async throws {
        let names: [String: (String, String)] = ["publish": ("publish_working_revision", "发布不可变版本"), "discard": ("discard_working_revision", "丢弃当前草稿")]
        guard let config = names[action] else { return }
        let value = try await backend.call("figure_library_plan_" + config.0, ["templateId": text(templateID)])
        let plan = value["plan"]
        sheet = .plan(PendingPlan(title: config.1, value: value, operation: "figure_library_apply_" + config.0, arguments: ["planDigest": plan["planDigest"], "operationId": text(UUID().uuidString), "expectedTemplateId": text(templateID), "expectedSeriesDigest": plan["expectedSeriesDigest"]], after: { [weak self] in try await self?.loadLibrary() }))
    }
    func materialize(_ candidate: JSON, presentation: UUID, preview: JSON, image: Data, destination: String, network: Bool) async throws {
        let owner = presentation.uuidString
        guard sheet?.id == owner else { return }
        do {
            let confirmed = try await backend.confirm(preview, image: image)
            guard sheet?.id == owner else { return }
            let value = try await backend.call("figure_library_plan_materialize", ["providerId": candidate["providerId"], "exactSelector": candidate["exactSelector"], "previewReceipt": confirmed["previewReceipt"], "destination": text(destination), "allowNetwork": .bool(network)])
            guard sheet?.id == owner else { return }
            let plan = value["plan"]
            sheet = .plan(PendingPlan(title: "将「\(candidate["title"].string)」保存到项目", value: value, operation: "figure_library_apply_materialize", arguments: ["planDigest": plan["planDigest"], "operationId": text(UUID().uuidString), "expectedProviderId": candidate["providerId"], "expectedTarget": plan["target"]], after: { [weak self] in self?.message = "模板已保存。未执行绘图代码。" }))
        } catch {
            if sheet?.id == owner { throw error }
        }
    }
    func importAsset(title: String, description: String, application: String, dataProfile: String, license: String, language: String, image: URL, code: URL?) async throws {
        let imagePath = try await backend.upload(image)
        let codePath = try await code.asyncMap { try await self.backend.upload($0) }
        var arguments: [String: JSON] = [
            "mode": text("create"), "title": text(title), "description": text(description), "application": text(application), "dataProfile": text(dataProfile), "license": text(license),
            "assetKind": text(codePath == nil ? "visual_reference" : "plot_template"), "codeStatus": text(codePath == nil ? "none" : "scaffold"), "executionStatus": text("not_run"),
            "visualAssets": .array([object(["assetId": text("reference"), "sourcePath": text(imagePath), "visualRole": text("source_reference")])]),
            "confirmations": object(["createOrUpdate": .bool(true), "figureUnitBoundary": .bool(true), "multiImageGrouping": .bool(true), "primaryPreview": .bool(true), "assetKind": .bool(true), "canonicalImplementation": .bool(true), "codeRelationships": .bool(true), "codeOrigin": .bool(true), "executionClaim": .bool(true), "duplicateDecision": text("create_new")])
        ]
        if let codePath = codePath {
            var asset = ["assetId": text("code"), "sourcePath": text(codePath), "codeOrigin": text("user_supplied")]
            if !language.isEmpty {
                arguments["language"] = text(language)
                asset["language"] = text(language)
            }
            arguments["codeAssets"] = .array([object(asset)])
            arguments["canonicalCodeAssetId"] = text("code")
            arguments["figureCodeLinks"] = .array([object(["visualAssetId": text("reference"), "codeAssetIds": .array([text("code")]), "relationship": text("user_supplied_pair"), "confirmedBy": text("user"), "evidence": text("用户在本地客户端提供图片与代码并明确确认关联。")])])
        }
        let value = try await backend.call("figure_library_plan_working_revision", arguments)
        let plan = value["plan"]
        sheet = .plan(PendingPlan(title: "创建参考图", value: value, operation: "figure_library_apply_working_revision", arguments: ["planDigest": plan["planDigest"], "operationId": text(UUID().uuidString), "expectedAction": plan["action"], "expectedTemplateId": plan["templateId"], "expectedSeriesDigest": plan["expectedSeriesDigest"]], after: { [weak self] in self?.section = .library; try await self?.loadLibrary(); self?.message = "已保存为草稿，审阅后可发布。" }))
    }
}

extension Optional {
    func asyncMap<T>(_ transform: (Wrapped) async throws -> T) async rethrows -> T? {
        if let value = self { return try await transform(value) }; return nil
    }
}
