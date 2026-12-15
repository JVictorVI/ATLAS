import * as path from "path";
import * as vscode from "vscode";
import type { AtlasConfigManager } from "../managers/AtlasConfigManager";
import type {
  RagChunkRecord,
  RagContextResult,
  RagExternalDocument,
  RagExternalDocumentImportResult,
  RagIndexingOptions,
  RagIndexingProgress,
  RagProjectIndex,
  RagRuntimeStatus,
  RagSearchResult,
} from "../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../repository/AtlasRagRepository";
import type { AtlasChromaService } from "./AtlasChromaService";
import type { AtlasEmbeddingService } from "./AtlasEmbeddingService";
import { AtlasRagIndexingState } from "./rag/AtlasRagIndexingState";
import { AtlasRagIndexPolicy } from "./rag/AtlasRagIndexPolicy";
import { AtlasRagFileService } from "./rag/AtlasRagFileService";
import { AtlasRagChunkStore } from "./rag/AtlasRagChunkStore";
import { AtlasRagDocumentIndexer } from "./rag/AtlasRagDocumentIndexer";
import { AtlasRagIncrementalIndexer } from "./rag/AtlasRagIncrementalIndexer";
import { AtlasRagProjectIndexer } from "./rag/AtlasRagProjectIndexer";
import { AtlasRagResultSelector } from "./rag/AtlasRagResultSelector";
import { AtlasRagRetrievalService } from "./rag/AtlasRagRetrievalService";
import { AtlasRagProjectWatcher } from "./rag/AtlasRagProjectWatcher";
import { getProjectId, resolveCurrentWorkspaceFolder } from "./rag/AtlasRagUtils";

/** Public RAG API; indexing, retrieval and filesystem monitoring live in focused services. */
export class AtlasRagService {
  private readonly indexingState: AtlasRagIndexingState;
  private readonly chunkStore: AtlasRagChunkStore;
  private readonly projectIndexer: AtlasRagProjectIndexer;
  private readonly documentIndexer: AtlasRagDocumentIndexer;
  private readonly retrievalService: AtlasRagRetrievalService;
  private readonly projectWatcher: AtlasRagProjectWatcher;
  private projectsChangedListener?: (projects: RagProjectIndex[]) => void;

  constructor(
    configManager: AtlasConfigManager,
    private readonly chromaService: AtlasChromaService,
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
  ) {
    this.indexingState = new AtlasRagIndexingState();
    const fileService = new AtlasRagFileService(configManager);
    const indexPolicy = new AtlasRagIndexPolicy(
      configManager,
      embeddingService,
      repository,
    );
    this.chunkStore = new AtlasRagChunkStore(embeddingService, repository);
    const lifecycle = {
      initialize: () => this.initialize(),
      refreshProjectWatchers: () => this.projectWatcher.refreshProjectWatchers(),
      emitProjectsChanged: () => this.emitProjectsChanged(),
    };
    const incrementalIndexer = new AtlasRagIncrementalIndexer(
      embeddingService,
      repository,
      this.indexingState,
      fileService,
      this.chunkStore,
      lifecycle,
    );
    this.projectIndexer = new AtlasRagProjectIndexer(
      embeddingService,
      repository,
      this.indexingState,
      fileService,
      indexPolicy,
      incrementalIndexer,
      lifecycle,
    );
    this.documentIndexer = new AtlasRagDocumentIndexer(
      configManager,
      embeddingService,
      repository,
      this.indexingState,
      this.chunkStore,
      lifecycle.initialize,
    );
    this.retrievalService = new AtlasRagRetrievalService(
      configManager,
      embeddingService,
      repository,
      this.chunkStore,
      new AtlasRagResultSelector(),
    );
    this.projectWatcher = new AtlasRagProjectWatcher(
      configManager,
      repository,
      this.indexingState,
      fileService,
      indexPolicy,
      (folderUri, onProgress, signal, options) =>
        this.indexSelectedFolder(folderUri, onProgress, signal, options),
      lifecycle.emitProjectsChanged,
    );
    this.repository.normalizeInterruptedIndexes();
    this.projectWatcher.refreshProjectWatchers();
  }

  public onProjectsChanged(
    listener: (projects: RagProjectIndex[]) => void,
  ): void {
    this.projectsChangedListener = listener;
  }

  public async initialize(): Promise<RagRuntimeStatus> {
    await this.chromaService.ensureReady();
    return this.chromaService.getStatus();
  }

  public getRuntimeStatus(): RagRuntimeStatus {
    return this.chromaService.getStatus();
  }

  public listProjects(): RagProjectIndex[] {
    return this.repository.listProjects();
  }

  public listExternalDocuments(): RagExternalDocument[] {
    return this.documentIndexer.listExternalDocuments();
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
    return this.documentIndexer.addExternalDocuments(uris, onProgress, signal);
  }

  public async deleteExternalDocument(
    sourceId: string,
  ): Promise<RagExternalDocument[]> {
    return this.documentIndexer.deleteExternalDocument(sourceId);
  }

