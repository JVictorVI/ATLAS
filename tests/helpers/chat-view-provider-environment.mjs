import * as path from "node:path";
import { loadTypeScript, projectRoot } from "./load-typescript.mjs";
import { createChatEnvironment } from "./chat-environment.mjs";

const groups = {
  "../managers/": ["ApiKeyManager", "AtlasConfigManager"],
  "../repository/": ["AtlasConfigRepository", "AtlasConfigDefaults", "AtlasHistoryRepository", "AtlasRagRepository"],
  "../prompt/": ["AtlasPromptAssemblyService", "AtlasSystemPromptPolicyService", "AtlasPromptCustomizationService", "AtlasPromptModeResolver"],
  "../services/": [
    "CloudApiService", "LocalApiService", "AtlasInferenceService", "AtlasLocalModelDiscoveryService",
    "AtlasLocalEngineService", "HuggingFaceModelService", "AtlasQuickAnalysisService", "AtlasCodeEditService",
    "AtlasDocumentStructureService", "AtlasSessionService", "AtlasChromaService", "AtlasRagService",
    "AtlasEmbeddingService", "AtlasEmbeddingModelDiscoveryService", "AtlasEngineDownloadService", "HardwareDiagnosticService", "AtlasLayoutService",
  ],
  "./": ["AtlasEditorContextService", "AtlasQuickAnalysisController", "AtlasCodeEditController", "ChatPanelManager", "ChatMessageRouter", "ChatModelWebviewService"],
};
const boundaries = Object.entries(groups).flatMap(([prefix, names]) => names.map(name => [prefix + name, name]));
const load = await loadTypeScript("src/providers/ChatViewProvider.ts", { mockImports: boundaries.map(([module]) => module) });

export async function flushViewTasks() {
  // Drain detached startup/message continuations without wall-clock timers.
  await new Promise(resolve => setImmediate(resolve));
}

