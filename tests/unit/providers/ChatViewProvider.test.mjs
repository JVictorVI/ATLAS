import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createChatViewProviderEnvironment as create, flushViewTasks } from "../../helpers/chat-view-provider-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

const readyProject = (id, status = "ready") => ({ projectId: id, name: `Project ${id}`, status });
const download = (h, signal, onProgress) => h.router.downloadHuggingFaceModel("org/model", "model.gguf", "Fixture model", onProgress, signal);

describe("ChatViewProvider", () => {
  test("constructs collaborators with shared configuration, inference and actual secret storage", async t => {
    const h = create(t);
    assert.equal(h.Provider.viewType, "atlas-chat.view");
    const [secrets, config] = h.constructed.ApiKeyManager;
    await secrets.store("fixture-key", "fixture-secret");
    assert.equal(h.secrets.get("fixture-key"), "fixture-secret");
    assert.equal(config, h.services.AtlasConfigManager);
    assert.deepEqual(h.constructed.AtlasInferenceService, [config, h.services.CloudApiService, h.services.LocalApiService]);
    assert.deepEqual(h.constructed.AtlasSessionService, [h.services.AtlasHistoryRepository, h.services.AtlasInferenceService]);
    assert.deepEqual(h.constructed.AtlasRagService, [config, h.services.AtlasChromaService, h.services.AtlasEmbeddingService, h.services.AtlasRagRepository]);
    assert.deepEqual(h.constructed.AtlasPromptAssemblyService, [h.services.AtlasSystemPromptPolicyService, h.services.AtlasPromptCustomizationService, h.services.AtlasPromptModeResolver]);
    assert.equal(h.router.configManager, config);
    assert.equal(h.router.sessionService, h.services.AtlasSessionService);
    assert.equal(h.router.inferenceService, h.services.AtlasInferenceService);
    assert.equal(h.count("route"), 0);
    assert.equal(h.progress.length, 0);
  });

  test("resolving the sidebar configures resources and sends selections without treating Hugging Face as an inference provider", async t => {
    const h = create(t);
    h.state.models = [{ id: "a", enabled: false }, { id: "b", name: "Model B", provider: "llama.cpp" }];
    h.config.llms.selection.local.activeModelId = "a";
    h.config.llms.selection.cloud = { providerId: "OpenAI", activeModelId: "cloud-id" };
    const view = h.open();
    await flushViewTasks();
    assert.deepEqual(view.webview.options, { enableScripts: true, localResourceRoots: ["fixture-assets"] });
    assert.equal(view.webview.html, "<main>Chat</main>");
    assert.deepEqual(h.calls.find(([name]) => name === "initialHtml"), ["initialHtml", view.webview, "chat"]);
    assert.deepEqual(view.last("informarLLMsCarregados").value, {
      selectedMode: "local", selectedProviderId: "OpenAI", selectedCloudModelId: "cloud-id", selectedLocalModelId: "a",
      providers: [{ id: "OpenAI", name: "OpenAI", type: "cloud", models: [] }],
      localModels: [{ id: "a", name: "a", provider: "Local", enabled: false }, { id: "b", name: "Model B", provider: "llama.cpp", enabled: true }], hardware: null,
    });
  });

  test("visibility refreshes current selections and synchronizes chat only when the sidebar becomes visible", async t => {
    const h = create(t);
    const view = h.open();
    await flushViewTasks();
    const count = view.messages.length;
    view.changeVisibility(false);
    assert.equal(view.messages.length, count);
    h.config.llms.selection.mode = "cloud";
    h.config.llms.selection.local.activeModelId = null;
    view.changeVisibility(true);
    await flushViewTasks();
    assert.equal(view.last("informarLLMsCarregados").value.selectedMode, "cloud");
    assert.equal(view.last("informarLLMsCarregados").value.selectedLocalModelId, null);
    assert.deepEqual(view.last("sincronizarChat"), { type: "sincronizarChat" });
    assert.equal(h.router.isChatViewVisible(), true);
    view.changeVisibility(false);
    assert.equal(h.router.isChatViewVisible(), false);
  });

  test("sidebar and panel messages reach the router and rejected handlers are logged", async t => {
    const h = create(t);
    const view = h.open();
    view.receive({ type: "sidebar" });
    h.panelMessage({ type: "panel" }, h.webview);
    assert.deepEqual(h.calls.filter(([name]) => name === "route"), [["route", { type: "sidebar" }, view.webview], ["route", { type: "panel" }, h.webview]]);
    const error = new Error("Handler failed");
    h.services.ChatMessageRouter.handle = async () => { throw error; };
    view.receive({ type: "failure" });
    await flushViewTasks();
    assert.ok(h.logs.some(([level, message, value]) => level === "error" && /processar mensagem/.test(message) && value === error));
  });

  test("router broadcasts, engine status and quick-analysis availability reach the active sidebar and panels", async t => {
    const h = create(t);
    h.router.broadcastMessage({ type: "before-sidebar" });
    assert.deepEqual(h.broadcasts, [{ type: "before-sidebar" }]);
    const view = h.open();
    h.router.broadcastMessage({ type: "both" });
    await h.engineStatus("Ready");
    h.constructed.AtlasQuickAnalysisController[2](true, false);
    assert.deepEqual(view.last("both"), { type: "both" });
    assert.deepEqual(view.last("engineLocalStatus"), { type: "engineLocalStatus", value: { message: "Ready" } });
    assert.deepEqual(view.last("disponibilidadeMarcacoesAnaliseRapida"), { type: "disponibilidadeMarcacoesAnaliseRapida", value: { available: true, hasEditorContext: false } });
    assert.deepEqual(h.lastBroadcast("disponibilidadeMarcacoesAnaliseRapida"), view.last("disponibilidadeMarcacoesAnaliseRapida"));
    assert.equal(h.notifications.length, 0);
  });

  test("repository navigation awaits focus before posting to the sidebar and works before a sidebar exists", async t => {
    const h = create(t);
    await h.router.openSidebarRepository();
    const view = h.open();
    const gate = deferred();
    h.vscode.commands.executeCommand = () => gate.promise;
    const pending = h.router.openSidebarRepository(true);
    assert.equal(view.last("mostrarRepositorioHuggingFace"), undefined);
    gate.resolve();
    await pending;
    assert.deepEqual(view.last("mostrarRepositorioHuggingFace"), { type: "mostrarRepositorioHuggingFace", showDownloads: true });
    h.router.openPanel("library"); h.router.openSearchModelDetails("org/model");
    assert.ok(h.calls.some(([name, viewName]) => name === "openPanel" && viewName === "library"));
    assert.ok(h.calls.some(([name, id]) => name === "openDetails" && id === "org/model"));
  });

  test("quick-analysis synchronization restores every active generation and decoration availability", async t => {
    const h = create(t);
    h.state.available = true;
    h.state.activeAnalyses = [{ sessionId: "s1", generationId: "g1", source: "button" }, { sessionId: "s2", generationId: "g2", source: "chat" }];
    await h.router.sendQuickAnalysisAvailability(h.webview);
    assert.deepEqual(h.messages, [
      { type: "disponibilidadeMarcacoesAnaliseRapida", value: { available: true, hasEditorContext: true } },
      ...h.state.activeAnalyses.map(({ sessionId, generationId, source }) => ({ type: "analiseRapidaStatus", sessionId, generationId, value: { loading: true, source } })),
    ]);
  });

  test("analysis and edit callbacks preserve targets, cancellation signals, confirmations and results", async t => {
    const h = create(t);
    const options = { sessionId: "s", generationId: "g", signal: new AbortController().signal };
    await h.router.executeQuickAnalysis(h.webview, options);
    h.router.cancelQuickAnalysis(options); h.router.cancelCodeEdit(options);
    assert.equal(h.router.isOperationalCodeEditRequest("Edit", options), true);
    assert.deepEqual(await h.router.executeDirectCodeEdit(h.webview, options), { approved: true });
    assert.deepEqual(await h.router.executeArchitectureGuidedEdit(h.webview, options), { appliedEdits: 2 });
    assert.equal(h.router.resolveCodeEditConfirmation(options, false), true);
    assert.equal(h.router.formatCodeEditResult({ approved: true }), "Edited");
    h.router.clearQuickAnalysisDecorations();
    h.state.quickGenerations = [options]; h.state.editGenerations = [options];
    assert.deepEqual(h.router.getActiveQuickAnalysisGenerations(), [options]);
    assert.deepEqual(h.router.getActiveCodeEditGenerations(), [options]);
    assert.deepEqual(h.calls.find(([name]) => name === "quick"), ["quick", h.webview, options]);
    assert.deepEqual(h.calls.find(([name]) => name === "confirmEdit"), ["confirmEdit", options, false]);
    assert.equal(h.count("clearDecorations"), 1);
  });

  test("document context combines only enabled static-analysis sections and preserves collection failures", async t => {
    const h = create(t);
    const document = { uri: "fixture-document" };
    h.config.custom.staticAnalysis.includeDiagnostics = true;
    h.config.custom.staticAnalysis.includeSymbolRelations = true;
    assert.equal(await h.router.buildDocumentStructureContext(document), "Structure\n\nDiagnostics\n\nRelations");
    h.config.custom.staticAnalysis.includeDiagnostics = false;
    h.config.custom.staticAnalysis.includeSymbolRelations = false;
    assert.equal(await h.router.buildDocumentStructureContext(document), "Structure");
    assert.equal(h.count("diagnostics"), 1); assert.equal(h.count("relations"), 1);
    const error = new Error("Cannot collect structure");
    h.services.AtlasDocumentStructureService.collect = async () => { throw error; };
    await assert.rejects(h.router.buildDocumentStructureContext(document), thrown => thrown === error);
  });

  test("model and engine callbacks read current paths, running state and installed engine types", async t => {
    const h = create(t);
    const [, , running, installed] = h.constructed.ChatModelWebviewService;
    assert.equal(running(), false);
    h.state.running = true; h.state.installed = new Set(["vulkan"]);
    assert.equal(running(), true); assert.deepEqual(installed(), ["vulkan"]);
    const [modelsDir, getToken, embeddingsDir] = h.constructed.HuggingFaceModelService;
    assert.equal(modelsDir(), h.router.getLocalModelsDir());
    assert.equal(embeddingsDir(), h.router.getRagEmbeddingModelsDir());
    assert.equal(await getToken(), "fixture-token");
    assert.deepEqual(h.calls.find(([name]) => name === "getKey"), ["getKey", "HuggingFace"]);
    assert.equal(h.router.getLocalEnginesDir(), "fixture-engines");
    h.router.sendModelsToWebview(h.webview);
    assert.deepEqual(h.calls.find(([name]) => name === "sendModels"), ["sendModels", h.webview]);
  });

  test("RAG adapters retain arguments, signals and results across indexing, retrieval and document operations", async t => {
    const h = create(t);
    const signal = new AbortController().signal;
    const progress = () => {};
    const options = { mode: "incremental" };
    const folder = { fsPath: "folder" };
    const cases = [
      ["addExternalRagDocuments", "addDocuments", [[folder], progress, signal]],
      ["deleteExternalRagDocument", "deleteDocument", ["source"]],
      ["clearExternalRagDocuments", "clearDocuments", []],
      ["indexCurrentWorkspace", "indexWorkspace", [progress, signal, options]],
      ["indexSelectedFolder", "indexFolder", [folder, progress, signal, options]],
      ["registerSelectedFolder", "registerFolder", [folder]],
      ["indexRagProject", "indexProject", ["project", progress, signal, options]],
      ["deleteRagProject", "deleteProject", ["project"]],
      ["deleteAllRagProjects", "deleteProjects", []],
      ["getRagContext", "context", ["query", signal, "excluded.ts"]],
      ["markRagProjectsOutdated", "outdated", ["Changed"]],
    ];
    for (const [callback, call, args] of cases) {
      await h.router[callback](...args);
      assert.deepEqual(h.calls.find(([name]) => name === call), [call, ...args], callback);
    }
    assert.deepEqual(await h.router.initializeRag(), h.state.runtime);
    assert.deepEqual(h.router.getRagRuntimeStatus(), h.state.runtime);
    assert.deepEqual(h.router.listRagProjects(), h.state.projects);
    assert.deepEqual(h.router.listExternalRagDocuments(), h.state.documents);
    h.projectsChanged([readyProject("new")]);
    assert.deepEqual(h.lastBroadcast("projetosRagAtualizados"), { type: "projetosRagAtualizados", value: { projects: [readyProject("new")] } });
    h.router.stopRag(); assert.equal(h.count("disposeRag"), 1);
  });

  test("download and embedding adapters retain engine type, paging, progress and abort signals", async t => {
    const h = create(t);
    const signal = new AbortController().signal;
    const progress = () => {};
    const cases = [
      ["deleteManagedLlamaEngine", "deleteEngine", ["cuda"]],
      ["downloadLlamaEngine", "downloadEngine", [progress]],
      ["downloadConfiguredLlamaEngine", "downloadConfigured", [progress, signal]],
      ["checkConfiguredLlamaEngineUpdate", "checkUpdate", [signal]],
      ["updateConfiguredLlamaEngine", "updateEngine", [progress, signal]],
      ["searchHuggingFaceModels", "searchModels", ["coder", "GGUF", 20, 10]],
      ["getHuggingFaceModelDetails", "modelDetails", ["org/model"]],
      ["downloadDefaultRagEmbeddingModel", "defaultEmbedding", [progress, signal]],
      ["deleteRagEmbeddingModel", "deleteEmbedding", ["embedding"]],
    ];
    for (const [callback, call, args] of cases) {
      await h.router[callback](...args);
      const recorded = h.calls.find(([name]) => name === call);
      assert.deepEqual(recorded.slice(0, args.length + 1), [call, ...args], callback);
    }
    assert.equal(await h.router.isLlamaEngineDownloaded(), true);
    assert.equal(h.router.isLlamaEngineTypeDownloaded("cuda"), true);
    assert.equal(h.router.isManagedLlamaEngineTypeDownloaded("vulkan"), false);
    assert.deepEqual(h.router.getLlamaEngineInstallInfo(), { cpu: { version: "1" } });
  });

  test("sidebar location normalizes invalid settings and resolution logs a failed move", async t => {
    const h = create(t);
    for (const [setting, expected] of [["right", "right"], ["left", "left"], ["unknown", "left"]]) {
      h.config.ui.sideBarLocation = setting;
      await h.provider.synchronizeSideBarLocation();
      assert.deepEqual(h.calls.at(-1), ["layout", expected]);
    }
    const error = new Error("Move failed");
    h.services.AtlasLayoutService.moveAtlasTo = async () => { throw error; };
    await assert.rejects(h.provider.synchronizeSideBarLocation(), thrown => thrown === error);
    h.open(); await flushViewTasks();
    assert.ok(h.logs.some(([level, , thrown]) => level === "error" && thrown === error));
  });

  test("automatic engine startup requires an explicit true preference", async t => {
    const h = create(t);
    for (const preference of [undefined, null, {}, { startOnAtlasOpen: false }, { startOnAtlasOpen: "true" }]) {
      h.config.custom.localEngine = preference;
      h.open(); await flushViewTasks();
    }
    assert.equal(h.count("ensureEngine"), 0);
    assert.equal(h.progress.length, 0);
  });

  test("automatic preparation skips installed engines and an explicit prepare=false preference", async t => {
    const h = create(t);
    h.config.custom.localEngine.prepareOnAtlasOpen = true;
    h.open(); await flushViewTasks();
    h.state.anyEngine = false;
    h.config.custom.localEngine.prepareOnAtlasOpen = false;
    h.open(); await flushViewTasks();
    assert.equal(h.count("downloadEngine"), 0);
    assert.equal(h.progress.length, 0);
  });

  test("simultaneous sidebar resolutions share engine preparation and report its progress", async t => {
    const h = create(t);
    h.config.custom.localEngine.prepareOnAtlasOpen = true;
    h.state.anyEngine = false;
    const gate = deferred();
    let downloads = 0;
    h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async status => { downloads++; status("Downloading"); await gate.promise; h.state.anyEngine = true; };
    h.open(); const view = h.open();
    assert.equal(downloads, 1);
    assert.equal(h.progress[0].options.cancellable, false);
    assert.deepEqual(h.progress[0].reports, [{ message: "Downloading" }]);
    gate.resolve(); await flushViewTasks();
    h.open(); await flushViewTasks();
    assert.equal(downloads, 1);
    assert.equal(view.last("informarLLMsCarregados").type, "informarLLMsCarregados");
  });

  test("failed preparation is reported and releases the shared operation for a later retry", async t => {
    const h = create(t);
    h.config.custom.localEngine.prepareOnAtlasOpen = true;
    h.state.anyEngine = false;
    h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async () => { throw new Error("Network unavailable"); };
    h.open(); await flushViewTasks();
    assert.ok(h.notifications.some(([level, message]) => level === "error" && message === "ATLAS: Network unavailable"));
    let retried = false;
    h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async () => { retried = true; };
    h.open(); await flushViewTasks();
    assert.equal(retried, true);
  });

  test("manual engine downloads share in-flight work and report the destination after completion", async t => {
    const h = create(t);
    const gate = deferred();
    let downloads = 0;
    h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async status => { downloads++; status("Installing"); await gate.promise; };
    const first = h.provider.downloadEngineAI();
    const second = h.provider.downloadEngineAI();
    assert.equal(downloads, 1);
    gate.resolve(); await Promise.all([first, second]);
    assert.ok(h.notifications.some(([level, message]) => level === "info" && /download-engines/.test(message)));
  });

  for (const [failure, expected] of [[new Error("Disk full"), "Disk full"], ["unknown", "Erro desconhecido ao baixar a engine."]]) {
    test(`manual engine download reports failure: ${expected}`, async t => {
      const h = create(t);
      h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async () => { throw failure; };
      await h.provider.downloadEngineAI();
      assert.deepEqual(h.notifications, [["error", `ATLAS: ${expected}`]]);
    });
  }

  test("automatic engine start is shared and startup status notifications end when startup completes", async t => {
    const h = create(t);
    h.config.custom.localEngine.startOnAtlasOpen = true;
    const gate = deferred();
    let starts = 0;
    h.services.AtlasLocalEngineService.ensureEngine = async () => { starts++; await gate.promise; };
    h.open(); const view = h.open();
    await until(() => starts === 1);
    await h.engineStatus("Starting");
    assert.ok(h.notifications.some(([level, message]) => level === "info" && message === "ATLAS: Starting"));
    gate.resolve(); await flushViewTasks();
    const count = h.notifications.length;
    await h.engineStatus("Background status");
    assert.equal(h.notifications.length, count);
    assert.equal(view.last("engineLocalStatus").value.message, "Background status");
    assert.equal(starts, 1);
  });

  test("automatic startup warns for missing models and reports engine failures without leaving notifications enabled", async t => {
    const h = create(t);
    h.config.custom.localEngine.startOnAtlasOpen = true;
    h.config.llms.selection.local.activeModelId = null;
    h.open(); await flushViewTasks();
    assert.ok(h.notifications.some(([level, message]) => level === "warning" && /nenhum modelo/.test(message)));
    h.config.llms.selection.local.activeModelId = "local-1";
    h.services.AtlasLocalEngineService.ensureEngine = async () => { throw new Error("Cannot start"); };
    h.open(); await flushViewTasks();
    assert.ok(h.notifications.some(([level, message]) => level === "error" && message === "ATLAS: Cannot start"));
    const count = h.notifications.length;
    await h.engineStatus("After failure");
    assert.equal(h.notifications.length, count);
  });

  test("configured engine startup waits for generic preparation and still installs a missing selected engine", async t => {
    const h = create(t);
    Object.assign(h.config.custom.localEngine, { prepareOnAtlasOpen: true, startOnAtlasOpen: true });
    h.state.anyEngine = false; h.state.configuredEngine = false;
    const gate = deferred();
    const configuredGate = deferred();
    const installConfigured = h.services.AtlasEngineDownloadService.ensureConfiguredEngineDownloaded;
    h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async () => { await gate.promise; h.state.anyEngine = true; };
    h.services.AtlasEngineDownloadService.ensureConfiguredEngineDownloaded = async (...args) => { await configuredGate.promise; await installConfigured(...args); };
    h.open();
    assert.equal(h.count("ensureEngine"), 0);
    gate.resolve(); await flushViewTasks();
    assert.equal(h.count("ensureEngine"), 0);
    configuredGate.resolve(); await flushViewTasks();
    assert.equal(h.count("downloadConfigured"), 1);
    assert.equal(h.count("ensureEngine"), 1);
    assert.equal(h.state.configuredEngine, true);
  });

  test("explicit startup downloads the configured engine before starting and rejects a missing model", async t => {
    const h = create(t);
    h.state.configuredEngine = false;
    await h.router.startLocalEngine();
    assert.deepEqual(h.calls.filter(([name]) => ["downloadConfigured", "ensureEngine"].includes(name)).map(([name]) => name), ["downloadConfigured", "ensureEngine"]);
    h.config.llms.selection.local.activeModelId = null;
    await assert.rejects(h.router.startLocalEngine(), /Nenhum modelo local/);
    assert.equal(h.count("ensureEngine"), 1);
  });

  test("generic preparation that installs the selected engine avoids a second download before startup", async t => {
    const h = create(t);
    Object.assign(h.config.custom.localEngine, { prepareOnAtlasOpen: true, startOnAtlasOpen: true });
    h.state.anyEngine = false; h.state.configuredEngine = false;
    const gate = deferred();
    h.services.AtlasEngineDownloadService.ensureEngineDownloaded = async () => { await gate.promise; h.state.anyEngine = true; h.state.configuredEngine = true; };
    h.open();
    assert.equal(h.count("ensureEngine"), 0);
    gate.resolve(); await flushViewTasks();
    assert.equal(h.count("downloadConfigured"), 0);
    assert.equal(h.count("ensureEngine"), 1);
  });

  test("a failed configured engine download prevents startup and permits a later retry", async t => {
    const h = create(t);
    h.config.custom.localEngine.startOnAtlasOpen = true;
    h.state.configuredEngine = false;
    h.services.AtlasEngineDownloadService.ensureConfiguredEngineDownloaded = async () => { throw new Error("Installation failed"); };
    h.open(); await flushViewTasks();
    assert.equal(h.count("ensureEngine"), 0);
    assert.ok(h.notifications.some(([level, message]) => level === "error" && message === "ATLAS: Installation failed"));
    h.services.AtlasEngineDownloadService.ensureConfiguredEngineDownloaded = async () => { h.state.configuredEngine = true; };
    h.open(); await flushViewTasks();
    assert.equal(h.count("ensureEngine"), 1);
  });

  test("stopping engines broadcasts normal and forced states and prompts only for a running engine", async t => {
    const h = create(t);
    const view = h.open();
    await h.router.promptStopLocalEngine();
    assert.equal(h.notifications.length, 0);
    h.state.running = true;
    h.vscode.window.showInformationMessage = async () => "Manter executando";
    await h.router.promptStopLocalEngine();
    assert.equal(h.count("stopEngine"), 0);
    h.vscode.window.showInformationMessage = async () => "Parar engine local";
    await h.router.promptStopLocalEngine();
    assert.equal(h.count("stopEngine"), 1);
    h.router.stopLocalEngine({ force: true });
    assert.deepEqual(view.last("engineControlStatus").value, { loading: false, running: false, message: "Geração local interrompida. Engine parada." });
    h.router.stopLocalEngine();
    assert.equal(h.lastBroadcast("engineControlStatus").value.message, "Engine parada.");
  });

  test("startup RAG indexing is gated by enabled/indexOnStartup and eligible project states", async t => {
    const h = create(t);
    h.state.projects = [readyProject("ready"), readyProject("failed", "failed"), readyProject("new", "registered")];
    h.config.rag.enabled = false; h.config.rag.indexOnStartup = true;
    h.open(); await flushViewTasks();
    h.config.rag.enabled = true; h.config.rag.indexOnStartup = false;
    h.open(); await flushViewTasks();
    assert.equal(h.count("indexProject"), 0);
    h.config.rag.indexOnStartup = true; h.config.rag.promptBeforeStartupIndex = false;
    h.open(); await flushViewTasks();
    assert.deepEqual(h.calls.filter(([name]) => name === "indexProject").map(([, id]) => id), ["ready"]);
  });

  test("startup RAG respects a declined confirmation and does not prompt again on another resolution", async t => {
    const h = create(t);
    Object.assign(h.config.rag, { enabled: true, indexOnStartup: true, promptBeforeStartupIndex: true });
    h.state.projects = [readyProject("one")];
    h.open(); await flushViewTasks(); h.open(); await flushViewTasks();
    assert.equal(h.count("indexProject"), 0);
    assert.equal(h.notifications.filter(([, message]) => /deseja detectar/.test(message)).length, 1);
  });

  for (const [setting, expected] of [["full", "full"], ["incremental", "incremental"], ["unknown", "incremental"]]) {
    test(`startup RAG indexes projects sequentially once using ${setting} mode`, async t => {
      const h = create(t);
      Object.assign(h.config.rag, { enabled: true, indexOnStartup: true, promptBeforeStartupIndex: false, indexingMode: setting });
      h.state.projects = [readyProject("one"), readyProject("two", "outdated"), readyProject("skip", "indexing")];
      const gate = deferred();
      const calls = [];
      h.services.AtlasRagService.indexProject = async (...args) => { calls.push(args); if (args[0] === "one") { await gate.promise; } };
      h.open(); h.open();
      assert.deepEqual(calls, [["one", undefined, undefined, { mode: expected }]]);
      gate.resolve(); await flushViewTasks();
      assert.deepEqual(calls, [["one", undefined, undefined, { mode: expected }], ["two", undefined, undefined, { mode: expected }]]);
      assert.ok(h.notifications.some(([, message]) => /concluída \(2\/2\)/.test(message)));
    });
  }

  test("startup RAG confirmation accepts reindexing and continues after individual project failures", async t => {
    const h = create(t);
    Object.assign(h.config.rag, { enabled: true, indexOnStartup: true, promptBeforeStartupIndex: true });
    h.state.projects = [readyProject("one"), readyProject("two")];
    h.vscode.window.showInformationMessage = async (...args) => { h.notifications.push(["info", ...args]); return "Reindexar"; };
    const indexed = [];
    h.services.AtlasRagService.indexProject = async id => { indexed.push(id); if (id === "one") { throw new Error("Failed index"); } };
    h.open(); await flushViewTasks();
    assert.deepEqual(indexed, ["one", "two"]);
    assert.ok(h.notifications.some(([level, message]) => level === "warning" && /Project one/.test(message)));
    assert.ok(h.notifications.some(([, message]) => /concluída \(1\/2\)/.test(message)));
  });

  test("GGUF downloads forward progress, update GPU defaults for new models and refresh sidebar catalogs", async t => {
    const h = create(t);
    const view = h.open();
    const updates = [];
    const result = await download(h, undefined, update => updates.push(update.percent));
    assert.equal(result.format, "GGUF");
    assert.deepEqual(updates, [25, 100]);
    assert.deepEqual(h.progress[0].reports, [{ increment: 25, message: "25%" }, { increment: 75, message: "100%" }]);
    assert.equal(h.progress[0].options.cancellable, true);
    assert.deepEqual(h.calls.find(([name]) => name === "safeGpu"), ["safeGpu", result.targetPath]);
    assert.deepEqual(h.calls.find(([name]) => name === "sendModels"), ["sendModels", view.webview]);
    assert.equal(h.count("refreshEmbeddings"), 0);
  });

  test("re-downloading a known GGUF does not overwrite its user-configured GPU settings", async t => {
    const h = create(t);
    h.state.models[0].path = path.join(h.router.getLocalModelsDir(), "model.gguf");
    await download(h);
    assert.equal(h.count("safeGpu"), 0);
    assert.ok(h.count("refreshLocal") > 0);
  });

  test("ONNX downloads refresh only embedding discovery without assigning local LLM GPU defaults", async t => {
    const h = create(t);
    h.services.HuggingFaceModelService.getModelDetails = async id => ({ id, format: "ONNX" });
    const result = await download(h);
    assert.equal(result.format, "ONNX");
    assert.equal(h.count("refreshEmbeddings"), 1);
    assert.equal(h.count("refreshLocal"), 0);
    assert.equal(h.count("safeGpu"), 0);
  });

  test("already aborted model requests skip metadata and download work and release all listeners", async t => {
    const h = create(t);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(download(h, controller.signal), /cancelado/);
    assert.equal(h.count("modelDetails"), 0);
    assert.equal(h.count("downloadModel"), 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    assert.equal(h.progress[0].listenerCount(), 0);
  });

  test("an already canceled progress token skips metadata and download work", async t => {
    const h = create(t);
    h.state.progressCancelled = true;
    await assert.rejects(download(h), /cancelado/);
    assert.equal(h.count("modelDetails"), 0);
    assert.equal(h.count("downloadModel"), 0);
    assert.equal(h.progress[0].listenerCount(), 0);
  });

  for (const source of ["external", "notification"]) {
    test(`${source} cancellation during metadata lookup prevents dispatching a model download`, async t => {
      const h = create(t);
      const gate = deferred();
      const controller = new AbortController();
      h.services.HuggingFaceModelService.getModelDetails = () => gate.promise;
      const pending = download(h, controller.signal);
      const rejection = assert.rejects(pending, /cancelado/);
      if (source === "external") { controller.abort(); } else { h.progress[0].cancel(); }
      gate.resolve({ id: "org/model", format: "GGUF" });
      await rejection;
      assert.equal(h.count("downloadModel"), 0);
      assert.equal(h.progress[0].listenerCount(), 0);
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    });

    test(`${source} cancellation aborts an in-flight download and releases subscriptions`, async t => {
      const h = create(t);
      const controller = new AbortController();
      let signal;
      h.services.HuggingFaceModelService.downloadModel = async (_model, _file, _progress, abortSignal) => {
        signal = abortSignal;
        return new Promise((_resolve, reject) => abortSignal.addEventListener("abort", () => reject(new Error("Download cancelado.")), { once: true }));
      };
      const pending = download(h, controller.signal);
      const rejection = assert.rejects(pending, /cancelado/);
      await until(() => signal);
      if (source === "external") { controller.abort(); } else { h.progress[0].cancel(); }
      await rejection;
      assert.equal(signal.aborted, true);
      assert.equal(h.progress[0].listenerCount(), 0);
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
      assert.equal(h.count("refreshLocal"), 0);
    });
  }

  test("successful and failed model downloads remove cancellation listeners and preserve original errors", async t => {
    const h = create(t);
    const controller = new AbortController();
    await download(h, controller.signal);
    assert.equal(h.progress[0].listenerCount(), 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    const error = new Error("Metadata failed");
    h.services.HuggingFaceModelService.getModelDetails = async () => { throw error; };
    await assert.rejects(download(h, controller.signal), thrown => thrown === error);
    assert.equal(h.progress[1].listenerCount(), 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  test("dispose releases RAG, the engine, quick analysis and code edits", t => {
    const h = create(t);
    h.provider.dispose();
    assert.deepEqual(h.calls.map(([name]) => name), ["disposeRag", "stopEngine", "disposeQuick", "disposeEdits"]);
  });
});
