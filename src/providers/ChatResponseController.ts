import * as vscode from "vscode";

import { AtlasSession } from "../interfaces/AtlasHistoryTypes";
import { AtlasEditorContext } from "../interfaces/AtlasEditorTypes";
import { AtlasPromptMode } from "../interfaces/AtlasPromptTypes";
import { RagContextSource } from "../interfaces/AtlasRagTypes";
import { AtlasInferenceService } from "../services/AtlasInferenceService";
import { AtlasCodeEditController } from "./AtlasCodeEditController";
import { buildArchitectureRagQueries } from "../utils/AtlasArchitectureRagQueries";
import { truncateCodeContext } from "../utils/AtlasCodeContext";
import {
  AtlasContextProfileSettings,
  AtlasRagSettings,
} from "../interfaces/AtlasConfigTypes";
import {
  ActiveGenerationPayload,
  ActiveResponseSnapshot,
  GenerationTarget,
  RouterDependencies,
} from "./ChatMessageRouterTypes";

export class ChatResponseController {
  private readonly activeResponses = new Map<string, ActiveResponseSnapshot>();

  constructor(
    private readonly deps: RouterDependencies,
    private readonly isViewingChatSession: (sessionId: string) => boolean,
  ) {}

  public async handleSendQuestion(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const responseController = new AbortController();
    let responseSessionId: string | undefined;
    let responseSnapshot: ActiveResponseSnapshot | null = null;
    let interruptedRagSources: RagContextSource[] = [];
    const generationId =
      typeof data.generationId === "string" && data.generationId.trim()
        ? data.generationId.trim()
        : undefined;

    try {
      const usesLocalEngine = this.deps.configManager.isLocalMode();
      this.deps.configManager.requireResolvedSelectionForCurrentMode();

      const requestedSessionId =
        typeof data.sessionId === "string" && data.sessionId.trim()
          ? data.sessionId.trim()
          : undefined;
      const session = requestedSessionId
        ? this.deps.sessionService.getSession(requestedSessionId)
        : this.deps.sessionService.ensureActiveSession();

      if (!session) {
        throw new Error(`Sessão "${requestedSessionId}" não encontrada.`);
      }

      responseSessionId = session.id;
      this.activeResponses.get(session.id)?.controller.abort();
      const config = this.deps.configManager.getConfig();
      const contextProfile = this.deps.configManager.getContextProfile();
      const ragDestinationAllowed = this.isRagDestinationAllowed(
        config.rag,
        usesLocalEngine,
      );
      const promptContextProfile = this.getPromptContextProfile(
        contextProfile,
        config.rag,
        ragDestinationAllowed,
      );
      const requiresEditorContext =
        data.forcedMode === "architectural-analysis";
      const rawEditorContext = this.deps.getChatEditorContext();

      if (requiresEditorContext && !rawEditorContext) {
        throw new Error(
          "Abra um arquivo no editor antes de executar a análise arquitetural.",
        );
      }

      const editorContext =
        promptContextProfile.includeEditorContext || requiresEditorContext
        ? this.limitEditorContext(
            rawEditorContext,
            promptContextProfile.maxEditorContextCharacters,
          )
        : null;
      const windowMessages =
        this.deps.sessionService.getWindowMessages(
          session,
          promptContextProfile.historyWindowSize,
        );
      const localEngine = config.custom?.localEngine;
      const shouldStream = usesLocalEngine
        ? !(
            typeof localEngine === "object" &&
            localEngine !== null &&
            localEngine.stream === false
          )
        : config.cloudConfigs.stream;

      responseSnapshot = {
        controller: responseController,
        sessionId: session.id,
        userContent: data.value,
        partialContent: "",
        isStreaming: shouldStream,
        ragSources: [],
        generationId,
        usesLocalEngine,
        forcedMode:
          typeof data.forcedMode === "string" ? data.forcedMode : undefined,
      };

      this.activeResponses.set(session.id, responseSnapshot);

      let shouldApplyDirectCodeEdit = false;

      if (!data.forcedMode && rawEditorContext) {
        shouldApplyDirectCodeEdit = await this.deps.isOperationalCodeEditRequest(
          String(data.value ?? ""),
          {
            editorContext: rawEditorContext,
            history: windowMessages,
            signal: responseController.signal,
          },
        );
      }
      this.throwIfAborted(responseController.signal);

      if (shouldApplyDirectCodeEdit) {
        responseSnapshot.forcedMode = "code-edit";
        const codeEditRagContext = await this.getCodeEditRagContext(
          String(data.value ?? ""),
          config.rag,
          promptContextProfile,
          ragDestinationAllowed,
          responseController.signal,
        );
        this.throwIfAborted(responseController.signal);

        await this.handleDirectCodeEdit(
          session,
          String(data.value ?? ""),
          webview,
          responseController.signal,
          generationId,
          codeEditRagContext,
        );
        return;
      }

      const baseAnalysisContext = editorContext
        ? [this.deps.buildEditorAnalysisContext(editorContext)]
        : [];

      let promptResult = this.deps.promptAssemblyService.buildMessages({
        userQuestion: data.value,
        history: windowMessages,
        analysisContext: baseAnalysisContext,
        ragContext: [],
        hasCodeContext: Boolean(editorContext),
        forcedMode: data.forcedMode,
        architecturalSummary: session.architecturalSummary || undefined,
        contextProfile: promptContextProfile,
      });

      if (promptResult.mode === "architectural-analysis" && !rawEditorContext) {
        throw new Error(
          "Nenhum arquivo válido aberto no editor para análise arquitetural.",
        );
      }

      if (promptResult.mode === "architectural-analysis") {
        responseSnapshot.forcedMode = "architectural-analysis";

        if (session.title !== "Análise Arquitetural") {
          this.deps.sessionService.renameSession(
            session.id,
            "Análise Arquitetural",
          );
          session.title = "Análise Arquitetural";

          await webview.postMessage({
            type: "sessoesAtualizadas",
            value: this.deps.sessionService.listSessions(),
          });
        }
      }
      this.throwIfAborted(responseController.signal);

      let ragContext: string[] = [];
      let ragSources: RagContextSource[] = [];
      const ragBlockedInCloudMode =
        this.deps.configManager.isCloudMode() &&
        (config.rag.offlineOnly || !config.rag.allowCloudContext);
      const ragBlockedInLocalMode =
        usesLocalEngine && config.rag.allowLocalContext === false;
      const staticAnalysisWillRun =
        promptResult.mode === "architectural-analysis" &&
        Boolean(editorContext) &&
        this.deps.configManager.isStaticAnalysisEnabledFor(
          "architectural-analysis",
        );

      if (
        promptResult.mode !== "quick-analysis" &&
        config.rag.enabled === true &&
        promptContextProfile.includeRagContext &&
        ragDestinationAllowed
      ) {
        try {
          const architectureSymbolLines =
            promptResult.mode === "architectural-analysis" && rawEditorContext
              ? await this.getArchitectureRagSymbolStartLines(rawEditorContext)
              : [];
          this.throwIfAborted(responseController.signal);
          const ragQuery =
            promptResult.mode === "architectural-analysis" && rawEditorContext
              ? buildArchitectureRagQueries(
                  rawEditorContext.code,
                  architectureSymbolLines,
                )
              : String(data.value ?? "");
          if (Array.isArray(ragQuery) && rawEditorContext) {
            console.log("[ATLAS RAG] Divisão do código para a busca:", {
              origem: rawEditorContext.source,
              estrategia: architectureSymbolLines.length
                ? "símbolos e linhas"
                : "linhas",
              caracteresDoCodigo: rawEditorContext.code.length,
              consultas: ragQuery.length,
            });
          }
          const retrieval = await this.deps.getRagContext(
            ragQuery,
            responseController.signal,
            promptResult.mode === "architectural-analysis"
              ? rawEditorContext?.document.uri.fsPath
              : undefined,
          );
          this.throwIfAborted(responseController.signal);
          ragContext = retrieval.context;
          ragSources = retrieval.sources;
          interruptedRagSources = ragSources;
          responseSnapshot.ragSources = ragSources;
        } catch (error) {
          if (
            AtlasInferenceService.isAbortError(error) ||
            responseController.signal.aborted
          ) {
            throw error;
          }

          console.warn(
            "[ATLAS] Recuperação RAG indisponível; continuando sem contexto:",
            error,
          );
        }

        if (ragContext.length) {
          console.log("[ATLAS RAG] Injetando contexto recuperado no prompt:", {
            chunks: ragContext.length,
            characters: ragContext.reduce(
              (total, item) => total + item.length,
              0,
            ),
            mode: promptResult.mode,
          });

          promptResult = this.deps.promptAssemblyService.buildMessages({
            userQuestion: data.value,
            history: windowMessages,
            analysisContext: baseAnalysisContext,
            ragContext,
            hasCodeContext: Boolean(editorContext),
            forcedMode: data.forcedMode,
            architecturalSummary: session.architecturalSummary || undefined,
            contextProfile: promptContextProfile,
          });
        } else {
          console.log(
            "[ATLAS RAG] Nenhum contexto recuperado será injetado no prompt.",
          );
        }
      } else if (ragBlockedInCloudMode) {
        console.log(
          "[ATLAS RAG] Recuperação ignorada: contexto RAG não autorizado para o modo cloud.",
        );
      } else if (ragBlockedInLocalMode) {
        console.log(
          "[ATLAS RAG] Recuperação ignorada: contexto RAG não autorizado para o modo local.",
        );
      }

      if (staticAnalysisWillRun && editorContext) {
        const structureContext =
          await this.deps.buildDocumentStructureContext(editorContext.document);
        this.throwIfAborted(responseController.signal);

        promptResult = this.deps.promptAssemblyService.buildMessages({
          userQuestion: data.value,
          history: windowMessages,
          analysisContext: [
            ...baseAnalysisContext,
            [
              "Estrutura estática coletada pelos provedores da linguagem no VS Code:",
              structureContext,
              "",
              "Use essa estrutura como evidência auxiliar. Não invente relações que não estejam presentes no código ou nos símbolos coletados.",
            ].join("\n"),
          ],
          ragContext,
          hasCodeContext: true,
          forcedMode: data.forcedMode,
          architecturalSummary: session.architecturalSummary || undefined,
          contextProfile: promptContextProfile,
        });
      }

      this.throwIfAborted(responseController.signal);
      if (promptResult.mode === "quick-analysis") {
        responseSnapshot.forcedMode = "quick-analysis";
        await this.handleQuickAnalysisFromChat(
          session.id,
          String(data.value ?? ""),
          webview,
          responseController.signal,
          generationId,
        );
        return;
      }

      const activeSnapshot = responseSnapshot;

      if (!activeSnapshot) {
        throw new Error("Estado interno da geração não foi inicializado.");
      }

      const response = shouldStream
        ? await this.deps.inferenceService.sendChat(
            promptResult.messages,
            async (chunk: string) => {
              if (responseController.signal.aborted) {
                return;
              }

              activeSnapshot.partialContent += chunk;
              await webview.postMessage({
                type: "respostaParcial",
                sessionId: session.id,
                generationId,
                value: chunk,
              });
            },
            { signal: responseController.signal },
          )
        : await this.deps.inferenceService.sendChat(
            promptResult.messages,
            undefined,
            { signal: responseController.signal },
          );

      this.throwIfAborted(responseController.signal);

      const assistantMetadata = this.buildAssistantMetadata(
        promptResult.mode,
        session.id,
        generationId,
        ragSources,
        rawEditorContext,
      );

      await this.deps.sessionService.appendMessage(session.id, {
        role: "user",
        content: data.value,
      });

      await this.deps.sessionService.appendMessage(session.id, {
        role: "assistant",
        content: response.content,
        metadata: assistantMetadata,
      });

      this.deps.sessionService
        .summarizeIfNeeded(session.id, promptContextProfile.historyWindowSize)
        .catch((error) => {
          console.warn("[ATLAS] Background summarization error:", error);
        });

      if (!shouldStream) {
        await webview.postMessage({
          type: "novaResposta",
          sessionId: session.id,
          generationId,
          value: response.content,
          metadata: {
            ...this.buildResponseMetadata(promptResult.mode, response),
            ...assistantMetadata,
          },
        });
      } else {
        await webview.postMessage({
          type: "fimResposta",
          sessionId: session.id,
          generationId,
          metadata: {
            ...this.buildResponseMetadata(promptResult.mode, response),
            ...assistantMetadata,
          },
        });
      }

      await webview.postMessage({
        type: "sessoesAtualizadas",
        value: this.deps.sessionService.listSessions(),
      });

      await this.notifyResponseCompletedIfAway(session);
    } catch (error) {
      if (
        AtlasInferenceService.isAbortError(error) ||
        responseController.signal.aborted
      ) {
        const savedInterruptedResponse =
          await this.persistInterruptedResponseIfEnabled(
            responseSnapshot,
            interruptedRagSources,
          );

        await webview.postMessage({
          type: "geracaoCancelada",
          sessionId: responseSessionId,
          generationId,
        });

        if (savedInterruptedResponse) {
          await webview.postMessage({
            type: "sessoesAtualizadas",
            value: this.deps.sessionService.listSessions(),
          });
        }

        return;
      }

      const message = this.getErrorMessage(error, "Erro ao enviar pergunta.");
      vscode.window.showErrorMessage(`ATLAS: ${message}`);

      await webview.postMessage({
        type: "erro",
        sessionId: responseSessionId,
        generationId,
        value: message,
      });
    } finally {
      if (
        responseSessionId &&
        this.activeResponses.get(responseSessionId)?.controller ===
          responseController
      ) {
        this.activeResponses.delete(responseSessionId);
      }
    }
  }

