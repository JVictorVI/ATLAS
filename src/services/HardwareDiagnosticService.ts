import * as os from "os";
import { execFileSync } from "child_process";

export type GpuVendor = "nvidia" | "amd" | "intel" | "unknown";

export interface HardwareInfo {
  ram: string;
  cpu: string;
  gpu: string;
  gpuName: string;
  gpuVendor: GpuVendor;
  storage: string;
  ramBytes: number;
  cpuCores: number;
  gpuVramBytes: number;
  storageFreeBytes: number;
  storageType: "SSD" | "HDD" | "UNKNOWN";
}

export class HardwareDiagnosticService {
  private cachedInfo: HardwareInfo | null = null;
  private pendingInfo: Promise<HardwareInfo> | null = null;
  private cacheVersion = 0;

  async getHardwareInfo(): Promise<HardwareInfo> {
    if (this.cachedInfo) {
      return { ...this.cachedInfo };
    }

    if (!this.pendingInfo) {
      const version = this.cacheVersion;
      this.pendingInfo = this.collectHardwareInfo().then((info) => {
        if (version === this.cacheVersion) {
          this.cachedInfo = info;
        }
        return info;
      });
    }

    const pending = this.pendingInfo;
    try {
      return { ...await pending };
    } finally {
      if (this.pendingInfo === pending) {
        this.pendingInfo = null;
      }
    }
  }

  private async collectHardwareInfo(): Promise<HardwareInfo> {
    const [ramInfo, cpuInfo, gpuInfo, storageInfo] = await Promise.all([
      this.getRamInfo(),
      this.getCpuInfo(),
      this.getGpuInfo(),
      this.getStorageInfo(),
    ]);

    return {
      ram: this.formatBytes(ramInfo.total),
      cpu: `${cpuInfo.model}, ${cpuInfo.cores} núcleos lógicos`,
      gpu:
        gpuInfo.vram > 0
          ? `${gpuInfo.name ? `${gpuInfo.name} - ` : ""}${this.formatBytes(gpuInfo.vram)} VRAM`
          : gpuInfo.name || "GPU integrada ou VRAM não informada",
      gpuName: gpuInfo.name,
      gpuVendor: gpuInfo.vendor,
      storage: `${storageInfo.type} com ${this.formatBytes(storageInfo.free)} livres`,
      ramBytes: ramInfo.total,
      cpuCores: cpuInfo.cores,
      gpuVramBytes: gpuInfo.vram,
      storageFreeBytes: storageInfo.free,
      storageType: storageInfo.type,
    };

  }

