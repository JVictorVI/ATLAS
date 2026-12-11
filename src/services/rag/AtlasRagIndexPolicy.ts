import type { AtlasConfigManager } from "../../managers/AtlasConfigManager";
import type { RagIndexingMode, RagProjectIndex } from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import type { AtlasEmbeddingService } from "../AtlasEmbeddingService";
import { hashText } from "./AtlasRagUtils";

export class AtlasRagIndexPolicy {
  constructor(
    private readonly configManager: AtlasConfigManager,
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
  ) {}

  public resolveIndexingMode(mode?: RagIndexingMode): RagIndexingMode {
    if (mode === "full" || mode === "incremental") {
      return mode;
    }

    return this.configManager.getConfig().rag.indexingMode === "full"
      ? "full"
      : "incremental";
  }

  public async canUseIncrementalIndex(
    previous: RagProjectIndex | null,
    collectionName: string,
    indexConfigHash: string,
  ): Promise<boolean> {
    if (
      !previous ||
      (previous.status !== "ready" && previous.status !== "outdated") ||
      previous.embeddingModel !== this.embeddingService.getModelId() ||
      previous.indexConfigHash !== indexConfigHash
    ) {
      return false;
    }

    return this.repository.collectionExists(collectionName);
  }

  public createIndexConfigHash(): string {
    const settings = this.configManager.getConfig().rag;
    return hashText(
      JSON.stringify({
        indexerVersion: "rag-project-index-v3",
        embeddingModel: this.embeddingService.getModelId(),
        chunkSize: settings.chunkSize,
        chunkOverlap: settings.chunkOverlap,
        maxFileSizeBytes: settings.maxFileSizeBytes,
        allowedExtensions: this.normalizeHashList(settings.allowedExtensions),
        respectGitIgnore: settings.respectGitIgnore,
        includeMarkdownFiles: settings.includeMarkdownFiles,
        includeConfigFiles: settings.includeConfigFiles,
        ignoredPaths: this.normalizeHashList(settings.ignoredPaths),
      }),
    );
  }

  private normalizeHashList(values: string[]): string[] {
    return Array.from(
      new Set(
        values.map((value) => value.trim().toLowerCase()).filter(Boolean),
      ),
    ).sort();
  }
}
