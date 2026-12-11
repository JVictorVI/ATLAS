import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { ChatRagStateService } from "./ChatRagStateService";
import { postError, normalizeEmbeddingModelId } from "./ChatRouterUtils";

export class ChatRagEmbeddingController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly ragState: ChatRagStateService,
  ) {}

  public async handleSelectRagEmbeddingModelsFolder(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const selected = await vscode.window.showOpenDialog({
        title: "Selecionar pasta de modelos de embeddings",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: vscode.Uri.file(this.deps.getRagEmbeddingModelsDir()),
        openLabel: "Usar esta pasta",
      });

      const folder = selected?.[0]?.fsPath;

      if (!folder) {
        return;
      }

      const current = this.deps.configManager.getSection("rag");
      let config = this.deps.configManager.updateRagSettings({
        embeddingModelsDir: folder,
      });
      const models = this.deps.refreshRagEmbeddingModels();
      const currentModelExists = models.some(
        (model) => model.id === current.embeddingModel,
      );

      if (!currentModelExists) {
        const nextModelId = models[0]?.id ?? "";
        config = this.deps.configManager.updateRagSettings({
          embeddingModel: nextModelId,
        });

        if (current.embeddingModel !== nextModelId) {
          this.deps.markRagProjectsOutdated(
            "O modelo de embeddings foi alterado; reindexe o projeto.",
          );
        }
      }

      await webview.postMessage({
        type: "estadoRagCarregado",
        value: this.ragState.getRagStatePayload(
          this.deps.getRagRuntimeStatus(),
          config.rag,
          models,
        ),
      });

      vscode.window.showInformationMessage(
        "ATLAS: pasta de modelos de embeddings atualizada.",
      );
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao selecionar pasta de modelos de embeddings.",
      );
    }
  }

  public async handleOpenRagEmbeddingModelsFolder(): Promise<void> {
    await vscode.commands.executeCommand(
      "revealFileInOS",
      vscode.Uri.file(this.deps.getRagEmbeddingModelsDir()),
    );
  }

  public async handleRefreshRagEmbeddingModels(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const silent = data.silent === true;
      const models = this.deps.refreshRagEmbeddingModels();
      const settings = this.ragState.reconcileRagEmbeddingModelSelection(
        this.deps.configManager.getSection("rag"),
        models,
      );

      await webview.postMessage({
        type: "modelosEmbeddingRagAtualizados",
        value: {
          models,
          modelsDir: this.deps.getRagEmbeddingModelsDir(),
          selectedModelId: settings.embeddingModel,
          silent,
        },
      });

      if (!silent) {
        vscode.window.showInformationMessage(
          "ATLAS: lista de modelos de embeddings atualizada.",
        );
      }
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao atualizar modelos de embeddings.",
      );
    }
  }

  public async handleDownloadDefaultRagEmbeddingModel(
    webview: vscode.Webview,
  ): Promise<void> {
    const controller = new AbortController();

    try {
      const model = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "ATLAS: baixando modelo padrão de embeddings",
          cancellable: true,
        },
        async (progress, token) => {
          token.onCancellationRequested(() => {
            controller.abort();
          });

          return this.deps.downloadDefaultRagEmbeddingModel(
            (downloadProgress) => {
              const status = downloadProgress.skipped
                ? "já disponível"
                : "baixando";
              progress.report({
                message: `${downloadProgress.processedFiles}/${downloadProgress.totalFiles} • ${status}: ${downloadProgress.fileName}`,
              });
            },
            controller.signal,
          );
        },
      );

      const current = this.deps.configManager.getSection("rag");
      const config = this.deps.configManager.updateRagSettings({
        embeddingModel: model.id,
      });
      const models = this.deps.refreshRagEmbeddingModels();

      if (current.embeddingModel !== model.id) {
        this.deps.markRagProjectsOutdated(
          "O modelo de embeddings foi alterado; reindexe o projeto.",
        );
      }

      await webview.postMessage({
        type: "estadoRagCarregado",
        value: this.ragState.getRagStatePayload(
          this.deps.getRagRuntimeStatus(),
          config.rag,
          models,
        ),
      });

      vscode.window.showInformationMessage(
        "ATLAS: modelo padrão de embeddings baixado e selecionado.",
      );
    } catch (error) {
      if (controller.signal.aborted) {
        await webview.postMessage({
          type: "downloadModeloEmbeddingRagCancelado",
        });
        vscode.window.showWarningMessage(
          "ATLAS: download do modelo de embeddings cancelado.",
        );
        return;
      }

      await postError(
        webview,
        error,
        "Erro ao baixar modelo padrão de embeddings.",
      );
    }
  }

  public async handleSelectRagEmbeddingModel(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const modelId = normalizeEmbeddingModelId(data.modelId, "");
      const models = this.deps.refreshRagEmbeddingModels();

      if (!modelId || !models.some((model) => model.id === modelId)) {
        throw new Error("Modelo de embeddings inválido ou não encontrado.");
      }

      const current = this.deps.configManager.getSection("rag");
      const config = this.deps.configManager.updateRagSettings({
        embeddingModel: modelId,
      });

      if (current.embeddingModel !== modelId) {
        this.deps.markRagProjectsOutdated(
          "O modelo de embeddings foi alterado; reindexe o projeto.",
        );
      }

      await webview.postMessage({
        type: "estadoRagCarregado",
        value: this.ragState.getRagStatePayload(
          this.deps.getRagRuntimeStatus(),
          config.rag,
          models,
        ),
      });

      vscode.window.showInformationMessage(
        "ATLAS: modelo de embeddings selecionado.",
      );
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao selecionar modelo de embeddings.",
      );
    }
  }

  public async handleDeleteRagEmbeddingModel(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const modelId = normalizeEmbeddingModelId(data.modelId, "");
      const models = this.deps.refreshRagEmbeddingModels();
      const model = models.find((candidate) => candidate.id === modelId);

      if (!model) {
        throw new Error("Modelo de embeddings inválido ou não encontrado.");
      }

      const bundledWarning =
        model.source === "bundled"
          ? " Este modelo faz parte da instalação da extensão e poderá ser reinstalado em uma atualização."
          : "";
      const confirmation = await vscode.window.showWarningMessage(
        `Deseja excluir o modelo de embeddings "${model.name || model.id}"? Essa ação não poderá ser desfeita.${bundledWarning}`,
        { modal: true },
        "Excluir",
      );

      if (confirmation !== "Excluir") {
        await webview.postMessage({
          type: "modelosEmbeddingRagAtualizados",
          value: {
            models,
            modelsDir: this.deps.getRagEmbeddingModelsDir(),
            selectedModelId:
              this.deps.configManager.getSection("rag").embeddingModel,
            silent: true,
          },
        });
        return;
      }

      let nextModels = this.deps.deleteRagEmbeddingModel(modelId);
      const current = this.deps.configManager.getSection("rag");
      let config = this.deps.configManager.getConfig();

      if (current.embeddingModel === modelId) {
        const nextModelId = nextModels[0]?.id ?? "";
        config = this.deps.configManager.updateRagSettings({
          embeddingModel: nextModelId,
        });
        this.deps.markRagProjectsOutdated(
          "O modelo de embeddings foi alterado; reindexe o projeto.",
        );
        nextModels = this.deps.refreshRagEmbeddingModels();
      }

      await webview.postMessage({
        type: "estadoRagCarregado",
        value: this.ragState.getRagStatePayload(
          this.deps.getRagRuntimeStatus(),
          config.rag,
          nextModels,
        ),
      });
      await webview.postMessage({
        type: "modeloEmbeddingRagExcluido",
      });

      vscode.window.showInformationMessage(
        "ATLAS: modelo de embeddings excluído.",
      );
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao excluir modelo de embeddings.",
      );
    }
  }
}
