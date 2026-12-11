import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { getErrorMessage } from "./ChatRouterUtils";

export class ChatHuggingFaceController {
  private readonly activeHuggingFaceDownloads = new Map<
    string,
    {
      modelId: string;
      fileName: string;
      modelName: string;
      format: "GGUF" | "ONNX";
      controller: AbortController;
      state: "preparando" | "baixando" | "cancelando";
      percent: number;
      downloadedBytes: number;
      totalBytes: number;
      currentFileName: string;
      fileIndex: number;
      totalFiles: number;
    }
  >();
  private readonly downloadStatusThrottle: {
    timer: ReturnType<typeof setTimeout> | null;
    lastSentAt: number;
  } = { timer: null, lastSentAt: 0 };
  private static readonly DOWNLOAD_STATUS_THROTTLE_MS = 250;

  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public async handleSearchHuggingFaceModels(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const requestId =
      typeof data.requestId === "string" || typeof data.requestId === "number"
        ? String(data.requestId)
        : "";
    const query = typeof data.query === "string" ? data.query : "";
    const modelFilter =
      data.modelFilter === "llm" || data.modelFilter === "embedding"
        ? data.modelFilter
        : "all";
    const offset = Number.isFinite(Number(data.offset))
      ? Math.max(0, Math.floor(Number(data.offset)))
      : 0;
    const limit = Number.isFinite(Number(data.limit))
      ? Math.min(Math.max(1, Math.floor(Number(data.limit))), 50)
      : 25;

    try {
      const searchResult = await this.deps.searchHuggingFaceModels(
        query,
        modelFilter,
        offset,
        limit,
      );

      await webview.postMessage({
        type: "modelosHuggingFaceEncontrados",
        value: {
          query,
          modelFilter,
          requestId,
          models: searchResult.models,
          pagination: {
            offset: searchResult.offset,
            limit: searchResult.limit,
            hasNextPage: searchResult.hasNextPage,
          },
        },
      });
    } catch (error) {
      await webview.postMessage({
        type: "erro",
        value: {
          source: "huggingFaceSearch",
          query,
          modelFilter,
          requestId,
          offset,
          limit,
          message: getErrorMessage(
            error,
            "Erro ao buscar modelos no Hugging Face.",
          ),
        },
      });
    }
  }

