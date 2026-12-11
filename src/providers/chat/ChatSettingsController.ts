import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { AtlasContextProfileService } from "../../services/AtlasContextProfileService";
import { AtlasLayoutService } from "../../services/AtlasLayoutService";
import type { ChatEngineState } from "./ChatEngineState";
import { ChatSettingsPresenter } from "./ChatSettingsPresenter";
import { ChatRagStateService } from "./ChatRagStateService";
import {
  postError,
  normalizeInteger,
  normalizeLocalEngineType,
  parseAtlasSideBarLocation,
  normalizeFolderPath,
} from "./ChatRouterUtils";

export class ChatSettingsController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly presenter: ChatSettingsPresenter,
    private readonly engineState: ChatEngineState,
    private readonly ragState: ChatRagStateService,
  ) {}

  public async handleLoadAtlasSettings(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      await webview.postMessage({
        type: "configuracoesAtlasCarregadas",
        value: this.presenter.getAtlasSettingsPayload(),
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao carregar configurações do ATLAS.",
      );
    }
  }

  public async handleChangeAtlasSideBarLocation(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const sideBarLocation = parseAtlasSideBarLocation(data.location);

      if (!sideBarLocation) {
        throw new Error("Posição da barra lateral inválida.");
      }

      await AtlasLayoutService.moveAtlasTo(sideBarLocation);
      this.deps.configManager.updateUiSettings({ sideBarLocation });
      await webview.postMessage({
        type: "posicaoAtlasAlterada",
        value: { sideBarLocation },
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível alterar a posição do ATLAS.",
      );
      await webview.postMessage({
        type: "posicaoAtlasAlterada",
        value: {
          sideBarLocation: this.presenter.getConfiguredAtlasSideBarLocation(),
        },
      });
    }
  }

  public async handleSaveAtlasSettings(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const previousEnginesDir = this.deps.getLocalEnginesDir();
      const payload = data.payload ?? {};
      const localStream = payload.localStream !== false;
      const localTimeout = normalizeInteger(
        payload.localTimeout,
        0,
        600,
        30,
      );
      const currentCustom = this.deps.configManager.getConfig().custom ?? {};
      const contextProfileTarget = this.presenter.normalizeContextProfileTarget(
        payload.contextProfileTarget,
      );
      const contextProfile = this.presenter.normalizeContextProfilePayload(
        payload,
        contextProfileTarget,
      );
      const selectedPresetEffects = AtlasContextProfileService.getPresetEffects(
        contextProfile.mode,
      );
      const shouldApplyContextProfilePreset =
        payload.applyContextProfilePreset === true &&
        selectedPresetEffects !== null;
      const currentLocalEngine =
        typeof currentCustom.localEngine === "object" &&
          currentCustom.localEngine !== null
          ? (currentCustom.localEngine as Record<string, unknown>)
          : {};
      const previousEngineType = normalizeLocalEngineType(
        currentLocalEngine.engineType,
      );
      const engineType = normalizeLocalEngineType(payload.engineType);
      const startOnAtlasOpen = payload.startOnAtlasOpen === true;
      const prepareOnAtlasOpen = payload.prepareOnAtlasOpen !== false;
      const refactoringEnabled = payload.refactoringEnabled !== false;
      const refactoringModelIntent =
        payload.refactoringModelIntent === true;
      const saveInterruptedResponses =
        payload.saveInterruptedResponses !== false;
      const localModels =
        typeof currentCustom.localModels === "object" &&
          currentCustom.localModels !== null
          ? (currentCustom.localModels as Record<string, unknown>)
          : {};
      const modelsDir = normalizeFolderPath(payload.modelsDir);
      const enginesDir = normalizeFolderPath(payload.enginesDir);
      const staticAnalysisEnabled = payload.staticAnalysisEnabled === true;
      const staticAnalysisQuick = payload.staticAnalysisQuick === true;
      const staticAnalysisArchitectural =
        payload.staticAnalysisArchitectural === true;
      const staticAnalysisRefactoring =
        payload.staticAnalysisRefactoring === true;
      const staticAnalysisDiagnostics =
        payload.staticAnalysisDiagnostics === true;
      const staticAnalysisRelations = payload.staticAnalysisRelations === true;

      const presetEffects = shouldApplyContextProfilePreset
        ? selectedPresetEffects
        : null;
      const dynamicContextWindow =
        (contextProfileTarget === "local"
          ? presetEffects?.localEngine.dynamicContextWindow
          : undefined) ??
        payload.dynamicContextWindow !== false;
      const staticAnalysis = presetEffects?.staticAnalysis ?? {
        enabled: staticAnalysisEnabled,
        useInQuickAnalysis: staticAnalysisQuick,
        useInArchitecturalAnalysis: staticAnalysisArchitectural,
        useInRefactoring: staticAnalysisRefactoring,
        includeDiagnostics: staticAnalysisDiagnostics,
        includeSymbolRelations: staticAnalysisRelations,
      };

      this.deps.configManager.updateCustomRoot({
        ...currentCustom,
        contextProfiles: {
          local: this.deps.configManager.getContextProfile("local"),
          cloud: this.deps.configManager.getContextProfile("cloud"),
          [contextProfileTarget]: contextProfile,
        },
        saveInterruptedResponses,
        refactoring: {
          enabled: refactoringEnabled,
          useModelIntentDetection: refactoringModelIntent,
        },
        staticAnalysis,
        localModels: {
          ...localModels,
          modelsDir: modelsDir || this.deps.getLocalModelsDir(),
        },
        localEngine: {
          ...currentLocalEngine,
          engineType,
          startOnAtlasOpen,
          prepareOnAtlasOpen,
          dynamicContextWindow,
          stream: localStream,
          timeout: localTimeout,
          enginesDir: enginesDir || this.deps.getLocalEnginesDir(),
        },
      });
      this.engineState.clearConfiguredEngineDownloadStatusForDirectoryChange(
        previousEnginesDir,
      );

      this.deps.stopLocalEngine();

      const saved = this.presenter.getAtlasSettingsPayload(contextProfileTarget);

      await webview.postMessage({
        type: "configuracoesAtlasSalvas",
        value: saved,
      });

      if (engineType !== previousEngineType) {
        this.deps.broadcastMessage({
          type: "engineLocalSelecionada",
          value: {
            engineType,
            engineDownloaded:
              this.deps.isLlamaEngineTypeDownloaded(engineType),
            changed: true,
          },
        });
      }

      vscode.window.showInformationMessage("Configurações do ATLAS salvas.");
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao salvar configurações do ATLAS.",
      );
    }
  }

  public async handleRestoreAtlasSettings(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const confirmation = await vscode.window.showWarningMessage(
        "Restaurar as configurações gerais do ATLAS? A configuração da engine local, provedores, chaves de API, arquivos de modelos, índices do RAG e histórico serão preservados.",
        { modal: true },
        "Restaurar",
      );

      if (confirmation !== "Restaurar") {
        return;
      }

      const current = this.deps.configManager.getConfig();
      const defaults = this.deps.configManager.getDefaultConfig();
      const currentCustom = current.custom ?? {};
      const defaultCustom = defaults.custom ?? {};
      const currentLocalModels =
        typeof currentCustom.localModels === "object" &&
          currentCustom.localModels !== null
          ? { ...(currentCustom.localModels as Record<string, unknown>) }
          : {};

      delete currentLocalModels.modelsDir;

      const defaultSideBarLocation = defaults.ui.sideBarLocation;
      await AtlasLayoutService.moveAtlasTo(defaultSideBarLocation);

      this.deps.configManager.saveConfig({
        ...current,
        ui: {
          ...current.ui,
          sideBarLocation: defaultSideBarLocation,
        },
        rag: {
          ...current.rag,
          embeddingModel: defaults.rag.embeddingModel,
          embeddingModelsDir: defaults.rag.embeddingModelsDir,
          topK: defaults.rag.topK,
          maxContextCharacters: defaults.rag.maxContextCharacters,
        },
        custom: {
          ...currentCustom,
          contextProfiles: defaultCustom.contextProfiles,
          saveInterruptedResponses:
            defaultCustom.saveInterruptedResponses,
          refactoring: defaultCustom.refactoring,
          staticAnalysis: defaultCustom.staticAnalysis,
          localModels: currentLocalModels,
        },
      });

      this.ragState.reconcileRagEmbeddingModelSelection(
        this.deps.configManager.getSection("rag"),
        this.deps.refreshRagEmbeddingModels(),
      );

      await webview.postMessage({
        type: "configuracoesAtlasRestauradas",
        value: this.presenter.getAtlasSettingsPayload(),
      });

      vscode.window.showInformationMessage(
        "Configurações gerais do ATLAS restauradas.",
      );
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao restaurar configurações gerais do ATLAS.",
      );
    }
  }

  public async handleSelectLocalModelsFolder(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const selected = await vscode.window.showOpenDialog({
        title: "Selecionar pasta de modelos GGUF",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: vscode.Uri.file(this.deps.getLocalModelsDir()),
        openLabel: "Usar esta pasta",
      });

      const folder = selected?.[0]?.fsPath;

      if (!folder) {
        return;
      }

      this.saveLocalModelsDir(folder);
      this.deps.stopLocalEngine();
      this.deps.refreshLocalModels();

      await webview.postMessage({
        type: "configuracoesAtlasCarregadas",
        value: this.presenter.getAtlasSettingsPayload(),
      });

      vscode.window.showInformationMessage(
        "Pasta de modelos locais atualizada.",
      );
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao selecionar pasta de modelos.",
      );
    }
  }

  public async handleSelectLocalEnginesFolder(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const selected = await vscode.window.showOpenDialog({
        title: "Selecionar pasta de engines do llama.cpp",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: vscode.Uri.file(this.deps.getLocalEnginesDir()),
        openLabel: "Usar esta pasta",
      });

      const folder = selected?.[0]?.fsPath;

      if (!folder) {
        return;
      }

      const previousEnginesDir = this.deps.getLocalEnginesDir();
      this.saveLocalEnginesDir(folder);
      this.engineState.clearConfiguredEngineDownloadStatusForDirectoryChange(
        previousEnginesDir,
      );
      this.deps.stopLocalEngine();

      await webview.postMessage({
        type: "configuracoesAtlasCarregadas",
        value: this.presenter.getAtlasSettingsPayload(),
      });

      vscode.window.showInformationMessage(
        "Pasta de engines locais atualizada.",
      );
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao selecionar pasta de engines.",
      );
    }
  }

  private saveLocalModelsDir(modelsDir: string): void {
    const currentCustom = this.deps.configManager.getConfig().custom ?? {};
    const currentLocalModels =
      typeof currentCustom.localModels === "object" &&
        currentCustom.localModels !== null
        ? (currentCustom.localModels as Record<string, unknown>)
        : {};

    this.deps.configManager.updateCustomRoot({
      ...currentCustom,
      localModels: {
        ...currentLocalModels,
        modelsDir,
      },
    });
  }

  private saveLocalEnginesDir(enginesDir: string): void {
    const currentCustom = this.deps.configManager.getConfig().custom ?? {};
    const currentLocalEngine =
      typeof currentCustom.localEngine === "object" &&
        currentCustom.localEngine !== null
        ? (currentCustom.localEngine as Record<string, unknown>)
        : {};

    this.deps.configManager.updateCustomRoot({
      ...currentCustom,
      localEngine: {
        ...currentLocalEngine,
        enginesDir,
      },
    });
  }
}
