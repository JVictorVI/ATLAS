import * as path from "path";
import * as vscode from "vscode";
import type { AtlasConfigManager } from "../../managers/AtlasConfigManager";
import type { RagIndexingMode, RagProjectIndex } from "../../interfaces/AtlasRagTypes";
import type { AtlasRagRepository } from "../../repository/AtlasRagRepository";
import type { AtlasRagIndexingState } from "./AtlasRagIndexingState";
import type { AtlasRagIndexPolicy } from "./AtlasRagIndexPolicy";
import type { AtlasRagFileService } from "./AtlasRagFileService";
import { expandIgnoredPattern, matchesIgnoredPath } from "./AtlasRagUtils";
import type { RagFolderIndexer } from "./AtlasRagIndexingTypes";

export class AtlasRagProjectWatcher {
  private readonly watchers = new Map<string, vscode.FileSystemWatcher>();
  private readonly autoIndexTimers = new Map<string, NodeJS.Timeout>();
  private readonly autoIndexChangedFiles = new Map<string, Set<string>>();

  constructor(
    private readonly configManager: AtlasConfigManager,
    private readonly repository: AtlasRagRepository,
    private readonly indexingState: AtlasRagIndexingState,
    private readonly fileService: AtlasRagFileService,
    private readonly indexPolicy: AtlasRagIndexPolicy,
    private readonly indexSelectedFolder: RagFolderIndexer,
    private readonly emitProjectsChanged: () => void,
  ) {}

