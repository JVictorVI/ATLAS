import type * as vscode from "vscode";
import type {
  RagIndexingOptions,
  RagIndexingProgress,
  RagProjectIndex,
  RagRuntimeStatus,
} from "../../interfaces/AtlasRagTypes";

export type RagFolderIndexer = (
  folderUri: vscode.Uri,
  onProgress?: (progress: RagIndexingProgress) => void | Promise<void>,
  signal?: AbortSignal,
  options?: RagIndexingOptions,
) => Promise<RagProjectIndex>;

export interface RagProjectLifecycle {
  initialize: () => Promise<RagRuntimeStatus>;
  refreshProjectWatchers: () => void;
  emitProjectsChanged: () => void;
}
