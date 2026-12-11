import * as vscode from "vscode";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import type {
  RagIndexingMode,
  RagIndexingProgress,
  RagProjectIndex,
} from "../../interfaces/AtlasRagTypes";
import { ChatRagIndexTargetSelector } from "./ChatRagIndexTargetSelector";
import { postError, getErrorMessage, throwIfRagIndexingAborted } from "./ChatRouterUtils";
import { ChatRagIndexingState } from "./ChatRagIndexingState";

type RagIndexFailure = {
  name: string;
  path: string;
  message: string;
};

export class ChatRagProjectsController {
  constructor(
    private readonly deps: RouterDependencies,
    private readonly indexingState: ChatRagIndexingState,
    private readonly targetSelector: ChatRagIndexTargetSelector,
  ) {}

  public async handleIndexWorkspaceRag(
    webview: vscode.Webview,
    source: "workspace" | "folder" | "project",
    projectId?: string,
    indexingMode?: RagIndexingMode,
  ): Promise<void> {
    if (this.indexingState.ragIndexController) {
      await webview.postMessage({
        type: "erro",
        value: "Já existe uma indexação RAG em andamento.",
      });
      return;
    }

    const controller = new AbortController();
    this.indexingState.ragIndexController = controller;

    try {
      let baseFolder: vscode.Uri | undefined;

      if (source === "folder") {
        const selection = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: "Selecionar pasta-base",
          title: "Selecione a pasta-base para escolher o que será indexado",
        });
        throwIfRagIndexingAborted(controller.signal);
        baseFolder = selection?.[0];

        if (!baseFolder) {
          await this.postRagIndexSelectionCancelled(webview);
          return;
        }
      }

      if (source === "workspace") {
        baseFolder = this.targetSelector.resolveCurrentWorkspaceFolder()?.uri;

        if (!baseFolder) {
          throw new Error(
            "Abra uma pasta ou workspace antes de indexar o projeto.",
          );
        }
      }

      if (source === "project" && !projectId) {
        throw new Error("Projeto RAG inválido para reindexação.");
      }

      throwIfRagIndexingAborted(controller.signal);
      const indexTargets = baseFolder
        ? await this.targetSelector.selectRagIndexTargets(baseFolder, controller.signal)
        : null;
      throwIfRagIndexingAborted(controller.signal);

      if (baseFolder && !indexTargets) {
        await this.postRagIndexSelectionCancelled(webview);
        return;
      }

      const indexedProjects: RagProjectIndex[] = [];
      const failedProjects: RagIndexFailure[] = [];

      if (source === "project") {
        const project = await this.deps.indexRagProject(
          projectId!,
          async (progress) => {
            await webview.postMessage({
              type: "progressoIndexacaoRag",
              value: progress,
            });
          },
          controller.signal,
          { mode: indexingMode },
        );
        indexedProjects.push(project);
      } else {
        const targets = indexTargets ?? [];

        for (let index = 0; index < targets.length; index += 1) {
          throwIfRagIndexingAborted(controller.signal);
          const target = targets[index];

          try {
            const project = await this.deps.indexSelectedFolder(
              target.folderUri,
              async (progress) => {
                const batchProgress: RagIndexingProgress = {
                  ...progress,
                  currentProject: target.name,
                  projectIndex: index + 1,
                  totalProjects: targets.length,
                };
                await webview.postMessage({
                  type: "progressoIndexacaoRag",
                  value: batchProgress,
                });
              },
              controller.signal,
              { mode: indexingMode },
            );
            indexedProjects.push(project);
          } catch (error) {
            if (
              controller.signal.aborted ||
              (error instanceof Error && error.name === "AbortError")
            ) {
              throw error;
            }

            const failure: RagIndexFailure = {
              name: target.name,
              path: target.folderUri.fsPath,
              message: getErrorMessage(
                error,
                "Falha ao indexar esta pasta.",
              ),
            };
            failedProjects.push(failure);
            console.warn(
              "[ATLAS RAG] Pasta ignorada após falha na indexação em lote:",
              failure,
            );
          }
        }
      }

      const project = indexedProjects[indexedProjects.length - 1];

