import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import type { AtlasConfigManager } from "../../managers/AtlasConfigManager";
import type {
  RagContextResult,
  RagContextSource,
  RagProjectIndex,
  RagSearchResult,
} from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import { AtlasEmbeddingService } from "../AtlasEmbeddingService";
import { getContainedRelativePath } from "../../utils/AtlasPathUtils";
import { formatRagCodeContent } from "../../utils/AtlasRagCodeContext";
import type { AtlasRagChunkStore } from "./AtlasRagChunkStore";
import type { AtlasRagResultSelector } from "./AtlasRagResultSelector";
import {
  getProjectId,
  throwIfAborted,
  resolveCurrentWorkspaceFolder,
  distanceToRelevance,
  getRetrievalDisplayPath,
} from "./AtlasRagUtils";

export class AtlasRagRetrievalService {
  constructor(
    private readonly configManager: AtlasConfigManager,
    private readonly embeddingService: AtlasEmbeddingService,
    private readonly repository: AtlasRagRepository,
    private readonly chunkStore: AtlasRagChunkStore,
    private readonly resultSelector: AtlasRagResultSelector,
  ) {}

  public async search(
    collectionName: string,
    query: string,
    topK: number,
    signal?: AbortSignal,
  ): Promise<RagSearchResult[]> {
    const queryEmbedding = await this.embeddingService.embedQuery(
      query,
      signal,
    );

    return this.repository.search(collectionName, queryEmbedding, topK);
  }

