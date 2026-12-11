import * as vscode from "vscode";
import * as path from "path";
import { ApiKeyManager } from "../managers/ApiKeyManager";
import { SecretStorageService } from "../services/SecretStorageService";
import { CloudApiService } from "../services/CloudApiService";
import { LocalApiService } from "../services/LocalApiService";
import { AtlasInferenceService } from "../services/AtlasInferenceService";
import { AtlasLocalModelDiscoveryService } from "../services/AtlasLocalModelDiscoveryService";
import { AtlasLocalEngineService } from "../services/AtlasLocalEngineService";
import {
  HuggingFaceDownloadProgress,
  HuggingFaceModelService,
} from "../services/HuggingFaceModelService";
import { AtlasConfigManager } from "../managers/AtlasConfigManager";

import { AtlasPromptAssemblyService } from "../prompt/AtlasPromptAssemblyService";
import { AtlasSystemPromptPolicyService } from "../prompt/AtlasSystemPromptPolicyService";
import { AtlasPromptCustomizationService } from "../prompt/AtlasPromptCustomizationService";
import { AtlasPromptModeResolver } from "../prompt/AtlasPromptModeResolver";

import { AtlasConfigRepository } from "../repository/AtlasConfigRepository";
import { AtlasConfigDefaults } from "../repository/AtlasConfigDefaults";
import { AtlasHistoryRepository } from "../repository/AtlasHistoryRepository";

