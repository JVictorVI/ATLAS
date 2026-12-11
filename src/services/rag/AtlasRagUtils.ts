import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { minimatch } from "minimatch";
import type {
  RagIndexedSource,
  RagProjectIndex,
  RagSearchResult,
} from "../../interfaces/AtlasRagTypes";
import { getContainedRelativePath } from "../../utils/AtlasPathUtils";

export function hashText(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function getProjectId(rootPath: string): string {
  return hashText(
    process.platform === "win32" ? rootPath.toLowerCase() : rootPath,
  ).slice(0, 24);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error("Indexação RAG cancelada.");
    error.name = "AbortError";
    throw error;
  }
}

export function resolveCurrentWorkspaceFolder(): vscode.WorkspaceFolder | null {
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

export function getStaleChunkIds(
  previousSource: RagIndexedSource,
  nextSource: RagIndexedSource,
): string[] {
  const nextChunkIds = new Set(nextSource.chunkIds);
  return previousSource.chunkIds.filter(
    (chunkId) => !nextChunkIds.has(chunkId),
  );
}

export function calculateProjectSize(
  sources: RagIndexedSource[],
  embeddingDimensions: number,
): number {
  const sourceBytes = sources.reduce(
    (total, source) => total + source.sizeBytes,
    0,
  );
  const chunkCount = sources.reduce(
    (total, source) => total + source.chunkIds.length,
    0,
  );

  return (
    sourceBytes +
    chunkCount * embeddingDimensions * Float32Array.BYTES_PER_ELEMENT
  );
}

export function expandIgnoredPattern(value: string): string[] {
  const normalized = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+|\/+$/g, "");

  if (!normalized) {
    return [];
  }

  if (isGlobPattern(normalized)) {
    const rooted = normalized.includes("/") ? normalized : `**/${normalized}`;
    return [rooted, `${rooted}/**`];
  }

  return [`**/${normalized}`, `**/${normalized}/**`];
}

export function matchesIgnoredPath(
  relativePath: string,
  patterns: string[],
): boolean {
  return patterns.some((pattern) =>
    minimatch(relativePath, pattern, {
      dot: true,
      matchBase: true,
      nocase: process.platform === "win32",
    }),
  );
}

export function isGlobPattern(value: string): boolean {
  return /[*?[\]{}()!+@]/.test(value);
}

export function isGeneratedDependencyFile(filePath: string): boolean {
  const fileName = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const generatedDependencyFiles = new Set([
    "package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "composer.lock",
    "poetry.lock",
    "cargo.lock",
  ]);

  return generatedDependencyFiles.has(fileName);
}

export function expandFilterPattern(value: string): string[] {
  const normalized = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+|^\/+|\/+$/g, "");

  if (!normalized) {
    return [];
  }

  if (isGlobPattern(normalized)) {
    return [normalized, `${normalized}/**`];
  }

  return [normalized, `${normalized}/**`];
}

export function distanceToRelevance(distance: number): number {
  return Math.max(0, Math.min(1, 1 - distance));
}

export function getRetrievalFileKey(result: RagSearchResult): string {
  const relativePath =
    process.platform === "win32"
      ? result.relativePath.toLowerCase()
      : result.relativePath;

  return `${result.projectId}:${relativePath}`;
}

export function getRetrievalDisplayPath(
  result: RagSearchResult,
  workspaceRootPath: string | undefined,
  searchableProjects: RagProjectIndex[],
): string {
  if (!workspaceRootPath || result.externalDocument === true) {
    return result.relativePath;
  }

  const project = searchableProjects.find(
    (item) => item.projectId === result.projectId,
  );
  const relativeRoot = project
    ? getContainedRelativePath(workspaceRootPath, project.rootPath)
    : null;

  if (!relativeRoot) {
    return result.relativePath;
  }

  return path.posix.join(
    relativeRoot.replace(/\\/g, "/"),
    result.relativePath,
  );
}