  public async handleGetHuggingFaceModelDetails(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const modelId = typeof data.modelId === "string" ? data.modelId : "";

      if (!modelId) {
        throw new Error("Modelo Hugging Face inválido.");
      }

      const model = await this.deps.getHuggingFaceModelDetails(modelId);

      await webview.postMessage({
        type: "modeloHuggingFaceDetalhado",
        value: { model },
      });
    } catch (error) {
      await webview.postMessage({
        type: "erro",
        value: getErrorMessage(
          error,
          "Erro ao carregar detalhes do modelo do Hugging Face.",
        ),
      });
    }
  }

  public async handleDownloadHuggingFaceModel(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    let downloadContext:
      | {
        modelId: string;
        fileName: string;
        modelName: string;
        format: "GGUF" | "ONNX";
        controller: AbortController;
        state: "preparando" | "baixando" | "cancelando";
        percent: number;
        downloadedBytes: number;
        totalBytes: number;
        currentFileName: string;
        fileIndex: number;
        totalFiles: number;
      }
      | null = null;

    try {
      const modelId = typeof data.modelId === "string" ? data.modelId : "";
      const fileName = typeof data.fileName === "string" ? data.fileName : "";

      if (!modelId || !fileName) {
        throw new Error("Modelo ou arquivo inválido.");
      }

      const modelName =
        typeof data.modelName === "string" && data.modelName.trim()
          ? data.modelName.trim()
          : fileName;
      const format: "GGUF" | "ONNX" = data.format === "ONNX" ? "ONNX" : "GGUF";

      const downloadKey = this.getHuggingFaceDownloadKey(modelId, fileName);

      if (this.activeHuggingFaceDownloads.has(downloadKey)) {
        await this.sendHuggingFaceDownloadStatus();
        vscode.window.showWarningMessage(
          "ATLAS: este download de modelo já está em andamento.",
        );
        return;
      }

      if (this.hasActiveEmbeddingDownloadForModel(modelId, fileName)) {
        await this.sendHuggingFaceDownloadStatus();
        vscode.window.showWarningMessage(
          "ATLAS: já existe um download de variante deste embedding em andamento.",
        );
        return;
      }

      downloadContext = {
        modelId,
        fileName,
        modelName,
        format,
        controller: new AbortController(),
        state: "preparando",
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        currentFileName: fileName,
        fileIndex: 1,
        totalFiles: 1,
      };
      this.activeHuggingFaceDownloads.set(downloadKey, downloadContext);
      await this.sendHuggingFaceDownloadStatus();

      const activeDownloadContext = downloadContext;
      const downloadResult = await this.deps.downloadHuggingFaceModel(
        modelId,
        fileName,
        modelName,
        (progress) => {
          const isFirstUpdate = activeDownloadContext.state === "preparando";

          activeDownloadContext.state =
            activeDownloadContext.state === "cancelando"
              ? "cancelando"
              : "baixando";
          activeDownloadContext.percent = progress.percent;
          activeDownloadContext.downloadedBytes = progress.downloadedBytes;
          activeDownloadContext.totalBytes = progress.totalBytes;
          activeDownloadContext.currentFileName = progress.fileName;
          activeDownloadContext.fileIndex = progress.fileIndex;
          activeDownloadContext.totalFiles = progress.totalFiles;

          if (isFirstUpdate) {
            void this.sendHuggingFaceDownloadStatus();
          } else {
            this.scheduleHuggingFaceDownloadStatusUpdate();
          }
        },
        downloadContext.controller.signal,
      );

      this.activeHuggingFaceDownloads.delete(downloadKey);

      this.deps.broadcastMessage({
        type: "downloadModeloHuggingFaceConcluido",
        value: {
          modelId,
          fileName,
          targetPath: downloadResult.targetPath,
          format: downloadResult.format,
        },
      });
      await this.sendHuggingFaceDownloadStatus();

      this.deps.sendModelsToWebview(webview);
      const action = await vscode.window.showInformationMessage(
        `Download de ${modelName} concluído.`,
        "Ver downloads",
      );

      if (action === "Ver downloads") {
        await this.deps.openSidebarRepository(true);
      }
    } catch (error) {
      if (downloadContext) {
        this.activeHuggingFaceDownloads.delete(
          this.getHuggingFaceDownloadKey(
            downloadContext.modelId,
            downloadContext.fileName,
          ),
        );
      }

      if (
        error instanceof Error &&
        error.message.toLowerCase().includes("download cancelado")
      ) {
        this.deps.broadcastMessage({
          type: "downloadModeloHuggingFaceConcluido",
          value: {
            modelId: downloadContext?.modelId ?? "",
            fileName: downloadContext?.fileName ?? "",
            canceled: true,
          },
        });
        await this.sendHuggingFaceDownloadStatus();

        vscode.window.showInformationMessage("Download do modelo cancelado.");
        return;
      }

      const message = getErrorMessage(
        error,
        "Erro ao baixar modelo do Hugging Face.",
      );

      this.deps.broadcastMessage({
        type: "downloadModeloHuggingFaceConcluido",
        value: {
          modelId: downloadContext?.modelId ?? "",
          fileName: downloadContext?.fileName ?? "",
          error: message,
        },
      });
      await this.sendHuggingFaceDownloadStatus();
      vscode.window.showErrorMessage(`ATLAS: ${message}`);
    }
  }

  public async handleCancelHuggingFaceModelDownload(data: any): Promise<void> {
    const modelId = typeof data.modelId === "string" ? data.modelId : "";
    const fileName = typeof data.fileName === "string" ? data.fileName : "";
    const activeDownload =
      modelId && fileName
        ? this.activeHuggingFaceDownloads.get(
          this.getHuggingFaceDownloadKey(modelId, fileName),
        )
        : null;

    if (!activeDownload) {
      await this.sendHuggingFaceDownloadStatus();
      return;
    }

    activeDownload.state = "cancelando";
    await this.sendHuggingFaceDownloadStatus();
    activeDownload.controller.abort();
  }

  private scheduleHuggingFaceDownloadStatusUpdate(): void {
    const now = Date.now();
    const elapsed = now - this.downloadStatusThrottle.lastSentAt;

    if (elapsed >= ChatHuggingFaceController.DOWNLOAD_STATUS_THROTTLE_MS) {
      this.downloadStatusThrottle.lastSentAt = now;
      void this.sendHuggingFaceDownloadStatus();
      return;
    }

    if (this.downloadStatusThrottle.timer) {
      return;
    }

    this.downloadStatusThrottle.timer = setTimeout(() => {
      this.downloadStatusThrottle.timer = null;
      this.downloadStatusThrottle.lastSentAt = Date.now();
      void this.sendHuggingFaceDownloadStatus();
    }, ChatHuggingFaceController.DOWNLOAD_STATUS_THROTTLE_MS - elapsed);
  }

  public async sendHuggingFaceDownloadStatus(): Promise<void> {
    this.downloadStatusThrottle.lastSentAt = Date.now();

    const downloads = Array.from(this.activeHuggingFaceDownloads.values()).map(
      (download) => ({
        modelId: download.modelId,
        fileName: download.fileName,
        modelName: download.modelName,
        format: download.format,
        state: download.state,
        percent: download.percent,
        downloadedBytes: download.downloadedBytes,
        totalBytes: download.totalBytes,
        currentFileName: download.currentFileName,
        fileIndex: download.fileIndex,
        totalFiles: download.totalFiles,
      }),
    );
    const firstDownload = downloads[0];

    this.deps.broadcastMessage({
      type: "statusDownloadModeloHuggingFace",
      value: firstDownload
        ? {
          downloading: true,
          modelId: firstDownload.modelId,
          fileName: firstDownload.fileName,
          downloads,
        }
        : {
          downloading: false,
          modelId: "",
          fileName: "",
          downloads,
        },
    });
  }

  private getHuggingFaceDownloadKey(modelId: string, fileName: string): string {
    return `${modelId}\n${fileName}`;
  }

  private hasActiveEmbeddingDownloadForModel(
    modelId: string,
    fileName: string,
  ): boolean {
    if (!fileName.toLowerCase().endsWith(".onnx")) {
      return false;
    }

    return Array.from(this.activeHuggingFaceDownloads.values()).some(
      (download) =>
        download.modelId === modelId &&
        download.fileName.toLowerCase().endsWith(".onnx"),
    );
  }

  public async handleOpenHuggingFaceFile(data: any): Promise<void> {
    const url = typeof data.url === "string" ? data.url : "";

    if (!url.startsWith("https://huggingface.co/")) {
      throw new Error("URL do Hugging Face inválida.");
    }

    await vscode.env.openExternal(vscode.Uri.parse(url));
  }
}