export function createChatViewProviderEnvironment(t) {
  const h = createChatEnvironment();
  h.config.custom.localEngine = { prepareOnAtlasOpen: false, startOnAtlasOpen: false };
  h.config.rag.indexOnStartup = false;
  h.state.anyEngine = true;
  h.state.configuredEngine = true;
  h.state.running = false;
  h.state.available = false;
  h.state.hasEditor = true;
  h.state.activeAnalyses = [];
  h.progress = [];
  h.constructed = {};
  h.logs = [];
  for (const level of ["error", "warn", "log"]) {
    t.mock.method(console, level, (...args) => { h.logs.push([level, ...args]); });
  }
  const record = (name, result) => (...args) => { h.calls.push([name, ...args]); return result; };
  h.count = name => h.calls.filter(([called]) => called === name).length;
  h.secrets = new Map();
  h.context = { subscriptions: [], secrets: {
    get: async key => h.secrets.get(key),
    store: async (key, value) => { h.secrets.set(key, value); },
    delete: async key => { h.secrets.delete(key); },
  } };
  h.services = Object.fromEntries(boundaries.map(([, name]) => [name, {}]));
  Object.assign(h.services, {
    AtlasConfigManager: h.deps.configManager,
    HardwareDiagnosticService: h.deps.hardwareDiagnosticService,
    ApiKeyManager: { getRawKey: record("getKey", Promise.resolve("fixture-token")) },
    AtlasLayoutService: { moveAtlasTo: record("layout", Promise.resolve()) },
    AtlasLocalModelDiscoveryService: {
      getModelsDir: () => path.join(projectRoot, "fixture-models"),
      refreshLocalModels: () => { h.calls.push(["refreshLocal"]); return h.state.models; },
    },
    AtlasEmbeddingModelDiscoveryService: {
      getModelsDir: () => "fixture-embeddings",
      refreshEmbeddingModels: record("refreshEmbeddings", []),
      downloadDefaultEmbeddingModel: record("defaultEmbedding", Promise.resolve({ id: "embedding" })),
      deleteEmbeddingModel: record("deleteEmbedding", []),
    },
    AtlasLocalEngineService: {
      onStatus: listener => { h.engineStatus = listener; },
      isRunning: () => h.state.running,
      getEnginesDir: () => "fixture-engines",
      ensureEngine: async model => { h.calls.push(["ensureEngine", model]); h.state.running = true; },
      stopEngine: options => { h.calls.push(["stopEngine", options]); h.state.running = false; },
    },
    AtlasEngineDownloadService: {
      isAnyEngineDownloaded: () => h.state.anyEngine,
      isEngineDownloaded: type => type ? h.state.installed.has(type) : h.state.configuredEngine,
      isManagedEngineDownloaded: type => h.state.managed.has(type),
      getEnginesDir: () => "download-engines",
      getEngineInstallInfo: record("installInfo", { cpu: { version: "1" } }),
      deleteManagedEngine: record("deleteEngine", true),
      ensureEngineDownloaded: async status => { h.calls.push(["downloadEngine", status]); status("Engine pronta"); h.state.anyEngine = true; },
      ensureConfiguredEngineDownloaded: async (status, signal) => { h.calls.push(["downloadConfigured", status, signal]); h.state.configuredEngine = true; },
      checkConfiguredEngineUpdate: record("checkUpdate", Promise.resolve({ updateAvailable: true })),
      updateConfiguredEngine: record("updateEngine", Promise.resolve()),
    },
    HuggingFaceModelService: {
      getModelDetails: async id => { h.calls.push(["modelDetails", id]); return { id, format: "GGUF" }; },
      searchModels: record("searchModels", Promise.resolve({ models: [] })),
      downloadModel: async (model, file, progress, signal) => {
        h.calls.push(["downloadModel", model, file, progress, signal]);
        progress({ percent: 25 }); progress({ percent: 100 });
        return path.join(projectRoot, "fixture-models", file);
      },
    },
    AtlasRagService: {
      onProjectsChanged: listener => { h.projectsChanged = listener; },
      listProjects: () => h.state.projects,
      listExternalDocuments: () => h.state.documents,
      initialize: record("initializeRag", Promise.resolve(h.state.runtime)),
      getRuntimeStatus: () => h.state.runtime,
      indexProject: record("indexProject", Promise.resolve({ projectId: "p" })),
      addExternalDocuments: record("addDocuments", Promise.resolve([])),
      deleteExternalDocument: record("deleteDocument", Promise.resolve([])),
      deleteAllExternalDocuments: record("clearDocuments", Promise.resolve([])),
      indexCurrentWorkspace: record("indexWorkspace", Promise.resolve({ projectId: "workspace" })),
      indexSelectedFolder: record("indexFolder", Promise.resolve({ projectId: "folder" })),
      registerSelectedFolder: record("registerFolder", { projectId: "folder" }),
      deleteProjectIndex: record("deleteProject", Promise.resolve()),
      deleteAllProjectIndexes: record("deleteProjects", Promise.resolve()),
      retrieveContext: record("context", Promise.resolve({ context: [], sources: [] })),
      markAllProjectsOutdated: record("outdated"),
      dispose: record("disposeRag"),
    },
    AtlasQuickAnalysisController: {
      execute: record("quick", Promise.resolve()),
      cancelActiveAnalysis: record("cancelQuick"),
      serializeActiveGenerations: () => h.state.quickGenerations,
      clearActiveDecorations: record("clearDecorations"),
      getActiveAnalyses: () => h.state.activeAnalyses,
      hasActiveDecorations: () => h.state.available,
      hasAnalyzableEditor: () => h.state.hasEditor,
      dispose: record("disposeQuick"),
    },
    AtlasCodeEditController: {
      shouldApplyDirectEditRequest: record("editIntent", true),
      executeDirectEdit: record("directEdit", Promise.resolve({ approved: true })),
      executeArchitectureGuidedEdit: record("architectureEdit", Promise.resolve({ appliedEdits: 2 })),
      cancelActiveEdit: record("cancelEdit"),
      resolvePendingConfirmation: record("confirmEdit", true),
      serializeActiveGenerations: () => h.state.editGenerations,
    },
    AtlasCodeEditService: { formatResultMessage: record("formatEdit", "Edited"), dispose: record("disposeEdits") },
    AtlasEditorContextService: {
      getChatEditorContext: record("editorContext", { content: "editor" }),
      buildEditorAnalysisContext: record("analysisContext", "analysis"),
    },
    AtlasDocumentStructureService: {
      collect: record("collect", Promise.resolve({ symbols: [] })),
      buildSummary: record("structure", "Structure"),
      buildDiagnosticsSummary: record("diagnostics", "Diagnostics"),
      buildSymbolRelationsSummary: record("relations", Promise.resolve("Relations")),
    },
    ChatModelWebviewService: { sendModelsToWebview: record("sendModels"), applySafeGpuLayersForModelPath: record("safeGpu") },
    ChatPanelManager: {
      setMessageHandler: handler => { h.panelMessage = handler; },
      getLocalResourceRoots: () => ["fixture-assets"],
      setInitialHtml: record("initialHtml", "<main>Chat</main>"),
      postMessage: message => { h.broadcasts.push(structuredClone(message)); },
      openPanel: record("openPanel"), openSearchModelDetails: record("openDetails"),
    },
    ChatMessageRouter: { handle: record("route", Promise.resolve()) },
  });
  h.vscode.window.withProgress = async (options, action) => {
    const listeners = new Set();
    const operation = { options, reports: [], token: {
      isCancellationRequested: h.state.progressCancelled === true,
      onCancellationRequested(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    }, listenerCount: () => listeners.size };
    operation.cancel = () => { operation.token.isCancellationRequested = true; for (const listener of [...listeners]) { listener(); } };
    h.progress.push(operation);
    return action({ report: update => operation.reports.push(update) }, operation.token);
  };
  const imports = Object.fromEntries(boundaries.map(([module, name]) => [module, {
    [name]: name === "AtlasLayoutService" ? h.services[name] : class {
      constructor(...args) { h.constructed[name] = args; return h.services[name]; }
    },
  }]));
  const { ChatViewProvider } = load(h.vscode, { imports });
  h.Provider = ChatViewProvider;
  h.provider = new ChatViewProvider(h.context);
  h.router = h.constructed.ChatMessageRouter[0];
  h.makeView = () => {
    let receive;
    let visibility;
    const messages = [];
    const view = { visible: true, webview: {
      postMessage: async message => { messages.push(structuredClone(message)); return true; },
      onDidReceiveMessage: handler => { receive = handler; return { dispose() {} }; },
    }, onDidChangeVisibility: handler => { visibility = handler; return { dispose() {} }; } };
    return Object.assign(view, { messages, receive: data => receive(data), changeVisibility: value => { view.visible = value; visibility(); }, last: type => messages.filter(message => message.type === type).at(-1) });
  };
  h.open = () => { const view = h.makeView(); h.provider.resolveWebviewView(view); return view; };
  return h;
}
