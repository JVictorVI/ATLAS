import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { execFileSync } from "child_process";

import { AtlasLocalModelDiscoveryService } from "../services/AtlasLocalModelDiscoveryService";
import { AtlasConfigManager } from "../managers/AtlasConfigManager";
import { ATLAS_LOCAL_MODEL_DEFAULTS } from "../services/AtlasLocalModelDefaults";
import { inferParameterCountFromFileName } from "../utils/ModelParameterCount";

type GpuMemoryInfo = {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  label: string;
  totalLabel: string;
  usedLabel: string;
  freeLabel: string;
};

type LayerCountCacheEntry = {
  size: number;
  mtimeMs: number;
  value: number | null;
};

type LocalEngineType = "cpu" | "cuda" | "vulkan";

export class ChatModelWebviewService {
  private readonly modelListRevisions = new WeakMap<vscode.Webview, number>();
  private readonly layerCountCache = new Map<string, LayerCountCacheEntry>();
  private gpuMemoryCache: {
    expiresAt: number;
    value: GpuMemoryInfo | null;
  } | null = null;

  constructor(
    private readonly localModelDiscoveryService: AtlasLocalModelDiscoveryService,
    private readonly configManager: AtlasConfigManager,
    private readonly isLocalEngineRunning: () => boolean,
    private readonly getAvailableLocalEngineTypes: () => LocalEngineType[],
  ) {}

  public sendModelsToWebview(webview: vscode.Webview): void {
    const revision = (this.modelListRevisions.get(webview) ?? 0) + 1;
    this.modelListRevisions.set(webview, revision);
    const localModels = this.localModelDiscoveryService.refreshLocalModels();
    const totalSizeBytes = localModels.reduce(
      (sum, model) =>
        sum + (model.path ? this.getFileSizeBytes(model.path) : 0),
      0,
    );

    this.postModelsToWebview(webview, {
      localModels,
      totalSizeBytes,
      gpuMemory: null,
      includeLayerInfo: false,
    });

    setTimeout(() => {
      if (this.modelListRevisions.get(webview) !== revision) {
        return;
      }
      this.postModelsToWebview(webview, {
        localModels,
        totalSizeBytes,
        gpuMemory: this.getCachedGpuMemoryInfo(),
        includeLayerInfo: true,
      });
    }, 250);
  }

  public applySafeGpuLayersForModelPath(modelPath: string): number | null {
    const resolvedModelPath = path.resolve(modelPath);
    const model = this.configManager
      .getLocalModels()
      .find(
        (candidate) =>
          candidate.path &&
          path.resolve(candidate.path) === resolvedModelPath,
      );

    if (!model?.path) {
      return null;
    }

    const totalLayers =
      this.getCachedGgufLayerCount(model.path) ??
      this.inferLayerCountFromModelLabel(model.name, model.metadata?.tags?.[0]);
    const layerBytes = this.getEstimatedLayerBytes(model.path, totalLayers);
    const gpuMemory = this.getCachedGpuMemoryInfo();
    const safeLayers = this.calculateSafeGpuLayers(
      gpuMemory?.totalBytes ?? 0,
      layerBytes,
      totalLayers,
    );

    this.configManager.updateModel(model.id, {
      parameters: {
        gpuLayers: safeLayers,
      },
      metadata: {
        gpuLayersAutoConfiguredAt: new Date().toISOString(),
        gpuLayersAutoConfiguredMode: "safe",
      },
    });

    return safeLayers;
  }

