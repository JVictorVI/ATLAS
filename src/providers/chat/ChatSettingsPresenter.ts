import type { RouterDependencies } from "../ChatMessageRouterTypes";
import type {
  AtlasContextProfileSettings,
  AtlasExecutionMode,
  AtlasSideBarLocation,
} from "../../interfaces/AtlasConfigTypes";
import { AtlasContextProfileService } from "../../services/AtlasContextProfileService";
import type {
  ChatEngineState,
  LocalEngineType,
} from "./ChatEngineState";
import { normalizeInteger, normalizeLocalEngineType } from "./ChatRouterUtils";

export class ChatSettingsPresenter {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly engineState: ChatEngineState,
  ) {}

  public getAtlasSettingsPayload(
    contextProfileTarget: AtlasExecutionMode =
      this.deps.configManager.getCurrentMode(),
  ) {
    const config = this.deps.configManager.getConfig();
    const localEngine = config.custom?.localEngine;
    const value =
      typeof localEngine === "object" && localEngine !== null
        ? (localEngine as Record<string, unknown>)
        : {};
    const staticAnalysis =
      this.deps.configManager.getStaticAnalysisConfig(contextProfileTarget);
    const contextProfile =
      this.deps.configManager.getContextProfile(contextProfileTarget);
    const contextProfileRag =
      this.deps.configManager.getContextProfileRag(contextProfileTarget);
    const engineType = normalizeLocalEngineType(value.engineType);
    const engineInstallInfo = this.deps.getLlamaEngineInstallInfo();
    const contextProfiles = {
      local: this.getContextProfilePayload("local", value),
      cloud: this.getContextProfilePayload("cloud", value),
    };
    const customContextProfiles = {
      local: {
        ...contextProfiles.local,
        mode: "custom",
        ragTopK:
          contextProfiles.local.mode === "custom"
            ? contextProfiles.local.ragTopK
            : config.rag.topK,
        ragMaxContextCharacters:
          contextProfiles.local.mode === "custom"
            ? contextProfiles.local.ragMaxContextCharacters
            : config.rag.maxContextCharacters,
      },
      cloud: {
        ...contextProfiles.cloud,
        mode: "custom",
        ragTopK:
          contextProfiles.cloud.mode === "custom"
            ? contextProfiles.cloud.ragTopK
            : config.rag.topK,
        ragMaxContextCharacters:
          contextProfiles.cloud.mode === "custom"
            ? contextProfiles.cloud.ragMaxContextCharacters
            : config.rag.maxContextCharacters,
      },
    };

    return {
      contextProfilePresets: this.getContextProfilePresetsPayload(),
      sideBarLocation: this.getConfiguredAtlasSideBarLocation(),
      contextProfileTarget,
      contextProfiles,
      customContextProfiles,
      contextProfileMode: contextProfile.mode,
      contextHistoryWindow: contextProfile.historyWindowSize,
      contextMemoryEnabled: contextProfile.includeArchitecturalMemory,
      contextRagEnabled: contextProfile.includeRagContext,
      contextEditorEnabled: contextProfile.includeEditorContext,
      contextEditorLimit: contextProfile.maxEditorContextCharacters,
      contextRagTopK: contextProfileRag.topK,
      contextRagLimit: contextProfileRag.maxContextCharacters,
      localStream: value.stream !== false,
      saveInterruptedResponses:
        config.custom?.saveInterruptedResponses !== false,
      refactoringEnabled: config.custom?.refactoring?.enabled !== false,
      refactoringModelIntent:
        config.custom?.refactoring?.useModelIntentDetection === true,
      localTimeout: normalizeInteger(
        value.timeout,
        0,
        600,
        config.cloudConfigs.timeout,
      ),
      engineType,
      engineDownloaded:
        this.deps.isLlamaEngineTypeDownloaded(engineType),
      engineModeStates: Object.fromEntries(
        (["cpu", "cuda", "vulkan"] as LocalEngineType[]).map(
          (candidateEngineType) => [
            candidateEngineType,
            {
              downloaded:
                this.deps.isLlamaEngineTypeDownloaded(candidateEngineType),
              deletable:
                this.deps.isManagedLlamaEngineTypeDownloaded(
                  candidateEngineType,
                ),
            },
          ],
        ),
      ),
      engineInstallInfo,
      startOnAtlasOpen: value.startOnAtlasOpen === true,
      prepareOnAtlasOpen: value.prepareOnAtlasOpen !== false,
      dynamicContextWindow: value.dynamicContextWindow !== false,
      modelsDir: this.deps.getLocalModelsDir(),
      enginesDir: this.deps.getLocalEnginesDir(),
      engineDownloadStatus: this.engineState.configuredEngineDownloadStatus,
      staticAnalysisEnabled:
        staticAnalysis.enabled && contextProfile.includeStaticAnalysis,
      staticAnalysisQuick:
        staticAnalysis.useInQuickAnalysis &&
        contextProfile.includeStaticAnalysis,
      staticAnalysisArchitectural:
        staticAnalysis.useInArchitecturalAnalysis &&
        contextProfile.includeStaticAnalysis,
      staticAnalysisRefactoring:
        staticAnalysis.useInRefactoring &&
        contextProfile.includeStaticAnalysis,
      staticAnalysisDiagnostics:
        staticAnalysis.includeDiagnostics &&
        contextProfile.includeStaticAnalysis,
      staticAnalysisRelations:
        staticAnalysis.includeSymbolRelations &&
        contextProfile.includeStaticAnalysis,
    };
  }

  private getContextProfilePayload(
    executionMode: AtlasExecutionMode,
    localEngine: Record<string, unknown>,
  ) {
    const profile = this.deps.configManager.getContextProfile(executionMode);
    const rag = this.deps.configManager.getContextProfileRag(executionMode);
    const staticAnalysis =
      this.deps.configManager.getStaticAnalysisConfig(executionMode);

    return {
      ...profile,
      ragTopK: rag.topK,
      ragMaxContextCharacters: rag.maxContextCharacters,
      dynamicContextWindow:
        executionMode === "local"
          ? localEngine.dynamicContextWindow !== false
          : undefined,
      staticAnalysisEnabled:
        staticAnalysis.enabled && profile.includeStaticAnalysis,
      staticAnalysisQuick:
        staticAnalysis.useInQuickAnalysis && profile.includeStaticAnalysis,
      staticAnalysisArchitectural:
        staticAnalysis.useInArchitecturalAnalysis &&
        profile.includeStaticAnalysis,
      staticAnalysisRefactoring:
        staticAnalysis.useInRefactoring && profile.includeStaticAnalysis,
      staticAnalysisDiagnostics:
        staticAnalysis.includeDiagnostics && profile.includeStaticAnalysis,
      staticAnalysisRelations:
        staticAnalysis.includeSymbolRelations && profile.includeStaticAnalysis,
    };
  }

  private getContextProfilePresetsPayload() {
    return Object.fromEntries(
      (["light", "balanced", "advanced"] as const).map((mode) => {
        const effects = AtlasContextProfileService.getPresetEffects(mode);
        const profile =
          effects?.contextProfile ?? AtlasContextProfileService.getPreset(mode);
        const staticAnalysis = effects?.staticAnalysis;

        return [
          mode,
          {
            ...profile,
            dynamicContextWindow:
              effects?.localEngine.dynamicContextWindow ?? true,
            staticAnalysis: {
              enabled: staticAnalysis?.enabled === true,
              quick: staticAnalysis?.useInQuickAnalysis === true,
              architectural:
                staticAnalysis?.useInArchitecturalAnalysis === true,
              refactoring: staticAnalysis?.useInRefactoring === true,
              diagnostics: staticAnalysis?.includeDiagnostics === true,
              relations: staticAnalysis?.includeSymbolRelations === true,
            },
          },
        ];
      }),
    );
  }

  public getConfiguredAtlasSideBarLocation(): AtlasSideBarLocation {
    return this.deps.configManager.getSection("ui").sideBarLocation === "right"
      ? "right"
      : "left";
  }

  public normalizeContextProfilePayload(
    payload: Record<string, unknown>,
    executionMode: AtlasExecutionMode,
  ): AtlasContextProfileSettings {
    const config = this.deps.configManager.getConfig();
    const current = this.deps.configManager.getContextProfile(executionMode);
    const mode = AtlasContextProfileService.normalizeMode(
      payload.contextProfileMode,
      current.mode,
    );

    if (mode !== "custom") {
      return AtlasContextProfileService.getPreset(mode);
    }

    return AtlasContextProfileService.normalize(
      {
        mode,
        historyWindowSize:
          payload.contextHistoryWindow ?? current.historyWindowSize,
        includeArchitecturalMemory:
          typeof payload.contextMemoryEnabled === "boolean"
            ? payload.contextMemoryEnabled
            : current.includeArchitecturalMemory,
        includeRagContext:
          typeof payload.contextRagEnabled === "boolean"
            ? payload.contextRagEnabled
            : current.includeRagContext,
        includeEditorContext:
          typeof payload.contextEditorEnabled === "boolean"
            ? payload.contextEditorEnabled
            : current.includeEditorContext,
        maxEditorContextCharacters:
          payload.contextEditorLimit ?? current.maxEditorContextCharacters,
        includeStaticAnalysis:
          typeof payload.staticAnalysisEnabled === "boolean"
            ? payload.staticAnalysisEnabled
            : current.includeStaticAnalysis,
        ragTopK:
          payload.contextRagTopK ??
          (current.mode === "custom" ? current.ragTopK : config.rag.topK),
        ragMaxContextCharacters:
          payload.contextRagLimit ??
          (current.mode === "custom"
            ? current.ragMaxContextCharacters
            : config.rag.maxContextCharacters),
      },
      current,
    );
  }

  public normalizeContextProfileTarget(value: unknown): AtlasExecutionMode {
    if (value === "local" || value === "cloud") {
      return value;
    }

    return this.deps.configManager.getCurrentMode();
  }
}
