import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { ChatRagStateService } from "./ChatRagStateService";
import {
  postError,
  getErrorMessage,
  normalizeInteger,
  normalizeNumber,
  normalizeIgnoredPaths,
  normalizeExtensions,
  normalizeSimpleList,
  normalizeEmbeddingModelId,
} from "./ChatRouterUtils";

export class ChatRagSettingsController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly ragState: ChatRagStateService,
  ) {}

  public async handleLoadRagStatus(webview: vscode.Webview): Promise<void> {
    const settings = this.deps.configManager.getSection("rag");
    let runtime = this.deps.getRagRuntimeStatus();

    if (settings.enabled && !runtime.running) {
      try {
        runtime = await this.deps.initializeRag();
      } catch (error) {
        runtime = {
          ...this.deps.getRagRuntimeStatus(),
          errorMessage: getErrorMessage(
            error,
            "Não foi possível inicializar o ChromaDB.",
          ),
        };
      }
    }

    await webview.postMessage({
      type: "estadoRagCarregado",
      value: this.ragState.getRagStatePayload(runtime, settings),
    });
  }

  public async handleInitializeRag(webview: vscode.Webview): Promise<void> {
    try {
      const runtime = await this.deps.initializeRag();

      await webview.postMessage({
        type: "estadoRagCarregado",
        value: this.ragState.getRagStatePayload(runtime),
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível inicializar o ChromaDB.",
      );
    }
  }

  public async handleSaveRagSettings(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const payload = data.payload ?? {};
      const current = this.deps.configManager.getSection("rag");
      const topK = normalizeInteger(payload.topK, 1, 30, current.topK);
      const maxContextCharacters = normalizeInteger(
        payload.maxContextCharacters,
        1000,
        100000,
        current.maxContextCharacters,
      );
      const ignoredPaths = normalizeIgnoredPaths(
        payload.ignoredPaths,
        current.ignoredPaths,
      );
      const chunkSize = normalizeInteger(
        payload.chunkSize,
        300,
        12000,
        current.chunkSize,
      );
      const chunkOverlap = normalizeInteger(
        payload.chunkOverlap,
        0,
        Math.floor(chunkSize / 2),
        Math.min(current.chunkOverlap, Math.floor(chunkSize / 2)),
      );
      const maxFileSizeBytes = normalizeInteger(
        payload.maxFileSizeBytes,
        1024 * 1024,
        100 * 1024 * 1024,
        current.maxFileSizeBytes,
      );
      const externalDocumentMaxFileSizeBytes = normalizeInteger(
        payload.externalDocumentMaxFileSizeBytes,
        1024 * 1024,
        250 * 1024 * 1024,
        current.externalDocumentMaxFileSizeBytes ?? 25 * 1024 * 1024,
      );
      const allowedExtensions = normalizeExtensions(
        payload.allowedExtensions,
        current.allowedExtensions,
      );
      const respectGitIgnore = payload.respectGitIgnore !== false;
      const includeMarkdownFiles = payload.includeMarkdownFiles !== false;
      const includeConfigFiles = payload.includeConfigFiles !== false;
      const indexingMode = this.ragState.normalizeRagIndexingMode(payload.indexingMode);
      const promptIndexOnChange = payload.promptIndexOnChange === true;
      const autoIndex = payload.autoIndex === true && !promptIndexOnChange;
      const autoIndexDebounceMs = normalizeInteger(
        payload.autoIndexDebounceMs,
        500,
        60000,
        current.autoIndexDebounceMs,
      );
      const relevanceMode =
        payload.relevanceMode === "minRelevance"
          ? "minRelevance"
          : "maxDistance";
      const relevanceThreshold = normalizeNumber(
        payload.relevanceThreshold,
        0,
        relevanceMode === "minRelevance" ? 1 : 2,
        current.relevanceThreshold,
      );
      const maxChunksPerFile = normalizeInteger(
        payload.maxChunksPerFile,
        1,
        20,
        current.maxChunksPerFile,
      );
      const sourcePriority =
        payload.sourcePriority === "code" ||
          payload.sourcePriority === "documentation"
          ? payload.sourcePriority
          : "balanced";
      const languageFilters = normalizeSimpleList(
        payload.languageFilters,
        current.languageFilters,
      );
      const directoryFilters = normalizeIgnoredPaths(
        payload.directoryFilters,
        current.directoryFilters,
      );
      const requestedEmbeddingModel = normalizeEmbeddingModelId(
        payload.embeddingModel,
        current.embeddingModel,
      );
      const embeddingModels = this.deps.refreshRagEmbeddingModels();
      const embeddingModel = embeddingModels.some(
        (model) => model.id === requestedEmbeddingModel,
      )
        ? requestedEmbeddingModel
        : embeddingModels[0]?.id ?? "";
      const indexShapeChanged =
        JSON.stringify(ignoredPaths) !== JSON.stringify(current.ignoredPaths) ||
        embeddingModel !== current.embeddingModel ||
        chunkSize !== current.chunkSize ||
        chunkOverlap !== current.chunkOverlap ||
        maxFileSizeBytes !== current.maxFileSizeBytes ||
        JSON.stringify(allowedExtensions) !==
        JSON.stringify(current.allowedExtensions) ||
        respectGitIgnore !== current.respectGitIgnore ||
        includeMarkdownFiles !== current.includeMarkdownFiles ||
        includeConfigFiles !== current.includeConfigFiles;
      const config = this.deps.configManager.updateRagSettings({
        enabled: payload.enabled === true,
        autoIndex,
        allowLocalContext:
          typeof payload.allowLocalContext === "boolean"
            ? payload.allowLocalContext
            : current.allowLocalContext !== false,
        allowCloudContext: payload.allowCloudContext === true,
        offlineOnly: payload.allowCloudContext !== true,
        ...(payload.updateContextProfileRecovery === true
          ? { topK, maxContextCharacters }
          : {}),
        ignoredPaths,
        embeddingModel,
        chunkSize,
        chunkOverlap,
        maxFileSizeBytes,
        externalDocumentMaxFileSizeBytes,
        allowedExtensions,
        respectGitIgnore,
        includeMarkdownFiles,
        includeConfigFiles,
        indexingMode,
        promptIndexOnChange,
        indexOnStartup: payload.indexOnStartup === true,
        promptBeforeStartupIndex:
          payload.indexOnStartup === true &&
          payload.promptBeforeStartupIndex === true,
        autoIndexDebounceMs,
        relevanceMode,
        relevanceThreshold,
        maxChunksPerFile,
        diversifyFiles: payload.diversifyFiles === true,
        excludeActiveFile: payload.excludeActiveFile === true,
        includeExternalDocuments: payload.includeExternalDocuments === true,
        useInCodeEditing: payload.useInCodeEditing === true,
        sourcePriority,
        languageFilters,
        directoryFilters,
        showSources: payload.showSources === true,
      });

      if (payload.updateContextProfileRecovery === true) {
        const executionMode = this.deps.configManager.getCurrentMode();
        const profile = this.deps.configManager.getContextProfile(executionMode);
        if (profile.mode === "custom") {
          this.deps.configManager.setContextProfile(
            { ...profile, ragTopK: topK, ragMaxContextCharacters: maxContextCharacters },
            executionMode,
          );
        }
      }

      if (indexShapeChanged) {
        this.deps.markRagProjectsOutdated(
          "As configurações de indexação foram alteradas; reindexe o projeto.",
        );
      }

      let runtime = this.deps.getRagRuntimeStatus();

      if (config.rag.enabled && !runtime.running) {
        runtime = await this.deps.initializeRag();
      } else if (!config.rag.enabled && runtime.running) {
        this.deps.stopRag();
        runtime = this.deps.getRagRuntimeStatus();
      }

      await webview.postMessage({
        type: "estadoRagCarregado",
        value: this.ragState.getRagStatePayload(runtime, config.rag),
      });
      await webview.postMessage({
        type: "configuracoesRagSalvas",
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível salvar as configurações do RAG.",
      );
    }
  }

  public handleRagNotification(data: any): void {
    const message = typeof data.message === "string" ? data.message.trim() : "";

    if (!message) {
      return;
    }

    if (data.level === "error") {
      vscode.window.showErrorMessage(`ATLAS: ${message}`);
      return;
    }

    if (data.level === "warning") {
      vscode.window.showWarningMessage(`ATLAS: ${message}`);
      return;
    }

    vscode.window.showInformationMessage(`ATLAS: ${message}`);
  }
}
