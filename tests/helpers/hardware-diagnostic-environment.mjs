import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/HardwareDiagnosticService.ts", { mockImports: ["os", "child_process"] });
export const GiB = 1024 ** 3;
export const MiB = 1024 ** 2;
export const nvidiaCommands = ["nvidia-smi", "nvidia-smi.exe", "C:\\Windows\\System32\\nvidia-smi.exe", "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe"];

function commandKind(command, args) {
  if (command.includes("nvidia-smi")) { return "nvidia"; }
  const script = args.at(-1);
  if (script.includes("Win32_ComputerSystem")) { return "ram"; }
  if (script.includes("Win32_Processor")) { return "cpu"; }
  if (script.includes("qwMemorySize")) { return "registry"; }
  if (script.includes("Win32_VideoController")) { return "controllers"; }
  if (script.includes("Win32_LogicalDisk")) { return "storage"; }
  if (script.includes("lspci")) { return "pci"; }
  if (script.includes("mem_info_vram_total")) { return "drm"; }
  throw new Error(`Unexpected hardware command: ${command}`);
}

// No real commands or OS hardware reads occur, on any host platform.
export function createHardwareDiagnosticEnvironment(t, platform = "win32") {
  const h = {
    calls: [], warnings: [], osCalls: [], totalMemory: 16 * GiB,
    cpus: Array.from({ length: 4 }, () => ({ model: "Fallback CPU" })),
    replies: {
      ram: JSON.stringify(32 * GiB), cpu: JSON.stringify({ Name: "  Workstation CPU  ", NumberOfLogicalProcessors: 12 }),
      registry: `Radeon RX 7800|${8 * GiB}`, controllers: JSON.stringify([{ Name: "Radeon RX 7800", AdapterRAM: 4 * GiB }]),
      storage: JSON.stringify({ FreeSpace: 100 * GiB, MediaType: 12 }), pci: "01:00.0 VGA compatible controller: AMD Radeon RX 7800", drm: String(8 * GiB),
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...descriptor, value: platform });
  t.after(() => Object.defineProperty(process, "platform", descriptor));
  t.mock.method(console, "warn", (...args) => h.warnings.push(args));
  h.respond = call => {
    const response = h.replies[call.kind];
    if (response instanceof Error) { throw response; }
    if (response === undefined) { throw new Error(`Fixture command unavailable: ${call.command}`); }
    return response;
  };
  const { HardwareDiagnosticService } = load({}, { imports: {
    os: {
      totalmem() { h.osCalls.push("totalmem"); if (h.ramError) { throw h.ramError; } return h.totalMemory; },
      cpus() { h.osCalls.push("cpus"); if (h.cpuError) { throw h.cpuError; } return h.cpus; },
    },
    child_process: { execFileSync(command, args, options) {
      const call = { kind: commandKind(command, args), command, args, options }; h.calls.push(call);
      if (h.probe) { return h.probe(call); }
      return h.respond(call);
    } },
  } });
  h.service = new HardwareDiagnosticService();
  h.newService = () => new HardwareDiagnosticService();
  h.noGpu = () => { delete h.replies.registry; delete h.replies.controllers; delete h.replies.nvidia; delete h.replies.pci; delete h.replies.drm; };
  return h;
}