import { AtlasQuickAnalysisService } from "../services/AtlasQuickAnalysisService";
import { AtlasCodeEditService } from "../services/AtlasCodeEditService";
import { AtlasDocumentStructureService } from "../services/AtlasDocumentStructureService";
import { AtlasSessionService } from "../services/AtlasSessionService";
import { AtlasChromaService } from "../services/AtlasChromaService";
import { AtlasRagService } from "../services/AtlasRagService";
import { AtlasEmbeddingService } from "../services/AtlasEmbeddingService";
import { AtlasEmbeddingModelDiscoveryService } from "../services/AtlasEmbeddingModelDiscoveryService";
import { AtlasRagRepository } from "../repository/AtlasRagRepository";
import { AtlasEngineDownloadService } from "../services/AtlasEngineDownloadService";
import { HardwareDiagnosticService } from "../services/HardwareDiagnosticService";
import { AtlasEditorContextService } from "./AtlasEditorContextService";
import { AtlasQuickAnalysisController } from "./AtlasQuickAnalysisController";
import { AtlasCodeEditController } from "./AtlasCodeEditController";
import { ChatPanelManager } from "./ChatPanelManager";
import { ChatMessageRouter } from "./ChatMessageRouter";
import { ChatModelWebviewService } from "./ChatModelWebviewService";
import { AtlasLayoutService } from "../services/AtlasLayoutService";

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "atlas-chat.view";

  private _view?: vscode.WebviewView;

  // Core services
  private readonly apiKeyManager: ApiKeyManager;
  private readonly configManager: AtlasConfigManager;
  private readonly cloudApiService: CloudApiService;
  private readonly localApiService: LocalApiService;
  private readonly inferenceService: AtlasInferenceService;
  private readonly localModelDiscoveryService: AtlasLocalModelDiscoveryService;
  private readonly localEngineService: AtlasLocalEngineService;
  private readonly huggingFaceModelService: HuggingFaceModelService;
  private readonly hardwareDiagnosticService: HardwareDiagnosticService;
  private readonly engineDownloadService: AtlasEngineDownloadService;

  // Prompt
  private readonly promptPolicyService: AtlasSystemPromptPolicyService;
  private readonly promptCustomizationService: AtlasPromptCustomizationService;
  private readonly promptAssemblyService: AtlasPromptAssemblyService;
  private readonly modeResolver: AtlasPromptModeResolver;

  // Config
  private readonly configRepository: AtlasConfigRepository;
  private readonly configDefaults: AtlasConfigDefaults;

  // History / Sessions
  private readonly historyRepository: AtlasHistoryRepository;
  private readonly sessionService: AtlasSessionService;

  // Editor & analysis
  private readonly editorContextService: AtlasEditorContextService;
  private readonly documentStructureService: AtlasDocumentStructureService;
  private readonly quickAnalysisService: AtlasQuickAnalysisService;
  private readonly quickAnalysisController: AtlasQuickAnalysisController;
  private readonly codeEditService: AtlasCodeEditService;
  private readonly codeEditController: AtlasCodeEditController;
  private readonly chromaService: AtlasChromaService;
  private readonly embeddingModelDiscoveryService: AtlasEmbeddingModelDiscoveryService;
  private readonly embeddingService: AtlasEmbeddingService;
  private readonly ragRepository: AtlasRagRepository;
  private readonly ragService: AtlasRagService;

  // UI orchestration
  private readonly panelManager: ChatPanelManager;
  private readonly modelWebviewService: ChatModelWebviewService;
  private readonly messageRouter: ChatMessageRouter;
  private startupEngineDownloadPromise: Promise<void> | null = null;
  private startupEnginePromise: Promise<void> | null = null;
  private startupRagIndexPromise: Promise<void> | null = null;
  private startupRagIndexChecked = false;
  private notifyEngineStartup = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.hardwareDiagnosticService = new HardwareDiagnosticService();
    // Secrets & config
    const secretStorage = new SecretStorageService(context);
    this.configManager = new AtlasConfigManager(context);
    this.configDefaults = new AtlasConfigDefaults();

    this.configRepository = new AtlasConfigRepository(
      context,
      this.configDefaults,
    );

    // History & sessions
    this.historyRepository = new AtlasHistoryRepository(context);

    // Prompt
    this.promptPolicyService = new AtlasSystemPromptPolicyService(
      this.configRepository,
    );
    this.modeResolver = new AtlasPromptModeResolver();

    this.promptCustomizationService = new AtlasPromptCustomizationService(
      this.configRepository,
    );

    this.promptAssemblyService = new AtlasPromptAssemblyService(
      this.promptPolicyService,
      this.promptCustomizationService,
      this.modeResolver,
    );

    // APIs
    this.apiKeyManager = new ApiKeyManager(secretStorage, this.configManager);

    this.cloudApiService = new CloudApiService(
      this.configManager,
      this.apiKeyManager,
    );

    this.localModelDiscoveryService = new AtlasLocalModelDiscoveryService(
      this.context,
      this.configManager,
    );

    this.huggingFaceModelService = new HuggingFaceModelService(
      () => this.localModelDiscoveryService.getModelsDir(),
      () => this.apiKeyManager.getRawKey("HuggingFace"),
      () => this.embeddingModelDiscoveryService.getModelsDir(),
    );

    this.localEngineService = new AtlasLocalEngineService(
      this.context,
      this.configManager,
    );
    this.engineDownloadService = new AtlasEngineDownloadService(
      this.context,
      this.configManager,
      this.hardwareDiagnosticService,
    );
    this.localEngineService.onStatus(async (message) => {
      await this._view?.webview.postMessage({
        type: "engineLocalStatus",
        value: { message },
      });

      if (this.notifyEngineStartup) {
        vscode.window.showInformationMessage(`ATLAS: ${message}`);
      }
    });

    this.localApiService = new LocalApiService(
      this.configManager,
      this.localEngineService,
    );

    this.inferenceService = new AtlasInferenceService(
      this.configManager,
      this.cloudApiService,
      this.localApiService,
    );

    // Session service (depends on inference service for summarization)
    this.sessionService = new AtlasSessionService(
      this.historyRepository,
      this.inferenceService,
    );

    // Editor context
    this.editorContextService = new AtlasEditorContextService();
    this.documentStructureService = new AtlasDocumentStructureService();
    this.chromaService = new AtlasChromaService(this.context);
    this.embeddingModelDiscoveryService =
      new AtlasEmbeddingModelDiscoveryService(
        this.context,
        this.configManager,
      );
    this.embeddingService = new AtlasEmbeddingService(
      this.context,
      this.configManager,
      this.embeddingModelDiscoveryService,
    );
    this.ragRepository = new AtlasRagRepository(
      this.context,
      this.chromaService,
    );
    this.ragService = new AtlasRagService(
      this.configManager,
      this.chromaService,
      this.embeddingService,
      this.ragRepository,
    );

    // Analysis
    this.quickAnalysisService = new AtlasQuickAnalysisService(
      this.promptAssemblyService,
      this.inferenceService,
      this.documentStructureService,
      this.configManager,
    );

    this.codeEditService = new AtlasCodeEditService(this.inferenceService);

    // UI / Panels
    this.panelManager = new ChatPanelManager(this.context, this.apiKeyManager);
    this.ragService.onProjectsChanged((projects) => {
      this.panelManager.postMessage({
        type: "projetosRagAtualizados",
        value: { projects },
      });
    });

    this.quickAnalysisController = new AtlasQuickAnalysisController(
      this.quickAnalysisService,
      this.editorContextService,
      (available, hasEditorContext) => {
        this.broadcastQuickAnalysisAvailability(available, hasEditorContext);
      },
    );

    this.codeEditController = new AtlasCodeEditController(
      this.codeEditService,
      this.editorContextService,
      this.documentStructureService,
      this.configManager,
      this.inferenceService,
    );

    this.modelWebviewService = new ChatModelWebviewService(
      this.localModelDiscoveryService,
      this.configManager,
      () => this.localEngineService.isRunning(),
      () =>
        (["cpu", "cuda", "vulkan"] as const).filter((engineType) =>
          this.engineDownloadService.isEngineDownloaded(engineType),
        ),
    );

    // Router
    this.messageRouter = new ChatMessageRouter({
      apiKeyManager: this.apiKeyManager,
      configManager: this.configManager,
      cloudApiService: this.cloudApiService,
      inferenceService: this.inferenceService,
      promptCustomizationService: this.promptCustomizationService,
      promptAssemblyService: this.promptAssemblyService,
      sessionService: this.sessionService,
      hardwareDiagnosticService: this.hardwareDiagnosticService,

      openPanel: (selectedView?: string) => {
        this.panelManager.openPanel(selectedView);
      },

      openSearchModelDetails: (modelId: string) => {
        this.panelManager.openSearchModelDetails(modelId);
      },

      openSidebarRepository: async (showDownloads = false) => {
        await vscode.commands.executeCommand(
          `${ChatViewProvider.viewType}.focus`,
        );
        await this._view?.webview.postMessage({
          type: "mostrarRepositorioHuggingFace",
          showDownloads,
        });
      },

      sendModelsToWebview: (webview: vscode.Webview) => {
        this.modelWebviewService.sendModelsToWebview(webview);
      },

      broadcastMessage: (message: unknown) => {
        void this._view?.webview.postMessage(message);
        this.panelManager.postMessage(message);
      },

      executeQuickAnalysis: async (
        webview?: vscode.Webview,
        options?: {
          source?: "button" | "chat";
          sessionId?: string;
          generationId?: string;
          signal?: AbortSignal;
        },
      ) => {
        await this.quickAnalysisController.execute(webview, options);
      },

      cancelQuickAnalysis: (target) => {
        this.quickAnalysisController.cancelActiveAnalysis(target);
      },

      getActiveQuickAnalysisGenerations: () => {
        return this.quickAnalysisController.serializeActiveGenerations();
      },

      isOperationalCodeEditRequest: (userRequest, options) => {
        return this.codeEditController.shouldApplyDirectEditRequest(
          userRequest,
          options,
        );
      },

      executeDirectCodeEdit: (webview, options) => {
        return this.codeEditController.executeDirectEdit(webview, options);
      },

      executeArchitectureGuidedEdit: (webview, options) => {
        return this.codeEditController.executeArchitectureGuidedEdit(
          webview,
          options,
        );
      },

      formatCodeEditResult: (result) => {
        return this.codeEditService.formatResultMessage(result);
      },

      cancelCodeEdit: (target) => {
        this.codeEditController.cancelActiveEdit(target);
      },

      resolveCodeEditConfirmation: (target, approved) => {
        return this.codeEditController.resolvePendingConfirmation(
          target,
          approved,
        );
      },

      getActiveCodeEditGenerations: () => {
        return this.codeEditController.serializeActiveGenerations();
      },

      clearQuickAnalysisDecorations: () => {
        this.quickAnalysisController.clearActiveDecorations();
      },

      sendQuickAnalysisAvailability: async (webview: vscode.Webview) => {
        const activeAnalyses =
          this.quickAnalysisController.getActiveAnalyses();

        await webview.postMessage({
          type: "disponibilidadeMarcacoesAnaliseRapida",
          value: {
            available: this.quickAnalysisController.hasActiveDecorations(),
            hasEditorContext:
              this.quickAnalysisController.hasAnalyzableEditor(),
          },
        });

        for (const activeAnalysis of activeAnalyses) {
          await webview.postMessage({
            type: "analiseRapidaStatus",
            sessionId: activeAnalysis.sessionId,
            generationId: activeAnalysis.generationId,
            value: {
              loading: true,
              source: activeAnalysis.source,
            },
          });
        }
      },

      refreshLocalModels: () => {
        return this.localModelDiscoveryService.refreshLocalModels();
      },

      startLocalEngine: async () => {
        await this.startLocalEngineForActiveModel();
      },

      promptStopLocalEngine: async () => {
        await this.promptStopLocalEngine();
      },

      stopLocalEngine: (options?: { force?: boolean }) => {
        this.localEngineService.stopEngine(options);
        this.broadcastEngineControlStatus({
          loading: false,
          running: false,
          message: options?.force
            ? "Geração local interrompida. Engine parada."
            : "Engine parada.",
        });
      },

      getLocalModelsDir: () => this.localModelDiscoveryService.getModelsDir(),

      getLocalEnginesDir: () => this.localEngineService.getEnginesDir(),

      isLlamaEngineDownloaded: async () => {
        return this.engineDownloadService.isEngineDownloaded();
      },

      isLlamaEngineTypeDownloaded: (engineType) => {
        return this.engineDownloadService.isEngineDownloaded(engineType);
      },

      isManagedLlamaEngineTypeDownloaded: (engineType) => {
        return this.engineDownloadService.isManagedEngineDownloaded(engineType);
      },

      getLlamaEngineInstallInfo: () => {
        return this.engineDownloadService.getEngineInstallInfo();
      },

      deleteManagedLlamaEngine: (engineType) => {
        return this.engineDownloadService.deleteManagedEngine(engineType);
      },

      downloadLlamaEngine: async (onStatus) => {
        await this.engineDownloadService.ensureEngineDownloaded(onStatus);
      },

      downloadConfiguredLlamaEngine: async (onStatus, signal) => {
        await this.engineDownloadService.ensureConfiguredEngineDownloaded(
          onStatus,
          signal,
        );
      },

      checkConfiguredLlamaEngineUpdate: async (signal) => {
        return this.engineDownloadService.checkConfiguredEngineUpdate(signal);
      },

      updateConfiguredLlamaEngine: async (onStatus, signal) => {
        await this.engineDownloadService.updateConfiguredEngine(
          onStatus,
          signal,
        );
      },

      searchHuggingFaceModels: (query: string, modelFilter, offset, limit) => {
        return this.huggingFaceModelService.searchModels(
          query,
          modelFilter,
          offset,
          limit,
        );
      },

      getHuggingFaceModelDetails: (modelId: string) => {
        return this.huggingFaceModelService.getModelDetails(modelId);
      },

      downloadHuggingFaceModel: async (
        modelId: string,
        fileName: string,
        modelName: string,
        onProgress?: (progress: HuggingFaceDownloadProgress) => void,
        signal?: AbortSignal,
      ) => {
        return await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `ATLAS: baixando ${modelName}`,
            cancellable: true,
          },
          async (progress, token) => {
            const abortController = new AbortController();
            let previousPercent = 0;
            const abortDownload = () => {
              abortController.abort();
            };

            const cancellationSubscription =
              token.onCancellationRequested(abortDownload);
            signal?.addEventListener("abort", abortDownload, { once: true });

            try {
              if (signal?.aborted || token.isCancellationRequested) {
                abortDownload();
              }
              if (abortController.signal.aborted) {
                throw new Error("Download cancelado.");
              }

              const model =
                await this.huggingFaceModelService.getModelDetails(modelId);
              const wasKnownLocalModel =
                model.format !== "ONNX" &&
                this.isKnownLocalModelDownloadTarget(fileName);

              if (abortController.signal.aborted) {
                throw new Error("Download cancelado.");
              }

              const targetPath =
                await this.huggingFaceModelService.downloadModel(
                  model,
                  fileName,
                  (downloadProgress) => {
                    const increment = Math.max(
                      0,
                      downloadProgress.percent - previousPercent,
                    );
                    previousPercent = downloadProgress.percent;

                    progress.report({
                      increment,
                      message:
                        this.formatHuggingFaceDownloadProgress(
                          downloadProgress,
                        ),
                    });
                    onProgress?.(downloadProgress);
                  },
                  abortController.signal,
                );

              if (model.format === "ONNX") {
                this.embeddingModelDiscoveryService.refreshEmbeddingModels();
              } else {
                this.localModelDiscoveryService.refreshLocalModels();

                if (!wasKnownLocalModel) {
                  this.modelWebviewService.applySafeGpuLayersForModelPath(
                    targetPath,
                  );
                }
              }

              if (this._view) {
                await this.sendAvailableLlmsToWebview(this._view.webview);
                this.modelWebviewService.sendModelsToWebview(
                  this._view.webview,
                );
              }

              return { targetPath, format: model.format };
            } finally {
              signal?.removeEventListener("abort", abortDownload);
              cancellationSubscription.dispose();
            }
          },
        );
      },

      refreshRagEmbeddingModels: () => {
        return this.embeddingModelDiscoveryService.refreshEmbeddingModels();
      },

      getRagEmbeddingModelsDir: () => {
        return this.embeddingModelDiscoveryService.getModelsDir();
      },

      downloadDefaultRagEmbeddingModel: (onProgress, signal) => {
        return this.embeddingModelDiscoveryService.downloadDefaultEmbeddingModel(
          onProgress,
          signal,
        );
      },

      deleteRagEmbeddingModel: (modelId) => {
        return this.embeddingModelDiscoveryService.deleteEmbeddingModel(modelId);
      },

      getChatEditorContext: () =>
        this.editorContextService.getChatEditorContext(),

      buildEditorAnalysisContext: (context) =>
        this.editorContextService.buildEditorAnalysisContext(context),

      buildDocumentStructureContext: async (document) => {
        const structure = await this.documentStructureService.collect(document);
        const summaries = [
          this.documentStructureService.buildSummary(structure),
        ];

        if (this.configManager.getStaticAnalysisConfig().includeDiagnostics) {
          summaries.push(
            this.documentStructureService.buildDiagnosticsSummary(document),
          );
        }

        if (
          this.configManager.getStaticAnalysisConfig().includeSymbolRelations
        ) {
          summaries.push(
            await this.documentStructureService.buildSymbolRelationsSummary(
              document,
            ),
          );
        }

        const summary = summaries.join("\n\n");

        console.log(
          "[ATLAS] Análise estática gerada (análise arquitetural):\n",
          summary,
        );

        return summary;
      },

      isChatViewVisible: () => this._view?.visible === true,

      focusChatView: async () => {
        await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
      },

      initializeRag: async () => {
        return this.ragService.initialize();
      },

      getRagRuntimeStatus: () => {
        return this.ragService.getRuntimeStatus();
      },

      stopRag: () => {
        this.ragService.dispose();
      },

      listRagProjects: () => {
        return this.ragService.listProjects();
      },

      listExternalRagDocuments: () => {
        return this.ragService.listExternalDocuments();
      },

      addExternalRagDocuments: async (uris, onProgress, signal) => {
        return this.ragService.addExternalDocuments(uris, onProgress, signal);
      },

      deleteExternalRagDocument: async (sourceId) => {
        return this.ragService.deleteExternalDocument(sourceId);
      },

      clearExternalRagDocuments: async () => {
        return this.ragService.deleteAllExternalDocuments();
      },

      indexCurrentWorkspace: async (onProgress, signal, options) => {
        return this.ragService.indexCurrentWorkspace(
          onProgress,
          signal,
          options,
        );
      },

      indexSelectedFolder: async (folderUri, onProgress, signal, options) => {
        return this.ragService.indexSelectedFolder(
          folderUri,
          onProgress,
          signal,
          options,
        );
      },

      registerSelectedFolder: (folderUri) => {
        return this.ragService.registerSelectedFolder(folderUri);
      },

      indexRagProject: async (projectId, onProgress, signal, options) => {
        return this.ragService.indexProject(
          projectId,
          onProgress,
          signal,
          options,
        );
      },

      deleteRagProject: async (projectId) => {
        await this.ragService.deleteProjectIndex(projectId);
      },

      deleteAllRagProjects: async () => {
        await this.ragService.deleteAllProjectIndexes();
      },

      getRagContext: async (query, signal, excludedFilePath) => {
        return this.ragService.retrieveContext(query, signal, excludedFilePath);
      },

      markRagProjectsOutdated: (reason) => {
        this.ragService.markAllProjectsOutdated(reason);
      },
    });

    // Connect router → panel manager
    this.panelManager.setMessageHandler((data, webview) => {
      this.handleWebviewMessage(data, webview);
    });
  }

  public resolveWebviewView(webviewView: vscode.WebviewView) {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: this.panelManager.getLocalResourceRoots(),
    };

    webviewView.webview.html = this.panelManager.setInitialHtml(
      webviewView.webview,
      "chat",
    );

    void this.sendAvailableLlmsToWebview(webviewView.webview);
    void this.ensureEngineDownloadedOnAtlasOpen();
    void this.startEngineOnAtlasOpenIfEnabled();
    void this.indexRagOnAtlasOpenIfEnabled();

    webviewView.webview.onDidReceiveMessage((data) => {
      this.handleWebviewMessage(data, webviewView.webview);
    });

    webviewView.onDidChangeVisibility(() => {
      if (!webviewView.visible) {
        return;
      }

      void this.sendAvailableLlmsToWebview(webviewView.webview);
      void webviewView.webview.postMessage({ type: "sincronizarChat" });
    });

    void this.synchronizeSideBarLocation().catch((error) => {
      console.error("ATLAS: não foi possível sincronizar a posição.", error);
    });
  }

  private async sendAvailableLlmsToWebview(
    webview: vscode.Webview,
  ): Promise<void> {
    const providers = this.configManager
      .getAllProviders()
      .filter((provider) => provider.id !== "HuggingFace");
    const localModels = this.localModelDiscoveryService.refreshLocalModels();

    await webview.postMessage({
      type: "informarLLMsCarregados",
      value: {
        selectedMode: this.configManager.getCurrentMode(),
        selectedProviderId: this.configManager.getSelectedCloudProviderId(),
        selectedCloudModelId: this.configManager.getSelectedCloudModelId(),
        selectedLocalModelId:
          this.configManager.getActiveLocalModel()?.id ?? null,
        providers: providers.map((provider) => ({
          id: provider.id,
          name: provider.label,
          type: "cloud",
          models: [],
        })),
        localModels: localModels.map((model) => ({
          id: model.id,
          name: model.name || model.id,
          provider: model.provider || "Local",
          enabled: model.enabled !== false,
        })),
        hardware: null,
      },
    });
  }

  private async getHardwarePayload(): Promise<{
    ram: string;
    cpu: string;
    gpu: string;
    storage: string;
  } | null> {
    try {
      const hardwareInfo =
        await this.hardwareDiagnosticService.getHardwareInfo();

      return {
        ram: hardwareInfo.ram,
        cpu: hardwareInfo.cpu,
        gpu: hardwareInfo.gpu,
        storage:
          hardwareInfo.storageFreeBytes > 0 ? hardwareInfo.storage : "",
      };
    } catch (error) {
      console.warn("[ATLAS] Falha ao coletar hardware da máquina:", error);
      return null;
    }
  }

  private broadcastQuickAnalysisAvailability(
    available: boolean,
    hasEditorContext = this.quickAnalysisController.hasAnalyzableEditor(),
  ): void {
    const message = {
      type: "disponibilidadeMarcacoesAnaliseRapida",
      value: { available, hasEditorContext },
    };

    void this._view?.webview.postMessage(message);
    this.panelManager.postMessage(message);
  }

  private broadcastEngineControlStatus(value: {
    loading: boolean;
    running: boolean;
    message: string;
  }): void {
    const message = {
      type: "engineControlStatus",
      value,
    };

    void this._view?.webview.postMessage(message);
    this.panelManager.postMessage(message);
  }

  private handleWebviewMessage(data: unknown, webview: vscode.Webview): void {
    void this.messageRouter.handle(data, webview).catch((error) => {
      console.error("[ATLAS] Erro ao processar mensagem do webview:", error);
    });
  }

  private async startEngineOnAtlasOpenIfEnabled(): Promise<void> {
    const localEngine = this.configManager.getConfig().custom?.localEngine;

    if (
      typeof localEngine !== "object" ||
      localEngine === null ||
      (localEngine as Record<string, unknown>).startOnAtlasOpen !== true
    ) {
      return;
    }

    if (this.startupEnginePromise) {
      return this.startupEnginePromise;
    }

    this.startupEnginePromise = this.startEngineOnAtlasOpen();

    try {
      await this.startupEnginePromise;
    } finally {
      this.startupEnginePromise = null;
    }
  }

  private async ensureEngineDownloadedOnAtlasOpen(): Promise<void> {
    const localEngine = this.configManager.getConfig().custom?.localEngine;

    if (
      typeof localEngine === "object" &&
      localEngine !== null &&
      (localEngine as Record<string, unknown>).prepareOnAtlasOpen === false
    ) {
      return;
    }

    // A análise de hardware só é necessária na primeira preparação. Se já
    // houver qualquer engine utilizável, preserve a seleção atual e não atrase
    // as próximas aberturas do ATLAS com um novo diagnóstico da máquina.
    if (this.engineDownloadService.isAnyEngineDownloaded()) {
      return;
    }

    try {
      await this.ensureEngineDownloadedWithProgress(
        "ATLAS: preparando engine (llama.cpp)...",
        (onStatus) =>
          this.engineDownloadService.ensureEngineDownloaded(onStatus),
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Erro desconhecido ao preparar engine.";

      vscode.window.showErrorMessage(`ATLAS: ${message}`);
    }
  }

  private async ensureConfiguredEngineDownloaded(): Promise<void> {
    if (this.engineDownloadService.isEngineDownloaded()) {
      return;
    }

    // A preparação em andamento pode instalar uma engine diferente da selecionada.
    if (this.startupEngineDownloadPromise) {
      await this.startupEngineDownloadPromise;
      if (this.engineDownloadService.isEngineDownloaded()) {
        return;
      }
    }

    await this.ensureEngineDownloadedWithProgress(
      "ATLAS: baixando a engine selecionada...",
      (onStatus) =>
        this.engineDownloadService.ensureConfiguredEngineDownloaded(onStatus),
    );
  }

  private async ensureEngineDownloadedWithProgress(
    title: string,
    runner: (onStatus: (message: string) => void) => Promise<void>,
  ): Promise<void> {
    if (this.startupEngineDownloadPromise) {
      return this.startupEngineDownloadPromise;
    }

    this.startupEngineDownloadPromise = Promise.resolve(
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title,
          cancellable: false,
        },
        async (progress) => {
          await runner((message) => {
            progress.report({ message });
            void this._view?.webview.postMessage({
              type: "engineLocalStatus",
              value: { message },
            });
          });
        },
      ),
    );

    try {
      await this.startupEngineDownloadPromise;
    } finally {
      this.startupEngineDownloadPromise = null;
    }
  }

  private async startEngineOnAtlasOpen(): Promise<void> {
    const model = this.getActiveModelForEngineStartup();

    if (!model) {
      vscode.window.showWarningMessage(
        "ATLAS: engine local não iniciada automaticamente porque nenhum modelo local está selecionado.",
      );
      return;
    }

    this.notifyEngineStartup = true;

    try {
      vscode.window.showInformationMessage(
        `ATLAS: iniciando a engine local para ${model.name}.`,
      );
      await this.ensureConfiguredEngineDownloaded();
      await this.localEngineService.ensureEngine(model);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Erro desconhecido ao iniciar engine local.";

      vscode.window.showErrorMessage(`ATLAS: ${message}`);
    } finally {
      this.notifyEngineStartup = false;
    }
  }

  private async indexRagOnAtlasOpenIfEnabled(): Promise<void> {
    const settings = this.configManager.getConfig().rag;

    if (
      this.startupRagIndexChecked ||
      !settings.enabled ||
      !settings.indexOnStartup
    ) {
      return;
    }

    this.startupRagIndexChecked = true;

    if (this.startupRagIndexPromise) {
      return this.startupRagIndexPromise;
    }

    this.startupRagIndexPromise = this.indexRagOnAtlasOpen();

    try {
      await this.startupRagIndexPromise;
    } finally {
      this.startupRagIndexPromise = null;
    }
  }

  private async indexRagOnAtlasOpen(): Promise<void> {
    const settings = this.configManager.getConfig().rag;
    const projects = this.ragService
      .listProjects()
      .filter(
        (project) =>
          project.status === "ready" || project.status === "outdated",
      );

    if (projects.length === 0) {
      return;
    }

    const projectLabel =
      projects.length === 1
        ? `o projeto ${projects[0].name}`
        : `${projects.length} projetos`;

    if (settings.promptBeforeStartupIndex) {
      const answer = await vscode.window.showInformationMessage(
        `ATLAS: deseja detectar alterações e reindexar ${projectLabel} agora?`,
        "Reindexar",
        "Ignorar",
      );

      if (answer !== "Reindexar") {
        return;
      }
    }

    const mode = settings.indexingMode === "full" ? "full" : "incremental";
    vscode.window.showInformationMessage(
      `ATLAS: verificando e reindexando ${projectLabel}.`,
    );

    let indexedCount = 0;

    for (const project of projects) {
      try {
        await this.ragService.indexProject(project.projectId, undefined, undefined, {
          mode,
        });
        indexedCount += 1;
      } catch (error) {
        console.error(
          `[ATLAS RAG] Falha ao reindexar ${project.name} na inicialização:`,
          error,
        );
        vscode.window.showWarningMessage(
          `ATLAS: falha ao reindexar ${project.name} na inicialização.`,
        );
      }
    }

    vscode.window.showInformationMessage(
      `ATLAS: reindexação na inicialização concluída (${indexedCount}/${projects.length}).`,
    );
  }

  private async startLocalEngineForActiveModel(): Promise<void> {
    const model = this.getActiveModelForEngineStartup();

    if (!model) {
      throw new Error(
        "Nenhum modelo local selecionado para iniciar a engine.",
      );
    }

    await this.ensureConfiguredEngineDownloaded();
    await this.localEngineService.ensureEngine(model);
  }

  private getActiveModelForEngineStartup() {
    this.localModelDiscoveryService.refreshLocalModels();
    const model = this.configManager.getActiveLocalModel();

    return model;
  }

  private formatHuggingFaceDownloadProgress(
    progress: HuggingFaceDownloadProgress,
  ): string {
    return `${progress.percent}%`;
  }

  private isKnownLocalModelDownloadTarget(fileName: string): boolean {
    const safeFileName = path.basename(fileName.replace(/\\/g, "/"));
    const expectedPath = path.resolve(
      this.localModelDiscoveryService.getModelsDir(),
      safeFileName,
    );

    return this.configManager
      .getLocalModels()
      .some(
        (model) =>
          model.path && path.resolve(model.path) === expectedPath,
      );
  }

  public dispose(): void {
    this.ragService.dispose();
    this.localEngineService.stopEngine();
    this.quickAnalysisController.dispose();
    this.codeEditService.dispose();
  }

  public async synchronizeSideBarLocation(): Promise<void> {
    const sideBarLocation =
      this.configManager.getSection("ui").sideBarLocation === "right"
        ? "right"
        : "left";

    await AtlasLayoutService.moveAtlasTo(sideBarLocation);
  }

  public async downloadEngineAI(): Promise<void> {
    try {
      await this.ensureEngineDownloadedWithProgress(
        "ATLAS: baixando a engine (llama.cpp)...",
        (onStatus) => this.engineDownloadService.ensureEngineDownloaded(onStatus),
      );

      const enginesDir = this.engineDownloadService.getEnginesDir();

      vscode.window.showInformationMessage(
        `ATLAS: engine (llama.cpp) pronta para uso em ${enginesDir}.`,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Erro desconhecido ao baixar a engine.";

      vscode.window.showErrorMessage(`ATLAS: ${message}`);
    }
  }

  private async promptStopLocalEngine(): Promise<void> {
    if (!this.localEngineService.isRunning()) {
      return;
    }

    const answer = await vscode.window.showInformationMessage(
      "A engine local do ATLAS continua em execução ao fundo. Deseja pará-lo para economizar recursos?",
      "Parar engine local",
      "Manter executando",
    );

    if (answer === "Parar engine local") {
      this.localEngineService.stopEngine();
      vscode.window.showInformationMessage("Engine local do ATLAS encerrado.");
    }
  }
}