  public async handleCancelGeneration(
    webview: vscode.Webview,
    target: GenerationTarget = {},
  ): Promise<void> {
    const snapshot = this.findActiveResponse(target);
    const responseController = snapshot?.controller;

    if (!responseController || !snapshot) {
      await webview.postMessage({
        type: "geracaoCancelada",
        sessionId: target.sessionId,
        generationId: target.generationId,
      });
      return;
    }

    responseController.abort();
    this.activeResponses.delete(snapshot.sessionId);
    const savedInterruptedResponse =
      await this.persistInterruptedResponseIfEnabled(
        snapshot,
        snapshot?.ragSources ?? [],
      );

    await webview.postMessage({
      type: "geracaoCancelada",
      sessionId: snapshot?.sessionId,
      generationId: snapshot?.generationId,
    });

    if (savedInterruptedResponse) {
      await webview.postMessage({
        type: "sessoesAtualizadas",
        value: this.deps.sessionService.listSessions(),
      });
    }
  }

  private async persistInterruptedResponseIfEnabled(
    snapshot: ActiveResponseSnapshot | null,
    ragSources: RagContextSource[],
  ): Promise<boolean> {
    if (!snapshot || !this.shouldSaveInterruptedResponses()) {
      return false;
    }

    if (snapshot.interruptedSaved) {
      return false;
    }

    const partialContent = snapshot.partialContent.trim();

    if (!partialContent) {
      return false;
    }

    snapshot.interruptedSaved = true;

    await this.deps.sessionService.appendMessage(snapshot.sessionId, {
      role: "user",
      content: snapshot.userContent,
    });

    await this.deps.sessionService.appendMessage(snapshot.sessionId, {
      role: "assistant",
      content: partialContent,
      metadata: {
        interrupted: true,
        ragSources: this.deps.configManager.getConfig().rag.showSources
          ? ragSources
          : [],
      },
    });

    return true;
  }

