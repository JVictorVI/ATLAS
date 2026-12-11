import type { RagChunkRecord } from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import { AtlasEmbeddingService } from "../AtlasEmbeddingService";
import { hashText, throwIfAborted } from "./AtlasRagUtils";

export class AtlasRagChunkStore {
  constructor(
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
  ) {}

  public async upsertChunks(
    collectionName: string,
    chunks: Omit<RagChunkRecord, "embedding">[],
    signal?: AbortSignal,
  ): Promise<void> {
    for (
      let offset = 0;
      offset < chunks.length;
      offset += AtlasEmbeddingService.batchSize
    ) {
      throwIfAborted(signal);
      const batch = chunks.slice(offset, offset + AtlasEmbeddingService.batchSize);
      const embeddings = await this.embeddingService.embedDocuments(
        batch.map((chunk) => chunk.content),
        signal,
      );
      throwIfAborted(signal);
      await this.repository.upsertChunks(
        collectionName,
        batch.map((chunk, index) => ({ ...chunk, embedding: embeddings[index] })),
      );
    }
  }

  public async deleteChunksInBatches(
    collectionName: string,
    chunkIds: string[],
    signal?: AbortSignal,
  ): Promise<void> {
    const batchSize = 256;

    for (let offset = 0; offset < chunkIds.length; offset += batchSize) {
      throwIfAborted(signal);
      await this.repository.deleteChunks(
        collectionName,
        chunkIds.slice(offset, offset + batchSize),
      );
    }
  }

  public getExternalCollectionName(
    projectId: string,
    embeddingModel = this.embeddingService.getModelId(),
  ): string {
    return `atlas_${projectId}_external_${hashText(embeddingModel).slice(0, 12)}`;
  }
}
