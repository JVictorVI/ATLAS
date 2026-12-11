import * as path from "path";
import * as vscode from "vscode";
import type {
  RagChunkRecord,
  RagIndexedSource,
  RagIndexingProgress,
  RagProjectIndex,
} from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import type { AtlasEmbeddingService } from "../AtlasEmbeddingService";
import type { AtlasRagIndexingState } from "./AtlasRagIndexingState";
import type { AtlasRagFileService } from "./AtlasRagFileService";
import type { AtlasRagChunkStore } from "./AtlasRagChunkStore";
import { throwIfAborted, getStaleChunkIds, calculateProjectSize } from "./AtlasRagUtils";
import type { RagProjectLifecycle } from "./AtlasRagIndexingTypes";

export class AtlasRagIncrementalIndexer {
  constructor(
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
    private readonly indexingState: AtlasRagIndexingState,
    private readonly fileService: AtlasRagFileService,
    private readonly chunkStore: AtlasRagChunkStore,
    private readonly lifecycle: RagProjectLifecycle,
  ) {}

  public async indexFolderIncremental(
    folderUri: vscode.Uri,
    folderName: string,
    projectId: string,
    collectionName: string,
    previous: RagProjectIndex,
    indexConfigHash: string,
    onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
    signal?: AbortSignal,
  ): Promise<RagProjectIndex> {
    const rootPath = folderUri.fsPath;
    const now = new Date().toISOString();
    let project: RagProjectIndex = {
      ...previous,
      name: folderName,
      rootPath,
      collectionName,
      status: "indexing",
      embeddingModel: this.embeddingService.getModelId(),
      updatedAt: now,
      indexConfigHash,
      errorMessage: undefined,
    };

    this.repository.saveProject(project);
    this.indexingState.indexingProjects.add(projectId);
    this.lifecycle.emitProjectsChanged();

    try {
      const files = await this.fileService.scanFolder(folderUri, signal);
      await onProgress?.({
        projectId,
        phase: "scanning",
        mode: "incremental",
        processedFiles: 0,
        totalFiles: files.length,
        processedChunks: 0,
        totalChunks: 0,
        changedFiles: 0,
        skippedFiles: 0,
        deletedFiles: 0,
      });

      const previousSourcesByPath = new Map(
        this.repository
          .listProjectSources(projectId)
          .map((source) => [source.relativePath, source]),
      );
      const nextSources: RagIndexedSource[] = [];
      const chunksToUpsert: Array<Omit<RagChunkRecord, "embedding">> = [];
      const staleChunkIds = new Set<string>();
      let changedFiles = 0;
      let skippedFiles = 0;
      let deletedFiles = 0;

      for (let index = 0; index < files.length; index += 1) {
        throwIfAborted(signal);
        const file = files[index];
        const relativePath = path
          .relative(rootPath, file.fsPath)
          .replace(/\\/g, "/");
        const previousSource = previousSourcesByPath.get(relativePath);
        const prepared = await this.fileService.prepareSource(folderUri, projectId, file);
        previousSourcesByPath.delete(relativePath);

        if (!prepared) {
          if (previousSource) {
            previousSource.chunkIds.forEach((chunkId) =>
              staleChunkIds.add(chunkId),
            );
            deletedFiles += 1;
          }

          await onProgress?.({
            projectId,
            phase: "chunking",
            mode: "incremental",
            processedFiles: index + 1,
            totalFiles: files.length,
            processedChunks: chunksToUpsert.length,
            totalChunks: chunksToUpsert.length,
            changedFiles,
            skippedFiles,
            deletedFiles,
            currentFile: vscode.workspace.asRelativePath(file, false),
          });
          continue;
        }

        if (
          previousSource &&
          previousSource.contentHash === prepared.source.contentHash
        ) {
          nextSources.push(prepared.source);
          skippedFiles += 1;
        } else {
          if (previousSource) {
            for (const chunkId of getStaleChunkIds(
              previousSource,
              prepared.source,
            )) {
              staleChunkIds.add(chunkId);
            }
          }

          nextSources.push(prepared.source);
          chunksToUpsert.push(...prepared.chunks);
          changedFiles += 1;
        }

        await onProgress?.({
          projectId,
          phase: "chunking",
          mode: "incremental",
          processedFiles: index + 1,
          totalFiles: files.length,
          processedChunks: chunksToUpsert.length,
          totalChunks: chunksToUpsert.length,
          changedFiles,
          skippedFiles,
          deletedFiles,
          currentFile: vscode.workspace.asRelativePath(file, false),
        });
      }

      for (const removedSource of previousSourcesByPath.values()) {
        removedSource.chunkIds.forEach((chunkId) => staleChunkIds.add(chunkId));
        deletedFiles += 1;
      }

      const batchSize = 16;
      let embeddingDimensions = previous.embeddingDimensions;

      for (
        let offset = 0;
        offset < chunksToUpsert.length;
        offset += batchSize
      ) {
        throwIfAborted(signal);
        const batch = chunksToUpsert.slice(offset, offset + batchSize);
        const embeddings = await this.embeddingService.embedDocuments(
          batch.map((chunk) => chunk.content),
          signal,
        );
        throwIfAborted(signal);

        embeddingDimensions = embeddings[0]?.length || embeddingDimensions;

        await this.repository.upsertChunks(
          collectionName,
          batch.map((chunk, index) => ({
            ...chunk,
            embedding: embeddings[index],
          })),
        );

        await onProgress?.({
          projectId,
          phase: "embedding",
          mode: "incremental",
          processedFiles: files.length,
          totalFiles: files.length,
          processedChunks: Math.min(
            offset + batch.length,
            chunksToUpsert.length,
          ),
          totalChunks: chunksToUpsert.length,
          changedFiles,
          skippedFiles,
          deletedFiles,
        });
      }

      const staleChunkIdsList = Array.from(staleChunkIds);
      await onProgress?.({
        projectId,
        phase: "saving",
        mode: "incremental",
        processedFiles: files.length,
        totalFiles: files.length,
        processedChunks: chunksToUpsert.length,
        totalChunks: chunksToUpsert.length,
        changedFiles,
        skippedFiles,
        deletedFiles,
      });

      await this.chunkStore.deleteChunksInBatches(
        collectionName,
        staleChunkIdsList,
        signal,
      );

      project = {
        ...project,
        status: "ready",
        embeddingDimensions,
        sourceCount: nextSources.length,
        chunkCount: nextSources.reduce(
          (total, source) => total + source.chunkIds.length,
          0,
        ),
        sizeBytes: calculateProjectSize(nextSources, embeddingDimensions),
        updatedAt: new Date().toISOString(),
        indexConfigHash,
        errorMessage: undefined,
      };
      this.repository.replaceProjectSources(projectId, nextSources);
      this.repository.saveProject(project);
      this.lifecycle.refreshProjectWatchers();
      this.lifecycle.emitProjectsChanged();

      await onProgress?.({
        projectId,
        phase: "completed",
        mode: "incremental",
        processedFiles: files.length,
        totalFiles: files.length,
        processedChunks: chunksToUpsert.length,
        totalChunks: chunksToUpsert.length,
        changedFiles,
        skippedFiles,
        deletedFiles,
      });

      return project;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        this.repository.saveProject(previous);
        this.lifecycle.emitProjectsChanged();
        throw error;
      }

      project = {
        ...project,
        status:
          previous.status === "ready" || previous.status === "outdated"
            ? "outdated"
            : "error",
        updatedAt: new Date().toISOString(),
        errorMessage:
          error instanceof Error ? error.message : "Falha na indexação.",
      };
      this.repository.saveProject(project);
      this.lifecycle.emitProjectsChanged();
      throw error;
    } finally {
      this.indexingState.indexingProjects.delete(projectId);
    }
  }
}