  private postModelsToWebview(
    webview: vscode.Webview,
    options: {
      localModels: ReturnType<AtlasConfigManager["getLocalModels"]>;
      totalSizeBytes: number;
      gpuMemory: GpuMemoryInfo | null;
      includeLayerInfo: boolean;
    },
  ): void {
    const { localModels, totalSizeBytes, gpuMemory, includeLayerInfo } =
      options;
    const modelsList = localModels.map((model) => ({
      id: model.id,
      name: model.name || model.id,
      provider: model.provider || "Local",
      enabled: model.enabled !== false,
      tag: model.metadata?.tags?.[0] || "LLM",
      quant: model.metadata?.quantization || "-",
      date: model.metadata?.installedAt
        ? new Date(model.metadata.installedAt).toLocaleDateString("pt-BR")
        : "-",
      parameterCount: model.path
        ? inferParameterCountFromFileName(path.basename(model.path))
        : "Não identificado",
      size: model.metadata?.size || "-",
      sizeBytes: model.path ? this.getFileSizeBytes(model.path) : 0,
      layerInfo: {
        totalLayers:
          includeLayerInfo && model.path
            ? this.getCachedGgufLayerCount(model.path)
            : null,
      },
      hardware: {
        gpuMemory,
      },
      params: {
        gpu:
          model.parameters?.gpuLayers ?? ATLAS_LOCAL_MODEL_DEFAULTS.gpuLayers,
        temp:
          model.parameters?.temperature ??
          ATLAS_LOCAL_MODEL_DEFAULTS.temperature,
        topP: model.parameters?.topP ?? ATLAS_LOCAL_MODEL_DEFAULTS.topP,
        context:
          model.parameters?.contextWindow ??
          ATLAS_LOCAL_MODEL_DEFAULTS.contextWindow,
        maxTokens:
          model.parameters?.maxTokens ?? ATLAS_LOCAL_MODEL_DEFAULTS.maxTokens,
        threads:
          model.parameters?.threads ?? ATLAS_LOCAL_MODEL_DEFAULTS.threads,
        batchSize:
          model.parameters?.batchSize ?? ATLAS_LOCAL_MODEL_DEFAULTS.batchSize,
        microBatchSize:
          model.parameters?.microBatchSize ??
          ATLAS_LOCAL_MODEL_DEFAULTS.microBatchSize,
        flashAttention:
          model.parameters?.flashAttention ??
          ATLAS_LOCAL_MODEL_DEFAULTS.flashAttention,
        kvCacheType:
          model.parameters?.kvCacheType ??
          ATLAS_LOCAL_MODEL_DEFAULTS.kvCacheType,
        loadMode:
          model.parameters?.loadMode ?? ATLAS_LOCAL_MODEL_DEFAULTS.loadMode,
      },
      customPrompt: !!model.custom?.systemPrompt,
      systemPrompt: model.custom?.systemPrompt || "",
    }));

    void webview
      .postMessage({
        type: "updateModelsList",
        models: modelsList,
        selectedLocalModelId:
          this.configManager.getActiveLocalModel()?.id ?? null,
        health: {
          engineType: this.getConfiguredEngineType(),
          availableEngineTypes: this.getAvailableLocalEngineTypes(),
          engineRunning: this.isLocalEngineRunning(),
          gpuMemory,
          modelsDir: this.localModelDiscoveryService.getModelsDir(),
          modelsCount: localModels.length,
          totalSizeBytes,
          totalSizeLabel: this.formatBytes(totalSizeBytes),
        },
      })
      .then(undefined, () => undefined);
  }

  private getFileSizeBytes(filePath: string): number {
    try {
      return fs.statSync(filePath).size;
    } catch {
      return 0;
    }
  }

  private getEstimatedLayerBytes(filePath: string, totalLayers: number): number {
    const sizeBytes = this.getFileSizeBytes(filePath);

    if (!sizeBytes || !totalLayers) {
      return 0;
    }

    return sizeBytes / totalLayers;
  }

  private calculateSafeGpuLayers(
    totalVramBytes: number,
    layerBytes: number,
    totalLayers: number,
  ): number {
    if (!totalVramBytes || !layerBytes || !totalLayers) {
      return 0;
    }

    const safeReserveBytes = Math.max(
      512 * 1024 ** 2,
      totalVramBytes * 0.14,
    );
    const safeUsableBytes = Math.max(
      0,
      totalVramBytes * 0.86 - safeReserveBytes,
    );

    return this.clamp(
      Math.floor(safeUsableBytes / layerBytes),
      0,
      totalLayers,
    );
  }

  private inferLayerCountFromModelLabel(name?: string, tag?: string): number {
    const label = `${name || ""} ${tag || ""}`.toLowerCase();
    const match = label.match(/(\d+(?:\.\d+)?)\s*b/);
    const params = match ? Number(match[1]) : 8;

    if (params >= 65) {
      return 80;
    }

    if (params >= 30) {
      return 64;
    }

    if (params >= 13) {
      return 40;
    }

    return 32;
  }