      await webview.postMessage({
        type: "indexacaoRagConcluida",
        value: {
          project,
          indexedProjects,
          failedProjects,
          projects: this.deps.listRagProjects(),
        },
      });
    } catch (error) {
      if (controller.signal.aborted) {
        await webview.postMessage({
          type: "indexacaoRagCancelada",
          value: {
            projects: this.deps.listRagProjects(),
          },
        });
        return;
      }

      await postError(
        webview,
        error,
        "Não foi possível indexar o workspace.",
      );
    } finally {
      if (this.indexingState.ragIndexController === controller) {
        this.indexingState.ragIndexController = null;
      }
    }
  }

  private async postRagIndexSelectionCancelled(
    webview: vscode.Webview,
  ): Promise<void> {
    await webview.postMessage({
      type: "selecaoIndexacaoRagCancelada",
      value: {
        projects: this.deps.listRagProjects(),
      },
    });
  }

  public async handleCancelRagIndexing(
    webview: vscode.Webview,
  ): Promise<void> {
    const controller = this.indexingState.ragIndexController;

    if (!controller || controller.signal.aborted) {
      await webview.postMessage({
        type: "cancelamentoIndexacaoRagIndisponivel",
      });
      return;
    }

    const answer = await vscode.window.showWarningMessage(
      "Tem certeza que deseja cancelar a indexação em andamento?",
      { modal: true },
      "Cancelar indexação",
    );

    if (answer !== "Cancelar indexação") {
      await webview.postMessage({
        type: "cancelamentoIndexacaoRagRecusado",
      });
      return;
    }

    controller.abort();
    await webview.postMessage({
      type: "cancelamentoIndexacaoRagSolicitado",
    });
  }

  public async handleDeleteRagProject(
    data: any,
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      const projectId =
        typeof data.projectId === "string" ? data.projectId : "";

      if (!projectId) {
        throw new Error("Projeto RAG inválido.");
      }

      const answer = await vscode.window.showWarningMessage(
        "Excluir este projeto do RAG? Somente o índice do projeto será removido; os materiais complementares serão mantidos.",
        { modal: true },
        "Excluir projeto",
      );

      if (answer !== "Excluir projeto") {
        return;
      }

      await this.deps.deleteRagProject(projectId);
      await webview.postMessage({
        type: "projetoRagExcluido",
        value: {
          projects: this.deps.listRagProjects(),
          externalDocuments: this.deps.listExternalRagDocuments(),
        },
      });
    } catch (error) {
      await postError(
        webview,
        error,
        "Não foi possível excluir a base vetorial.",
      );
    }
  }

  public async handleDeleteAllRagProjects(
    webview: vscode.Webview,
  ): Promise<void> {
    try {
      if (
        this.indexingState.ragIndexController !== null ||
        this.indexingState.ragExternalDocumentsController !== null
      ) {
        vscode.window.showWarningMessage(
          "ATLAS: aguarde a indexação em andamento antes de remover todos os projetos.",
        );
        await webview.postMessage({
          type: "remocaoTodosProjetosRagCancelada",
        });
        return;
      }

      const projects = this.deps.listRagProjects();

      if (projects.length === 0) {
        await webview.postMessage({
          type: "todosProjetosRagExcluidos",
          value: {
            removedCount: 0,
            projects: [],
            externalDocuments: this.deps.listExternalRagDocuments(),
          },
        });
        return;
      }

      const answer = await vscode.window.showWarningMessage(
        `Remover todos os ${projects.length} projetos do RAG? Somente os índices dos projetos serão removidos; os materiais complementares serão mantidos.`,
        { modal: true },
        "Remover todos",
      );

      if (answer !== "Remover todos") {
        await webview.postMessage({
          type: "remocaoTodosProjetosRagCancelada",
        });
        return;
      }

      await this.deps.deleteAllRagProjects();
      await webview.postMessage({
        type: "todosProjetosRagExcluidos",
        value: {
          removedCount: projects.length,
          projects: this.deps.listRagProjects(),
          externalDocuments: this.deps.listExternalRagDocuments(),
        },
      });
    } catch (error) {
      await webview.postMessage({
        type: "projetosRagAtualizados",
        value: {
          projects: this.deps.listRagProjects(),
          externalDocuments: this.deps.listExternalRagDocuments(),
        },
      });
      await postError(
        webview,
        error,
        "Não foi possível remover todos os projetos do RAG.",
      );
    }
  }
}
