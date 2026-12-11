import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import type { AtlasConfigManager } from "../../managers/AtlasConfigManager";
import type {
  RagChunkRecord,
  RagExternalDocument,
  RagExternalDocumentImportResult,
  RagIndexedSource,
} from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import { AtlasEmbeddingService } from "../AtlasEmbeddingService";
import { AtlasExternalDocumentParser } from "../AtlasExternalDocumentParser";
import { chunkExternalDocument } from "../../utils/AtlasExternalDocumentChunks";
import type { AtlasRagIndexingState } from "./AtlasRagIndexingState";
import type { AtlasRagChunkStore } from "./AtlasRagChunkStore";
import {
  hashText,
  getProjectId,
  throwIfAborted,
  resolveCurrentWorkspaceFolder,
  getStaleChunkIds,
} from "./AtlasRagUtils";
import type { RagProjectLifecycle } from "./AtlasRagIndexingTypes";

export class AtlasRagDocumentIndexer {
  private readonly externalDocumentParser = new AtlasExternalDocumentParser();

  constructor(
    private readonly configManager: AtlasConfigManager,
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
    private readonly indexingState: AtlasRagIndexingState,
    private readonly chunkStore: AtlasRagChunkStore,
    private readonly initialize: RagProjectLifecycle["initialize"],
  ) {}

  public listExternalDocuments(): RagExternalDocument[] {
    const workspaceFolder = resolveCurrentWorkspaceFolder();

    if (!workspaceFolder) {
      return this.repository.listExternalDocuments();
    }

    return this.repository.listExternalDocuments(
      getProjectId(workspaceFolder.uri.fsPath),
    );
  }

  public async addExternalDocuments(
    uris: vscode.Uri[],
    onProgress?: (progress: {
      processedFiles: number;
      totalFiles: number;
      currentFile?: string;
      processedChunks?: number;
    }) => void | Promise<void>,
    signal?: AbortSignal,
  ): Promise<RagExternalDocumentImportResult> {
    if (uris.length === 0) {
      return {
        documents: this.listExternalDocuments(),
        imported: [],
        skipped: [],
      };
    }

    const releaseIndexingSlot = this.indexingState.acquireIndexingSlot("external");

    try {
      return await this.indexExternalDocuments(uris, onProgress, signal);
    } finally {
      releaseIndexingSlot();
    }
  }

