import * as path from "path";
import type { RouterDependencies } from "../ChatMessageRouterTypes";
import { normalizeLocalEngineType } from "./ChatRouterUtils";

export type LocalEngineType = "cpu" | "cuda" | "vulkan";

export type ConfiguredEngineDownloadStatus = {
  engineType: LocalEngineType;
  enginesDir: string;
  operation?: "download" | "update";
  loading: boolean;
  done: boolean;
  error?: boolean;
  canceling?: boolean;
  canceled?: boolean;
  message: string;
};

export type ConfiguredEngineUpdateStatus = {
  checking: boolean;
  error?: boolean;
  updateAvailable?: boolean;
  currentVersion?: string | null;
  latestVersion?: string | null;
  message: string;
};

/** Shares engine operation status between downloads, runtime controls and settings. */
export class ChatEngineState {
  public configuredEngineDownloadStatus: ConfiguredEngineDownloadStatus | null =
    null;
  public configuredEngineDownloadPromise: Promise<void> | null = null;
  public configuredEngineDownloadController: AbortController | null = null;
  public configuredEngineUpdateCheckPromise: Promise<void> | null = null;
  public availableConfiguredEngineUpdate: {
    engineType: LocalEngineType;
    enginesDir: string;
  } | null = null;

  constructor(
    private readonly deps: RouterDependencies,
  ) {}

  public getConfiguredLocalEngineType(): LocalEngineType {
    const localEngine = this.deps.configManager.getConfig().custom?.localEngine;
    const engineType =
      typeof localEngine === "object" && localEngine !== null
        ? (localEngine as Record<string, unknown>).engineType
        : undefined;

    return normalizeLocalEngineType(engineType);
  }

  public clearConfiguredEngineDownloadStatusForDirectoryChange(
    previousEnginesDir: string,
  ): void {
    const normalize = (directoryPath: string) => {
      const resolved = path.resolve(directoryPath);
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    };

    if (
      normalize(previousEnginesDir) !==
      normalize(this.deps.getLocalEnginesDir())
    ) {
      this.configuredEngineDownloadStatus = null;
    }
  }
}