  private shouldSaveInterruptedResponses(): boolean {
    return (
      this.deps.configManager.getConfig().custom?.saveInterruptedResponses !==
      false
    );
  }

  private async handleQuickAnalysisFromChat(
    sessionId: string,
    userContent: string,
    webview: vscode.Webview,
    signal: AbortSignal,
    generationId?: string,
  ): Promise<void> {
    await this.deps.sessionService.appendMessage(sessionId, {
      role: "user",
      content: userContent,
    });
    this.throwIfAborted(signal);

    await this.deps.executeQuickAnalysis(webview, {
      source: "chat",
      sessionId,
      generationId,
      signal,
    });

    await webview.postMessage({
      type: "sessoesAtualizadas",
      value: this.deps.sessionService.listSessions(),
    });
  }

  private async handleDirectCodeEdit(
    session: AtlasSession,
    userContent: string,
    webview: vscode.Webview,
    signal: AbortSignal,
    generationId?: string,
    ragContext?: string[],
  ): Promise<void> {
    this.throwIfAborted(signal);
    const result = await this.deps.executeDirectCodeEdit(webview, {
      userRequest: userContent,
      sessionId: session.id,
      generationId,
      ragContext,
      signal,
    });
    this.throwIfAborted(signal);

    if (!result.approved) {
      await webview.postMessage({
        type: "edicaoCodigoCancelada",
        sessionId: session.id,
        generationId,
      });
      return;
    }

    await this.deps.sessionService.appendMessage(session.id, {
      role: "user",
      content: userContent,
    });

    this.deps.sessionService
      .summarizeIfNeeded(
        session.id,
        this.deps.configManager.getContextProfile().historyWindowSize,
      )
      .catch((error) => {
        console.warn("[ATLAS] Background summarization error:", error);
      });

    await webview.postMessage({
      type: "edicaoCodigoConcluida",
      sessionId: session.id,
      generationId,
    });

    await webview.postMessage({
      type: "sessoesAtualizadas",
      value: this.deps.sessionService.listSessions(),
    });

    await this.notifyResponseCompletedIfAway(session);
  }