  private clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) {
      return min;
    }

    return Math.max(min, Math.min(max, value));
  }

  private getCachedGpuMemoryInfo(): GpuMemoryInfo | null {
    const now = Date.now();

    if (this.gpuMemoryCache && this.gpuMemoryCache.expiresAt > now) {
      return this.gpuMemoryCache.value;
    }

    const value = this.getGpuMemoryInfo();
    this.gpuMemoryCache = {
      value,
      expiresAt: now + 10000,
    };

    return value;
  }

  private getGpuMemoryInfo(): GpuMemoryInfo | null {
    if (process.platform !== "win32") {
      return null;
    }

    const nvidiaMemory = this.getNvidiaGpuMemoryInfo();
    if (nvidiaMemory) {
      return nvidiaMemory;
    }

    const registryMemory = this.getWindowsRegistryGpuMemoryInfo();
    if (registryMemory) {
      return registryMemory;
    }

    try {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty AdapterRAM | ConvertTo-Json",
        ],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      );
      const parsed = JSON.parse(output.trim());
      const values = Array.isArray(parsed) ? parsed : [parsed];
      const totalBytes = values
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value) && value > 0)
        .reduce((sum, value) => sum + value, 0);

      if (totalBytes <= 0) {
        return null;
      }

      if (this.looksLikeTruncatedWmiVram(totalBytes)) {
        return null;
      }

      return {
        totalBytes,
        label: this.formatBytes(totalBytes),
        totalLabel: this.formatBytes(totalBytes),
        usedBytes: 0,
        usedLabel: this.formatBytes(0),
        freeBytes: totalBytes,
        freeLabel: this.formatBytes(totalBytes),
      };
    } catch {
      return null;
    }
  }

  private getWindowsRegistryGpuMemoryInfo(): GpuMemoryInfo | null {
    try {
      const script = [
        "$ErrorActionPreference = 'SilentlyContinue'",
        "$path = 'SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'",
        "$key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($path)",
        "if ($key) {",
        "  foreach ($subName in $key.GetSubKeyNames()) {",
        "    $sub = $key.OpenSubKey($subName)",
        "    if ($sub) {",
        "      $mem = $sub.GetValue('HardwareInformation.qwMemorySize')",
        "      if ($mem) { Write-Output $mem }",
        "    }",
        "  }",
        "}",
      ].join("; ");
      const output = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-Command", script],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      );
      const values = output
        .trim()
        .split(/\r?\n/)
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isFinite(value) && value > 0);
      const realValues = values.filter((value) => value >= 512 * 1024 ** 2);
      const totalBytes = (realValues.length > 0 ? realValues : values).reduce(
        (sum, value) => sum + value,
        0,
      );

      if (totalBytes <= 0) {
        return null;
      }

      return {
        totalBytes,
        label: this.formatBytes(totalBytes),
        totalLabel: this.formatBytes(totalBytes),
        usedBytes: 0,
        usedLabel: this.formatBytes(0),
        freeBytes: totalBytes,
        freeLabel: this.formatBytes(totalBytes),
      };
    } catch {
      return null;
    }
  }

  private getNvidiaGpuMemoryInfo(): GpuMemoryInfo | null {
    try {
      const output = execFileSync(
        "nvidia-smi.exe",
        [
          "--query-gpu=memory.total,memory.used",
          "--format=csv,noheader,nounits",
        ],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      );
      const rows = output
        .trim()
        .split(/\r?\n/)
        .map((row) => row.split(",").map((value) => Number(value.trim())))
        .filter(
          ([total, used]) =>
            Number.isFinite(total) && total > 0 &&
            Number.isFinite(used) && used >= 0,
        );

      if (rows.length === 0) {
        return null;
      }

      const totals = rows.reduce(
        (acc, [totalMb, usedMb]) => ({
          totalBytes: acc.totalBytes + totalMb * 1024 ** 2,
          usedBytes: acc.usedBytes + usedMb * 1024 ** 2,
        }),
        { totalBytes: 0, usedBytes: 0 },
      );
      const freeBytes = Math.max(0, totals.totalBytes - totals.usedBytes);

      return {
        ...totals,
        freeBytes,
        label: this.formatBytes(totals.totalBytes),
        totalLabel: this.formatBytes(totals.totalBytes),
        usedLabel: this.formatBytes(totals.usedBytes),
        freeLabel: this.formatBytes(freeBytes),
      };
    } catch {
      return null;
    }
  }

  private getConfiguredEngineType(): "cpu" | "cuda" | "vulkan" {
    const localEngine = this.configManager.getConfig().custom?.localEngine;

    if (typeof localEngine !== "object" || localEngine === null) {
      return "cpu";
    }

    const engineType = (localEngine as Record<string, unknown>).engineType;

    if (engineType === "cuda" || engineType === "vulkan") {
      return engineType;
    }

    return "cpu";
  }

  private looksLikeTruncatedWmiVram(vram: number): boolean {
    return vram > 3.5 * 1024 ** 3 && vram <= 4.3 * 1024 ** 3;
  }

  private getCachedGgufLayerCount(filePath: string): number | null {
    try {
      const stat = fs.statSync(filePath);
      const cached = this.layerCountCache.get(filePath);

      if (
        cached &&
        cached.size === stat.size &&
        cached.mtimeMs === stat.mtimeMs
      ) {
        return cached.value;
      }

      const value = this.getGgufLayerCount(filePath);
      this.layerCountCache.set(filePath, {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        value,
      });

      return value;
    } catch {
      return null;
    }
  }

  private getGgufLayerCount(filePath: string): number | null {
    try {
      const fd = fs.openSync(filePath, "r");

      try {
        const fileSize = fs.fstatSync(fd).size;
        const header = this.readGgufBytes(fd, 0, 24);

        if (header.toString("utf8", 0, 4) !== "GGUF") {
          return null;
        }

        const metadataCount = Number(header.readBigUInt64LE(16));
        if (
          !Number.isSafeInteger(metadataCount) ||
          metadataCount > Math.floor((fileSize - 24) / 13)
        ) {
          return null;
        }
        let offset = 24;

        for (let index = 0; index < metadataCount; index += 1) {
          const keyLength = Number(this.readUInt64(fd, offset));
          offset += 8;

          const keyBuffer = this.readGgufBytes(fd, offset, keyLength);
          offset += keyLength;

          const valueType = this.readUInt32(fd, offset);
          offset += 4;

          if (keyBuffer.toString("utf8").endsWith(".block_count")) {
            const value = this.readMetadataIntegerValue(fd, offset, valueType);
            return value !== null && Number.isSafeInteger(value) && value > 0
              ? value
              : null;
          }

          offset = this.skipGgufMetadataValue(fd, offset, valueType);
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }

    return null;
  }

  private readMetadataIntegerValue(
    fd: number,
    offset: number,
    valueType: number,
  ): number | null {
    if (valueType === 4) {
      return this.readUInt32(fd, offset);
    }

    if (valueType === 5) {
      return this.readInt32(fd, offset);
    }

    if (valueType === 10) {
      return Number(this.readUInt64(fd, offset));
    }

    if (valueType === 11) {
      return Number(this.readGgufBytes(fd, offset, 8).readBigInt64LE(0));
    }

    return null;
  }

  private skipGgufMetadataValue(
    fd: number,
    offset: number,
    valueType: number,
    depth = 0,
  ): number {
    if (depth > 16) {
      throw new Error("GGUF metadata nesting limit exceeded");
    }
    const fixedSizes: Record<number, number> = {
      0: 1,
      1: 1,
      2: 2,
      3: 2,
      4: 4,
      5: 4,
      6: 4,
      7: 1,
      10: 8,
      11: 8,
      12: 8,
    };

    if (typeof fixedSizes[valueType] === "number") {
      return this.checkedGgufOffset(fd, offset, fixedSizes[valueType]);
    }

    if (valueType === 8) {
      const length = Number(this.readUInt64(fd, offset));
      return this.checkedGgufOffset(fd, offset + 8, length);
    }

    if (valueType === 9) {
      const itemType = this.readUInt32(fd, offset);
      const itemCount = Number(this.readUInt64(fd, offset + 4));
      let cursor = offset + 12;

      if (typeof fixedSizes[itemType] === "number") {
        return this.checkedGgufOffset(fd, cursor, itemCount * fixedSizes[itemType]);
      }
      const minimumSize = itemType === 8 ? 8 : itemType === 9 ? 12 : 0;
      if (!minimumSize || !Number.isSafeInteger(itemCount) || itemCount < 0) {
        throw new Error("Invalid GGUF metadata array");
      }
      this.checkedGgufOffset(fd, cursor, itemCount * minimumSize);

      for (let index = 0; index < itemCount; index += 1) {
        cursor = this.skipGgufMetadataValue(fd, cursor, itemType, depth + 1);
      }

      return cursor;
    }

    throw new Error("Unsupported GGUF metadata type");
  }

  private checkedGgufOffset(fd: number, offset: number, length: number): number {
    const end = offset + length;
    if (
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 ||
      !Number.isSafeInteger(end) || end > fs.fstatSync(fd).size
    ) {
      throw new Error("Invalid GGUF metadata range");
    }
    return end;
  }

  private readGgufBytes(fd: number, offset: number, length: number): Buffer {
    this.checkedGgufOffset(fd, offset, length);
    const buffer = Buffer.alloc(length);
    if (fs.readSync(fd, buffer, 0, length, offset) !== length) {
      throw new Error("Incomplete GGUF metadata read");
    }
    return buffer;
  }

  private readUInt32(fd: number, offset: number): number {
    return this.readGgufBytes(fd, offset, 4).readUInt32LE(0);
  }

  private readInt32(fd: number, offset: number): number {
    return this.readGgufBytes(fd, offset, 4).readInt32LE(0);
  }

  private readUInt64(fd: number, offset: number): bigint {
    return this.readGgufBytes(fd, offset, 8).readBigUInt64LE(0);
  }

  private formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unitIndex = 0;

    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }

    return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
  }
}
