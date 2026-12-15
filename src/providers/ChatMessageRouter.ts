import * as vscode from "vscode";
import type {
  ActiveGenerationPayload,
  RouterDependencies,
} from "./ChatMessageRouterTypes";
import { ChatResponseController } from "./ChatResponseController";
import { ChatSessionController } from "./ChatSessionController";
import { postError } from "./chat/ChatRouterUtils";
import { ChatSettingsController } from "./chat/ChatSettingsController";
import { ChatCloudController } from "./chat/ChatCloudController";
import { ChatModelController } from "./chat/ChatModelController";
import { ChatHardwareController } from "./chat/ChatHardwareController";
import { ChatCodeActionController } from "./chat/ChatCodeActionController";
import { ChatHuggingFaceController } from "./chat/ChatHuggingFaceController";
import { ChatEngineDownloadController } from "./chat/ChatEngineDownloadController";
import { ChatEngineController } from "./chat/ChatEngineController";
import { ChatRagSettingsController } from "./chat/ChatRagSettingsController";
import { ChatRagEmbeddingController } from "./chat/ChatRagEmbeddingController";
import { ChatRagDocumentsController } from "./chat/ChatRagDocumentsController";
import { ChatRagProjectsController } from "./chat/ChatRagProjectsController";
import { ChatEngineState } from "./chat/ChatEngineState";
import { ChatSettingsPresenter } from "./chat/ChatSettingsPresenter";
import { ChatRagStateService } from "./chat/ChatRagStateService";
import { ChatRagIndexingState } from "./chat/ChatRagIndexingState";
import { ChatRagIndexTargetSelector } from "./chat/ChatRagIndexTargetSelector";

export class ChatMessageRouter {
  private activeWebviewRoute = "chat";
  private readonly responseController: ChatResponseController;
  private readonly sessionController: ChatSessionController;
  private readonly ragState: ChatRagStateService;
  private readonly settingsController: ChatSettingsController;
  private readonly cloudController: ChatCloudController;
  private readonly modelController: ChatModelController;
  private readonly hardwareController: ChatHardwareController;
  private readonly codeActionController: ChatCodeActionController;
  private readonly huggingFaceController: ChatHuggingFaceController;
  private readonly engineDownloadController: ChatEngineDownloadController;
  private readonly engineController: ChatEngineController;
  private readonly ragSettingsController: ChatRagSettingsController;
  private readonly ragEmbeddingController: ChatRagEmbeddingController;
  private readonly ragDocumentsController: ChatRagDocumentsController;
  private readonly ragProjectsController: ChatRagProjectsController;

  constructor(private readonly deps: RouterDependencies) {
    this.responseController = new ChatResponseController(
      this.deps,
      (sessionId) => this.isViewingGeneratedChat(sessionId),
    );

    this.sessionController = new ChatSessionController(
      this.deps,
      () => this.serializeActiveGenerations(),
      async (webview, error, fallback) => {
        await postError(webview, error, fallback);
      },
    );

    const engineState = new ChatEngineState(deps);
    const presenter = new ChatSettingsPresenter(deps, engineState);
    const indexingState = new ChatRagIndexingState();
    const targetSelector = new ChatRagIndexTargetSelector(deps);
    this.ragState = new ChatRagStateService(deps);
    this.settingsController = new ChatSettingsController(
      deps,
      presenter,
      engineState,
      this.ragState,
    );
    this.cloudController = new ChatCloudController(deps);
    this.modelController = new ChatModelController(deps);
    this.hardwareController = new ChatHardwareController(deps);
    this.codeActionController = new ChatCodeActionController(deps);
    this.huggingFaceController = new ChatHuggingFaceController(deps);
    this.engineDownloadController = new ChatEngineDownloadController(
      deps,
      engineState,
      presenter,
    );
    this.engineController = new ChatEngineController(deps, engineState);
    this.ragSettingsController = new ChatRagSettingsController(deps, this.ragState);
    this.ragEmbeddingController = new ChatRagEmbeddingController(deps, this.ragState);
    this.ragDocumentsController = new ChatRagDocumentsController(deps, indexingState);
    this.ragProjectsController = new ChatRagProjectsController(
      deps,
      indexingState,
      targetSelector,
    );
  }

