import * as vscode from "vscode";
import type {
  RagChunkRecord,
  RagIndexedSource,
  RagIndexingOptions,
  RagIndexingProgress,
  RagProjectIndex,
} from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import type { AtlasEmbeddingService } from "../AtlasEmbeddingService";
import type { AtlasRagIndexingState } from "./AtlasRagIndexingState";
import type { AtlasRagIndexPolicy } from "./AtlasRagIndexPolicy";
import type { AtlasRagFileService } from "./AtlasRagFileService";
import type { AtlasRagIncrementalIndexer } from "./AtlasRagIncrementalIndexer";
import { getProjectId, throwIfAborted } from "./AtlasRagUtils";
import type { RagProjectLifecycle } from "./AtlasRagIndexingTypes";

export class AtlasRagProjectIndexer {
  constructor(
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
    private readonly indexingState: AtlasRagIndexingState,
    private readonly fileService: AtlasRagFileService,
    private readonly indexPolicy: AtlasRagIndexPolicy,
    private readonly incrementalIndexer: AtlasRagIncrementalIndexer,
    private readonly lifecycle: RagProjectLifecycle,
  ) {}

  public async indexFolder(
    folderUri: vscode.Uri,
    folderName: string,
    onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
    signal?: AbortSignal,
    options?: RagIndexingOptions,
  ): Promise<RagProjectIndex> {
    const releaseIndexingSlot = this.indexingState.acquireIndexingSlot("project");

    try {
      return await this.performIndexFolder(
        folderUri,
        folderName,
        onProgress,
        signal,
        options,
      );
    } finally {
      releaseIndexingSlot();
    }
  }

  private async performIndexFolder(
    folderUri: vscode.Uri,
    folderName: string,
    onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
    signal?: AbortSignal,
    options?: RagIndexingOptions,
  ): Promise<RagProjectIndex> {
    await this.lifecycle.initialize();
    const rootPath = folderUri.fsPath;
    const projectId = getProjectId(rootPath);
    const collectionName = `atlas_${projectId}`;
    const previous = this.repository.getProject(projectId);
    const requestedMode = this.indexPolicy.resolveIndexingMode(options?.mode);
    const indexConfigHash = this.indexPolicy.createIndexConfigHash();

    if (
      requestedMode === "incremental" &&
      (await this.indexPolicy.canUseIncrementalIndex(
        previous,
        collectionName,
        indexConfigHash,
      ))
    ) {
      return this.incrementalIndexer.indexFolderIncremental(
        folderUri,
        folderName,
        projectId,
        collectionName,
        previous!,
        indexConfigHash,
        onProgress,
        signal,
      );
    }

    const stagingCollectionName = `${collectionName}_build_${Date.now()}`;
    const now = new Date().toISOString();
    let project: RagProjectIndex = {
      projectId,
      name: folderName,
      rootPath,
      collectionName,
      status: "indexing",
      embeddingModel: this.embeddingService.getModelId(),
      embeddingDimensions: previous?.embeddingDimensions ?? 0,
      sourceCount: previous?.sourceCount ?? 0,
      chunkCount: previous?.chunkCount ?? 0,
      sizeBytes: previous?.sizeBytes ?? 0,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      indexConfigHash,
    };

    this.repository.saveProject(project);
    this.indexingState.indexingProjects.add(projectId);
    this.lifecycle.emitProjectsChanged();

    try {
      const files = await this.fileService.scanFolder(folderUri, signal);
      await onProgress?.({
        projectId,
        phase: "scanning",
        mode: "full",
        processedFiles: 0,
        totalFiles: files.length,
        processedChunks: 0,
        totalChunks: 0,
      });

      const sources: RagIndexedSource[] = [];
      const chunks: Array<Omit<RagChunkRecord, "embedding">> = [];

      for (let index = 0; index < files.length; index += 1) {
        throwIfAborted(signal);
        const file = files[index];
        const prepared = await this.fileService.prepareSource(folderUri, projectId, file);

        if (prepared) {
          sources.push(prepared.source);
          chunks.push(...prepared.chunks);
        }

        await onProgress?.({
          projectId,
          phase: "chunking",
          mode: "full",
          processedFiles: index + 1,
          totalFiles: files.length,
          processedChunks: chunks.length,
          totalChunks: chunks.length,
          currentFile: vscode.workspace.asRelativePath(file, false),
        });
      }

      if (chunks.length === 0) {
        throw new Error(
          "Nenhum arquivo textual elegível foi encontrado para indexação.",
        );
      }

      const batchSize = 16;
      let embeddingDimensions = 0;

      for (let offset = 0; offset < chunks.length; offset += batchSize) {
        throwIfAborted(signal);
        const batch = chunks.slice(offset, offset + batchSize);
        const embeddings = await this.embeddingService.embedDocuments(
          batch.map((chunk) => chunk.content),
          signal,
        );
        throwIfAborted(signal);

        embeddingDimensions = embeddingDimensions || embeddings[0]?.length || 0;

        await this.repository.upsertChunks(
          stagingCollectionName,
          batch.map((chunk, index) => ({
            ...chunk,
            embedding: embeddings[index],
          })),
        );

        await onProgress?.({
          projectId,
          phase: "embedding",
          mode: "full",
          processedFiles: files.length,
          totalFiles: files.length,
          processedChunks: Math.min(offset + batch.length, chunks.length),
          totalChunks: chunks.length,
        });
      }

      await onProgress?.({
        projectId,
        phase: "saving",
        mode: "full",
        processedFiles: files.length,
        totalFiles: files.length,
        processedChunks: chunks.length,
        totalChunks: chunks.length,
      });

      throwIfAborted(signal);
      await this.repository.replaceCollection(
        stagingCollectionName,
        collectionName,
      );

      project = {
        ...project,
        status: "ready",
        embeddingDimensions,
        sourceCount: sources.length,
        chunkCount: chunks.length,
        sizeBytes:
          sources.reduce((total, source) => total + source.sizeBytes, 0) +
          chunks.length * embeddingDimensions * Float32Array.BYTES_PER_ELEMENT,
        updatedAt: new Date().toISOString(),
        errorMessage: undefined,
      };
      this.repository.replaceProjectSources(projectId, sources);
      this.repository.saveProject(project);
      this.lifecycle.refreshProjectWatchers();
      this.lifecycle.emitProjectsChanged();

      await onProgress?.({
        projectId,
        phase: "completed",
        mode: "full",
        processedFiles: files.length,
        totalFiles: files.length,
        processedChunks: chunks.length,
        totalChunks: chunks.length,
      });

      return project;
    } catch (error) {
      await this.repository
        .deleteCollection(stagingCollectionName)
        .catch(() => undefined);

      if (error instanceof Error && error.name === "AbortError") {
        this.repository.saveProject(
          previous ?? {
            ...project,
            status: "not-indexed",
            updatedAt: new Date().toISOString(),
            errorMessage: undefined,
          },
        );
        this.lifecycle.emitProjectsChanged();
        throw error;
      }

      const errorMessage =
        error instanceof Error ? error.message : "Falha na indexação.";
      project =
        previous?.status === "ready" || previous?.status === "outdated"
          ? {
              ...previous,
              status: "outdated",
              updatedAt: new Date().toISOString(),
              errorMessage,
            }
          : {
              ...project,
              status: "error",
              updatedAt: new Date().toISOString(),
              errorMessage,
            };
      this.repository.saveProject(project);
      this.lifecycle.emitProjectsChanged();
      throw error;
    } finally {
      this.indexingState.indexingProjects.delete(projectId);
    }
  }
}
