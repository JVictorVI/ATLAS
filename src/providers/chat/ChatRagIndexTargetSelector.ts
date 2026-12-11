import * as vscode from "vscode";
import * as path from "path";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { getContainedRelativePath } from "../../utils/AtlasPathUtils";
import { throwIfRagIndexingAborted } from "./ChatRouterUtils";

type RagIndexTargetQuickPickItem = vscode.QuickPickItem & {
  folderUri: vscode.Uri;
  indexesEntireRoot: boolean;
};

type RagIndexTarget = {
  folderUri: vscode.Uri;
  name: string;
};

type RagFolderSizeEstimate = {
  candidateFileCount: number;
  candidateFileCountCapped: boolean;
  candidateSizeBytes: number;
  immediateSubfolderCount: number;
  isLarge: boolean;
};

type RagRootIndexStrategy = "entire-root" | "subfolders" | "cancel";

const RAG_LARGE_FOLDER_FILE_THRESHOLD = 400;
const RAG_LARGE_FOLDER_SIZE_THRESHOLD_BYTES = 20 * 1024 * 1024;
const RAG_LARGE_FOLDER_SUBFOLDER_THRESHOLD = 8;

export class ChatRagIndexTargetSelector {
  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public resolveCurrentWorkspaceFolder(): vscode.WorkspaceFolder | null {
    const activeDocument = vscode.window.activeTextEditor?.document;

    if (activeDocument) {
      const activeFolder = vscode.workspace.getWorkspaceFolder(
        activeDocument.uri,
      );

      if (activeFolder) {
        return activeFolder;
      }
    }

    return vscode.workspace.workspaceFolders?.[0] ?? null;
  }