  public async handle(data: any, webview: vscode.Webview): Promise<void> {
    if (
      typeof data !== "object" || data === null || Array.isArray(data) ||
      typeof data.type !== "string"
    ) {
      return;
    }
    if (data.type === "requestModels") {
      this.deps.sendModelsToWebview(webview);
      return;
    }

    if (data.type === "carregarLLMs") {
      await this.modelController.handleLoadLlms(webview);
      return;
    }

    const handledByApiKeyManager = await this.deps.apiKeyManager.handleMessage(
      data,
      webview,
    );

    if (handledByApiKeyManager) {
      return;
    }

    switch (data.type) {
      case "atualizarViewAtual":
        this.handleUpdateCurrentView(data);
        return;
      case "enviarPergunta":
        await this.responseController.handleSendQuestion(data, webview);
        return;
      case "cancelarGeracao":
        {
          const target = {
            sessionId:
              typeof data.sessionId === "string" ? data.sessionId : undefined,
            generationId:
              typeof data.generationId === "string"
                ? data.generationId
                : undefined,
          };
          this.deps.cancelQuickAnalysis(target);
          this.deps.cancelCodeEdit(target);
          await this.responseController.handleCancelGeneration(webview, target);
        }
        return;
      case "abrirPainelConfig":
        this.deps.openPanel(data.selectedView);
        return;
      case "abrirRepositorioNoPainelLateral":
        await this.deps.openSidebarRepository(false);
        return;
      case "abrirDetalhesModelo":
        this.deps.openSearchModelDetails(data.modelId);
        return;
      case "selecionarModo":
        await this.modelController.handleSelectMode(data, webview);
        return;
      case "salvarConfiguracoesCloud":
        await this.cloudController.handleSaveCloudConfigs(data, webview);
        return;
      case "carregarConfiguracoesCloud":
        await this.cloudController.handleLoadCloudConfigs(webview);
        return;
      case "carregarConfiguracoesAtlas":
        await this.settingsController.handleLoadAtlasSettings(webview);
        return;
      case "carregarEstadoRag":
        await this.ragSettingsController.handleLoadRagStatus(webview);
        return;
      case "inicializarRag":
        await this.ragSettingsController.handleInitializeRag(webview);
        return;
      case "salvarConfiguracoesRag":
        await this.ragSettingsController.handleSaveRagSettings(data, webview);
        return;
      case "selecionarPastaModelosEmbeddingRag":
        await this.ragEmbeddingController.handleSelectRagEmbeddingModelsFolder(webview);
        return;
      case "abrirPastaModelosEmbeddingRag":
        await this.ragEmbeddingController.handleOpenRagEmbeddingModelsFolder();
        return;
      case "atualizarModelosEmbeddingRag":
        await this.ragEmbeddingController.handleRefreshRagEmbeddingModels(data, webview);
        return;
      case "baixarModeloEmbeddingPadraoRag":
        await this.ragEmbeddingController.handleDownloadDefaultRagEmbeddingModel(webview);
        return;
      case "selecionarModeloEmbeddingRag":
        await this.ragEmbeddingController.handleSelectRagEmbeddingModel(data, webview);
        return;
      case "excluirModeloEmbeddingRag":
        await this.ragEmbeddingController.handleDeleteRagEmbeddingModel(data, webview);
        return;
      case "mostrarNotificacaoRag":
        this.ragSettingsController.handleRagNotification(data);
        return;
      case "adicionarDocumentoExternoRag":
        await this.ragDocumentsController.handleAddExternalRagDocuments(webview);
        return;
      case "cancelarIndexacaoDocumentoExternoRag":
        await this.ragDocumentsController.handleCancelExternalRagDocuments(webview);
        return;
      case "excluirDocumentoExternoRag":
        await this.ragDocumentsController.handleDeleteExternalRagDocument(data, webview);
        return;
      case "removerTodosDocumentosExternosRag":
        await this.ragDocumentsController.handleClearExternalRagDocuments(webview);
        return;
      case "indexarWorkspaceRag":
        await this.ragProjectsController.handleIndexWorkspaceRag(
          webview,
          "workspace",
          undefined,
          this.ragState.normalizeRagIndexingMode(data.indexingMode),
        );
        return;
      case "selecionarPastaRag":
        await this.ragProjectsController.handleIndexWorkspaceRag(
          webview,
          "folder",
          undefined,
          this.ragState.normalizeRagIndexingMode(data.indexingMode),
        );
        return;
      case "reindexarProjetoRag":
        await this.ragProjectsController.handleIndexWorkspaceRag(
          webview,
          "project",
          typeof data.projectId === "string" ? data.projectId : undefined,
          this.ragState.normalizeRagIndexingMode(data.indexingMode),
        );
        return;
      case "cancelarIndexacaoRag":
        await this.ragProjectsController.handleCancelRagIndexing(webview);
        return;
      case "excluirProjetoRag":
        await this.ragProjectsController.handleDeleteRagProject(data, webview);
        return;
      case "removerTodosProjetosRag":
        await this.ragProjectsController.handleDeleteAllRagProjects(webview);
        return;
      case "salvarConfiguracoesAtlas":
        await this.settingsController.handleSaveAtlasSettings(data, webview);
        return;
      case "alterarPosicaoAtlas":
        await this.settingsController.handleChangeAtlasSideBarLocation(data, webview);
        return;
      case "restaurarConfiguracoesAtlas":
        await this.settingsController.handleRestoreAtlasSettings(webview);
        return;
      case "selecionarPastaModelosLocais":
        await this.settingsController.handleSelectLocalModelsFolder(webview);
        return;
      case "selecionarPastaEnginesLocais":
        await this.settingsController.handleSelectLocalEnginesFolder(webview);
        return;
      case "abrirPastaEnginesLocais":
        await this.engineController.handleOpenLocalEnginesFolder();
        return;
      case "baixarEngineConfigurada":
        await this.engineDownloadController.handleDownloadConfiguredEngineRequest(webview);
        return;
      case "procurarAtualizacaoEngine":
        await this.engineDownloadController.handleCheckConfiguredEngineUpdate(webview);
        return;
      case "atualizarEngineAgora":
        await this.engineDownloadController.handleUpdateConfiguredEngineRequest(webview);
        return;
      case "cancelarDownloadEngineConfigurada":
        await this.engineDownloadController.handleCancelConfiguredEngineDownload(webview);
        return;
      case "verificarEngineModoExecucao":
        await this.engineController.handleCheckConfiguredEngineRequest(data, webview);
        return;
      case "excluirEngineModoExecucao":
        await this.engineController.handleDeleteConfiguredEngineRequest(data, webview);
        return;
      case "selecionarModelo":
        await this.modelController.handleSelectModel(data, webview);
        return;
      case "carregarComportamentoModelo":
        await this.cloudController.handleLoadModelBehavior(webview);
        return;
      case "salvarComportamentoModelo":
        await this.cloudController.handleSaveModelBehavior(data, webview);
        return;
      case "selecionarProviderCloud":
        await this.cloudController.handleSelectCloudProvider(data, webview);
        return;
      case "saveModelParams":
        await this.modelController.handleSaveModelParams(data, webview);
        return;
      case "saveModelBehavior":
        await this.modelController.handleSaveModelBehaviorForLocalModel(data, webview);
        return;
      case "editModelMetadata":
        await this.modelController.handleEditModelMetadata(data, webview);
        return;
      case "deleteModelRequest":
        await this.modelController.handleDeleteModelRequest(data, webview);
        return;
      case "openLocalModelsFolder":
        await this.modelController.handleOpenLocalModelsFolder();
        return;
      case "buscarModelosHuggingFace":
        await this.huggingFaceController.handleSearchHuggingFaceModels(data, webview);
        return;
      case "detalharModeloHuggingFace":
        await this.huggingFaceController.handleGetHuggingFaceModelDetails(data, webview);
        return;
      case "baixarModeloHuggingFace":
        await this.huggingFaceController.handleDownloadHuggingFaceModel(data, webview);
        return;
      case "cancelarDownloadModeloHuggingFace":
        await this.huggingFaceController.handleCancelHuggingFaceModelDownload(data);
        return;
      case "solicitarStatusDownloadHuggingFace":
        await this.huggingFaceController.sendHuggingFaceDownloadStatus();
        return;
      case "abrirArquivoHuggingFace":
        await this.huggingFaceController.handleOpenHuggingFaceFile(data);
        return;
      case "startLocalEngineRequest":
        await this.engineController.handleStartLocalEngineRequest(webview);
        return;
      case "stopLocalEngineRequest":
        await this.engineController.handleStopLocalEngineRequest(webview);
        return;
      case "selecionarEngineLocal":
        await this.engineController.handleSelectLocalEngine(data, webview);
        return;
      case "loadModelRequest":
        await this.modelController.handleLoadModelRequest(data, webview);
        return;
      case "executarAnaliseRapida":
        await this.codeActionController.handleQuickAnalysis(data, webview);
        return;
      case "responderConfirmacaoEdicaoCodigo":
        await this.codeActionController.handleCodeEditConfirmation(data, webview);
        return;
      case "executarRefatoracaoArquitetural":
        await this.codeActionController.handleArchitectureGuidedRefactor(data, webview);
        return;
      case "limparMarcacoesAnaliseRapida":
        this.deps.clearQuickAnalysisDecorations();
        return;
      case "consultarMarcacoesAnaliseRapida":
        await this.deps.sendQuickAnalysisAvailability(webview);
        return;
      case "criarSessao":
        await this.sessionController.handleCreateSession(data, webview);
        return;
      case "trocarSessao":
        await this.sessionController.handleSwitchSession(data, webview);
        return;
      case "excluirSessao":
        await this.sessionController.handleDeleteSession(data, webview);
        return;
      case "renomearSessao":
        await this.sessionController.handleRenameSession(data, webview);
        return;
      case "listarSessoes":
        await this.sessionController.handleListSessions(webview);
        return;
      case "solicitarHardware":
        await this.hardwareController.handleSendHardwareInfo(webview);
        return;
      case "solicitarHardwareRepositorio":
        await this.hardwareController.handleSendRepositoryHardwareInfo(webview);
        return;
    }
  }

  private serializeActiveGenerations(): ActiveGenerationPayload[] {
    const generationsBySession = new Map<string, ActiveGenerationPayload>();
    const generations = [
      ...this.responseController.serializeActiveGenerations(),
      ...this.deps.getActiveQuickAnalysisGenerations(),
      ...this.deps.getActiveCodeEditGenerations(),
    ];

    for (const generation of generations) {
      const existing = generationsBySession.get(generation.sessionId);

      generationsBySession.set(generation.sessionId, {
        ...existing,
        ...generation,
        userContent: generation.userContent || existing?.userContent || "",
        partialContent:
          generation.partialContent || existing?.partialContent || "",
      });
    }

    return [...generationsBySession.values()];
  }

  private handleUpdateCurrentView(data: any): void {
    const view = typeof data.view === "string" ? data.view : "chat";
    this.activeWebviewRoute = view;
  }

  private isViewingGeneratedChat(sessionId: string): boolean {
    return (
      this.deps.isChatViewVisible() &&
      this.activeWebviewRoute === "chat" &&
      this.deps.sessionService.getActiveSessionId() === sessionId
    );
  }
}
