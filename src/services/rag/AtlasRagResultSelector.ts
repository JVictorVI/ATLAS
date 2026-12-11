import * as vscode from "vscode";
import type { AtlasConfigManager } from "../../managers/AtlasConfigManager";
import type { RagProjectIndex, RagSearchResult } from "../../interfaces/AtlasRagTypes";
import { getContainedRelativePath } from "../../utils/AtlasPathUtils";
import {
  matchesIgnoredPath,
  isGeneratedDependencyFile,
  expandFilterPattern,
  distanceToRelevance,
  getRetrievalFileKey,
} from "./AtlasRagUtils";

export class AtlasRagResultSelector {
  public selectRetrievalResults(
    candidates: RagSearchResult[],
    settings: ReturnType<AtlasConfigManager["getConfig"]>["rag"],
    searchableProjects: RagProjectIndex[],
    excludedFilePath?: string,
  ): RagSearchResult[] {
    const activeFilePath =
      excludedFilePath ?? vscode.window.activeTextEditor?.document.uri.fsPath;
    const activeFilesByProject = new Map<string, string>();

    if (activeFilePath) {
      for (const project of searchableProjects) {
        const relativePath = getContainedRelativePath(
          project.rootPath,
          activeFilePath,
        );

        if (relativePath !== null) {
          activeFilesByProject.set(
            project.projectId,
            relativePath.replace(/\\/g, "/"),
          );
        }
      }
    }
    const directoryPatterns = settings.directoryFilters.flatMap((entry) =>
      expandFilterPattern(entry),
    );
    const filterStats = {
      candidates: candidates.length,
      relevance: 0,
      generatedFiles: 0,
      externalDocuments: 0,
      activeFile: 0,
      language: 0,
      directory: 0,
      perFileLimit: 0,
    };
    let filtered = candidates.filter((result) => {
      const relevance = distanceToRelevance(result.distance);

      if (
        settings.relevanceMode === "maxDistance"
          ? result.distance > settings.relevanceThreshold
          : relevance < settings.relevanceThreshold
      ) {
        filterStats.relevance += 1;
        return false;
      }

      if (isGeneratedDependencyFile(result.relativePath)) {
        filterStats.generatedFiles += 1;
        return false;
      }

      if (
        !settings.includeExternalDocuments &&
        result.externalDocument === true
      ) {
        filterStats.externalDocuments += 1;
        return false;
      }

      if (
        settings.excludeActiveFile &&
        activeFilesByProject.has(result.projectId) &&
        (process.platform === "win32"
          ? result.relativePath.toLowerCase() ===
            activeFilesByProject.get(result.projectId)!.toLowerCase()
          : result.relativePath === activeFilesByProject.get(result.projectId))
      ) {
        filterStats.activeFile += 1;
        return false;
      }

      if (
        settings.languageFilters.length &&
        (!result.language ||
          !settings.languageFilters.includes(result.language.toLowerCase()))
      ) {
        filterStats.language += 1;
        return false;
      }

      if (
        directoryPatterns.length &&
        !matchesIgnoredPath(result.relativePath, directoryPatterns)
      ) {
        filterStats.directory += 1;
        return false;
      }

      return true;
    });

    if (settings.sourcePriority !== "balanced") {
      const preferredType =
        settings.sourcePriority === "code" ? "code" : "document";
      filtered = filtered.sort((left, right) => {
        const leftPriority = left.sourceType === preferredType ? 0 : 1;
        const rightPriority = right.sourceType === preferredType ? 0 : 1;
        return leftPriority - rightPriority || left.distance - right.distance;
      });
    }

    const perFile = new Map<string, number>();
    const limited = filtered.filter((result) => {
      const fileKey = getRetrievalFileKey(result);
      const count = perFile.get(fileKey) ?? 0;

      if (count >= settings.maxChunksPerFile) {
        filterStats.perFileLimit += 1;
        return false;
      }

      perFile.set(fileKey, count + 1);
      return true;
    });

    console.log("[ATLAS RAG] Aplicação dos filtros:", {
      ...filterStats,
      afterFilters: filtered.length,
      afterPerFileLimit: limited.length,
      relevanceMode: settings.relevanceMode,
      relevanceThreshold: settings.relevanceThreshold,
    });

    if (!settings.diversifyFiles) {
      return limited.slice(0, settings.topK);
    }

    const selected: RagSearchResult[] = [];
    const deferred: RagSearchResult[] = [];
    const seenFiles = new Set<string>();

    for (const result of limited) {
      const fileKey = getRetrievalFileKey(result);

      if (seenFiles.has(fileKey)) {
        deferred.push(result);
      } else {
        selected.push(result);
        seenFiles.add(fileKey);
      }
    }

    return [...selected, ...deferred].slice(0, settings.topK);
  }
}