  public async selectRagIndexTargets(
    baseFolder: vscode.Uri,
    signal: AbortSignal,
  ): Promise<RagIndexTarget[] | null> {
    throwIfRagIndexingAborted(signal);
    const baseName = path.basename(baseFolder.fsPath) || baseFolder.fsPath;
    const normalizeDirectoryName = (value: string) =>
      process.platform === "win32" ? value.toLowerCase() : value;
    const ignoredDirectoryNames = new Set(
      [
        ...this.deps.configManager.getConfig().rag.ignoredPaths,
        ".git",
        ".svn",
        ".hg",
        "node_modules",
        "dist",
        "build",
        "out",
        "coverage",
        ".next",
        ".nuxt",
        "vendor",
        "bin",
        "obj",
      ]
        .map((entry) => entry.replace(/\\/g, "/").replace(/^\.\//, ""))
        .filter((entry) => !entry.includes("/") && !/[?*{}[\]]/.test(entry))
        .map((entry) => normalizeDirectoryName(entry)),
    );
    const entries = await vscode.workspace.fs.readDirectory(baseFolder);
    throwIfRagIndexingAborted(signal);
    const subfolders = entries
      .filter(
        ([name, type]) =>
          (type & vscode.FileType.Directory) !== 0 &&
          !ignoredDirectoryNames.has(normalizeDirectoryName(name)),
      )
      .sort(([left], [right]) =>
        left.localeCompare(right, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      );
    const indexedProjects = this.deps.listRagProjects();
    const indexedRootProject = indexedProjects.find(
      (project) =>
        getContainedRelativePath(baseFolder.fsPath, project.rootPath) === "",
    );
    const rootItem: RagIndexTargetQuickPickItem = {
      label: `$(root-folder) Pasta inteira: ${baseName}`,
      description: indexedRootProject
        ? `Inclui toda a árvore • Já registrado • ${this.describeRagProjectStatus(indexedRootProject.status)}`
        : "Inclui todos os arquivos e subpastas",
      detail: baseFolder.fsPath,
      folderUri: baseFolder,
      indexesEntireRoot: true,
      picked: subfolders.length === 0,
      alwaysShow: true,
    };
    const items: RagIndexTargetQuickPickItem[] = [
      rootItem,
      ...subfolders.map(([name]) => {
        const folderUri = vscode.Uri.joinPath(baseFolder, name);
        const indexedProject = indexedProjects.find(
          (project) =>
            getContainedRelativePath(folderUri.fsPath, project.rootPath) === "",
        );

        return {
          label: `$(folder) ${name}`,
          description: indexedProject
            ? `Já registrado • ${this.describeRagProjectStatus(indexedProject.status)}`
            : "Subpasta",
          detail: folderUri.fsPath,
          folderUri,
          indexesEntireRoot: false,
        };
      }),
    ];

    while (true) {
      throwIfRagIndexingAborted(signal);
      const cancellationSource = new vscode.CancellationTokenSource();
      const cancelQuickPick = () => cancellationSource.cancel();
      signal.addEventListener("abort", cancelQuickPick, { once: true });

      if (signal.aborted) {
        cancelQuickPick();
      }

      let selected: RagIndexTargetQuickPickItem[] | undefined;

      try {
        selected = await vscode.window.showQuickPick(
          items,
          {
            canPickMany: true,
            ignoreFocusOut: true,
            matchOnDescription: true,
            matchOnDetail: true,
            title: `RAG: selecione o que indexar em ${baseName}`,
            placeHolder:
              "Marque a pasta inteira ou uma ou mais subpastas e pressione Enter",
          },
          cancellationSource.token,
        );
      } finally {
        signal.removeEventListener("abort", cancelQuickPick);
        cancellationSource.dispose();
      }

      throwIfRagIndexingAborted(signal);

      if (!selected || selected.length === 0) {
        return null;
      }

      const selectsEntireRoot = selected.some(
        (item) => item.indexesEntireRoot,
      );

      if (selectsEntireRoot && selected.length > 1) {
        await vscode.window.showWarningMessage(
          "Escolha a pasta inteira ou suas subpastas. As duas opções juntas indexariam conteúdo duplicado.",
        );
        throwIfRagIndexingAborted(signal);
        continue;
      }

      if (selectsEntireRoot && subfolders.length >= 2) {
        const strategy = await this.selectLargeRagRootStrategy(
          baseFolder,
          baseName,
          subfolders.length,
          signal,
        );

        if (strategy === "cancel") {
          return null;
        }

        if (strategy === "subfolders") {
          return subfolders.map(([name]) => ({
            folderUri: vscode.Uri.joinPath(baseFolder, name),
            name,
          }));
        }
      }

      return selected.map((item) => ({
        folderUri: item.folderUri,
        name:
          path.basename(item.folderUri.fsPath) || item.folderUri.fsPath,
      }));
    }
  }

  private async selectLargeRagRootStrategy(
    baseFolder: vscode.Uri,
    baseName: string,
    immediateSubfolderCount: number,
    signal: AbortSignal,
  ): Promise<RagRootIndexStrategy> {
    throwIfRagIndexingAborted(signal);
    const estimate = await this.estimateRagFolderSize(
      baseFolder,
      immediateSubfolderCount,
      signal,
    );
    throwIfRagIndexingAborted(signal);

    if (!estimate.isLarge) {
      return "entire-root";
    }

    const answer = await vscode.window.showWarningMessage(
      `A pasta "${baseName}" parece grande e pode sobrecarregar a indexação se for tratada como um único projeto.`,
      {
        modal: true,
        detail: `${this.describeRagFolderSizeEstimate(estimate)} Indexando por subpastas, o ATLAS processará uma pasta por vez e continuará o lote mesmo quando uma delas falhar. Arquivos diretamente na raiz não entram no modo por subpastas.`,
      },
      "Indexar por subpastas (recomendado)",
      "Indexar como pasta única",
    );
    throwIfRagIndexingAborted(signal);

    if (answer === "Indexar por subpastas (recomendado)") {
      return "subfolders";
    }

    if (answer === "Indexar como pasta única") {
      return "entire-root";
    }

    return "cancel";
  }

  private async estimateRagFolderSize(
    baseFolder: vscode.Uri,
    immediateSubfolderCount: number,
    signal: AbortSignal,
  ): Promise<RagFolderSizeEstimate> {
    throwIfRagIndexingAborted(signal);
    const includePattern = this.createRagIndexCandidatePattern();

    if (!includePattern) {
      return {
        candidateFileCount: 0,
        candidateFileCountCapped: false,
        candidateSizeBytes: 0,
        immediateSubfolderCount,
        isLarge:
          immediateSubfolderCount >= RAG_LARGE_FOLDER_SUBFOLDER_THRESHOLD,
      };
    }

    const files = await vscode.workspace.findFiles(
      new vscode.RelativePattern(baseFolder, includePattern),
      this.createRagIndexEstimateExcludePattern(),
      RAG_LARGE_FOLDER_FILE_THRESHOLD,
    );
    throwIfRagIndexingAborted(signal);
    const candidates = files.filter(
      (file) => !this.isGeneratedRagDependencyFile(file.fsPath),
    );
    const candidateFileCountCapped =
      files.length >= RAG_LARGE_FOLDER_FILE_THRESHOLD;
    let candidateSizeBytes = 0;

    if (!candidateFileCountCapped) {
      const maxFileSizeBytes =
        this.deps.configManager.getConfig().rag.maxFileSizeBytes;
      const statBatchSize = 25;

      for (
        let offset = 0;
        offset < candidates.length &&
        candidateSizeBytes < RAG_LARGE_FOLDER_SIZE_THRESHOLD_BYTES;
        offset += statBatchSize
      ) {
        throwIfRagIndexingAborted(signal);
        const sizes = await Promise.all(
          candidates.slice(offset, offset + statBatchSize).map(async (file) => {
            try {
              const stat = await vscode.workspace.fs.stat(file);
              return stat.size > 0 && stat.size <= maxFileSizeBytes
                ? stat.size
                : 0;
            } catch {
              return 0;
            }
          }),
        );
        throwIfRagIndexingAborted(signal);
        candidateSizeBytes += sizes.reduce((total, size) => total + size, 0);
      }
    }

    return {
      candidateFileCount: candidates.length,
      candidateFileCountCapped,
      candidateSizeBytes,
      immediateSubfolderCount,
      isLarge:
        candidateFileCountCapped ||
        candidates.length >= RAG_LARGE_FOLDER_FILE_THRESHOLD ||
        candidateSizeBytes >= RAG_LARGE_FOLDER_SIZE_THRESHOLD_BYTES ||
        immediateSubfolderCount >= RAG_LARGE_FOLDER_SUBFOLDER_THRESHOLD,
    };
  }

  private createRagIndexCandidatePattern(): string | null {
    const settings = this.deps.configManager.getConfig().rag;
    const extensions = new Set(settings.allowedExtensions);

    if (settings.includeMarkdownFiles) {
      extensions.add(".md");
      extensions.add(".markdown");
    }

    if (settings.includeConfigFiles) {
      [
        ".json",
        ".jsonc",
        ".yaml",
        ".yml",
        ".xml",
        ".toml",
        ".ini",
        ".cfg",
        ".conf",
        ".properties",
        ".txt",
      ].forEach((extension) => extensions.add(extension));
    }

    const normalizedExtensions = Array.from(extensions)
      .map((extension) => extension.trim().toLowerCase().replace(/^\./, ""))
      .filter((extension) => /^[a-z0-9][a-z0-9_+-]*$/i.test(extension));

    if (normalizedExtensions.length === 0) {
      return null;
    }

    if (normalizedExtensions.length === 1) {
      return `**/*.${normalizedExtensions[0]}`;
    }

    return `**/*.{${normalizedExtensions.join(",")}}`;
  }

  private createRagIndexEstimateExcludePattern(): string | undefined {
    const ignoredEntries = [
      ...this.deps.configManager.getConfig().rag.ignoredPaths,
      ".git",
      ".svn",
      ".hg",
      "node_modules",
      "dist",
      "build",
      "out",
      "coverage",
      ".next",
      ".nuxt",
      "vendor",
      "bin",
      "obj",
    ];
    const patterns = ignoredEntries.flatMap((entry) => {
      const normalized = entry
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\.\/+/, "")
        .replace(/^\/+|\/+$/g, "");

      if (!normalized) {
        return [];
      }

      if (/[*?[\]{}()!+@]/.test(normalized)) {
        const rooted = normalized.includes("/")
          ? normalized
          : `**/${normalized}`;
        return [rooted, `${rooted}/**`];
      }

      return [`**/${normalized}`, `**/${normalized}/**`];
    });

    return patterns.length > 0 ? `{${Array.from(new Set(patterns)).join(",")}}` : undefined;
  }

  private isGeneratedRagDependencyFile(filePath: string): boolean {
    const fileName = path.basename(filePath).toLowerCase();
    return new Set([
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "composer.lock",
      "poetry.lock",
      "cargo.lock",
    ]).has(fileName);
  }

  private describeRagFolderSizeEstimate(
    estimate: RagFolderSizeEstimate,
  ): string {
    const fileCount = estimate.candidateFileCountCapped
      ? `pelo menos ${estimate.candidateFileCount} arquivos textuais`
      : `${estimate.candidateFileCount} arquivos textuais`;
    const size = estimate.candidateSizeBytes
      ? `, cerca de ${Math.ceil(estimate.candidateSizeBytes / 1048576)} MB analisáveis`
      : "";
    return `Foram detectados ${estimate.immediateSubfolderCount} subpastas e ${fileCount}${size}.`;
  }

  private describeRagProjectStatus(status: string): string {
    const labels: Record<string, string> = {
      "not-indexed": "não indexado",
      indexing: "indexando",
      ready: "atualizado",
      outdated: "desatualizado",
      error: "com erro",
    };

    return labels[status] ?? status;
  }
}