  private async getRamInfo(): Promise<{ total: number }> {
    if (process.platform === "win32") {
      try {
        const output = execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_ComputerSystem | Select-Object -ExpandProperty TotalPhysicalMemory | ConvertTo-Json",
          ],
          { encoding: "utf8", timeout: 5000, windowsHide: true },
        );
        const total = Number(JSON.parse(output.trim()));
        if (Number.isFinite(total) && total > 0) {
          return { total };
        }
      } catch {
      }
    }

    const total = os.totalmem();
    return { total };
  }

  private async getCpuInfo(): Promise<{ model: string; cores: number }> {
    if (process.platform === "win32") {
      try {
        const output = execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_Processor | Select-Object Name,NumberOfLogicalProcessors | ConvertTo-Json",
          ],
          { encoding: "utf8", timeout: 5000, windowsHide: true },
        );
        const parsed = JSON.parse(output.trim());
        const cpus = (Array.isArray(parsed) ? parsed : [parsed]).filter(
          (cpu) => cpu && typeof cpu === "object" && !Array.isArray(cpu),
        );
        const model = cpus
          .map((cpu) => typeof cpu.Name === "string" ? cpu.Name.trim() : "")
          .find(Boolean);
        const cores = cpus
          .map((cpu) => Number(cpu.NumberOfLogicalProcessors))
          .filter((count) => Number.isSafeInteger(count) && count > 0)
          .reduce((sum, count) => sum + count, 0);
        const validCores = Number.isSafeInteger(cores) && cores > 0;
        const fallback = !model || !validCores ? os.cpus() : [];
        return {
          model: model || fallback[0]?.model || "Processador desconhecido",
          cores: validCores ? cores : fallback.length,
        };
      } catch {
      }
    }

    const cpus = os.cpus();
    return {
      model: cpus[0]?.model || "Processador desconhecido",
      cores: cpus.length,
    };
  }

  private async getGpuInfo(): Promise<{
    vram: number;
    name: string;
    vendor: GpuVendor;
  }> {
    let vram = 0;
    let name = "";

    if (process.platform === "win32") {
      const registryGpu = this.getWindowsRegistryGpuInfo();
      vram = registryGpu.vram;
      name = registryGpu.name;

      const controllers = this.getWindowsVideoControllers();
      const selected = this.selectPreferredWindowsVideoController(controllers);

      if (selected?.name && ((!name && vram === 0) ||
        this.detectGpuVendor(name) === this.detectGpuVendor(selected.name))) {
        name = selected.name;
      }

      const nvidia = this.getWindowsNvidiaSmiGpuInfo();

      if (nvidia.vram > 0) {
        name = nvidia.name || "NVIDIA";
        vram = nvidia.vram;
      } else if (nvidia.name && ((!name && vram === 0) || this.detectGpuVendor(name) === "nvidia")) {
        name = nvidia.name;
      }

      if (vram === 0) {
        const wmiVram = selected?.vram ?? 0;

        if (!this.looksLikeTruncatedWmiVram(wmiVram)) {
          vram = wmiVram;
          if (vram > 0 && selected?.name) {
            name = selected.name;
          }
        } else {
          console.warn(
            "[ATLAS] AdapterRAM via WMI parece truncado em ~4GB; ignorando o valor.",
          );
        }
      }
    } else if (process.platform === "linux") {
      name = this.getLinuxGpuName();

      const nvidia = this.getNvidiaSmiGpuInfo("nvidia-smi", false);
      vram = nvidia.vram;
      if (nvidia.name && (nvidia.vram > 0 || !name)) {
        name = nvidia.name;
      }
      if (!name && nvidia.vram > 0) {
        name = "NVIDIA";
      }

      if (vram === 0) {
        vram = this.getLinuxDrmVram();
      }
    }

    return { vram, name, vendor: this.detectGpuVendor(name) };
  }

  private selectPreferredWindowsVideoController(
    controllers: Array<{ name: string; vram: number }>,
  ): { name: string; vram: number } | undefined {
    const vendorPriority: Record<GpuVendor, number> = {
      nvidia: 3,
      amd: 2,
      intel: 1,
      unknown: 0,
    };

    return [...controllers].sort((left, right) => {
      const priorityDifference =
        vendorPriority[this.detectGpuVendor(right.name)] -
        vendorPriority[this.detectGpuVendor(left.name)];

      return priorityDifference || right.vram - left.vram;
    })[0];
  }

  private getWindowsRegistryGpuInfo(): { name: string; vram: number } {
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
        "      if ($mem) {",
        "        $desc = $sub.GetValue('DriverDesc')",
        "        Write-Output ('{0}|{1}' -f $desc, $mem)",
        "      }",
        "    }",
        "  }",
        "}",
      ].join("; ");

      const output = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-Command", script],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      );

      const adapters = output
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => {
          const [adapterName, memory] = line.split("|");

          return {
            name: (adapterName ?? "").trim(),
            vram: Number(memory) || 0,
          };
        })
        .filter((adapter) => Number.isFinite(adapter.vram) && adapter.vram > 0);

      const realAdapters = adapters.filter(
        (adapter) => adapter.vram >= 512 * 1024 ** 2,
      );
      const best = this.selectPreferredWindowsVideoController(
        realAdapters.length > 0 ? realAdapters : adapters,
      );

      return best ?? { name: "", vram: 0 };
    } catch (error) {
      const stderr =
        error && typeof error === "object" && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "").trim()
          : "";
      console.warn(
        "[ATLAS] Leitura de GPU via registro falhou:",
        error instanceof Error ? error.message : error,
        stderr ? `| stderr: ${stderr}` : "",
      );

      return { name: "", vram: 0 };
    }
  }

  private getWindowsNvidiaSmiGpuInfo(): { name: string; vram: number } {
    const candidates = [
      "nvidia-smi",
      "nvidia-smi.exe",
      "C:\\Windows\\System32\\nvidia-smi.exe",
      "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe",
    ];

    for (const candidate of candidates) {
      const gpu = this.getNvidiaSmiGpuInfo(candidate, true);

      if (gpu.name || gpu.vram > 0) {
        return gpu;
      }
    }

    return { name: "", vram: 0 };
  }

  private getWindowsVideoControllers(): Array<{ name: string; vram: number }> {
    try {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json",
        ],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      );
      const parsed = JSON.parse(output.trim());
      const controllers = Array.isArray(parsed) ? parsed : [parsed];

      return controllers
        .map((gpu) => ({
          name: String(gpu?.Name ?? "").trim(),
          vram: this.nonNegativeBytes(gpu?.AdapterRAM),
        }))
        .filter(
          (gpu) =>
            gpu.name &&
            !/microsoft basic|remote display/i.test(gpu.name),
        );
    } catch {
      return [];
    }
  }

  private getLinuxGpuName(): string {
    try {
      const output = execFileSync(
        "sh",
        [
          "-c",
          "command -v lspci >/dev/null 2>&1 && lspci | grep -Ei 'vga|3d|display' || true",
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      return output.trim().split(/\r?\n/)[0]?.trim() ?? "";
    } catch {
      return "";
    }
  }

  private getLinuxDrmVram(): number {
    try {
      const output = execFileSync(
        "sh",
        [
          "-c",
          "find /sys/class/drm -name mem_info_vram_total -print -quit 2>/dev/null | xargs -r cat",
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      const detected = Number(output.trim());
      return Number.isFinite(detected) && detected > 0 ? detected : 0;
    } catch {
      return 0;
    }
  }

  private getNvidiaSmiGpuInfo(
    command: string,
    windowsHide: boolean,
  ): { name: string; vram: number } {
    try {
      const output = execFileSync(
        command,
        ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
        { encoding: "utf8", timeout: 5000, windowsHide },
      );
      const gpus = output
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const [gpuName, gpuMemory] = line
            .split(",")
            .map((part) => part.trim());
          const memoryValue = Number(gpuMemory);

          return {
            name: gpuName,
            vram: this.nonNegativeBytes(memoryValue * 1024 ** 2),
          };
        })
        .filter((gpu) => gpu.name || gpu.vram > 0);

      return {
        name: gpus.map((gpu) => gpu.name).filter(Boolean).join(", "),
        vram: gpus.reduce((sum, gpu) => sum + gpu.vram, 0),
      };
    } catch {
      return { name: "", vram: 0 };
    }
  }

  private looksLikeTruncatedWmiVram(vram: number): boolean {
    return vram > 3.5 * 1024 ** 3 && vram <= 4.3 * 1024 ** 3;
  }

  private nonNegativeBytes(value: unknown): number {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  }

  private detectGpuVendor(name: string): GpuVendor {
    if (/nvidia|geforce|quadro|tesla|rtx|gtx/i.test(name)) {
      return "nvidia";
    }

    if (/amd|radeon|advanced micro devices/i.test(name)) {
      return "amd";
    }

    if (/intel|arc|iris|uhd/i.test(name)) {
      return "intel";
    }

    return "unknown";
  }

  private async getStorageInfo(): Promise<{
    free: number;
    type: "SSD" | "HDD" | "UNKNOWN";
  }> {
    if (process.platform === "win32") {
      try {
        const output = execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\" | Select-Object FreeSpace | ConvertTo-Json",
          ],
          { encoding: "utf8", timeout: 5000, windowsHide: true },
        );
        const parsed = JSON.parse(output.trim());
        const free = Number(parsed?.FreeSpace) || 0;
        if (Number.isFinite(free) && free > 0) {
          // Win32_LogicalDisk.MediaType does not identify SSD versus HDD.
          return { free, type: "UNKNOWN" };
        }
      } catch {
      }
    }

    return { free: 0, type: "UNKNOWN" };
  }

  private formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
      return "Desconhecido";
    }

    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unitIndex = 0;

    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex++;
    }

    return `${Math.round(value)} ${units[unitIndex]}`;
  }

  clearCache(): void {
    this.cacheVersion++;
    this.cachedInfo = null;
    this.pendingInfo = null;
  }
}