  private async getCodeEditRagContext(
    query: string,
    settings: AtlasRagSettings,
    contextProfile: AtlasContextProfileSettings,
    ragDestinationAllowed: boolean,
    signal: AbortSignal,
  ): Promise<string[]> {
    if (
      settings.enabled !== true ||
      settings.useInCodeEditing !== true ||
      contextProfile.includeRagContext !== true ||
      !ragDestinationAllowed
    ) {
      return [];
    }

    try {
      const retrieval = await this.deps.getRagContext(query, signal);
      return retrieval.context;
    } catch (error) {
      if (AtlasInferenceService.isAbortError(error) || signal.aborted) {
        throw error;
      }

      console.warn(
        "[ATLAS RAG] Recuperação indisponível para edição aplicada; continuando sem RAG:",
        error,
      );
      return [];
    }
  }

  private limitEditorContext(
    editorContext: AtlasEditorContext | null,
    maxCharacters: number,
  ): AtlasEditorContext | null {
    if (!editorContext || editorContext.code.length <= maxCharacters) {
      return editorContext;
    }

    const firstLine =
      editorContext.source === "selection"
        ? (editorContext.selection?.startLine ?? 1)
        : 1;
    const truncated = truncateCodeContext(
      editorContext.code, maxCharacters, firstLine,
    );

    return {
      ...editorContext,
      code: truncated.code,
      truncation: {
        originalCharacters: editorContext.code.length,
        maxCharacters,
        segments: truncated.segments,
      },
    };
  }