  private async indexExternalDocuments(
    uris: vscode.Uri[],
    onProgress?: (progress: {
      processedFiles: number;
      totalFiles: number;
      currentFile?: string;
      processedChunks?: number;
    }) => void | Promise<void>,
    signal?: AbortSignal,
  ): Promise<RagExternalDocumentImportResult> {
    const workspaceFolder = resolveCurrentWorkspaceFolder();

    if (!workspaceFolder) {
      throw new Error(
        "Abra uma pasta ou workspace antes de adicionar materiais complementares ao RAG.",
      );
    }

    await this.initialize();

    const projectId = getProjectId(workspaceFolder.uri.fsPath);
    const imported: RagExternalDocument[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];

    for (let index = 0; index < uris.length; index += 1) {
      throwIfAborted(signal);
      const uri = uris[index];
      await onProgress?.({
        processedFiles: index,
        totalFiles: uris.length,
        currentFile: path.basename(uri.fsPath),
      });

      try {
        const prepared = await this.prepareExternalDocument(
          projectId, uri, signal,
        );
        const collectionName =
          prepared.source.collectionName ??
          this.chunkStore.getExternalCollectionName(projectId);
        const previousSource = this.repository.getSource(
          prepared.source.sourceId,
        );
        const previousCollectionName = previousSource
          ? (previousSource.collectionName ??
            this.chunkStore.getExternalCollectionName(
              previousSource.projectId,
              previousSource.embeddingModel,
            ))
          : undefined;
        const previousIds = new Set(
          previousCollectionName === collectionName
            ? previousSource?.chunkIds
            : [],
        );
        const newChunkIds: string[] = [];
        let processedChunks = 0;
        const saveBatch = async (
          batch: Array<Omit<RagChunkRecord, "embedding">>,
        ) => {
          throwIfAborted(signal);
          for (const chunk of batch) {
            if (!previousIds.has(chunk.chunkId)) {
              newChunkIds.push(chunk.chunkId);
            }
          }
          await this.chunkStore.upsertChunks(collectionName, batch, signal);
          throwIfAborted(signal);
          processedChunks += batch.length;
          await onProgress?.({
            processedFiles: index,
            totalFiles: uris.length,
            currentFile: path.basename(uri.fsPath),
            processedChunks,
          });
          await new Promise<void>((resolve) => setImmediate(resolve));
        };

        try {
          let batch: Array<Omit<RagChunkRecord, "embedding">> = [];
          for await (const chunk of prepared.chunks) {
            throwIfAborted(signal);
            batch.push(chunk);
            if (batch.length === AtlasEmbeddingService.batchSize) {
              await saveBatch(batch);
              batch = [];
            }
          }
          if (batch.length > 0) {
            await saveBatch(batch);
          }
          throwIfAborted(signal);
          this.repository.saveSources([prepared.source]);
        } catch (error) {
          await this.chunkStore.deleteChunksInBatches(collectionName, newChunkIds).catch(
            (cleanupError) => {
              console.error(
                "[ATLAS RAG] Falha ao limpar importação interrompida:",
                cleanupError,
              );
            },
          );
          throw error;
        }

        if (previousSource && previousCollectionName === collectionName) {
          await this.chunkStore.deleteChunksInBatches(
            collectionName,
            getStaleChunkIds(previousSource, prepared.source),
          ).catch((error) => {
            console.error("[ATLAS RAG] Falha ao remover trechos antigos:", error);
          });
        }

        if (
          previousSource &&
          previousCollectionName &&
          previousCollectionName !== collectionName
        ) {
          await this.repository
            .deleteSource(previousCollectionName, previousSource.sourceId)
            .catch(() => undefined);
        }

        imported.push(this.toExternalDocument(prepared.source));
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }

        skipped.push({
          path: uri.fsPath,
          reason:
            error instanceof Error
              ? error.message
              : "Falha ao processar o documento.",
        });
      }

      await onProgress?.({
        processedFiles: index + 1,
        totalFiles: uris.length,
        currentFile: path.basename(uri.fsPath),
      });
    }

