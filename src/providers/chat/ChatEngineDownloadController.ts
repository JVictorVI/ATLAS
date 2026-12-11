import * as vscode from "vscode";
import * as path from "path";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import type {
  ChatEngineState,
  ConfiguredEngineDownloadStatus,
  ConfiguredEngineUpdateStatus,
} from "./ChatEngineState";
import { ChatSettingsPresenter } from "./ChatSettingsPresenter";
import { getErrorMessage, formatLocalEngineType } from "./ChatRouterUtils";

export class ChatEngineDownloadController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly engineState: ChatEngineState,
    private readonly presenter: ChatSettingsPresenter,
  ) {}

  public async handleDownloadConfiguredEngineRequest(
    webview: vscode.Webview,
  ): Promise<void> {
    await this.runConfiguredEngineOperationRequest(webview, "download");
  }

  private async runConfiguredEngineOperationRequest(
    webview: vscode.Webview,
    operation: "download" | "update",
  ): Promise<void> {
    if (this.engineState.configuredEngineDownloadPromise) {
      if (this.engineState.configuredEngineDownloadStatus) {
        await webview.postMessage({
          type: "downloadEngineConfiguradaStatus",
          value: this.engineState.configuredEngineDownloadStatus,
        });
      }
      return;
    }

    const controller = new AbortController();
    this.engineState.configuredEngineDownloadController = controller;
    const downloadPromise = this.runConfiguredEngineOperation(
      webview,
      controller,
      operation,
    );
    this.engineState.configuredEngineDownloadPromise = downloadPromise;

    try {
      await downloadPromise;
    } finally {
      if (this.engineState.configuredEngineDownloadPromise === downloadPromise) {
        this.engineState.configuredEngineDownloadPromise = null;
        this.engineState.configuredEngineDownloadController = null;
      }
    }
  }

  private async runConfiguredEngineOperation(
    webview: vscode.Webview,
    controller: AbortController,
    operation: "download" | "update",
  ): Promise<void> {
    const enginesDir = this.deps.getLocalEnginesDir();
    const isUpdate = operation === "update";

    try {
      await this.postConfiguredEngineDownloadStatus(webview, {
        engineType: this.engineState.getConfiguredLocalEngineType(),
        enginesDir,
        operation,
        loading: true,
        done: false,
        message: isUpdate
          ? "Preparando a atualização da engine..."
          : "Verificando a engine selecionada...",
      });

      const executeOperation = isUpdate
        ? this.deps.updateConfiguredLlamaEngine
        : this.deps.downloadConfiguredLlamaEngine;

      await executeOperation(
        (message) => {
          void this.postConfiguredEngineDownloadStatus(webview, {
            engineType: this.engineState.getConfiguredLocalEngineType(),
            enginesDir,
            operation,
            loading: true,
            done: false,
            canceling: controller.signal.aborted,
            message: controller.signal.aborted
              ? isUpdate
                ? "Cancelando atualização..."
                : "Cancelando download..."
              : message,
          });
        },
        controller.signal,
      );

      await this.postConfiguredEngineDownloadStatus(webview, {
        engineType: this.engineState.getConfiguredLocalEngineType(),
        enginesDir,
        operation,
        loading: false,
        done: true,
        message: isUpdate
          ? "Engine atualizada e pronta para uso."
          : "Engine selecionada pronta para uso.",
      });

      await webview.postMessage({
        type: "configuracoesAtlasCarregadas",
        value: this.presenter.getAtlasSettingsPayload(),
      });

      vscode.window.showInformationMessage(
        isUpdate
          ? "ATLAS: engine atualizada e pronta para uso."
          : "ATLAS: engine selecionada pronta para uso.",
      );

      if (isUpdate) {
        this.engineState.availableConfiguredEngineUpdate = null;
        await this.postConfiguredEngineUpdateStatus(webview, {
          checking: false,
          updateAvailable: false,
          message: "Engine atualizada para a versão mais recente.",
        });
      }
    } catch (error) {
      if (controller.signal.aborted) {
        await this.postConfiguredEngineDownloadStatus(webview, {
          engineType: this.engineState.getConfiguredLocalEngineType(),
          enginesDir,
          operation,
          loading: false,
          done: true,
          canceled: true,
          message: isUpdate
            ? "Atualização cancelada. A versão anterior foi mantida."
            : "Download cancelado.",
        });

        await webview.postMessage({
          type: "configuracoesAtlasCarregadas",
          value: this.presenter.getAtlasSettingsPayload(),
        });

        vscode.window.showInformationMessage(
          isUpdate
            ? "ATLAS: atualização cancelada; a versão anterior da engine foi mantida."
            : "ATLAS: download da engine cancelado.",
        );

        if (isUpdate) {
          this.engineState.availableConfiguredEngineUpdate = {
            engineType: this.engineState.getConfiguredLocalEngineType(),
            enginesDir,
          };
          await this.postConfiguredEngineUpdateStatus(webview, {
            checking: false,
            updateAvailable: true,
            message: "Atualização cancelada. A versão anterior foi mantida.",
          });
        }
        return;
      }

      const message = getErrorMessage(
        error,
        isUpdate
          ? "Erro ao atualizar a engine selecionada."
          : "Erro ao baixar a engine selecionada.",
      );

      await this.postConfiguredEngineDownloadStatus(webview, {
        engineType: this.engineState.getConfiguredLocalEngineType(),
        enginesDir,
        operation,
        loading: false,
        done: true,
        error: true,
        message,
      });

      vscode.window.showErrorMessage(`ATLAS: ${message}`);

      if (isUpdate) {
        this.engineState.availableConfiguredEngineUpdate = {
          engineType: this.engineState.getConfiguredLocalEngineType(),
          enginesDir,
        };
        await this.postConfiguredEngineUpdateStatus(webview, {
          checking: false,
          error: true,
          updateAvailable: true,
          message,
        });
      }
    }
  }

  public async handleCheckConfiguredEngineUpdate(
    webview: vscode.Webview,
  ): Promise<void> {
    if (this.engineState.configuredEngineUpdateCheckPromise) {
      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: true,
        message: "A consulta de atualizações já está em andamento...",
      });
      return;
    }

    const checkPromise = this.runConfiguredEngineUpdateCheck(webview);
    this.engineState.configuredEngineUpdateCheckPromise = checkPromise;

    try {
      await checkPromise;
    } finally {
      if (this.engineState.configuredEngineUpdateCheckPromise === checkPromise) {
        this.engineState.configuredEngineUpdateCheckPromise = null;
      }
    }
  }

  public async handleUpdateConfiguredEngineRequest(
    webview: vscode.Webview,
  ): Promise<void> {
    const availableUpdate = this.engineState.availableConfiguredEngineUpdate;
    const currentEngineType = this.engineState.getConfiguredLocalEngineType();
    const currentEnginesDir = this.deps.getLocalEnginesDir();

    if (
      !availableUpdate ||
      availableUpdate.engineType !== currentEngineType ||
      path.resolve(availableUpdate.enginesDir) !== path.resolve(currentEnginesDir)
    ) {
      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: false,
        error: true,
        updateAvailable: false,
        message:
          "Procure atualizações novamente antes de iniciar a instalação.",
      });
      return;
    }

    if (this.engineState.configuredEngineUpdateCheckPromise) {
      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: true,
        updateAvailable: true,
        message: "Aguarde a consulta de atualizações terminar.",
      });
      return;
    }

    if (this.engineState.configuredEngineDownloadPromise) {
      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: false,
        updateAvailable: true,
        message:
          "Aguarde o download ou a atualização em andamento terminar.",
      });
      if (this.engineState.configuredEngineDownloadStatus) {
        await webview.postMessage({
          type: "downloadEngineConfiguradaStatus",
          value: this.engineState.configuredEngineDownloadStatus,
        });
      }
      return;
    }

    this.engineState.availableConfiguredEngineUpdate = null;
    await this.postConfiguredEngineUpdateStatus(webview, {
      checking: false,
      updateAvailable: false,
      message: "Iniciando atualização da engine...",
    });
    this.deps.stopLocalEngine({ force: true });
    await this.runConfiguredEngineOperationRequest(webview, "update");
  }

  private async runConfiguredEngineUpdateCheck(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      if (this.engineState.configuredEngineDownloadPromise) {
        throw new Error(
          "Aguarde o download ou a atualização em andamento terminar.",
        );
      }

      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: true,
        message: "Procurando atualizações da engine...",
      });
      this.engineState.availableConfiguredEngineUpdate = null;

      const result = await this.deps.checkConfiguredLlamaEngineUpdate();

      if (result.engineType !== this.engineState.getConfiguredLocalEngineType()) {
        await this.postConfiguredEngineUpdateStatus(webview, {
          checking: false,
          message:
            "O modo de processamento mudou durante a consulta. Procure atualizações novamente.",
        });
        return;
      }

      if (!result.installed) {
        await this.postConfiguredEngineUpdateStatus(webview, {
          checking: false,
          updateAvailable: false,
          message: `A engine ${formatLocalEngineType(result.engineType)} ainda não está instalada.`,
        });
        return;
      }

      if (!result.managed) {
        await this.postConfiguredEngineUpdateStatus(webview, {
          checking: false,
          updateAvailable: false,
          message:
            "A engine usa um executável personalizado e deve ser atualizada manualmente.",
        });
        return;
      }

      if (!result.updateAvailable) {
        await this.postConfiguredEngineUpdateStatus(webview, {
          checking: false,
          updateAvailable: false,
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion,
          message: `A engine já está na versão mais recente (${result.latestVersion}).`,
        });
        return;
      }

      const versionMessage = result.currentVersion
        ? `Atualização encontrada: ${result.currentVersion} → ${result.latestVersion}.`
        : `A versão instalada não estava registrada. Versão mais recente encontrada: ${result.latestVersion}.`;

      this.engineState.availableConfiguredEngineUpdate = {
        engineType: result.engineType,
        enginesDir: this.deps.getLocalEnginesDir(),
      };
      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: false,
        updateAvailable: true,
        currentVersion: result.currentVersion,
        latestVersion: result.latestVersion,
        message: versionMessage,
      });
    } catch (error) {
      const message = getErrorMessage(
        error,
        "Não foi possível procurar atualizações da engine.",
      );

      await this.postConfiguredEngineUpdateStatus(webview, {
        checking: false,
        error: true,
        message,
      });
      vscode.window.showErrorMessage(`ATLAS: ${message}`);
    }
  }

  private async postConfiguredEngineUpdateStatus(
    webview: vscode.Webview,
    status: ConfiguredEngineUpdateStatus,
  ): Promise<void> {
    await webview.postMessage({
      type: "atualizacaoEngineStatus",
      value: status,
    });
  }

  private async postConfiguredEngineDownloadStatus(
    webview: vscode.Webview,
    status: ConfiguredEngineDownloadStatus,
  ): Promise<void> {
    this.engineState.configuredEngineDownloadStatus = status;
    await webview.postMessage({
      type: "downloadEngineConfiguradaStatus",
      value: status,
    });
  }

  public async handleCancelConfiguredEngineDownload(
    webview: vscode.Webview,
  ): Promise<void> {
    const controller = this.engineState.configuredEngineDownloadController;
    const currentStatus = this.engineState.configuredEngineDownloadStatus;

    if (
      !controller ||
      controller.signal.aborted ||
      currentStatus?.loading !== true
    ) {
      if (currentStatus) {
        await webview.postMessage({
          type: "downloadEngineConfiguradaStatus",
          value: currentStatus,
        });
      }
      return;
    }

    controller.abort();

    await this.postConfiguredEngineDownloadStatus(webview, {
      engineType:
        currentStatus?.engineType ?? this.engineState.getConfiguredLocalEngineType(),
      enginesDir: currentStatus?.enginesDir ?? this.deps.getLocalEnginesDir(),
      loading: true,
      done: false,
      canceling: true,
      message:
        currentStatus.operation === "update"
          ? "Cancelando atualização..."
          : "Cancelando download...",
    });
  }
}