  private async getArchitectureRagSymbolStartLines(
    editorContext: AtlasEditorContext,
  ): Promise<number[]> {
    if (editorContext.source !== "document") {
      return [];
    }

    try {
      const symbols = await vscode.commands.executeCommand<
        vscode.DocumentSymbol[] | vscode.SymbolInformation[] | undefined
      >("vscode.executeDocumentSymbolProvider", editorContext.document.uri);
      const lines: number[] = [];
      const addSymbol = (symbol: vscode.DocumentSymbol): void => {
        lines.push(symbol.range.start.line + 1);
        symbol.children.forEach(addSymbol);
      };

      for (const symbol of symbols ?? []) {
        if ("children" in symbol) {
          addSymbol(symbol);
        } else if (
          symbol.location.uri.toString() ===
          editorContext.document.uri.toString()
        ) {
          lines.push(symbol.location.range.start.line + 1);
        }
      }

      return lines;
    } catch (error) {
      console.warn(
        "[ATLAS RAG] Símbolos do editor indisponíveis; dividindo as consultas por linhas:",
        error,
      );
      return [];
    }
  }

  public serializeActiveGenerations(): ActiveGenerationPayload[] {
    return [...this.activeResponses.values()].map((snapshot) => ({
      sessionId: snapshot.sessionId,
      userContent: snapshot.userContent,
      partialContent: snapshot.partialContent,
      isStreaming: snapshot.isStreaming,
      generationId: snapshot.generationId,
      forcedMode: snapshot.forcedMode,
    }));
  }