    return {
      documents: this.repository.listExternalDocuments(projectId),
      imported,
      skipped,
    };
  }

  public async deleteExternalDocument(
    sourceId: string,
  ): Promise<RagExternalDocument[]> {
    const source = this.repository.getSource(sourceId);

    if (!source || source.externalDocument !== true) {
      throw new Error("Material complementar RAG não encontrado.");
    }

    await this.repository.deleteSource(
      source.collectionName ??
        this.chunkStore.getExternalCollectionName(source.projectId, source.embeddingModel),
      source.sourceId,
    );
    this.repository.deleteSourceFromManifest(source.sourceId);
    return this.listExternalDocuments();
  }

  public async deleteAllExternalDocuments(): Promise<RagExternalDocument[]> {
    const workspaceFolder = resolveCurrentWorkspaceFolder();

    if (!workspaceFolder) {
      throw new Error(
        "Abra uma pasta ou workspace antes de remover materiais complementares do RAG.",
      );
    }

    await this.initialize();

    const projectId = getProjectId(workspaceFolder.uri.fsPath);
    const deletedSources =
      this.repository.deleteExternalSourcesFromManifest(projectId);
    const collectionNames = new Set<string>([`atlas_${projectId}_external`]);

    for (const source of deletedSources) {
      collectionNames.add(
        source.collectionName ??
          this.chunkStore.getExternalCollectionName(
            source.projectId,
            source.embeddingModel,
          ),
      );
    }

    for (const collectionName of collectionNames) {
      await this.repository.deleteCollection(collectionName);
    }

    return this.repository.listExternalDocuments(projectId);
  }

  private async prepareExternalDocument(
    projectId: string,
    uri: vscode.Uri,
    signal?: AbortSignal,
  ): Promise<{
    source: RagIndexedSource;
    chunks: AsyncGenerator<Omit<RagChunkRecord, "embedding">>;
  }> {
    throwIfAborted(signal);
    const stat = await vscode.workspace.fs.stat(uri);
    const maxFileSize = this.getExternalDocumentMaxFileSizeBytes();

    if (stat.size === 0) {
      throw new Error("Arquivo vazio.");
    }

    if (stat.size > maxFileSize) {
      throw new Error(
        `Arquivo maior que o limite de ${Math.round(maxFileSize / 1048576)} MB.`,
      );
    }

    if (!this.externalDocumentParser.canParse(uri)) {
      throw new Error(
        "Tipo de arquivo nao suportado para materiais complementares.",
      );
    }

    const normalizedPath =
      process.platform === "win32" ? uri.fsPath.toLowerCase() : uri.fsPath;
    const sourceId = hashText(
      `${projectId}:external:${normalizedPath}`,
    ).slice(0, 32);
    const embeddingModel = this.embeddingService.getModelId();
    const collectionName = this.chunkStore.getExternalCollectionName(
      projectId,
      embeddingModel,
    );
    const source: RagIndexedSource = {
      sourceId,
      projectId,
      type: "document",
      relativePath: `Materiais complementares/${path.basename(uri.fsPath)}`,
      externalDocument: true,
      absolutePath: uri.fsPath,
      displayName: path.basename(uri.fsPath),
      collectionName,
      embeddingModel,
      contentHash: "",
      sizeBytes: stat.size,
      modifiedAt: new Date(stat.mtime).toISOString(),
      chunkIds: [],
    };
    return {
      source,
      chunks: this.iterateExternalDocumentChunks(uri, source, signal),
    };
  }

  private async *iterateExternalDocumentChunks(
    uri: vscode.Uri,
    source: RagIndexedSource,
    signal?: AbortSignal,
  ): AsyncGenerator<Omit<RagChunkRecord, "embedding">> {
    throwIfAborted(signal);
    const bytes = await vscode.workspace.fs.readFile(uri);
    throwIfAborted(signal);
    const settings = this.configManager.getConfig().rag;
    const hash = crypto.createHash("sha256");
    let firstLine = 1;
    let chunkIndex = 0;

    for await (const parsed of this.externalDocumentParser.parseSections(
      uri, bytes, signal,
    )) {
      throwIfAborted(signal);
      source.fileType = parsed.fileType;
      source.language = parsed.language;
      if (firstLine > 1) {
        hash.update("\n\n");
      }
      hash.update(parsed.content);
      for (const chunk of chunkExternalDocument(
        parsed.content,
        settings.chunkSize,
        settings.chunkOverlap,
        firstLine,
      )) {
        throwIfAborted(signal);
        const chunkHash = hashText(chunk.content);
        const chunkId = hashText(
          `${source.sourceId}:${chunkIndex}:${chunkHash}`,
        ).slice(0, 40);
        source.chunkIds.push(chunkId);
        yield {
          chunkId,
          projectId: source.projectId,
          sourceId: source.sourceId,
          content: [
            `Material complementar: ${parsed.displayName}`,
            `Tipo: ${parsed.fileType}`,
            `Trecho: ${chunk.startLine}-${chunk.endLine}`,
            "",
            chunk.content,
          ].join("\n"),
          relativePath: source.relativePath,
          sourceType: "document",
          externalDocument: true,
          language: parsed.language,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          chunkIndex,
          contentHash: chunkHash,
        };
        chunkIndex += 1;
      }
      firstLine += 2;
      for (const character of parsed.content) {
        if (character === "\n") {
          firstLine += 1;
        }
      }
    }
    if (chunkIndex === 0) {
      throw new Error("Nenhum chunk foi gerado para o documento.");
    }
    source.contentHash = hash.digest("hex");
  }

  private toExternalDocument(source: RagIndexedSource): RagExternalDocument {
    return {
      sourceId: source.sourceId,
      projectId: source.projectId,
      name: source.displayName || path.basename(source.relativePath),
      relativePath: source.relativePath,
      absolutePath: source.absolutePath ?? "",
      fileType: source.fileType ?? source.language ?? "document",
      sizeBytes: source.sizeBytes,
      modifiedAt: source.modifiedAt,
      chunkCount: source.chunkIds.length,
    };
  }

  private getExternalDocumentMaxFileSizeBytes(): number {
    const settings = this.configManager.getConfig().rag;
    return settings.externalDocumentMaxFileSizeBytes ?? 25 * 1024 * 1024;
  }
}
