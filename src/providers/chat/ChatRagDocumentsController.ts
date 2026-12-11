import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { AtlasExternalDocumentParser } from "../../services/AtlasExternalDocumentParser";
import { postError } from "./ChatRouterUtils";
import { ChatRagIndexingState } from "./ChatRagIndexingState";

export class ChatRagDocumentsController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly indexingState: ChatRagIndexingState,
  ) {}

  public async handleAddExternalRagDocuments(
    webview: vscode.Webview,
  ): Promise<void> {
    let controller: AbortController | null = null;

    try {
      const supportedExtensions =
        AtlasExternalDocumentParser.getSupportedExtensions().map((extension) =>
          extension.replace(/^\./, ""),
        );
      const selection = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: true,
        filters: {
          "Documentos suportados": supportedExtensions,
          "Todos os arquivos": ["*"],
        },
        openLabel: "Adicionar ao RAG",
        title: "Selecione materiais complementares para o RAG",
      });

      if (!selection?.length) {
        await webview.postMessage({
          type: "documentosExternosRagAtualizados",
          value: {
            cancelled: true,
            documents: this.deps.listExternalRagDocuments(),
            importedCount: 0,
            skipped: [],
          },
        });
        return;
      }

      controller = new AbortController();
      const activeController = controller;
      this.indexingState.ragExternalDocumentsController = controller;
      const result = await this.deps.addExternalRagDocuments(
        selection,
        async (importProgress) => {
          await webview.postMessage({
            type: "progressoIndexacaoDocumentoExternoRag",
            value: importProgress,
          });
        },
        activeController.signal,
      );

      await webview.postMessage({
        type: "documentosExternosRagAtualizados",
        value: {
          documents: result.documents,
          importedCount: result.imported.length,
          skipped: result.skipped,
        },
      });
    } catch (error) {
      if (controller?.signal.aborted) {
        await webview.postMessage({
          type: "documentosExternosRagAtualizados",
          value: {
            cancelled: true,
            documents: this.deps.listExternalRagDocuments(),
            importedCount: 0,
            skipped: [],
          },
        });
        return;
      }

      await postError(
        webview,
        error,
        "Não foi possível adicionar materiais complementares ao RAG.",
      );
    } finally {
      if (this.indexingState.ragExternalDocumentsController === controller) {
        this.indexingState.ragExternalDocumentsController = null;
      }
    }
  }

  public async handleCancelExternalRagDocuments(
    webview: vscode.Webview,
  ): Promise<void> {
    const controller = this.indexingState.ragExternalDocumentsController;

    if (!controller || controller.signal.aborted) {
      await webview.postMessage({
        type: "cancelamentoIndexacaoDocumentoExternoRagIndisponivel",
      });
      return;
    }

    controller.abort();
  }

  public async handleDeleteExternalRagDocument(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const sourceId = typeof data.sourceId === "string" ? data.sourceId : "";

      if (!sourceId) {
        throw new Error("Material complementar RAG inválido.");
      }

      const answer = await vscode.window.showWarningMessage(
        "Deseja excluir este material complementar do RAG?",
        { modal: true },
        "Excluir",
      );

      if (answer !== "Excluir") {
        await webview.postMessage({
          type: "documentosExternosRagAtualizados",
          value: {
            cancelled: true,
            documents: this.deps.listExternalRagDocuments(),
            importedCount: 0,
            skipped: [],
          },
        });
        return;
      }

      const documents = await this.deps.deleteExternalRagDocument(sourceId);

      await webview.postMessage({
        type: "documentosExternosRagAtualizados",
        value: {
          documents,
          deleted: true,
          importedCount: 0,
          skipped: [],
        },
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível excluir o material complementar.",
      );
    }
  }

  public async handleClearExternalRagDocuments(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const answer = await vscode.window.showWarningMessage(
        "Deseja remover todos os materiais complementares deste workspace do RAG?",
        { modal: true },
        "Remover todos",
      );

      if (answer !== "Remover todos") {
        await webview.postMessage({
          type: "documentosExternosRagAtualizados",
          value: {
            cancelled: true,
            documents: this.deps.listExternalRagDocuments(),
            importedCount: 0,
            skipped: [],
          },
        });
        return;
      }

      const documents = await this.deps.clearExternalRagDocuments();

      await webview.postMessage({
        type: "documentosExternosRagAtualizados",
        value: {
          documents,
          deletedAll: true,
          importedCount: 0,
          skipped: [],
        },
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível remover os materiais complementares.",
      );
    }
  }
}
