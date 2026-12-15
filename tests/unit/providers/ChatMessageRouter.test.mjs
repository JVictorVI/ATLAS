import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRouterUnitEnvironment as create } from "../../helpers/router-unit-environment.mjs";
import { deferred } from "../../helpers/async.mjs";

const routes = [
  ["carregarLLMs", "ChatModelController", "handleLoadLlms", "view"],
  ["enviarPergunta", "ChatResponseController", "handleSendQuestion"],
  ["selecionarModo", "ChatModelController", "handleSelectMode"],
  ["salvarConfiguracoesCloud", "ChatCloudController", "handleSaveCloudConfigs"],
  ["carregarConfiguracoesCloud", "ChatCloudController", "handleLoadCloudConfigs", "view"],
  ["carregarConfiguracoesAtlas", "ChatSettingsController", "handleLoadAtlasSettings", "view"],
  ["carregarEstadoRag", "ChatRagSettingsController", "handleLoadRagStatus", "view"],
  ["inicializarRag", "ChatRagSettingsController", "handleInitializeRag", "view"],
  ["salvarConfiguracoesRag", "ChatRagSettingsController", "handleSaveRagSettings"],
  ["selecionarPastaModelosEmbeddingRag", "ChatRagEmbeddingController", "handleSelectRagEmbeddingModelsFolder", "view"],
  ["abrirPastaModelosEmbeddingRag", "ChatRagEmbeddingController", "handleOpenRagEmbeddingModelsFolder", "none"],
  ["atualizarModelosEmbeddingRag", "ChatRagEmbeddingController", "handleRefreshRagEmbeddingModels"],
  ["baixarModeloEmbeddingPadraoRag", "ChatRagEmbeddingController", "handleDownloadDefaultRagEmbeddingModel", "view"],
  ["selecionarModeloEmbeddingRag", "ChatRagEmbeddingController", "handleSelectRagEmbeddingModel"],
  ["excluirModeloEmbeddingRag", "ChatRagEmbeddingController", "handleDeleteRagEmbeddingModel"],
  ["mostrarNotificacaoRag", "ChatRagSettingsController", "handleRagNotification", "data"],
  ["adicionarDocumentoExternoRag", "ChatRagDocumentsController", "handleAddExternalRagDocuments", "view"],
  ["cancelarIndexacaoDocumentoExternoRag", "ChatRagDocumentsController", "handleCancelExternalRagDocuments", "view"],
  ["excluirDocumentoExternoRag", "ChatRagDocumentsController", "handleDeleteExternalRagDocument"],
  ["removerTodosDocumentosExternosRag", "ChatRagDocumentsController", "handleClearExternalRagDocuments", "view"],
  ["cancelarIndexacaoRag", "ChatRagProjectsController", "handleCancelRagIndexing", "view"],
  ["excluirProjetoRag", "ChatRagProjectsController", "handleDeleteRagProject"],
  ["removerTodosProjetosRag", "ChatRagProjectsController", "handleDeleteAllRagProjects", "view"],
  ["salvarConfiguracoesAtlas", "ChatSettingsController", "handleSaveAtlasSettings"],
  ["alterarPosicaoAtlas", "ChatSettingsController", "handleChangeAtlasSideBarLocation"],
  ["restaurarConfiguracoesAtlas", "ChatSettingsController", "handleRestoreAtlasSettings", "view"],
  ["selecionarPastaModelosLocais", "ChatSettingsController", "handleSelectLocalModelsFolder", "view"],
  ["selecionarPastaEnginesLocais", "ChatSettingsController", "handleSelectLocalEnginesFolder", "view"],
  ["abrirPastaEnginesLocais", "ChatEngineController", "handleOpenLocalEnginesFolder", "none"],
  ["baixarEngineConfigurada", "ChatEngineDownloadController", "handleDownloadConfiguredEngineRequest", "view"],
  ["procurarAtualizacaoEngine", "ChatEngineDownloadController", "handleCheckConfiguredEngineUpdate", "view"],
  ["atualizarEngineAgora", "ChatEngineDownloadController", "handleUpdateConfiguredEngineRequest", "view"],
  ["cancelarDownloadEngineConfigurada", "ChatEngineDownloadController", "handleCancelConfiguredEngineDownload", "view"],
  ["verificarEngineModoExecucao", "ChatEngineController", "handleCheckConfiguredEngineRequest"],
  ["excluirEngineModoExecucao", "ChatEngineController", "handleDeleteConfiguredEngineRequest"],
  ["selecionarModelo", "ChatModelController", "handleSelectModel"],
  ["carregarComportamentoModelo", "ChatCloudController", "handleLoadModelBehavior", "view"],
  ["salvarComportamentoModelo", "ChatCloudController", "handleSaveModelBehavior"],
  ["selecionarProviderCloud", "ChatCloudController", "handleSelectCloudProvider"],
  ["saveModelParams", "ChatModelController", "handleSaveModelParams"],
  ["saveModelBehavior", "ChatModelController", "handleSaveModelBehaviorForLocalModel"],
  ["editModelMetadata", "ChatModelController", "handleEditModelMetadata"],
  ["deleteModelRequest", "ChatModelController", "handleDeleteModelRequest"],
  ["openLocalModelsFolder", "ChatModelController", "handleOpenLocalModelsFolder", "none"],
  ["buscarModelosHuggingFace", "ChatHuggingFaceController", "handleSearchHuggingFaceModels"],
  ["detalharModeloHuggingFace", "ChatHuggingFaceController", "handleGetHuggingFaceModelDetails"],
  ["baixarModeloHuggingFace", "ChatHuggingFaceController", "handleDownloadHuggingFaceModel"],
  ["cancelarDownloadModeloHuggingFace", "ChatHuggingFaceController", "handleCancelHuggingFaceModelDownload", "data"],
  ["solicitarStatusDownloadHuggingFace", "ChatHuggingFaceController", "sendHuggingFaceDownloadStatus", "none"],
  ["abrirArquivoHuggingFace", "ChatHuggingFaceController", "handleOpenHuggingFaceFile", "data"],
  ["startLocalEngineRequest", "ChatEngineController", "handleStartLocalEngineRequest", "view"],
  ["stopLocalEngineRequest", "ChatEngineController", "handleStopLocalEngineRequest", "view"],
  ["selecionarEngineLocal", "ChatEngineController", "handleSelectLocalEngine"],
  ["loadModelRequest", "ChatModelController", "handleLoadModelRequest"],
  ["executarAnaliseRapida", "ChatCodeActionController", "handleQuickAnalysis"],
  ["responderConfirmacaoEdicaoCodigo", "ChatCodeActionController", "handleCodeEditConfirmation"],
  ["executarRefatoracaoArquitetural", "ChatCodeActionController", "handleArchitectureGuidedRefactor"],
  ["criarSessao", "ChatSessionController", "handleCreateSession"],
  ["trocarSessao", "ChatSessionController", "handleSwitchSession"],
  ["excluirSessao", "ChatSessionController", "handleDeleteSession"],
  ["renomearSessao", "ChatSessionController", "handleRenameSession"],
  ["listarSessoes", "ChatSessionController", "handleListSessions", "view"],
  ["solicitarHardware", "ChatHardwareController", "handleSendHardwareInfo", "view"],
  ["solicitarHardwareRepositorio", "ChatHardwareController", "handleSendRepositoryHardwareInfo", "view"],
];

