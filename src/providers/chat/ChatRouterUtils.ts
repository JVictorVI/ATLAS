import * as vscode from "vscode";
import * as path from "path";
import type { AtlasSideBarLocation } from "../../interfaces/AtlasConfigTypes";
import type { LocalEngineType } from "./ChatEngineState";

export async function postError(
  webview: vscode.Webview,
  error: unknown,
  fallback: string,
  generation?: {
    sessionId?: string;
    generationId?: string;
  },
): Promise<void> {
  const message = getErrorMessage(error, fallback);

  vscode.window.showErrorMessage(`ATLAS: ${message}`);

  await webview.postMessage({
    type: "erro",
    sessionId: generation?.sessionId,
    generationId: generation?.generationId,
    value: message,
  });
}

export function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function normalizeInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;

  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    return fallback;
  }

  return parsed;
}

export function normalizeNumber(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseFloat(value)
        : Number.NaN;

  return Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

export function normalizeIgnoredPaths(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) {
    return fallback;
  }

  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().replace(/\\/g, "/"))
        .filter(
          (item) =>
            Boolean(item) &&
            item.length <= 200 &&
            !path.isAbsolute(item) &&
            !item.split("/").includes(".."),
        ),
    ),
  ).slice(0, 100);
}

export function normalizeExtensions(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) {
    return fallback;
  }

  const extensions = Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
        .map((item) => (item.startsWith(".") ? item : `.${item}`))
        .filter((item) => /^\.[a-z0-9][a-z0-9._+-]*$/i.test(item)),
    ),
  ).slice(0, 100);

  return extensions.length ? extensions : fallback;
}

export function normalizeSimpleList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) {
    return fallback;
  }

  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().toLowerCase())
        .filter((item) => Boolean(item) && item.length <= 100),
    ),
  ).slice(0, 100);
}

export function normalizeEmbeddingModelId(value: unknown, fallback: string): string {
  const modelId = typeof value === "string" ? value.trim() : "";

  if (
    !modelId ||
    modelId.length > 120 ||
    modelId.includes("/") ||
    modelId.includes("\\") ||
    modelId.includes("..")
  ) {
    return fallback;
  }

  return modelId;
}

export function normalizeLocalEngineType(value: unknown): "cpu" | "cuda" | "vulkan" {
  if (value === "cuda" || value === "vulkan") {
    return value;
  }

  return "cpu";
}

export function parseAtlasSideBarLocation(
  value: unknown,
): AtlasSideBarLocation | null {
  return value === "left" || value === "right" ? value : null;
}

export function parseLocalEngineType(value: unknown): LocalEngineType | null {
  return value === "cpu" || value === "cuda" || value === "vulkan"
    ? value
    : null;
}

export function formatLocalEngineType(engineType: LocalEngineType): string {
  if (engineType === "cuda") {
    return "GPU NVIDIA CUDA";
  }

  if (engineType === "vulkan") {
    return "GPU Vulkan";
  }

  return "CPU";
}

export function normalizeFolderPath(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function throwIfRagIndexingAborted(signal: AbortSignal): void {
  if (!signal.aborted) {
    return;
  }

  const error = new Error("Indexação RAG cancelada.");
  error.name = "AbortError";
  throw error;
}