  public refreshProjectWatchers(): void {
    const projects = this.repository.listProjects();
    const projectIds = new Set(projects.map((project) => project.projectId));

    for (const projectId of this.watchers.keys()) {
      if (!projectIds.has(projectId)) {
        this.disposeProjectWatcher(projectId);
      }
    }

    for (const project of projects) {
      if (this.watchers.has(project.projectId)) {
        continue;
      }

      const rootUri = vscode.Uri.file(project.rootPath);
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(rootUri, "**/*"),
      );
      const handleChange = (uri: vscode.Uri) => {
        this.handleIndexedProjectChange(project, uri);
      };

      watcher.onDidCreate(handleChange);
      watcher.onDidChange(handleChange);
      watcher.onDidDelete(handleChange);
      this.watchers.set(project.projectId, watcher);
    }
  }

  private handleIndexedProjectChange(
    project: RagProjectIndex,
    uri: vscode.Uri,
  ): void {
    const currentProject =
      this.repository.getProject(project.projectId) ?? project;

    if (
      this.indexingState.indexingProjects.has(currentProject.projectId) ||
      !this.shouldTrackChangedFile(currentProject.rootPath, uri)
    ) {
      return;
    }

    const settings = this.configManager.getConfig().rag;
    const shouldScheduleIndex =
      settings.enabled && (settings.autoIndex || settings.promptIndexOnChange);
    const changedRelativePath = path
      .relative(currentProject.rootPath, uri.fsPath)
      .replace(/\\/g, "/");

    if (
      currentProject.status === "not-indexed" ||
      currentProject.status === "error"
    ) {
      if (shouldScheduleIndex) {
        this.scheduleAutomaticIndex(currentProject, changedRelativePath);
      }
      return;
    }

    const updated = this.repository.updateProjectStatus(
      currentProject.projectId,
      "outdated",
      "Arquivos do projeto foram alterados após a última indexação.",
    );

    if (!updated) {
      return;
    }

    console.log("[ATLAS RAG] Índice marcado como desatualizado:", {
      project: updated.name,
      changedFile: changedRelativePath,
    });
    this.emitProjectsChanged();

    if (shouldScheduleIndex) {
      this.scheduleAutomaticIndex(updated, changedRelativePath);
    }
  }

  private shouldTrackChangedFile(rootPath: string, uri: vscode.Uri): boolean {
    const relativePath = path
      .relative(rootPath, uri.fsPath)
      .replace(/\\/g, "/");

    if (
      !relativePath ||
      relativePath.startsWith("../") ||
      path.isAbsolute(relativePath)
    ) {
      return false;
    }

    const ignoredPatterns = this.configManager
      .getConfig()
      .rag.ignoredPaths.flatMap((entry) => expandIgnoredPattern(entry));

    if (matchesIgnoredPath(relativePath, ignoredPatterns)) {
      return false;
    }

    return this.fileService.isIndexableFile(uri);
  }

  private scheduleAutomaticIndex(
    project: RagProjectIndex,
    changedRelativePath?: string,
  ): void {
    const settings = this.configManager.getConfig().rag;

    if (
      !settings.enabled ||
      (!settings.autoIndex && !settings.promptIndexOnChange)
    ) {
      return;
    }

    if (changedRelativePath) {
      const changedFiles =
        this.autoIndexChangedFiles.get(project.projectId) ?? new Set<string>();
      changedFiles.add(changedRelativePath);
      this.autoIndexChangedFiles.set(project.projectId, changedFiles);
    }

    const currentTimer = this.autoIndexTimers.get(project.projectId);

    if (currentTimer) {
      clearTimeout(currentTimer);
    }

    const timer = setTimeout(() => {
      this.autoIndexTimers.delete(project.projectId);
      const changedFiles = Array.from(
        this.autoIndexChangedFiles.get(project.projectId) ?? [],
      );
      this.autoIndexChangedFiles.delete(project.projectId);
      const currentSettings = this.configManager.getConfig().rag;

      if (
        !currentSettings.enabled ||
        (!currentSettings.autoIndex && !currentSettings.promptIndexOnChange)
      ) {
        return;
      }

      const mode = this.indexPolicy.resolveIndexingMode(currentSettings.indexingMode);
      const filesLabel = this.formatChangedFilesLabel(changedFiles);

      if (currentSettings.promptIndexOnChange) {
        void vscode.window
          .showInformationMessage(
            `ATLAS: alterações detectadas: ${filesLabel}. Deseja reindexar?`,
            "Reindexar",
            "Ignorar",
          )
          .then((answer) => {
            if (answer !== "Reindexar") {
              return;
            }

            this.runAutomaticIndex(project, mode, filesLabel);
          });
        return;
      }

      this.runAutomaticIndex(project, mode, filesLabel);
    }, settings.autoIndexDebounceMs);

    this.autoIndexTimers.set(project.projectId, timer);
  }

  private runAutomaticIndex(
    project: RagProjectIndex,
    mode: RagIndexingMode,
    filesLabel: string,
  ): void {
    vscode.window.showInformationMessage(`ATLAS: reindexando ${filesLabel}.`);

    void this.indexSelectedFolder(
      vscode.Uri.file(project.rootPath),
      undefined,
      undefined,
      { mode },
    )
      .then(() => {
        vscode.window.showInformationMessage(
          `ATLAS: reindexação concluída para ${filesLabel}.`,
        );
      })
      .catch((error) => {
        console.error(
          `[ATLAS RAG] Falha na reindexação de ${project.name}:`,
          error,
        );
        vscode.window.showWarningMessage(
          `ATLAS: falha na reindexação de ${filesLabel}.`,
        );
      });
  }

  private formatChangedFilesLabel(changedFiles: string[]): string {
    if (changedFiles.length === 0) {
      return "arquivos alterados";
    }

    const visibleFiles = changedFiles.slice(0, 3);
    const suffix =
      changedFiles.length > visibleFiles.length
        ? ` e mais ${changedFiles.length - visibleFiles.length}`
        : "";

    if (changedFiles.length === 1) {
      return `o arquivo ${visibleFiles[0]}`;
    }

    return `${changedFiles.length} arquivos: ${visibleFiles.join(", ")}${suffix}`;
  }

  public disposeProjectWatcher(projectId: string): void {
    this.watchers.get(projectId)?.dispose();
    this.watchers.delete(projectId);
    this.autoIndexChangedFiles.delete(projectId);

    const timer = this.autoIndexTimers.get(projectId);
    if (timer) {
      clearTimeout(timer);
      this.autoIndexTimers.delete(projectId);
    }
  }

  public dispose(): void {
    for (const watcher of this.watchers.values()) {
      watcher.dispose();
    }
    this.watchers.clear();
    for (const timer of this.autoIndexTimers.values()) {
      clearTimeout(timer);
    }
    this.autoIndexTimers.clear();
  }
}
