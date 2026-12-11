import * as path from "path";
import * as vscode from "vscode";
import type { AtlasConfigManager } from "../../managers/AtlasConfigManager";
import type { RagChunkRecord, RagIndexedSource } from "../../interfaces/AtlasRagTypes";
import {
  hashText,
  throwIfAborted,
  expandIgnoredPattern,
  matchesIgnoredPath,
  isGeneratedDependencyFile,
} from "./AtlasRagUtils";

export class AtlasRagFileService {
  constructor(
    private readonly configManager: AtlasConfigManager,
  ) {}

  public async scanFolder(
    folderUri: vscode.Uri,
    signal?: AbortSignal,
  ): Promise<vscode.Uri[]> {
    throwIfAborted(signal);
    const ignored = new Set([
      ...this.configManager.getConfig().rag.ignoredPaths,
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
    ]);
    const gitIgnoreEntries = this.configManager.getConfig().rag.respectGitIgnore
      ? await this.readGitIgnoreEntries(folderUri)
      : [];

    for (const entry of gitIgnoreEntries) {
      ignored.add(entry);
    }

    const ignoredPatterns = Array.from(ignored).flatMap((entry) =>
      expandIgnoredPattern(entry),
    );
    const excludePattern =
      ignoredPatterns.length > 0 ? `{${ignoredPatterns.join(",")}}` : undefined;
    const files = await vscode.workspace.findFiles(
      new vscode.RelativePattern(folderUri, "**/*"),
      excludePattern,
    );

    return files.filter((uri) => {
      const relativePath = path
        .relative(folderUri.fsPath, uri.fsPath)
        .replace(/\\/g, "/");

      return (
        this.isIndexableFile(uri) &&
        !matchesIgnoredPath(relativePath, ignoredPatterns)
      );
    });
  }

  private async readGitIgnoreEntries(folderUri: vscode.Uri): Promise<string[]> {
    const gitIgnoreUri = vscode.Uri.joinPath(folderUri, ".gitignore");

    try {
      const bytes = await vscode.workspace.fs.readFile(gitIgnoreUri);
      return Buffer.from(bytes)
        .toString("utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(
          (line) =>
            Boolean(line) && !line.startsWith("#") && !line.startsWith("!"),
        )
        .map((line) => line.replace(/\/+$/, ""));
    } catch {
      return [];
    }
  }

  public isIndexableFile(uri: vscode.Uri): boolean {
    const extension = path.extname(uri.fsPath).toLowerCase();
    const settings = this.configManager.getConfig().rag;
    const allowedExtensions = new Set(settings.allowedExtensions);
    const markdownExtensions = new Set([".md", ".markdown"]);
    const configExtensions = new Set([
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
    ]);

    if (isGeneratedDependencyFile(uri.fsPath)) {
      return false;
    }

    if (markdownExtensions.has(extension)) {
      return settings.includeMarkdownFiles;
    }

    if (configExtensions.has(extension)) {
      return settings.includeConfigFiles;
    }

    return allowedExtensions.has(extension);
  }