describe("ChatMessageRouter unit", () => {
  test("constructs controllers with shared dependencies and shared indexing/engine collaborators", () => {
    const h = create(); const c = h.children; const args = h.constructed;
    assert.equal(Object.keys(c).length, 19);
    for (const name of Object.keys(c).filter(name => name !== "ChatRagIndexingState")) { assert.equal(args[name][0], h.deps); }
    assert.deepEqual(args.ChatSettingsPresenter, [h.deps, c.ChatEngineState]);
    assert.deepEqual(args.ChatSettingsController, [h.deps, c.ChatSettingsPresenter, c.ChatEngineState, c.ChatRagStateService]);
    assert.deepEqual(args.ChatEngineDownloadController, [h.deps, c.ChatEngineState, c.ChatSettingsPresenter]);
    assert.deepEqual(args.ChatRagDocumentsController, [h.deps, c.ChatRagIndexingState]);
    assert.deepEqual(args.ChatRagProjectsController, [h.deps, c.ChatRagIndexingState, c.ChatRagIndexTargetSelector]);
    assert.deepEqual(h.routed, []);
  });

  for (const [type, module, method, shape = "both"] of routes) {
    test(`routes ${type} only to ${module}.${method}`, async () => {
      const h = create(); const data = { type, payload: { marker: "literal data" } }; await h.handle(data);
      const args = shape === "view" ? [h.webview] : shape === "data" ? [data] : shape === "none" ? [] : [data, h.webview];
      assert.deepEqual(h.routed, [{ module, method, args }]);
      assert.equal(h.apiCalls.length, type === "carregarLLMs" ? 0 : 1);
      if (h.apiCalls.length) { assert.equal(h.apiCalls[0].data, data); assert.equal(h.apiCalls[0].webview, h.webview); }
    });
  }

  test("model list requests use the direct presenter before API-key dispatch", async () => {
    const h = create(); h.handleApiKey = () => { throw new Error("Must not dispatch"); }; await h.send("requestModels");
    assert.deepEqual(h.calls, [["sendModels", h.webview]]); assert.deepEqual(h.routed, []); assert.deepEqual(h.apiCalls, []);
  });

  test("API-key handling can consume a message before any controller runs", async () => {
    const h = create(); h.handleApiKey = async () => true; await h.send("enviarPergunta", { value: "Secret-related message" });
    assert.deepEqual(h.routed, []); assert.deepEqual(h.calls, []);
  });

  test("dispatch waits until the API-key manager declines the message", async () => {
    const h = create(); const gate = deferred(); h.handleApiKey = () => gate.promise;
    const running = h.send("carregarConfiguracoesAtlas"); assert.equal(h.routed.length, 0);
    gate.resolve(false); await running; assert.equal(h.routed[0].method, "handleLoadAtlasSettings");
  });

  test("awaits a routed asynchronous handler and propagates its original rejection", async () => {
    const h = create(); const gate = deferred(); const error = new Error("Settings unavailable");
    h.handlers["ChatSettingsController.handleLoadAtlasSettings"] = () => gate.promise;
    let finished = false; const running = h.send("carregarConfiguracoesAtlas").then(() => { finished = true; });
    await Promise.resolve(); assert.equal(finished, false); gate.reject(error);
    await assert.rejects(running, candidate => candidate === error); assert.equal(h.routed.length, 1);
  });

  test("an API-key failure prevents controller dispatch and reaches the caller unchanged", async () => {
    const h = create(); const error = new Error("Credential storage failed"); h.handleApiKey = async () => { throw error; };
    await assert.rejects(h.send("enviarPergunta"), candidate => candidate === error); assert.deepEqual(h.routed, []);
  });

  for (const [type, input, expected] of [
    ["abrirPainelConfig", { selectedView: "rag" }, ["openPanel", "rag"]],
    ["abrirDetalhesModelo", { modelId: "org/model" }, ["openDetails", "org/model"]],
    ["abrirRepositorioNoPainelLateral", {}, ["openRepository", false]],
    ["limparMarcacoesAnaliseRapida", {}, ["clearDecorations"]],
  ]) {
    test(`preserves the direct dependency contract for ${type}`, async () => {
      const h = create(); await h.send(type, input); assert.deepEqual(h.calls, [expected]); assert.deepEqual(h.routed, []);
    });
  }

  test("availability requests forward the originating webview", async () => {
    const h = create(); await h.send("consultarMarcacoesAnaliseRapida"); assert.deepEqual(h.calls, [["availability", h.webview]]);
  });

  for (const [type, kind, projectId] of [["indexarWorkspaceRag", "workspace", undefined], ["selecionarPastaRag", "folder", undefined], ["reindexarProjetoRag", "project", "project-id"]]) {
    test(`normalizes indexing mode and forwards the target for ${type}`, async () => {
      const h = create(); await h.send(type, { projectId, indexingMode: "raw-value" });
      assert.deepEqual(h.routed, [
        { module: "ChatRagStateService", method: "normalizeRagIndexingMode", args: ["raw-value"] },
        { module: "ChatRagProjectsController", method: "handleIndexWorkspaceRag", args: [h.webview, kind, projectId, "incremental"] },
      ]);
    });
  }

  test("invalid project IDs are not forwarded as project targets", async () => {
    const h = create(); await h.send("reindexarProjetoRag", { projectId: 42 }); assert.equal(h.routed.at(-1).args[2], undefined);
  });

  for (const [input, expected] of [[{ sessionId: "s", generationId: "g" }, { sessionId: "s", generationId: "g" }], [{ sessionId: 4, generationId: null }, { sessionId: undefined, generationId: undefined }], [{}, { sessionId: undefined, generationId: undefined }]]) {
    test(`cancels quick analysis, edits and responses using the same sanitized target ${JSON.stringify(input)}`, async () => {
      const h = create(); await h.send("cancelarGeracao", input);
      assert.deepEqual(h.calls, [["cancelQuick", expected], ["cancelEdit", expected]]);
      assert.deepEqual(h.routed, [{ module: "ChatResponseController", method: "handleCancelGeneration", args: [h.webview, expected] }]);
      assert.equal(h.calls[0][1], h.routed[0].args[1]);
    });
  }

  test("visibility combines sidebar visibility, route and the current active session at callback time", async () => {
    const h = create(); assert.equal(h.isViewing("session-1"), true); assert.equal(h.isViewing("other"), false);
    h.visible = false; assert.equal(h.isViewing("session-1"), false); h.visible = true;
    await h.send("atualizarViewAtual", { view: "library" }); assert.equal(h.isViewing("session-1"), false);
    await h.send("atualizarViewAtual", { view: null }); assert.equal(h.isViewing("session-1"), true);
    h.state.activeSessionId = "other"; assert.equal(h.isViewing("session-1"), false); assert.equal(h.isViewing("other"), true);
  });

  test("an API-key-consumed navigation message cannot change the route", async () => {
    const h = create(); h.handleApiKey = async () => true; await h.send("atualizarViewAtual", { view: "library" });
    assert.equal(h.isViewing("session-1"), true);
  });

  test("the session callback merges generation providers with deterministic precedence and content fallback", () => {
    const h = create(); h.responses = [{ sessionId: "one", generationId: "response", userContent: "Question", partialContent: "Response", isStreaming: true }];
    h.state.quickGenerations = [{ sessionId: "one", generationId: "quick", userContent: "", partialContent: "Quick" }, { sessionId: "two", generationId: "other", userContent: "Other" }];
    h.state.editGenerations = [{ sessionId: "one", generationId: "edit", userContent: "Edited question", partialContent: "" }];
    assert.deepEqual(h.activeGenerations(), [
      { sessionId: "one", generationId: "edit", userContent: "Edited question", partialContent: "Quick", isStreaming: true },
      { sessionId: "two", generationId: "other", userContent: "Other", partialContent: "" },
    ]);
    const returned = h.activeGenerations(); returned[0].userContent = "Changed";
    assert.equal(h.activeGenerations()[0].userContent, "Edited question"); assert.equal(h.responses[0].userContent, "Question");
  });

  test("the session error callback retains the UI error protocol", async () => {
    const h = create(); await h.constructed.ChatSessionController[2](h.webview, new Error("History failed"), "Fallback");
    assert.equal(h.last("erro").value, "History failed"); assert.deepEqual(h.notifications, [["error", "ATLAS: History failed"]]);
  });

  test("unknown message types are offered to API keys and otherwise ignored", async () => {
    const h = create(); await h.send("unknown-message"); assert.equal(h.apiCalls.length, 1); assert.deepEqual(h.routed, []); assert.deepEqual(h.messages, []);
  });

  for (const data of [null, undefined, 1, "message", [], {}, { type: null }, { type: 123 }]) {
    test(`ignores malformed inbound payload ${JSON.stringify(data)} without calling collaborators`, async () => {
      const h = create(); await h.handle(data); assert.deepEqual(h.routed, []); assert.deepEqual(h.apiCalls, []);
    });
  }
});