  private findActiveResponse(
    target: GenerationTarget,
  ): ActiveResponseSnapshot | null {
    if (target.sessionId) {
      const snapshot = this.activeResponses.get(target.sessionId) ?? null;

      return snapshot &&
        (!target.generationId || snapshot.generationId === target.generationId)
        ? snapshot
        : null;
    }

    if (target.generationId) {
      return (
        [...this.activeResponses.values()].find(
          (snapshot) => snapshot.generationId === target.generationId,
        ) ?? null
      );
    }

    const activeSessionId = this.deps.sessionService.getActiveSessionId();
    return activeSessionId
      ? this.activeResponses.get(activeSessionId) ?? null
      : null;
  }

  private async notifyResponseCompletedIfAway(
    session: AtlasSession,
  ): Promise<void> {
    if (this.isViewingChatSession(session.id)) {
      return;
    }

    const title = session.title?.trim() || "chat";
    const action = await vscode.window.showInformationMessage(
      `ATLAS: resposta concluída em "${title}".`,
      "Abrir chat",
    );

    if (action === "Abrir chat") {
      await this.deps.focusChatView();
    }
  }

  private buildResponseMetadata(
    mode: string,
    response: Awaited<ReturnType<AtlasInferenceService["sendChat"]>>,
  ) {
    return {
      mode,
      providerId: response.providerId,
      providerKind: response.providerKind,
      modelId: response.modelId,
      finishReason: response.finishReason,
      usage: response.usage,
      createdAt: response.createdAt,
    };
  }

  private buildAssistantMetadata(
    mode: AtlasPromptMode,
    sessionId: string,
    generationId: string | undefined,
    ragSources: RagContextSource[],
    rawEditorContext: AtlasEditorContext | null,
  ) {
    const refactorContext =
      this.deps.configManager.isRefactoringEnabled() &&
      mode === "architectural-analysis" &&
      rawEditorContext
        ? AtlasCodeEditController.buildRefactorMetadata(rawEditorContext)
        : undefined;

    return {
      mode,
      sessionId,
      generationId,
      ragSources: this.deps.configManager.getConfig().rag.showSources
        ? ragSources
        : [],
      refactorable: Boolean(refactorContext),
      refactorContext,
    };
  }

  private isRagDestinationAllowed(
    settings: AtlasRagSettings,
    usesLocalEngine: boolean,
  ): boolean {
    if (usesLocalEngine) {
      return settings.allowLocalContext !== false;
    }

    return settings.offlineOnly !== true && settings.allowCloudContext === true;
  }

  private getPromptContextProfile(
    contextProfile: AtlasContextProfileSettings,
    settings: AtlasRagSettings,
    ragDestinationAllowed: boolean,
  ): AtlasContextProfileSettings {
    if (
      !ragDestinationAllowed ||
      contextProfile.includeRagContext ||
      contextProfile.mode !== "custom"
    ) {
      return contextProfile;
    }

    return {
      ...contextProfile,
      includeRagContext: settings.enabled === true,
    };
  }

  private throwIfAborted(signal: AbortSignal): void {
    if (!signal.aborted) {
      return;
    }

    const error = new Error("Geração cancelada pelo usuário.");
    error.name = "AbortError";
    throw error;
  }

  private getErrorMessage(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }
}
