import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { postError, getErrorMessage } from "./ChatRouterUtils";

export class ChatHardwareController {
  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public async handleSendHardwareInfo(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      await webview.postMessage({
        type: "informarLLMsCarregados",
        value: {
          hardware: await this.getHardwarePayload(),
        },
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao carregar informações de hardware.",
      );
    }
  }

  public async handleSendRepositoryHardwareInfo(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      await webview.postMessage({
        type: "hardwareRepositorioCarregado",
        value: await this.getHardwarePayload(),
      });
    } catch (error) {
      await webview.postMessage({
        type: "hardwareRepositorioErro",
        value: getErrorMessage(
          error,
          "Erro ao carregar informacoes de hardware.",
        ),
      });
    }
  }

  private async getHardwarePayload(): Promise<{
    ram: string;
    cpu: string;
    gpu: string;
    storage: string;
    ramBytes: number;
    cpuCores: number;
    gpuVramBytes: number;
    storageFreeBytes: number;
    storageType: string;
  }> {
    const hardwareInfo =
      await this.deps.hardwareDiagnosticService.getHardwareInfo();

    return {
      ram: hardwareInfo.ram,
      cpu: hardwareInfo.cpu,
      gpu: hardwareInfo.gpu,
      storage:
        hardwareInfo.storageFreeBytes > 0 ? hardwareInfo.storage : "",
      ramBytes: hardwareInfo.ramBytes,
      cpuCores: hardwareInfo.cpuCores,
      gpuVramBytes: hardwareInfo.gpuVramBytes,
      storageFreeBytes: hardwareInfo.storageFreeBytes,
      storageType: hardwareInfo.storageType,
    };
  }
}
