import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import type {
  ChatEngineState,
  LocalEngineType,
} from "./ChatEngineState";
import {
  postError,
  getErrorMessage,
  normalizeLocalEngineType,
  parseLocalEngineType,
  formatLocalEngineType,
} from "./ChatRouterUtils";

export class ChatEngineController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly engineState: ChatEngineState,
  ) {}

  public async handleOpenLocalEnginesFolder(): Promise<void> {
    const enginesDir = this.deps.getLocalEnginesDir();
    await vscode.commands.executeCommand(
      "revealFileInOS",
      vscode.Uri.file(enginesDir),
    );
  }

  public async handleCheckConfiguredEngineRequest(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const requestedEngineType = normalizeLocalEngineType(data.engineType);

    await webview.postMessage({
      type: "engineModoExecucaoVerificada",
      value: {
        engineType: requestedEngineType,
        downloaded: this.deps.isLlamaEngineTypeDownloaded(requestedEngineType),
        deletable:
          this.deps.isManagedLlamaEngineTypeDownloaded(requestedEngineType),
        installInfo:
          this.deps.getLlamaEngineInstallInfo()[requestedEngineType],
      },
    });
  }

  public async handleDeleteConfiguredEngineRequest(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const engineType = parseLocalEngineType(data.engineType);

    if (!engineType) {
      await postError(
        webview,
        new Error("Modo de processamento inválido."),
        "Não foi possível excluir a engine.",
      );
      return;
    }

    try {
      if (this.engineState.configuredEngineDownloadPromise) {
        throw new Error(
          "Aguarde o download em andamento terminar antes de excluir uma engine.",
        );
      }

      if (!this.deps.isManagedLlamaEngineTypeDownloaded(engineType)) {
        await this.postEngineModeState(webview, engineType);
        return;
      }

      const confirmation = await vscode.window.showWarningMessage(
        `Deseja excluir a engine ${formatLocalEngineType(engineType)}? Os arquivos instalados desse modo de processamento serão removidos. Essa ação não poderá ser desfeita.`,
        { modal: true },
        "Excluir",
      );

      if (confirmation !== "Excluir") {
        await this.postEngineModeState(webview, engineType);
        return;
      }

      if (engineType === this.engineState.getConfiguredLocalEngineType()) {
        this.deps.stopLocalEngine({ force: true });
      }

      const deleted = this.deps.deleteManagedLlamaEngine(engineType);

      if (
        this.engineState.configuredEngineDownloadStatus?.engineType === engineType
      ) {
        this.engineState.configuredEngineDownloadStatus = null;
      }

      await this.postEngineModeState(webview, engineType);

      if (deleted) {
        vscode.window.showInformationMessage(
          `ATLAS: engine ${formatLocalEngineType(engineType)} excluída.`,
        );
      }
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível excluir a engine.",
      );
      await this.postEngineModeState(webview, engineType);
    }
  }

  private async postEngineModeState(
    webview: vscode.Webview,
    engineType: LocalEngineType,
  ): Promise<void> {
    await webview.postMessage({
      type: "engineModoExecucaoExclusaoFinalizada",
      value: {
        engineType,
        downloaded: this.deps.isLlamaEngineTypeDownloaded(engineType),
        deletable: this.deps.isManagedLlamaEngineTypeDownloaded(engineType),
        installInfo: this.deps.getLlamaEngineInstallInfo()[engineType],
      },
    });
  }

  public async handleStartLocalEngineRequest(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      await webview.postMessage({
        type: "engineControlStatus",
        value: {
          loading: true,
          running: false,
          message: "Iniciando engine...",
        },
      });

      await this.deps.startLocalEngine();

      await webview.postMessage({
        type: "engineControlStatus",
        value: { loading: false, running: true, message: "Engine ativa." },
      });
      this.deps.sendModelsToWebview(webview);
      vscode.window.showInformationMessage("Engine local do ATLAS iniciada.");
    } catch (error) {
      await webview.postMessage({
        type: "engineControlStatus",
        value: { loading: false, running: false },
      });
      await postError(webview, error, "Erro ao iniciar engine local.");
    }
  }

  public async handleSelectLocalEngine(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    const previousEngineType = this.engineState.getConfiguredLocalEngineType();
    const requestedEngineType = parseLocalEngineType(data.engineType);

    try {
      if (!requestedEngineType) {
        throw new Error("Tipo de engine local inválido.");
      }

      if (this.engineState.configuredEngineDownloadPromise) {
        throw new Error(
          "Aguarde o download atual terminar ou cancele-o antes de trocar a engine.",
        );
      }

      if (!this.deps.isLlamaEngineTypeDownloaded(requestedEngineType)) {
        throw new Error(
          `A engine ${formatLocalEngineType(requestedEngineType)} não está instalada neste computador.`,
        );
      }

      const changed = requestedEngineType !== previousEngineType;

      if (changed) {
        const currentCustom = this.deps.configManager.getConfig().custom ?? {};
        const currentLocalEngine =
          typeof currentCustom.localEngine === "object" &&
            currentCustom.localEngine !== null
            ? (currentCustom.localEngine as Record<string, unknown>)
            : {};

        this.deps.configManager.updateCustomRoot({
          ...currentCustom,
          localEngine: {
            ...currentLocalEngine,
            engineType: requestedEngineType,
          },
        });

        this.deps.stopLocalEngine();
      }

      const engineDownloaded =
        this.deps.isLlamaEngineTypeDownloaded(requestedEngineType);

      this.deps.broadcastMessage({
        type: "engineLocalSelecionada",
        value: {
          engineType: requestedEngineType,
          engineDownloaded,
          changed,
        },
      });
      this.deps.sendModelsToWebview(webview);

      if (changed) {
        vscode.window.showInformationMessage(
          `Engine local alterada para ${formatLocalEngineType(requestedEngineType)}.`,
        );
      }
    } catch (error) {
      const message = getErrorMessage(
        error,
        "Não foi possível alterar a engine local.",
      );
      const configuredEngineType = this.engineState.getConfiguredLocalEngineType();

      await webview.postMessage({
        type: "engineLocalSelecionada",
        value: {
          engineType: configuredEngineType,
          engineDownloaded:
            this.deps.isLlamaEngineTypeDownloaded(configuredEngineType),
          error: true,
          message,
        },
      });
      await postError(webview, error, "Erro ao alterar engine local.");
    }
  }

  public async handleStopLocalEngineRequest(
    webview: vscode.Webview,
  ): Promise<void> {
    this.deps.stopLocalEngine();

    await webview.postMessage({
      type: "engineControlStatus",
      value: { loading: false, running: false, message: "Engine parada." },
    });
    this.deps.sendModelsToWebview(webview);
    vscode.window.showInformationMessage("Engine local do ATLAS encerrada.");
  }
}
