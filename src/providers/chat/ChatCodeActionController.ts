import * as vscode from "vscode";
import type { ChatMessage } from "../../interfaces/ApiTypes";
import type { AtlasSession } from "../../interfaces/AtlasHistoryTypes";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import type { AtlasRagSettings } from "../../interfaces/AtlasConfigTypes";
import { AtlasInferenceService } from "../../services/AtlasInferenceService";
import { postError } from "./ChatRouterUtils";

export class ChatCodeActionController {
  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public async handleQuickAnalysis(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const generation = {
      sessionId:
        typeof data.sessionId === "string"
          ? data.sessionId
          : this.deps.sessionService.getActiveSessionId() ?? undefined,
      generationId:
        typeof data.generationId === "string" ? data.generationId : undefined,
    };

    if (!(await this.ensureValidModelSelection(webview, generation))) {
      return;
    }

    await this.deps.executeQuickAnalysis(webview, {
      source: "button",
      ...generation,
    });
  }

  public async handleCodeEditConfirmation(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const target = {
      sessionId:
        typeof data.sessionId === "string" ? data.sessionId : undefined,
      generationId:
        typeof data.generationId === "string" ? data.generationId : undefined,
    };
    const approved = data.approved === true;
    const accepted =
      typeof data.approved === "boolean" &&
      this.deps.resolveCodeEditConfirmation(target, approved);

    await webview.postMessage({
      type: "edicaoCodigoConfirmacaoRecebida",
      sessionId: target.sessionId,
      generationId: target.generationId,
      value: {
        accepted,
        approved,
        message: accepted
          ? approved
            ? "Aplicando alterações..."
            : "Cancelando edição..."
          : "Esta confirmação não está mais disponível.",
      },
    });
  }

  public async handleArchitectureGuidedRefactor(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    let refactorSessionId: string | undefined;
    let generationId: string | undefined;

    try {
      this.deps.configManager.requireResolvedSelectionForCurrentMode();

      if (!this.deps.configManager.isRefactoringEnabled()) {
        throw new Error(
          "A refatoração aplicada está desativada nas configurações do ATLAS.",
        );
      }

      const sessionId =
        typeof data.sessionId === "string" && data.sessionId.trim()
          ? data.sessionId.trim()
          : this.deps.sessionService.getActiveSessionId();
      generationId =
        typeof data.generationId === "string" && data.generationId.trim()
          ? data.generationId.trim()
          : undefined;
      const analysisGenerationId =
        typeof data.analysisGenerationId === "string" &&
          data.analysisGenerationId.trim()
          ? data.analysisGenerationId.trim()
          : undefined;

      if (!sessionId) {
        throw new Error("Nenhuma sessão ativa encontrada para refatoração.");
      }

      refactorSessionId = sessionId;

      const session = this.deps.sessionService.getSession(sessionId);

      if (!session) {
        throw new Error(`Sessão "${sessionId}" não encontrada.`);
      }

      const analysisMessage = this.findRefactorableArchitecturalMessage(
        session,
        analysisGenerationId,
      );

      if (!analysisMessage?.metadata?.refactorContext) {
        throw new Error(
          "Não foi possível localizar a análise arquitetural usada como base.",
        );
      }

      const userMessage =
        "Refatorar com base na análise arquitetural anterior.";
      const ragContext = await this.getCodeEditRagContext(
        analysisMessage.content,
      );
      const result = await this.deps.executeArchitectureGuidedEdit(webview, {
        sessionId,
        generationId,
        analysisContent: analysisMessage.content,
        refactorMetadata: analysisMessage.metadata.refactorContext,
        ragContext,
      });

      if (!result.approved) {
        await webview.postMessage({
          type: "edicaoCodigoCancelada",
          sessionId,
          generationId,
        });
        return;
      }

      const content = this.deps.formatCodeEditResult(result);
      const metadata = {
        mode: "developer-assistant" as const,
        sessionId,
        generationId,
        ragSources: [],
      };

      await this.deps.sessionService.appendMessage(sessionId, {
        role: "user",
        content: userMessage,
      });

      await this.deps.sessionService.appendMessage(sessionId, {
        role: "assistant",
        content,
        metadata,
      });

      await webview.postMessage({
        type: "novaResposta",
        sessionId,
        generationId,
        value: content,
        metadata,
      });

      await webview.postMessage({
        type: "sessoesAtualizadas",
        value: this.deps.sessionService.listSessions(),
      });
    } catch (error) {
      if (AtlasInferenceService.isAbortError(error)) {
        await webview.postMessage({
          type: "geracaoCancelada",
          sessionId: refactorSessionId,
          generationId,
        });
        return;
      }

      await postError(
        webview,
        error,
        "Erro ao aplicar refatoração arquitetural.",
        {
          sessionId: refactorSessionId,
          generationId,
        },
      );
    }
  }

  private findRefactorableArchitecturalMessage(
    session: AtlasSession,
    generationId?: string,
  ): ChatMessage | null {
    const assistantMessages = session.messages
      .filter((message) => {
        return (
          message.role === "assistant" &&
          message.metadata?.mode === "architectural-analysis" &&
          message.metadata.refactorable === true &&
          Boolean(message.metadata.refactorContext)
        );
      })
      .reverse();

    if (!generationId) {
      return assistantMessages[0] ?? null;
    }

    return (
      assistantMessages.find(
        (message) => message.metadata?.generationId === generationId,
      ) ?? null
    );
  }

  private async getCodeEditRagContext(query: string): Promise<string[]> {
    const settings = this.deps.configManager.getSection("rag");
    const contextProfile = this.deps.configManager.getContextProfile();
    const usesLocalEngine = this.deps.configManager.isLocalMode();
    const ragDestinationAllowed = this.isRagDestinationAllowed(
      settings,
      usesLocalEngine,
    );

    if (
      settings.enabled !== true ||
      settings.useInCodeEditing !== true ||
      contextProfile.includeRagContext !== true ||
      !ragDestinationAllowed
    ) {
      return [];
    }

    try {
      const retrieval = await this.deps.getRagContext(query);
      return retrieval.context;
    } catch (error) {
      console.warn(
        "[ATLAS RAG] Recuperação indisponível para refatoração aplicada; continuando sem RAG:",
        error,
      );
      return [];
    }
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

  private async ensureValidModelSelection(
    webview: vscode.Webview,
    generation?: {
      sessionId?: string;
      generationId?: string;
    },
  ): Promise<boolean> {
    try {
      this.deps.configManager.requireResolvedSelectionForCurrentMode();
      return true;
    } catch (error) {
      await postError(
        webview,
        error,
        "Selecione um modelo válido antes de continuar.",
        generation,
      );
      return false;
    }
  }
}