  public async prepareSource(
    folderUri: vscode.Uri,
    projectId: string,
    uri: vscode.Uri,
  ): Promise<{
    source: RagIndexedSource;
    chunks: Array<Omit<RagChunkRecord, "embedding">>;
  } | null> {
    const stat = await vscode.workspace.fs.stat(uri);
    const maxFileSize = this.configManager.getConfig().rag.maxFileSizeBytes;

    if (stat.size === 0 || stat.size > maxFileSize) {
      return null;
    }

    const bytes = await vscode.workspace.fs.readFile(uri);

    if (bytes.includes(0)) {
      return null;
    }

    const content = Buffer.from(bytes).toString("utf8");

    if (!content.trim()) {
      return null;
    }

    const relativePath = path
      .relative(folderUri.fsPath, uri.fsPath)
      .replace(/\\/g, "/");
    const sourceId = hashText(`${projectId}:${relativePath}`).slice(0, 32);
    const contentHash = hashText(content);
    const language = this.detectLanguage(relativePath);
    const chunks = this.chunkContent(
      content,
      this.configManager.getConfig().rag.chunkSize,
      this.configManager.getConfig().rag.chunkOverlap,
    ).map((chunk, chunkIndex) => {
      const chunkHash = hashText(chunk.content);

      return {
        chunkId: hashText(`${sourceId}:${chunkIndex}:${chunkHash}`).slice(
          0,
          40,
        ),
        projectId,
        sourceId,
        content: [
          `Arquivo: ${relativePath}`,
          `Linguagem: ${language}`,
          `Linhas: ${chunk.startLine}-${chunk.endLine}`,
          "",
          chunk.content,
        ].join("\n"),
        relativePath,
        sourceType: this.getSourceType(relativePath),
        externalDocument: false,
        language,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        chunkIndex,
        contentHash: chunkHash,
      };
    });

    return {
      source: {
        sourceId,
        projectId,
        type: this.getSourceType(relativePath),
        relativePath,
        language,
        contentHash,
        sizeBytes: stat.size,
        modifiedAt: new Date(stat.mtime).toISOString(),
        chunkIds: chunks.map((chunk) => chunk.chunkId),
      },
      chunks,
    };
  }

  private chunkContent(
    content: string,
    configuredSize: number,
    configuredOverlap: number,
  ): Array<{ content: string; startLine: number; endLine: number }> {
    const chunkSize = Math.max(300, configuredSize);
    const overlap = Math.max(
      0,
      Math.min(configuredOverlap, Math.floor(chunkSize / 2)),
    );
    const lines = content.split(/\r\n|\r|\n/);
    const chunks: Array<{
      content: string;
      startLine: number;
      endLine: number;
    }> = [];
    let startIndex = 0;

    while (startIndex < lines.length) {
      let endIndex = startIndex;
      let currentSize = 0;

      while (endIndex < lines.length) {
        const nextSize = lines[endIndex].length + 1;

        if (endIndex > startIndex && currentSize + nextSize > chunkSize) {
          break;
        }

        currentSize += nextSize;
        endIndex += 1;
      }

      const text = lines.slice(startIndex, endIndex).join("\n");

      if (text.trim()) {
        chunks.push({
          content: text,
          startLine: startIndex + 1,
          endLine: endIndex,
        });
      }

      if (endIndex >= lines.length) {
        break;
      }

      let overlapSize = 0;
      let nextStart = endIndex;

      while (nextStart > startIndex) {
        const previousSize = lines[nextStart - 1].length + 1;

        if (overlapSize + previousSize > overlap) {
          break;
        }

        overlapSize += previousSize;
        nextStart -= 1;
      }

      startIndex = Math.max(startIndex + 1, nextStart);
    }

    return chunks;
  }

  private detectLanguage(relativePath: string): string {
    const extension = path.extname(relativePath).toLowerCase();
    const languages: Record<string, string> = {
      ".ts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".jsx": "javascriptreact",
      ".py": "python",
      ".java": "java",
      ".kt": "kotlin",
      ".cs": "csharp",
      ".cpp": "cpp",
      ".c": "c",
      ".go": "go",
      ".rs": "rust",
      ".php": "php",
      ".rb": "ruby",
      ".swift": "swift",
      ".dart": "dart",
      ".md": "markdown",
      ".json": "json",
      ".yaml": "yaml",
      ".yml": "yaml",
      ".sql": "sql",
    };

    return languages[extension] ?? (extension.replace(/^\./, "") || "text");
  }

  private getSourceType(relativePath: string): "code" | "document" {
    const extension = path.extname(relativePath).toLowerCase();
    const documentationExtensions = new Set([
      ".md",
      ".markdown",
      ".txt",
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
    ]);

    return documentationExtensions.has(extension) ? "document" : "code";
  }
}
