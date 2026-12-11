import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { createHarness } from "../../helpers/chat-router-harness.mjs";

describe("ChatMessageRouter", () => {
  const messageCases = [
    ["carregarLLMs", {}, "informarLLMsCarregados"],
    ["selecionarModo", { mode: "cloud" }, "modoSelecionado"],
    ["salvarConfiguracoesCloud", { payload: { timeout: 60 } }, "configuracoesCloudSalvas"],
    ["carregarConfiguracoesCloud", {}, "configuracoesCloudCarregadas"],
    ["carregarConfiguracoesAtlas", {}, "configuracoesAtlasCarregadas"],
    ["salvarConfiguracoesAtlas", { payload: {} }, "configuracoesAtlasSalvas"],
    ["alterarPosicaoAtlas", { location: "right" }, "posicaoAtlasAlterada"],
    ["carregarEstadoRag", {}, "estadoRagCarregado"],
    ["inicializarRag", {}, "estadoRagCarregado"],
    ["salvarConfiguracoesRag", { payload: { enabled: true } }, "configuracoesRagSalvas"],
    ["atualizarModelosEmbeddingRag", { silent: true }, "modelosEmbeddingRagAtualizados"],
    ["baixarModeloEmbeddingPadraoRag", {}, "estadoRagCarregado"],
    ["selecionarModeloEmbeddingRag", { modelId: "atlas-embedding" }, "estadoRagCarregado"],
    ["excluirModeloEmbeddingRag", { modelId: "atlas-embedding" }, "modelosEmbeddingRagAtualizados"],
    ["adicionarDocumentoExternoRag", {}, "documentosExternosRagAtualizados"],
    ["cancelarIndexacaoDocumentoExternoRag", {}, "cancelamentoIndexacaoDocumentoExternoRagIndisponivel"],
    ["indexarWorkspaceRag", {}, "selecaoIndexacaoRagCancelada"],
    ["selecionarPastaRag", {}, "selecaoIndexacaoRagCancelada"],
    ["reindexarProjetoRag", { projectId: "project-1", indexingMode: "full" }, "indexacaoRagConcluida"],
    ["cancelarIndexacaoRag", {}, "cancelamentoIndexacaoRagIndisponivel"],
    ["removerTodosProjetosRag", {}, "todosProjetosRagExcluidos"],
    ["baixarEngineConfigurada", {}, "downloadEngineConfiguradaStatus"],
    ["procurarAtualizacaoEngine", {}, "atualizacaoEngineStatus"],
    ["atualizarEngineAgora", {}, "atualizacaoEngineStatus"],
    ["verificarEngineModoExecucao", { engineType: "cuda" }, "engineModoExecucaoVerificada"],
    ["selecionarModelo", { mode: "local", modelId: "local-1" }, "modeloSelecionado"],
    ["carregarComportamentoModelo", {}, "comportamentoModeloCarregado"],
    ["salvarComportamentoModelo", { payload: { language: "en" } }, "comportamentoModeloSalvo"],
    ["selecionarProviderCloud", { providerId: "OpenAI" }, "modelosCloudCarregados"],
    ["saveModelParams", { modelId: "local-1", params: { temperature: 0.2 } }, "modeloParametrosSalvos"],
    ["saveModelBehavior", { modelId: "local-1", customPrompt: true, systemPrompt: "Prompt" }, "modeloComportamentoSalvo"],
    ["buscarModelosHuggingFace", { query: "atlas" }, "modelosHuggingFaceEncontrados"],
    ["detalharModeloHuggingFace", { modelId: "org/model" }, "modeloHuggingFaceDetalhado"],
    ["startLocalEngineRequest", {}, "engineControlStatus"],
    ["stopLocalEngineRequest", {}, "engineControlStatus"],
    ["loadModelRequest", { modelId: "local-1" }, "modeloLocalCarregado"],
    ["responderConfirmacaoEdicaoCodigo", { approved: true }, "edicaoCodigoConfirmacaoRecebida"],
    ["cancelarGeracao", { sessionId: "session-1", generationId: "gen-1" }, "geracaoCancelada"],
    ["criarSessao", { title: "New chat" }, "sessaoCriada"],
    ["trocarSessao", { sessionId: "session-1" }, "sessaoTrocada"],
    ["renomearSessao", { sessionId: "session-1", newTitle: "Renamed" }, "sessaoRenomeada"],
    ["excluirSessao", { sessionId: "session-1" }, "sessaoExcluida"],
    ["listarSessoes", {}, "sessoesListadas"],
    ["solicitarHardware", {}, "informarLLMsCarregados"],
    ["solicitarHardwareRepositorio", {}, "hardwareRepositorioCarregado"],
  ];

  for (const [type, data, expected] of messageCases) {
    test(`webview contract: ${type}`, async () => {
      const h = createHarness();
      await h.send(type, data);
      assert.ok(h.last(expected), `Missing ${expected}: ${JSON.stringify(h.messages)}`);
      assert.equal(h.last("erro"), undefined);
      assert.equal(h.notifications.some(([level]) => level === "error"), false);
    });
  }

  test("model loading precedes API-key dispatch; keys can consume other messages", async () => {
    const h = createHarness();
    h.deps.apiKeyManager.handleMessage = () => { throw new Error("Should not dispatch"); };
    await h.send("requestModels");
    await h.send("carregarLLMs");
    assert.ok(h.calls.some(([name]) => name === "sendModels"));
    assert.deepEqual(h.last("informarLLMsCarregados").value.providers.map(p => p.id), ["OpenAI"]);
    h.deps.apiKeyManager.handleMessage = async () => true;
    await h.send("selecionarModo", { mode: "cloud" });
    assert.equal(h.config.llms.selection.mode, "local");
    assert.equal(h.last("modoSelecionado"), undefined);
  });

  test("navigation, folders and quick-analysis controls preserve their arguments", async () => {
    const h = createHarness();
    await h.send("abrirPainelConfig", { selectedView: "rag" });
    await h.send("abrirRepositorioNoPainelLateral");
    await h.send("abrirDetalhesModelo", { modelId: "org/model" });
    await h.send("openLocalModelsFolder");
    await h.send("abrirPastaEnginesLocais");
    await h.send("abrirPastaModelosEmbeddingRag");
    await h.send("limparMarcacoesAnaliseRapida");
    await h.send("consultarMarcacoesAnaliseRapida");
    assert.ok(h.calls.some(([name, value]) => name === "openPanel" && value === "rag"));
    assert.ok(h.calls.some(([name, value]) => name === "openRepository" && value === false));
    assert.ok(h.calls.some(([name, value]) => name === "openDetails" && value === "org/model"));
    assert.equal(h.calls.filter(([name, command]) => name === "command" && command === "revealFileInOS").length, 3);
    assert.ok(h.calls.some(([name]) => name === "clearDecorations"));
    assert.ok(h.calls.some(([name]) => name === "availability"));
    await h.send("unknownMessage");
    assert.equal(h.last("erro"), undefined);
  });

  test("selecting an already active model keeps the engine; changing it stops the engine", async () => {
    const h = createHarness();
    await h.send("selecionarModelo", { mode: "local", modelId: "local-1" });
    assert.equal(h.calls.some(([name]) => name === "stopEngine"), false);
    h.state.models.push({ id: "local-2" });
    await h.send("selecionarModelo", { mode: "local", modelId: "local-2" });
    assert.equal(h.config.llms.selection.local.activeModelId, "local-2");
    assert.equal(h.calls.filter(([name]) => name === "stopEngine").length, 1);
  });

  test("metadata edits, declined deletion and invalid file deletion preserve model files", async () => {
    const h = createHarness();
    const inputs = [" Renamed ", " Meta "];
    h.vscode.window.showInputBox = async () => inputs.shift();
    await h.send("editModelMetadata", { modelId: "local-1" });
    assert.equal(h.state.models[0].name, "Renamed");
    assert.equal(h.state.models[0].provider, "Meta");
    await h.send("deleteModelRequest", { modelId: "local-1" });
    assert.equal(h.state.models.length, 1);
    h.vscode.window.showWarningMessage = async () => "Excluir";
    h.state.models[0].path = path.join(h.deps.getLocalModelsDir(), "..", "outside.gguf");
    await h.send("deleteModelRequest", { modelId: "local-1" });
    assert.match(h.last("erro").value, /apenas arquivos .gguf/);
    assert.equal(h.state.models.length, 1);
  });

  test("provider failures retain their specific error protocol", async () => {
    const h = createHarness();
    await h.send("selecionarProviderCloud", { providerId: "HuggingFace" });
    assert.match(h.last("modelosCloudErro").value.message, /não é um provedor/);
    h.deps.searchHuggingFaceModels = async () => { throw new Error("Unavailable"); };
    await h.send("buscarModelosHuggingFace", { requestId: 12, query: "q", offset: -2, limit: 999, modelFilter: "embedding" });
    assert.deepEqual(h.last("erro").value, {
      source: "huggingFaceSearch", query: "q", modelFilter: "embedding", requestId: "12", offset: 0, limit: 50, message: "Unavailable",
    });
  });

  test("RAG notifications and hardware failure use their original message channels", async () => {
    const h = createHarness();
    await h.send("mostrarNotificacaoRag", { level: "warning", message: " Notice " });
    assert.deepEqual(h.notifications[0], ["warning", "ATLAS: Notice"]);
    h.deps.hardwareDiagnosticService.getHardwareInfo = async () => { throw new Error("No hardware"); };
    await h.send("solicitarHardwareRepositorio");
    assert.equal(h.last("hardwareRepositorioErro").value, "No hardware");
    assert.equal(h.last("erro"), undefined);
  });
});