  public async deleteAllExternalDocuments(): Promise<RagExternalDocument[]> {
    return this.documentIndexer.deleteAllExternalDocuments();
  }

  public markAllProjectsOutdated(reason: string): void {
    let changed = false;

    for (const project of this.repository.listProjects()) {
      if (project.status !== "ready") {
        continue;
      }

      this.repository.updateProjectStatus(
        project.projectId,
        "outdated",
        reason,
      );
      changed = true;
    }

    if (changed) {
      this.emitProjectsChanged();
    }
  }

  public async indexCurrentWorkspace(
    onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
    signal?: AbortSignal,
    options?: RagIndexingOptions,
  ): Promise<RagProjectIndex> {
    const workspaceFolder = resolveCurrentWorkspaceFolder();

    if (!workspaceFolder) {
      throw new Error(
        "Abra uma pasta ou workspace antes de indexar o projeto.",
      );
    }

    return this.projectIndexer.indexFolder(
      workspaceFolder.uri,
      workspaceFolder.name,
      onProgress,
      signal,
      options,
    );
  }

  public async indexSelectedFolder(
    folderUri: vscode.Uri,
    onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
    signal?: AbortSignal,
    options?: RagIndexingOptions,
  ): Promise<RagProjectIndex> {
    const folderName = path.basename(folderUri.fsPath);

    if (!folderName) {
      throw new Error("A pasta selecionada não possui um nome válido.");
    }

    return this.projectIndexer.indexFolder(folderUri, folderName, onProgress, signal, options);
  }

  public registerSelectedFolder(folderUri: vscode.Uri): RagProjectIndex {
    const rootPath = folderUri.fsPath;
    const folderName = path.basename(rootPath);

    if (!folderName) {
      throw new Error("A pasta selecionada não possui um nome válido.");
    }

    const projectId = getProjectId(rootPath);
    const previous = this.repository.getProject(projectId);
    const now = new Date().toISOString();
    const project: RagProjectIndex = previous ?? {
      projectId,
      name: folderName,
      rootPath,
      collectionName: `atlas_${projectId}`,
      status: "not-indexed",
      embeddingModel: this.embeddingService.getModelId(),
      embeddingDimensions: 0,
      sourceCount: 0,
      chunkCount: 0,
      sizeBytes: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.repository.saveProject(project);
    this.projectWatcher.refreshProjectWatchers();
    this.emitProjectsChanged();
    return project;
  }

  public async indexProject(
    projectId: string,
    onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
    signal?: AbortSignal,
    options?: RagIndexingOptions,
  ): Promise<RagProjectIndex> {
    const project = this.repository.getProject(projectId);

    if (!project) {
      throw new Error("Projeto RAG não encontrado.");
    }

    return this.projectIndexer.indexFolder(
      vscode.Uri.file(project.rootPath),
      project.name,
      onProgress,
      signal,
      options,
    );
  }

  public async deleteProjectIndex(projectId: string): Promise<void> {
    await this.repository.deleteProject(projectId);
    this.projectWatcher.disposeProjectWatcher(projectId);
    this.emitProjectsChanged();
  }

  public async deleteAllProjectIndexes(): Promise<void> {
    if (
      this.indexingState.activeProjectIndexingOperations > 0 ||
      this.indexingState.activeExternalIndexingOperations > 0
    ) {
      throw new Error(
        "Aguarde as indexações em andamento antes de remover todos os projetos.",
      );
    }

    const projects = this.repository.listProjects();
    const failures: string[] = [];

    for (const project of projects) {
      try {
        await this.repository.deleteProject(project.projectId);
        this.projectWatcher.disposeProjectWatcher(project.projectId);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Falha desconhecida.";
        failures.push(`${project.name}: ${message}`);
      }
    }

    this.emitProjectsChanged();

    if (failures.length > 0) {
      throw new Error(
        `Não foi possível remover ${failures.length} ${failures.length === 1 ? "projeto" : "projetos"}: ${failures.join(" | ")}`,
      );
    }
  }

  public async upsertChunks(
    collectionName: string,
    chunks: Omit<RagChunkRecord, "embedding">[],
    signal?: AbortSignal,
  ): Promise<void> {
    return this.chunkStore.upsertChunks(collectionName, chunks, signal);
  }

  public async search(
    collectionName: string,
    query: string,
    topK: number,
    signal?: AbortSignal,
  ): Promise<RagSearchResult[]> {
    return this.retrievalService.search(collectionName, query, topK, signal);
  }

  public async retrieveContext(
    query: string | string[],
    signal?: AbortSignal,
    excludedFilePath?: string,
  ): Promise<RagContextResult> {
    return this.retrievalService.retrieveContext(query, signal, excludedFilePath);
  }

  public dispose(): void {
    try {
      this.projectWatcher.dispose();
    } finally {
      this.chromaService.stop();
    }
  }

  private emitProjectsChanged(): void {
    this.projectsChangedListener?.(this.listProjects());
  }
}
