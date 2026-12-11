import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { postError, getErrorMessage } from "./ChatRouterUtils";

export class ChatCloudController {
  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public async handleSaveCloudConfigs(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const {
        limitPayload,
        dynamicMaxTokens,
        sendOnlyRequiredParameters,
        maxTokens,
        timeout,
        temperature,
        topP,
        stream,
      } = data.payload ?? {};

      const updatedConfig = this.deps.configManager.updateCloudConfigs({
        limitPayload,
        dynamicMaxTokens,
        sendOnlyRequiredParameters,
        maxTokens,
        timeout,
        temperature,
        topP,
        stream,
      });

      await webview.postMessage({
        type: "configuracoesCloudSalvas",
        value: updatedConfig.cloudConfigs,
      });

      vscode.window.showInformationMessage("Configurações de execução salvas.");
    } catch (error) {
      const message = getErrorMessage(error, "Erro desconhecido");

      await webview.postMessage({
        type: "erro",
        value: message,
      });

      vscode.window.showErrorMessage(
        `Erro ao salvar configurações: ${message}`,
      );
    }
  }

  public async handleLoadCloudConfigs(webview: vscode.Webview): Promise<void> {
    try {
      const cloudConfigs = this.deps.configManager.getSection("cloudConfigs");

      await webview.postMessage({
        type: "configuracoesCloudCarregadas",
        value: cloudConfigs,
      });
    } catch (error) {
      const message = getErrorMessage(error, "Erro desconhecido");

      await webview.postMessage({
        type: "erro",
        value: message,
      });

      vscode.window.showErrorMessage(
        `Erro ao carregar configurações: ${message}`,
      );
    }
  }

  public async handleLoadModelBehavior(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const behavior = this.deps.promptCustomizationService.getBehaviorConfig();

      await webview.postMessage({
        type: "comportamentoModeloCarregado",
        value: behavior,
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Erro ao carregar comportamento do modelo.",
      );
    }
  }

  public async handleSaveModelBehavior(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const saved = this.deps.promptCustomizationService.saveBehaviorConfig(
        data.payload,
      );

      await webview.postMessage({
        type: "comportamentoModeloSalvo",
        value: saved,
      });

      vscode.window.showInformationMessage(
        "Comportamento do modelo salvo com sucesso.",
      );
    } catch (error) {
      const message = getErrorMessage(
        error,
        "Erro ao salvar comportamento do modelo.",
      );

      await webview.postMessage({
        type: "erro",
        value: message,
      });

      vscode.window.showErrorMessage(message);
    }
  }

  public async handleSelectCloudProvider(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      if (data.providerId === "HuggingFace") {
        throw new Error("Hugging Face não é um provedor de conversa.");
      }

      this.deps.configManager.setSelectedCloudProvider(data.providerId);

      const models =
        await this.deps.cloudApiService.getModelsForCurrentProvider();

      await webview.postMessage({
        type: "modelosCloudCarregados",
        value: {
          providerId: data.providerId,
          models: models.map((model) => ({
            id: model.id,
            name: model.label || model.id,
          })),
        },
      });
    } catch (error) {
      const message = getErrorMessage(
        error,
        "Erro ao carregar modelos cloud.",
      );

      vscode.window.showErrorMessage(`ATLAS: ${message}`);

      await webview.postMessage({
        type: "modelosCloudErro",
        value: {
          providerId:
            typeof data.providerId === "string" ? data.providerId : null,
          message,
        },
      });
    }
  }
}