  public async retrieveContext(
    query: string | string[],
    signal?: AbortSignal,
    excludedFilePath?: string,
  ): Promise<RagContextResult> {
    const isArchitecturalCodeQuery = Array.isArray(query);
    const queries = (isArchitecturalCodeQuery ? query : [query])
      .map((item) => item.trim())
      .filter(Boolean);
    const searchId = crypto.randomUUID().slice(0, 8);
    const logArchitectureSearch = (message: string) => {
      if (isArchitecturalCodeQuery) {
        console.log(`[ATLAS RAG][${searchId}] ${message}`);
      }
    };
    const startedAt = Date.now();
    const config = this.configManager.getConfig();
    const contextProfileRag = this.configManager.getContextProfileRag();
    const settings = {
      ...config.rag,
      topK: contextProfileRag.topK,
      maxContextCharacters: contextProfileRag.maxContextCharacters,
      excludeActiveFile: isArchitecturalCodeQuery || config.rag.excludeActiveFile,
    };

    console.group(`[ATLAS RAG][${searchId}] Busca semântica`);
    console.log("Consultas:", {
      origem: Array.isArray(query) ? "código do editor" : "pedido textual",
      quantidade: queries.length,
      totalCaracteres: queries.reduce((total, item) => total + item.length, 0),
    });
    console.log("Configuração:", {
      enabled: settings.enabled,
      mode: this.configManager.getCurrentMode(),
      offlineOnly: settings.offlineOnly,
      allowLocalContext: settings.allowLocalContext,
      allowCloudContext: settings.allowCloudContext,
      embeddingModel: settings.embeddingModel,
      topK: settings.topK,
      maxContextCharacters: settings.maxContextCharacters,
    });

    if (!settings.enabled || !queries.length) {
      logArchitectureSearch(
        !settings.enabled ? "RAG desativado." : "Nenhum código para consultar.",
      );
      console.log(
        "Busca ignorada:",
        !settings.enabled ? "RAG desabilitado." : "Consulta vazia.",
      );
      console.groupEnd();
      return { context: [], sources: [] };
    }

    if (
      this.configManager.isCloudMode() &&
      (settings.offlineOnly || !settings.allowCloudContext)
    ) {
      logArchitectureSearch("RAG não autorizado para o modo cloud.");
      console.log(
        "Busca bloqueada: contexto RAG não autorizado para o modo cloud.",
      );
      console.groupEnd();
      return { context: [], sources: [] };
    }

    if (
      this.configManager.isLocalMode() &&
      settings.allowLocalContext === false
    ) {
      logArchitectureSearch("RAG não autorizado para o modo local.");
      console.log(
        "Busca bloqueada: contexto RAG nÃ£o autorizado para o modo local.",
      );
      console.groupEnd();
      return { context: [], sources: [] };
    }

    const workspaceFolder = resolveCurrentWorkspaceFolder();

    const rootPath = workspaceFolder?.uri.fsPath;
    const projectId = rootPath ? getProjectId(rootPath) : undefined;
    const project = projectId
      ? this.repository.getProject(projectId)
      : undefined;
    const searchableProjects = workspaceFolder
      ? this.resolveSearchableProjects(workspaceFolder.uri.fsPath)
      : [];
    const canSearchProject = searchableProjects.length > 0;
    const externalSources = settings.includeExternalDocuments
      ? this.repository.listExternalSources(undefined, settings.embeddingModel)
      : [];
    const externalCollectionNames = Array.from(
      new Set(
        externalSources.map(
          (source) =>
            source.collectionName ??
            this.chunkStore.getExternalCollectionName(
              source.projectId,
              source.embeddingModel,
            ),
        ),
      ),
    );
    const canSearchExternal = externalCollectionNames.length > 0;

    if (!canSearchProject && !canSearchExternal) {
      logArchitectureSearch("Nenhum índice pesquisável disponível.");
      console.log("Busca ignorada: não há índice pesquisável.", {
        projectId,
        projectFound: Boolean(project),
        status: project?.status ?? "not-indexed",
        indexedDescendants: searchableProjects.length,
        externalDocuments: externalSources.length,
      });
      console.groupEnd();
      return { context: [], sources: [] };
    }

    console.log("Índice selecionado:", {
      projectId,
      projectIndexSearchable: canSearchProject,
      projects: searchableProjects.map((item) => ({
        projectId: item.projectId,
        name: item.name,
        rootPath: item.rootPath,
        status: item.status,
        collectionName: item.collectionName,
        sources: item.sourceCount,
        chunks: item.chunkCount,
      })),
      externalCollectionNames,
    });

    try {
      const embeddingStartedAt = Date.now();
      if (isArchitecturalCodeQuery) {
        queries.forEach((item, index) => {
          logArchitectureSearch(
            `Consulta ${index + 1}/${queries.length} enviada ao modelo de embeddings:\n${item}`,
          );
        });
      }
      console.log("Gerando embeddings das consultas...");
      const queryEmbeddings = await this.embeddingService.embedDocuments(
        queries,
        signal,
      );
      console.log("Embeddings gerados:", {
        count: queryEmbeddings.length,
        dimensions: queryEmbeddings[0]?.length ?? 0,
        durationMs: Date.now() - embeddingStartedAt,
        preview: queryEmbeddings[0]
          .slice(0, 6)
          .map((value) => Number(value.toFixed(5))),
      });

      const queryStartedAt = Date.now();
      const candidateCount = isArchitecturalCodeQuery
        ? Math.max(settings.topK * 2, Math.ceil((settings.topK * 5) / queries.length))
        : Math.max(settings.topK * 5, settings.topK);
      console.log("Consultando ChromaDB...", {
        projectCollectionNames: searchableProjects.map(
          (item) => item.collectionName,
        ),
        externalCollectionNames,
        topK: settings.topK,
        candidateCount,
        queryCount: queries.length,
      });
      const uniqueCandidates = new Map<
        string,
        { result: RagSearchResult; queryIndex: number }
      >();
      let returnedCount = 0;
      for (
        let offset = 0;
        offset < queryEmbeddings.length;
        offset += AtlasEmbeddingService.batchSize
      ) {
        throwIfAborted(signal);
        const batch = queryEmbeddings.slice(
          offset,
          offset + AtlasEmbeddingService.batchSize,
        );
        const batchResults = await Promise.all([
          ...searchableProjects.map((item) =>
            this.repository.searchMany(
              item.collectionName,
              batch,
              candidateCount,
            ),
          ),
          ...externalCollectionNames.map((collectionName) =>
            this.repository
              .searchMany(collectionName, batch, candidateCount)
              .catch((error): RagSearchResult[][] => {
                if (signal?.aborted) {
                  throw error;
                }
                console.warn(
                  "[ATLAS RAG] Falha ao consultar materiais complementares:",
                  error,
                );
                return [];
              }),
          ),
        ]);
        for (const collectionResults of batchResults) {
          collectionResults.forEach((queryResults, index) => {
            for (const candidate of queryResults) {
              returnedCount += 1;
              const key = `${candidate.projectId}:${candidate.chunkId}`;
              const previous = uniqueCandidates.get(key);

              if (!previous || candidate.distance < previous.result.distance) {
                uniqueCandidates.set(key, {
                  result: candidate,
                  queryIndex: offset + index,
                });
              }
            }
          });
        }
        logArchitectureSearch(
          `Consultas ${offset + 1}-${Math.min(offset + batch.length, queryEmbeddings.length)}/${queryEmbeddings.length} concluídas.`,
        );
      }
      const candidates = [...uniqueCandidates.values()].map((item) => item.result).sort(
        (left, right) => left.distance - right.distance,
      );
      if (isArchitecturalCodeQuery) {
        logArchitectureSearch(
          `${returnedCount} retorno(s) da busca vetorial; ${candidates.length} trecho(s) únicos após remover duplicatas.`,
        );
        candidates.forEach((candidate, index) => {
          const matchedQuery = uniqueCandidates.get(
            `${candidate.projectId}:${candidate.chunkId}`,
          )?.queryIndex;
          logArchitectureSearch(
            `Trecho recuperado ${index + 1}/${candidates.length} (antes dos filtros, consulta ${(matchedQuery ?? 0) + 1}): ${candidate.relativePath}:${candidate.startLine ?? "?"}-${candidate.endLine ?? "?"} | distância ${candidate.distance.toFixed(4)} | chunk ${candidate.chunkId}\n${candidate.content}`,
          );
        });
      }
      const results = this.resultSelector.selectRetrievalResults(
        candidates,
        settings,
        searchableProjects,
        excludedFilePath,
      );
      console.log("Resultados retornados:", {
        candidates: returnedCount,
        uniqueCandidates: candidates.length,
        selected: results.length,
        durationMs: Date.now() - queryStartedAt,
      });

      results.forEach((result, index) => {
        console.groupCollapsed(
          `[ATLAS RAG][${searchId}] #${index + 1} ${result.relativePath}:${result.startLine ?? "?"}-${result.endLine ?? "?"}`,
        );
        console.log("Identificação:", {
          chunkId: result.chunkId,
          sourceId: result.sourceId,
          sourceType: result.sourceType,
          externalDocument: result.externalDocument === true,
          language: result.language,
        });
        console.log("Distância vetorial:", result.distance);
        console.log("Conteúdo recuperado:\n", result.content);
        console.groupEnd();
      });

      const context: string[] = [];
      const sources: RagContextSource[] = [];
      const sourceContents = new Map<string, string | null>();
      let currentSize = 0;

      for (const result of results) {
        throwIfAborted(signal);
        let sourceContent: string | undefined;
        if (result.sourceType === "code") {
          const sourceProject = searchableProjects.find(
            (item) => item.projectId === result.projectId,
          );
          if (sourceProject) {
            const sourcePath = path.resolve(
              sourceProject.rootPath, result.relativePath,
            );
            if (getContainedRelativePath(sourceProject.rootPath, sourcePath) !== null) {
              if (!sourceContents.has(sourcePath)) {
                try {
                  const bytes = await vscode.workspace.fs.readFile(
                    vscode.Uri.file(sourcePath),
                  );
                  sourceContents.set(sourcePath, Buffer.from(bytes).toString("utf8"));
                } catch {
                  sourceContents.set(sourcePath, null);
                }
              }
              sourceContent = sourceContents.get(sourcePath) ?? undefined;
            }
          }
        }
        throwIfAborted(signal);
        const content = formatRagCodeContent(result, sourceContent);
        if (content === null) {
          console.warn(
            `[ATLAS RAG][${searchId}] Trecho com linhas inconsistentes ignorado; reindexe ${result.relativePath}.`,
          );
          continue;
        }
        const displayPath = getRetrievalDisplayPath(
          result,
          rootPath,
          searchableProjects,
        );
        const formatted = [
          `Fonte: ${displayPath}`,
          result.startLine && result.endLine
            ? `Linhas: ${result.startLine}-${result.endLine}`
            : undefined,
          `Distância vetorial: ${result.distance.toFixed(4)}`,
          "",
          content,
        ]
          .filter((item): item is string => Boolean(item))
          .join("\n");

        if (
          context.length > 0 &&
          currentSize + formatted.length > settings.maxContextCharacters
        ) {
          console.log("Orçamento de contexto atingido:", {
            selectedChunks: context.length,
            currentCharacters: currentSize,
            nextChunkCharacters: formatted.length,
            limit: settings.maxContextCharacters,
          });
          break;
        }

        context.push(formatted);
        sources.push({
          chunkId: result.chunkId,
          projectId: result.projectId,
          relativePath: displayPath,
          sourceType: result.sourceType,
          externalDocument: result.externalDocument,
          distance: result.distance,
          relevance: distanceToRelevance(result.distance),
          language: result.language,
          startLine: result.startLine,
          endLine: result.endLine,
        });
        currentSize += formatted.length;
      }

      console.log("Contexto final preparado:", {
        selectedChunks: context.length,
        characters: currentSize,
        durationMs: Date.now() - startedAt,
      });

      if (isArchitecturalCodeQuery) {
        logArchitectureSearch(
          `${results.length} trecho(s) selecionados após os filtros; ${context.length} trecho(s) incluídos no contexto final.`,
        );
        context.forEach((chunk, index) => {
          logArchitectureSearch(
            `Trecho ${index + 1}/${context.length} enviado ao modelo de geração:\n${chunk}`,
          );
        });
      }

      return { context, sources };
    } catch (error) {
      logArchitectureSearch(
        `Falha na recuperação: ${error instanceof Error ? error.message : String(error)}`,
      );
      console.error("Falha durante a busca RAG:", error);
      throw error;
    } finally {
      console.groupEnd();
    }
  }

  private resolveSearchableProjects(workspaceRootPath: string): RagProjectIndex[] {
    const matchingProjects = this.repository
      .listProjects()
      .filter(
        (project) =>
          project.status === "ready" || project.status === "outdated",
      )
      .map((project) => ({
        project,
        relativeRoot: getContainedRelativePath(
          workspaceRootPath,
          project.rootPath,
        ),
      }))
      .filter(
        (
          item,
        ): item is { project: RagProjectIndex; relativeRoot: string } =>
          item.relativeRoot !== null,
      );
    const exactProject = matchingProjects.find(
      (item) => item.relativeRoot === "",
    );

    return exactProject
      ? [exactProject.project]
      : matchingProjects.map((item) => item.project);
  }
}
