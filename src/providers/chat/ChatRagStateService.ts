import type { RouterDependencies } from "../ChatMessageRouterTypes";
import type {
  RagEmbeddingModelInfo,
  RagIndexingMode,
  RagRuntimeStatus,
} from "../../interfaces/AtlasRagTypes";
import type { AtlasRagSettings } from "../../interfaces/AtlasConfigTypes";

export class ChatRagStateService {
  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public getRagStatePayload(
    runtime: RagRuntimeStatus,
    settings: AtlasRagSettings = this.deps.configManager.getSection("rag"),
    embeddingModels: RagEmbeddingModelInfo[] = this.deps.refreshRagEmbeddingModels(),
  ) {
    const profile = this.deps.configManager.getContextProfile();
    const profileRag = this.deps.configManager.getContextProfileRag();
    const reconciledSettings = this.reconcileRagEmbeddingModelSelection(
      settings,
      embeddingModels,
    );
    const displayedSettings =
      profile.mode === "custom"
        ? {
          ...reconciledSettings,
          topK: profileRag.topK,
          maxContextCharacters: profileRag.maxContextCharacters,
        }
        : reconciledSettings;

    return {
      settings: displayedSettings,
      runtime,
      projects: this.deps.listRagProjects(),
      externalDocuments: this.deps.listExternalRagDocuments(),
      embeddingModels,
      embeddingModelsDir: this.deps.getRagEmbeddingModelsDir(),
    };
  }

  public reconcileRagEmbeddingModelSelection(
    settings: AtlasRagSettings,
    embeddingModels: RagEmbeddingModelInfo[],
  ): AtlasRagSettings {
    if (
      embeddingModels.some((model) => model.id === settings.embeddingModel)
    ) {
      return settings;
    }

    const nextModelId = embeddingModels[0]?.id ?? "";

    if (settings.embeddingModel === nextModelId) {
      return settings;
    }

    const config = this.deps.configManager.updateRagSettings({
      embeddingModel: nextModelId,
    });
    this.deps.markRagProjectsOutdated(
      "O modelo de embeddings foi alterado; reindexe o projeto.",
    );
    return config.rag;
  }

  public normalizeRagIndexingMode(value: unknown): RagIndexingMode {
    if (value === "full" || value === "incremental") {
      return value;
    }

    return this.deps.configManager.getSection("rag").indexingMode === "full"
      ? "full"
      : "incremental";
  }
}
