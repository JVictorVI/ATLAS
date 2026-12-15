import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createHardwareDiagnosticEnvironment as create, GiB, MiB, nvidiaCommands } from "../../helpers/hardware-diagnostic-environment.mjs";

describe("HardwareDiagnosticService", () => {
  test("collects Windows RAM, CPU, registry GPU and free space into the public payload", async t => {
    const h = create(t); const info = await h.service.getHardwareInfo();
    assert.deepEqual(info, {
      ram: "32 GB", cpu: "Workstation CPU, 12 núcleos lógicos", gpu: "Radeon RX 7800 - 8 GB VRAM", gpuName: "Radeon RX 7800", gpuVendor: "amd",
      storage: "UNKNOWN com 100 GB livres", ramBytes: 32 * GiB, cpuCores: 12, gpuVramBytes: 8 * GiB, storageFreeBytes: 100 * GiB, storageType: "UNKNOWN",
    });
    assert.deepEqual(h.osCalls, []);
    assert.ok(h.calls.every(call => call.options.encoding === "utf8" && call.options.timeout === 5000 && call.options.windowsHide === true));
    for (const call of h.calls.filter(call => call.command === "powershell.exe")) { assert.deepEqual(call.args.slice(0, 2), ["-NoProfile", "-Command"]); }
  });

  test("collects Linux RAM and CPU from os, GPU name from PCI and VRAM from DRM", async t => {
    const h = create(t, "linux"); const info = await h.service.getHardwareInfo();
    assert.equal(info.ramBytes, 16 * GiB); assert.equal(info.cpuCores, 4); assert.equal(info.cpu, "Fallback CPU, 4 núcleos lógicos");
    assert.equal(info.gpuVendor, "amd"); assert.equal(info.gpuVramBytes, 8 * GiB);
    assert.match(info.gpuName, /AMD Radeon/); assert.equal(info.storageFreeBytes, 0); assert.equal(info.storageType, "UNKNOWN");
    assert.deepEqual(h.calls.map(call => call.kind), ["pci", "nvidia", "drm"]);
    assert.ok(h.calls.every(call => call.options.timeout === 5000));
    assert.equal(h.calls.find(call => call.kind === "nvidia").options.windowsHide, false);
  });

  for (const platform of ["darwin", "freebsd"]) {
    test(`uses OS fallbacks without Windows or Linux commands on ${platform}`, async t => {
      const h = create(t, platform); const info = await h.service.getHardwareInfo();
      assert.deepEqual(h.calls, []); assert.equal(info.ramBytes, 16 * GiB); assert.equal(info.cpuCores, 4);
      assert.equal(info.gpu, "GPU integrada ou VRAM não informada"); assert.equal(info.gpuName, ""); assert.equal(info.gpuVendor, "unknown");
      assert.equal(info.gpuVramBytes, 0); assert.equal(info.storageType, "UNKNOWN");
    });
  }

  test("concurrent callers share one collection and subsequent reads use the cache", async t => {
    const h = create(t); const first = h.service.getHardwareInfo(); const second = h.service.getHardwareInfo();
    const calls = h.calls.length; const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a, b); assert.deepEqual(await h.service.getHardwareInfo(), a); assert.equal(h.calls.length, calls);
  });

  test("clearCache forces collection of the current hardware on the next read", async t => {
    const h = create(t); const original = await h.service.getHardwareInfo(); const calls = h.calls.length;
    h.replies.ram = JSON.stringify(64 * GiB); h.service.clearCache();
    const next = await h.service.getHardwareInfo(); assert.equal(original.ramBytes, 32 * GiB); assert.equal(next.ramBytes, 64 * GiB);
    assert.equal(h.calls.length, calls * 2);
  });

  test("a collection invalidated while pending cannot repopulate the cleared cache", async t => {
    const h = create(t); const old = h.service.getHardwareInfo(); h.service.clearCache(); h.replies.ram = JSON.stringify(64 * GiB);
    assert.equal((await old).ramBytes, 32 * GiB);
    assert.equal((await h.service.getHardwareInfo()).ramBytes, 64 * GiB);
  });

  test("callers after invalidation share the new collection while older callers finish", async t => {
    const h = create(t); const old = h.service.getHardwareInfo(); const calls = h.calls.length;
    h.service.clearCache(); h.replies.ram = JSON.stringify(64 * GiB);
    const [previous, next, joined] = await Promise.all([old, h.service.getHardwareInfo(), h.service.getHardwareInfo()]);
    assert.equal(previous.ramBytes, 32 * GiB); assert.equal(next.ramBytes, 64 * GiB); assert.deepEqual(next, joined);
    assert.equal(h.calls.length, calls * 2); assert.equal((await h.service.getHardwareInfo()).ramBytes, 64 * GiB);
  });

  test("mutating a returned payload cannot change cached diagnostics or another caller's result", async t => {
    const h = create(t); const [a, b] = await Promise.all([h.service.getHardwareInfo(), h.service.getHardwareInfo()]);
    a.gpuVendor = "nvidia"; a.gpuVramBytes = 0; a.cpuCores = -1;
    assert.equal(b.gpuVendor, "amd"); assert.equal(b.gpuVramBytes, 8 * GiB);
    const next = await h.service.getHardwareInfo(); assert.equal(next.gpuVendor, "amd"); assert.equal(next.cpuCores, 12);
  });

  test("a failed collection releases its pending state so the next request can retry", async t => {
    const h = create(t, "darwin"); const error = new Error("OS memory read failed"); h.ramError = error;
    await assert.rejects(h.service.getHardwareInfo(), candidate => candidate === error);
    h.ramError = null; h.totalMemory = 64 * GiB;
    assert.equal((await h.service.getHardwareInfo()).ramBytes, 64 * GiB);
  });

  test("separate service instances do not share cached hardware", async t => {
    const h = create(t); await h.service.getHardwareInfo(); h.replies.ram = JSON.stringify(64 * GiB);
    assert.equal((await h.newService().getHardwareInfo()).ramBytes, 64 * GiB);
    assert.equal((await h.service.getHardwareInfo()).ramBytes, 32 * GiB);
  });

  for (const output of ["malformed JSON", "null", "0", "-1", '"Infinity"', "[]"]) {
    test(`falls back to os.totalmem for invalid Windows RAM ${output}`, async t => {
      const h = create(t); h.replies.ram = output; assert.equal((await h.service.getHardwareInfo()).ramBytes, 16 * GiB);
      assert.ok(h.osCalls.includes("totalmem"));
    });
  }

  test("falls back after a RAM command timeout without losing other hardware results", async t => {
    const h = create(t); h.replies.ram = Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" });
    const info = await h.service.getHardwareInfo(); assert.equal(info.ramBytes, 16 * GiB); assert.equal(info.cpuCores, 12); assert.equal(info.gpuVramBytes, 8 * GiB);
  });

  for (const [bytes, label] of [[1, "1 B"], [1024, "1 KB"], [2.4 * MiB, "2 MB"], [2 * 1024 ** 4, "2 TB"]]) {
    test(`formats RAM byte count ${bytes} as ${label}`, async t => {
      const h = create(t); h.replies.ram = JSON.stringify(bytes); assert.equal((await h.service.getHardwareInfo()).ram, label);
    });
  }

  test("sums logical processors across Windows CPU sockets and trims the display name", async t => {
    const h = create(t); h.replies.cpu = JSON.stringify([{ Name: "  Socket A  ", NumberOfLogicalProcessors: 8 }, { Name: "Socket B", NumberOfLogicalProcessors: "12" }]);
    const info = await h.service.getHardwareInfo(); assert.equal(info.cpuCores, 20); assert.equal(info.cpu, "Socket A, 20 núcleos lógicos");
  });

  test("ignores invalid CPU entries while retaining valid socket counts and names", async t => {
    const h = create(t); h.replies.cpu = JSON.stringify([null, { Name: "Valid CPU", NumberOfLogicalProcessors: 8 }, { Name: 123, NumberOfLogicalProcessors: -2 }, { NumberOfLogicalProcessors: "Infinity" }, { NumberOfLogicalProcessors: 1.5 }]);
    const info = await h.service.getHardwareInfo(); assert.equal(info.cpuCores, 8); assert.equal(info.cpu, "Valid CPU, 8 núcleos lógicos");
  });

  for (const count of [-1, 1.5, "Infinity", "invalid", null]) {
    test(`falls back to OS CPU count for invalid logical processors ${JSON.stringify(count)}`, async t => {
      const h = create(t); h.replies.cpu = JSON.stringify({ Name: "WMI CPU", NumberOfLogicalProcessors: count });
      const info = await h.service.getHardwareInfo(); assert.equal(info.cpuCores, 4); assert.equal(info.cpu, "WMI CPU, 4 núcleos lógicos");
    });
  }

  test("missing Windows CPU names use the OS name while keeping a valid WMI core count", async t => {
    const h = create(t); h.replies.cpu = JSON.stringify({ Name: "   ", NumberOfLogicalProcessors: 8 });
    const info = await h.service.getHardwareInfo(); assert.equal(info.cpuCores, 8); assert.equal(info.cpu, "Fallback CPU, 8 núcleos lógicos");
  });

  test("an unsafe sum of individually valid CPU counts falls back to the OS", async t => {
    const h = create(t); h.replies.cpu = JSON.stringify([
      { Name: "CPU", NumberOfLogicalProcessors: Number.MAX_SAFE_INTEGER },
      { Name: "CPU", NumberOfLogicalProcessors: Number.MAX_SAFE_INTEGER },
    ]);
    assert.equal((await h.service.getHardwareInfo()).cpuCores, 4);
  });

  test("malformed CPU JSON falls back and an empty OS CPU list has an explicit unknown name", async t => {
    const h = create(t); h.replies.cpu = "invalid"; h.cpus = [];
    const info = await h.service.getHardwareInfo(); assert.equal(info.cpuCores, 0); assert.equal(info.cpu, "Processador desconhecido, 0 núcleos lógicos");
  });

  test("uses registry VRAM when WMI reports a truncated four-gigabyte value", async t => {
    const h = create(t); const info = await h.service.getHardwareInfo();
    assert.equal(info.gpuVramBytes, 8 * GiB); assert.equal(h.warnings.length, 0);
  });

  test("registry selection keeps a preferred NVIDIA adapter's name and capacity together", async t => {
    const h = create(t); h.replies.registry = `Radeon Big|${24 * GiB}\nNVIDIA RTX|${6 * GiB}`;
    h.replies.controllers = JSON.stringify([{ Name: "NVIDIA RTX", AdapterRAM: 6 * GiB }, { Name: "Radeon Big", AdapterRAM: 24 * GiB }]);
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "nvidia"); assert.equal(info.gpuVramBytes, 6 * GiB);
  });

  test("a controller of another vendor cannot relabel registry VRAM as its own", async t => {
    const h = create(t); h.replies.controllers = JSON.stringify({ Name: "NVIDIA small", AdapterRAM: 2 * GiB });
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "amd"); assert.equal(info.gpuVramBytes, 8 * GiB);
    assert.match(info.gpuName, /Radeon/);
  });

  test("registry capacity without an adapter identity is not assigned a vendor from another source", async t => {
    const h = create(t); h.replies.registry = `|${8 * GiB}`; h.replies.nvidia = "NVIDIA RTX, [N/A]";
    h.replies.controllers = JSON.stringify({ Name: "NVIDIA small", AdapterRAM: 2 * GiB });
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuName, ""); assert.equal(info.gpuVendor, "unknown");
    assert.equal(info.gpuVramBytes, 8 * GiB);
  });

  test("registry ignores phantom adapters and nonfinite or negative capacities", async t => {
    const h = create(t); h.replies.registry = `Unknown|Infinity\nBad|-1\nPhantom|${256 * MiB}\nRadeon RX 7800|${8 * GiB}`;
    assert.equal((await h.service.getHardwareInfo()).gpuVramBytes, 8 * GiB);
  });

  test("a small positive registry adapter is used if no larger adapter exists", async t => {
    const h = create(t); h.replies.registry = `Radeon RX 7800|${256 * MiB}`;
    assert.equal((await h.service.getHardwareInfo()).gpuVramBytes, 256 * MiB);
  });

  test("registry failures preserve stderr diagnostics and allow a valid controller fallback", async t => {
    const h = create(t); h.replies.registry = Object.assign(new Error("Registry denied"), { stderr: Buffer.from("Access denied") });
    h.replies.controllers = JSON.stringify({ Name: "Intel Arc", AdapterRAM: 2 * GiB });
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "intel"); assert.equal(info.gpuVramBytes, 2 * GiB);
    assert.ok(h.warnings.some(args => args.some(value => String(value).includes("Access denied"))));
  });

  for (const candidate of nvidiaCommands) {
    test(`tries NVIDIA command candidates until ${candidate} succeeds`, async t => {
      const h = create(t); h.probe = call => {
        if (call.kind !== "nvidia") { return h.respond(call); }
        if (call.command !== candidate) { throw new Error("Executable unavailable"); }
        return "NVIDIA RTX 4080, 16384";
      };
      const info = await h.service.getHardwareInfo(); assert.equal(info.gpuName, "NVIDIA RTX 4080"); assert.equal(info.gpuVramBytes, 16 * GiB);
      const attempts = h.calls.filter(call => call.kind === "nvidia");
      assert.deepEqual(attempts.map(call => call.command), nvidiaCommands.slice(0, nvidiaCommands.indexOf(candidate) + 1));
      assert.deepEqual(attempts[0].args, ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
    });
  }

  test("NVIDIA CLI memory takes precedence and multiple GPU capacities are added", async t => {
    const h = create(t); h.replies.nvidia = " NVIDIA RTX A, 8192\r\n NVIDIA RTX B, 4096";
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuName, "NVIDIA RTX A, NVIDIA RTX B"); assert.equal(info.gpuVramBytes, 12 * GiB);
    assert.equal(info.gpuVendor, "nvidia");
  });

  test("invalid NVIDIA memory rows cannot subtract from valid VRAM", async t => {
    const h = create(t); h.replies.nvidia = "NVIDIA RTX A, 8192\nNVIDIA RTX B, -2048\nInvalid, N/A";
    assert.equal((await h.service.getHardwareInfo()).gpuVramBytes, 8 * GiB);
  });

  test("missing NVIDIA memory still permits a registry capacity fallback", async t => {
    const h = create(t); h.replies.registry = `NVIDIA RTX A|${6 * GiB}`; h.replies.nvidia = "NVIDIA RTX A, [N/A]";
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuName, "NVIDIA RTX A"); assert.equal(info.gpuVramBytes, 6 * GiB);
  });

  test("a NVIDIA name without memory cannot claim another vendor's registry capacity", async t => {
    const h = create(t); h.replies.nvidia = "NVIDIA RTX, [N/A]";
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "amd"); assert.equal(info.gpuVramBytes, 8 * GiB);
    assert.match(info.gpuName, /Radeon/);
  });

  test("a WMI capacity fallback retains its own adapter name when NVIDIA has no memory", async t => {
    const h = create(t); delete h.replies.registry; h.replies.nvidia = "NVIDIA RTX, [N/A]";
    h.replies.controllers = JSON.stringify({ Name: "AMD Radeon", AdapterRAM: 8 * GiB });
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "amd"); assert.equal(info.gpuName, "AMD Radeon");
    assert.equal(info.gpuVramBytes, 8 * GiB);
  });

  test("WMI selects a preferred physical GPU without adding another vendor's capacity", async t => {
    const h = create(t); delete h.replies.registry;
    h.replies.controllers = JSON.stringify([{ Name: "Intel UHD", AdapterRAM: GiB }, { Name: "AMD Radeon", AdapterRAM: 8 * GiB }, { Name: "NVIDIA GTX", AdapterRAM: 6 * GiB }]);
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "nvidia"); assert.equal(info.gpuVramBytes, 6 * GiB);
  });

  test("WMI excludes remote/basic display adapters and selects larger capacity within a vendor", async t => {
    const h = create(t); delete h.replies.registry;
    h.replies.controllers = JSON.stringify([{ Name: "Microsoft Basic Display Adapter", AdapterRAM: 99 * GiB }, { Name: "Remote Display", AdapterRAM: 99 * GiB }, { Name: "AMD Radeon small", AdapterRAM: GiB }, { Name: "AMD Radeon big", AdapterRAM: 8 * GiB }]);
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuName, "AMD Radeon big"); assert.equal(info.gpuVramBytes, 8 * GiB);
  });

  for (const [bytes, expected] of [[3.5 * GiB, 3.5 * GiB], [4 * GiB, 0], [4.3 * GiB, 0], [4.3 * GiB + 1, 4.3 * GiB + 1]]) {
    test(`checks the WMI truncation heuristic at ${bytes} bytes`, async t => {
      const h = create(t); delete h.replies.registry; h.replies.controllers = JSON.stringify({ Name: "AMD Radeon", AdapterRAM: bytes });
      const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVramBytes, expected);
      assert.equal(h.warnings.some(args => String(args[0]).includes("truncado")), expected === 0);
    });
  }

  for (const bytes of [-1, "Infinity", "NaN", null]) {
    test(`invalid controller VRAM ${JSON.stringify(bytes)} is represented as unavailable`, async t => {
      const h = create(t); delete h.replies.registry; h.replies.controllers = JSON.stringify({ Name: "AMD Radeon", AdapterRAM: bytes });
      const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVramBytes, 0); assert.equal(info.gpu, "AMD Radeon");
    });
  }

  for (const [name, vendor] of [["GeForce", "nvidia"], ["Quadro", "nvidia"], ["Tesla", "nvidia"], ["RTX", "nvidia"], ["GTX", "nvidia"], ["Advanced Micro Devices", "amd"], ["Radeon", "amd"], ["Intel Arc", "intel"], ["Iris Xe", "intel"], ["UHD Graphics", "intel"], ["Unknown GPU", "unknown"]]) {
    test(`detects vendor ${vendor} from GPU name ${name}`, async t => {
      const h = create(t, "linux"); h.replies.pci = name; assert.equal((await h.service.getHardwareInfo()).gpuVendor, vendor);
    });
  }

  test("Linux prefers NVIDIA name and memory together when PCI lists a different GPU first", async t => {
    const h = create(t, "linux"); h.replies.nvidia = "NVIDIA RTX 4090, 24576";
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "nvidia"); assert.equal(info.gpuName, "NVIDIA RTX 4090");
    assert.equal(info.gpuVramBytes, 24 * GiB); assert.ok(!h.calls.some(call => call.kind === "drm"));
  });

  test("Linux can report a CLI GPU even when PCI is unavailable", async t => {
    const h = create(t, "linux"); delete h.replies.pci; h.replies.nvidia = "NVIDIA RTX, 8192";
    const info = await h.service.getHardwareInfo(); assert.equal(info.gpuVendor, "nvidia"); assert.equal(info.gpuVramBytes, 8 * GiB);
  });

  for (const output of ["-1", "Infinity", "not a number", ""]) {
    test(`invalid Linux DRM output ${JSON.stringify(output)} leaves VRAM unavailable`, async t => {
      const h = create(t, "linux"); h.replies.drm = output; assert.equal((await h.service.getHardwareInfo()).gpuVramBytes, 0);
    });
  }

  test("Linux command failures return partial hardware without rejecting the request", async t => {
    const h = create(t, "linux"); h.noGpu(); const info = await h.service.getHardwareInfo();
    assert.equal(info.gpuVramBytes, 0); assert.equal(info.gpuVendor, "unknown"); assert.equal(info.ramBytes, 16 * GiB);
  });

  for (const mediaType of [3, 4, 12]) {
    test(`Win32_LogicalDisk MediaType ${mediaType} does not classify the disk as SSD or HDD`, async t => {
      const h = create(t); h.replies.storage = JSON.stringify({ FreeSpace: 100 * GiB, MediaType: mediaType });
      const info = await h.service.getHardwareInfo(); assert.equal(info.storageType, "UNKNOWN"); assert.equal(info.storageFreeBytes, 100 * GiB);
    });
  }

  for (const output of ["invalid", "null", JSON.stringify({ FreeSpace: -1 }), JSON.stringify({ FreeSpace: "Infinity" }), JSON.stringify({ FreeSpace: 0 })]) {
    test(`invalid or zero disk free space ${output} does not leak invalid numeric values`, async t => {
      const h = create(t); h.replies.storage = output; const info = await h.service.getHardwareInfo();
      assert.equal(info.storageFreeBytes, 0); assert.equal(info.storageType, "UNKNOWN"); assert.equal(info.storage, "UNKNOWN com 0 B livres");
    });
  }

  test("Windows command failures still yield OS RAM/CPU and explicit unknown GPU/storage", async t => {
    const h = create(t); h.replies = {}; const info = await h.service.getHardwareInfo();
    assert.equal(info.ramBytes, 16 * GiB); assert.equal(info.cpuCores, 4); assert.equal(info.gpuVendor, "unknown");
    assert.equal(info.gpuVramBytes, 0); assert.equal(info.storageFreeBytes, 0);
  });
});
