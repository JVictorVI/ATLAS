import * as path from "node:path";
import { loadTypeScript, projectRoot as root } from "./load-typescript.mjs";

const loadDefaults = await loadTypeScript("src/repository/AtlasConfigDefaults.ts");
const loadProfiles = await loadTypeScript("src/services/AtlasContextProfileService.ts");

export function createChatEnvironment() {
  const messages = [];
  const broadcasts = [];
  const calls = [];
  const notifications = [];
  const uri = value => ({ fsPath: path.resolve(value), toString: () => value });
  const vscode = {
    Uri: {
      file: uri,
      parse: value => ({ fsPath: value, toString: () => value }),
      joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)),
    },
    FileType: { File: 1, Directory: 2 },
    ProgressLocation: { Notification: 15 },
    CancellationTokenSource: class {
      token = { isCancellationRequested: false };
      cancel() { this.token.isCancellationRequested = true; }
      dispose() {}
    },
    RelativePattern: class {
      constructor(base, pattern) { this.base = base; this.pattern = pattern; }
    },
    window: {
      showInformationMessage: async (...args) => { notifications.push(["info", ...args]); },
      showWarningMessage: async (...args) => { notifications.push(["warning", ...args]); },
      showErrorMessage: async (...args) => { notifications.push(["error", ...args]); },
      showOpenDialog: async () => undefined,
      showInputBox: async () => undefined,
      showQuickPick: async () => undefined,
      withProgress: async (_options, action) => action({ report() {} }, { onCancellationRequested() {} }),
    },
    workspace: {
      workspaceFolders: [{ uri: uri(path.join(root, "test-workspace")) }],
      getWorkspaceFolder: () => undefined,
      fs: { readDirectory: async () => [], stat: async () => ({ size: 100 }) },
      findFiles: async () => [],
      getConfiguration: () => ({ get: () => "left" }),
    },
    commands: { executeCommand: async (...args) => { calls.push(["command", ...args]); } },
    env: { openExternal: async value => { calls.push(["openExternal", value.toString()]); } },
  };
  const { AtlasConfigDefaults: TestConfigDefaults } = loadDefaults(vscode);
  const { AtlasContextProfileService: TestProfiles } = loadProfiles(vscode);
  let config = new TestConfigDefaults().createDefaultConfig();
  config.updatedAt = "2026-01-01T00:00:00Z";
  const state = {
    models: [{ id: "local-1", name: "Local one", path: path.join(root, "models/local-1.gguf") }],
    embeddingModels: [{ id: "atlas-embedding", name: "Embedding", source: "bundled" }],
    installed: new Set(["cpu", "cuda"]),
    managed: new Set(["cpu", "cuda"]),
    projects: [], documents: [],
    runtime: { available: true, running: true, host: "localhost", port: 8000, dataPath: "rag" },
    activeSessionId: "session-1",
    sessions: [{ id: "session-1", title: "Chat", messages: [], architecturalSummary: "", createdAt: "now", updatedAt: "now" }],
    quickGenerations: [], editGenerations: [],
  };
  config.llms.selection.local.activeModelId = "local-1";
  const record = (name, result) => (...args) => { calls.push([name, ...args]); return result; };
  const activeModel = () => state.models.find(m => m.id === config.llms.selection.local.activeModelId);
  const sessionService = {
    getActiveSessionId: () => state.activeSessionId,
    getActiveSession: () => state.sessions.find(s => s.id === state.activeSessionId),
    getSession: id => state.sessions.find(s => s.id === id),
    ensureActiveSession: () => sessionService.getActiveSession(),
    getWindowMessages: session => session.messages,
    listSessions: () => state.sessions.map(({ id, title }) => ({ id, title })),
    switchSession: id => { state.activeSessionId = id; return sessionService.getSession(id); },
    renameSession: (id, title) => Object.assign(sessionService.getSession(id), { title }),
    deleteSession: id => { state.sessions = state.sessions.filter(s => s.id !== id); },
    createSession: title => {
      const session = { ...state.sessions[0], id: "session-new", title, messages: [] };
      state.sessions.push(session);
      state.activeSessionId = session.id;
      return session;
    },
    appendMessage: async (id, message) => { sessionService.getSession(id).messages.push(message); },
    summarizeIfNeeded: async () => {},
  };
  const configManager = {
    getConfig: () => config,
    getDefaultConfig: () => new TestConfigDefaults().createDefaultConfig(),
    saveConfig: value => { config = value; },
    getSection: section => config[section],
    getCurrentMode: () => config.llms.selection.mode,
    isLocalMode: () => config.llms.selection.mode === "local",
    isCloudMode: () => config.llms.selection.mode === "cloud",
    setMode: mode => { config.llms.selection.mode = mode; },
    getAllProviders: () => [{ id: "OpenAI", label: "OpenAI" }, { id: "HuggingFace", label: "Hugging Face" }],
    getLocalModels: () => state.models,
    getActiveLocalModel: activeModel,
    getLocalModel: id => state.models.find(m => m.id === id),
    setActiveLocalModel: id => { config.llms.selection.local.activeModelId = id; },
    setActiveCloudModel: id => { config.llms.selection.cloud.activeModelId = id; },
    setSelectedCloudProvider: id => { config.llms.selection.cloud.providerId = id; },
    getSelectedCloudProviderId: () => config.llms.selection.cloud.providerId,
    getSelectedCloudModelId: () => config.llms.selection.cloud.activeModelId,
    updateModel: (id, changes) => { calls.push(["updateModel", id, changes]); Object.assign(state.models.find(m => m.id === id), changes); },
    removeModel: id => { state.models = state.models.filter(m => m.id !== id); },
    updateCustomRoot: custom => { config.custom = custom; return config; },
    updateCloudConfigs: changes => { Object.assign(config.cloudConfigs, changes); return config; },
    updateUiSettings: changes => { Object.assign(config.ui, changes); return config; },
    updateRagSettings: changes => { config.rag = { ...config.rag, ...changes }; return config; },
    getContextProfile: mode => TestProfiles.resolve(config, mode),
    getContextProfileRag: mode => TestProfiles.resolveRag(config, mode),
    setContextProfile: (profile, mode) => { config.custom.contextProfiles[mode] = profile; },
    getStaticAnalysisConfig: () => config.custom.staticAnalysis,
    isRefactoringEnabled: () => config.custom.refactoring.enabled,
    isStaticAnalysisEnabledFor: () => false,
    requireResolvedSelectionForCurrentMode: () => ({ model: activeModel() }),
  };
  const deps = {
    configManager, sessionService,
    apiKeyManager: { handleMessage: record("apiKey", false) },
    cloudApiService: { getModelsForCurrentProvider: async () => [{ id: "cloud-1", label: "Cloud one" }] },
    inferenceService: { sendChat: async () => ({ content: "Hello", providerId: "local", modelId: "local-1" }) },
    promptAssemblyService: { buildMessages: () => ({ mode: "developer-assistant", messages: [] }) },
    promptCustomizationService: { getBehaviorConfig: () => ({ language: "pt" }), saveBehaviorConfig: value => value },
    hardwareDiagnosticService: { getHardwareInfo: async () => ({ ram: "16GB", cpu: "CPU", gpu: "GPU", storage: "SSD", ramBytes: 16, cpuCores: 8, gpuVramBytes: 4, storageFreeBytes: 10, storageType: "SSD" }) },
    sendModelsToWebview: record("sendModels"),
    broadcastMessage: message => { broadcasts.push(structuredClone(message)); },
    openPanel: record("openPanel"), openSearchModelDetails: record("openDetails"),
    openSidebarRepository: record("openRepository", Promise.resolve()),
    refreshLocalModels: () => state.models,
    startLocalEngine: record("startEngine", Promise.resolve()),
    stopLocalEngine: record("stopEngine"), promptStopLocalEngine: record("promptStop", Promise.resolve()),
    getLocalModelsDir: () => config.custom.localModels?.modelsDir || path.join(root, "models"),
    getLocalEnginesDir: () => config.custom.localEngine?.enginesDir || path.join(root, "engine"),
    isLlamaEngineDownloaded: async () => true,
    isLlamaEngineTypeDownloaded: type => state.installed.has(type),
    isManagedLlamaEngineTypeDownloaded: type => state.managed.has(type),
    getLlamaEngineInstallInfo: () => ({ cpu: {}, cuda: {}, vulkan: {} }),
    deleteManagedLlamaEngine: type => { state.installed.delete(type); return state.managed.delete(type); },
    downloadConfiguredLlamaEngine: record("downloadEngine", Promise.resolve()),
    updateConfiguredLlamaEngine: record("updateEngine", Promise.resolve()),
    checkConfiguredLlamaEngineUpdate: async () => ({ engineType: "cpu", installed: true, managed: true, updateAvailable: true, currentVersion: "1", latestVersion: "2" }),
    searchHuggingFaceModels: async (query, filter, offset, limit) => { calls.push(["search", query, filter, offset, limit]); return { models: [{ id: "org/model" }], offset, limit, hasNextPage: true }; },
    getHuggingFaceModelDetails: async id => ({ id }),
    downloadHuggingFaceModel: record("downloadModel", Promise.resolve({ targetPath: "model.gguf", format: "GGUF" })),
    refreshRagEmbeddingModels: () => state.embeddingModels,
    getRagEmbeddingModelsDir: () => "embeddings",
    deleteRagEmbeddingModel: id => { state.embeddingModels = state.embeddingModels.filter(m => m.id !== id); return state.embeddingModels; },
    downloadDefaultRagEmbeddingModel: async () => state.embeddingModels[0],
    getRagRuntimeStatus: () => state.runtime,
    initializeRag: async () => { state.runtime.running = true; return state.runtime; },
    stopRag: () => { state.runtime.running = false; },
    listRagProjects: () => state.projects, listExternalRagDocuments: () => state.documents,
    markRagProjectsOutdated: record("markOutdated"),
    getRagContext: async () => ({ context: ["RAG context"], sources: [] }),
    deleteRagProject: async id => { state.projects = state.projects.filter(p => p.projectId !== id); },
    deleteAllRagProjects: async () => { state.projects = []; },
    deleteExternalRagDocument: async id => { state.documents = state.documents.filter(d => d.sourceId !== id); return state.documents; },
    clearExternalRagDocuments: async () => { state.documents = []; return []; },
    addExternalRagDocuments: async () => ({ documents: [], imported: [], skipped: [] }),
    indexRagProject: async id => ({ projectId: id }),
    indexSelectedFolder: async folder => ({ projectId: folder.fsPath }),
    getChatEditorContext: () => null,
    executeQuickAnalysis: record("quickAnalysis", Promise.resolve()),
    cancelQuickAnalysis: record("cancelQuick"), cancelCodeEdit: record("cancelEdit"),
    resolveCodeEditConfirmation: record("confirmation", true),
    clearQuickAnalysisDecorations: record("clearDecorations"),
    sendQuickAnalysisAvailability: record("availability", Promise.resolve()),
    getActiveQuickAnalysisGenerations: () => state.quickGenerations,
    getActiveCodeEditGenerations: () => state.editGenerations,
    executeArchitectureGuidedEdit: record("architectureEdit", Promise.resolve({ approved: true, appliedEdits: 1 })),
    isOperationalCodeEditRequest: () => false,
    formatCodeEditResult: () => "Changes applied",
    isChatViewVisible: () => true,
    focusChatView: record("focusChat", Promise.resolve()),
  };
  const webview = { postMessage: async message => { messages.push(structuredClone(message)); return true; } };
  return {
    deps, state, vscode, webview, messages, broadcasts, calls, notifications,
    get config() { return config; },
    last: type => messages.filter(m => m.type === type).at(-1),
    lastBroadcast: type => broadcasts.filter(m => m.type === type).at(-1),
  };
}
