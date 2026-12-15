import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createChatModelWebviewEnvironment as create, gguf, ggufString, uint32, uint64, MiB, GiB } from "../../helpers/chat-model-webview-environment.mjs";

const layer = (value, type = 4) => ({ key: "llama.block_count", type, data: type === 4 ? uint32(value) : uint64(value) });
const memory = (h, total = 8192, used = 2048) => { h.probe = ({ command }) => { assert.equal(command, "nvidia-smi.exe"); return `${total}, ${used}`; }; };
const totalLayers = h => { h.send(); return h.enrich().models[0].layerInfo.totalLayers; };

describe("ChatModelWebviewService", () => {
  test("sends discovered models immediately and enriches only after 250 ms", t => {
    const h = create(t); h.model(); memory(h);
    h.send();
    assert.equal(h.refreshes, 1);
    assert.equal(h.messages.length, 1);
    assert.equal(h.messages[0].type, "updateModelsList");
    assert.deepEqual(h.messages[0].models[0].layerInfo, { totalLayers: null });
    assert.equal(h.messages[0].health.gpuMemory, null);
    assert.equal(h.opens.length, 0); assert.equal(h.commands.length, 0);
    t.mock.timers.tick(249); assert.equal(h.messages.length, 1);
    t.mock.timers.tick(1);
    assert.equal(h.messages.length, 2);
    assert.equal(h.messages[1].models[0].layerInfo.totalLayers, 32);
    assert.equal(h.messages[1].health.gpuMemory.totalBytes, 8 * GiB);
    assert.equal(h.messages[1].models[0].hardware.gpuMemory.freeBytes, 6 * GiB);
  });

  test("maps metadata, date, parameter count, custom prompt and all configured parameters", t => {
    const h = create(t);
    const model = h.model("Mixtral-8x7B-Q4", gguf(), {
      provider: "llama.cpp", enabled: false,
      metadata: { tags: ["Code", "LLM"], quantization: "Q4_K_M", installedAt: "2025-01-02T12:00:00Z", size: "8 GB" },
      parameters: { gpuLayers: 12, temperature: 0, topP: 0, contextWindow: 4096, maxTokens: 1024, threads: 4, batchSize: 128, microBatchSize: 64, flashAttention: "off", kvCacheType: "q8_0", loadMode: "mmap" },
      custom: { systemPrompt: "Answer in Portuguese" },
    });
    h.activeId = model.id; h.running = true; h.available = ["cpu", "cuda"]; h.config.custom.localEngine.engineType = "cuda";
    h.send();
    const message = h.messages[0];
    assert.deepEqual(message.models[0], {
      id: model.id, name: model.name, provider: "llama.cpp", enabled: false, tag: "Code", quant: "Q4_K_M",
      date: new Date(model.metadata.installedAt).toLocaleDateString("pt-BR"), parameterCount: "8x7B", size: "8 GB", sizeBytes: fs.statSync(model.path).size,
      layerInfo: { totalLayers: null }, hardware: { gpuMemory: null },
      params: { gpu: 12, temp: 0, topP: 0, context: 4096, maxTokens: 1024, threads: 4, batchSize: 128, microBatchSize: 64, flashAttention: "off", kvCacheType: "q8_0", loadMode: "mmap" },
      customPrompt: true, systemPrompt: "Answer in Portuguese",
    });
    assert.equal(message.selectedLocalModelId, model.id);
    assert.deepEqual(message.health, {
      engineType: "cuda", availableEngineTypes: ["cpu", "cuda"], engineRunning: true, gpuMemory: null,
      modelsDir: path.join(h.root, "models"), modelsCount: 1, totalSizeBytes: fs.statSync(model.path).size, totalSizeLabel: `${fs.statSync(model.path).size} B`,
    });
  });

  test("uses defaults for models without optional fields or a file path", t => {
    const h = create(t); h.models.push({ id: "minimal" }); h.send();
    assert.deepEqual(h.messages[0].models[0], {
      id: "minimal", name: "minimal", provider: "Local", enabled: true, tag: "LLM", quant: "-", date: "-",
      parameterCount: "Não identificado", size: "-", sizeBytes: 0,
      layerInfo: { totalLayers: null }, hardware: { gpuMemory: null },
      params: { gpu: 0, temp: 0.4, topP: 0.95, context: 8192, maxTokens: 8192, threads: 0, batchSize: 0, microBatchSize: 0, flashAttention: "auto", kvCacheType: "auto", loadMode: "auto" },
      customPrompt: false, systemPrompt: "",
    });
    assert.equal(h.enrich().models[0].layerInfo.totalLayers, null); assert.equal(h.opens.length, 0);
  });

  test("reports empty discovery and no active selection", t => {
    const h = create(t); h.send(); const message = h.enrich();
    assert.deepEqual(message.models, []); assert.equal(message.selectedLocalModelId, null);
    assert.equal(message.health.modelsCount, 0); assert.equal(message.health.totalSizeLabel, "0 B");
  });

  test("missing or inaccessible files do not prevent listing other models or summing their sizes", t => {
    const h = create(t); const model = h.model(); h.sizes.set(model.path, 1.5 * GiB);
    h.models.push({ id: "missing", path: path.join(h.root, "absent.gguf") });
    h.send(); const message = h.enrich();
    assert.equal(message.health.totalSizeBytes, 1.5 * GiB); assert.equal(message.health.totalSizeLabel, "1.5 GB");
    assert.equal(message.models[1].sizeBytes, 0); assert.equal(message.models[1].layerInfo.totalLayers, null);
  });

  for (const [setting, expected] of [[undefined, "cpu"], [null, "cpu"], ["cuda", "cpu"], [{ engineType: "invalid" }, "cpu"], [{ engineType: "vulkan" }, "vulkan"]]) {
    test(`normalizes engine setting ${JSON.stringify(setting)} to ${expected}`, t => {
      const h = create(t); h.config.custom.localEngine = setting; h.send();
      assert.equal(h.messages[0].health.engineType, expected);
    });
  }

  test("ignores rejected webview posts in both update phases", async t => {
    const h = create(t); h.post = () => Promise.reject(new Error("Disposed webview"));
    h.send(); h.enrich(); await Promise.resolve();
    assert.equal(h.messages.length, 2);
  });

  test("an older delayed update cannot replace a more recent model list for the same webview", t => {
    const h = create(t); h.model("Old 8B"); h.send();
    t.mock.timers.tick(100); h.models = []; h.model("New 7B"); h.send();
    t.mock.timers.tick(150);
    assert.equal(h.messages.length, 2);
    t.mock.timers.tick(100);
    assert.deepEqual(h.messages.map(message => message.models[0].name), ["Old 8B", "New 7B", "New 7B"]);
  });

  test("independent webviews each receive their delayed enrichment", t => {
    const h = create(t); h.model(); const other = [];
    h.send(); h.service.sendModelsToWebview({ postMessage: async message => { other.push(message); return true; } }); h.enrich();
    assert.equal(h.messages.length, 2); assert.equal(other.length, 2);
    assert.equal(other[1].models[0].layerInfo.totalLayers, 32);
  });

  test("aggregates multiple NVIDIA GPUs, ignores invalid rows and hides command windows with a timeout", t => {
    const h = create(t); h.probe = () => "8192, 2048\r\ninvalid, N/A\r\n4096, 1024";
    h.send(); const gpu = h.enrich().health.gpuMemory;
    assert.deepEqual(gpu, { totalBytes: 12 * GiB, usedBytes: 3 * GiB, freeBytes: 9 * GiB, label: "12 GB", totalLabel: "12 GB", usedLabel: "3.0 GB", freeLabel: "9.0 GB" });
    assert.deepEqual(h.commands[0], {
      command: "nvidia-smi.exe", args: ["--query-gpu=memory.total,memory.used", "--format=csv,noheader,nounits"],
      options: { encoding: "utf8", timeout: 5000, windowsHide: true },
    });
  });

  test("falls back from NVIDIA to the registry and filters small phantom adapters", t => {
    const h = create(t); h.probe = ({ command, args }) => {
      if (command === "nvidia-smi.exe") { throw new Error("No NVIDIA"); }
      assert.match(args[2], /qwMemorySize/); return `${256 * MiB}\r\n${8 * GiB}\r\ninvalid\r\n${4 * GiB}`;
    };
    h.send(); const gpu = h.enrich().health.gpuMemory;
    assert.equal(gpu.totalBytes, 12 * GiB); assert.equal(gpu.usedBytes, 0); assert.equal(gpu.freeBytes, 12 * GiB);
    assert.equal(h.commands.length, 2); assert.equal(h.commands[1].options.windowsHide, true);
  });

  test("uses small registry adapters when there are no larger adapters", t => {
    const h = create(t); h.probe = ({ command }) => { if (command === "nvidia-smi.exe") { return "N/A"; } return String(256 * MiB); };
    h.send(); assert.equal(h.enrich().health.gpuMemory.totalBytes, 256 * MiB);
  });

  for (const output of [JSON.stringify(2 * GiB), JSON.stringify([2 * GiB, 6 * GiB, null, -1, "bad"])]) {
    test(`uses valid WMI memory from ${output}`, t => {
      const h = create(t); h.probe = ({ args }) => { if (!args.includes("-Command") || !args[2].includes("Get-CimInstance")) { throw new Error("Unavailable"); } return output; };
      h.send(); assert.equal(h.enrich().health.gpuMemory.totalBytes, output.startsWith("[") ? 8 * GiB : 2 * GiB);
      assert.equal(h.commands.length, 3);
    });
  }

  for (const output of ["invalid JSON", "0", String(4 * GiB), "[]"]) {
    test(`returns unknown memory for invalid or truncated WMI result ${output}`, t => {
      const h = create(t); h.probe = ({ args }) => { if (!args[2]?.includes("Get-CimInstance")) { throw new Error("Unavailable"); } return output; };
      h.send(); assert.equal(h.enrich().health.gpuMemory, null);
    });
  }

  test("invalid nonpositive NVIDIA readings allow registry fallback", t => {
    const h = create(t); h.probe = ({ command }) => command === "nvidia-smi.exe" ? "0, 0\n-2, 0\n4096, -10" : String(6 * GiB);
    h.send(); assert.equal(h.enrich().health.gpuMemory.totalBytes, 6 * GiB);
    assert.equal(h.commands.length, 2);
  });

  test("GPU usage above capacity never produces negative free memory", t => {
    const h = create(t); memory(h, 4096, 5000); h.send();
    assert.equal(h.enrich().health.gpuMemory.freeBytes, 0);
  });

  test("non-Windows hosts list and inspect GGUF without launching Windows commands", t => {
    const h = create(t, "linux"); h.model();
    assert.equal(totalLayers(h), 32); assert.equal(h.messages.at(-1).health.gpuMemory, null); assert.equal(h.commands.length, 0);
  });

  for (const available of [true, false]) {
    test(`caches ${available ? "available" : "unavailable"} GPU memory for exactly ten seconds`, t => {
      const h = create(t); if (available) { memory(h); }
      h.send(); h.enrich(); const calls = h.commands.length;
      t.mock.timers.tick(9749); h.send(); t.mock.timers.tick(250);
      assert.equal(h.commands.length, calls);
      t.mock.timers.tick(1); h.send(); h.enrich(); assert.equal(h.commands.length, calls * 2);
    });
  }

  for (const type of [4, 5, 10, 11]) {
    test(`reads block_count with GGUF integer type ${type} and closes the descriptor`, t => {
      const h = create(t); h.model("Model", gguf([{ key: "qwen2.block_count", type, data: type <= 5 ? uint32(40) : uint64(40) }]));
      assert.equal(totalLayers(h), 40); assert.equal(h.opens.length, 1); assert.equal(h.closes.length, 1); assert.equal(h.descriptors.size, 0);
    });
  }

  test("skips all fixed-size metadata types, strings and nested arrays before the layer count", t => {
    const h = create(t);
    const entries = [[0, 1], [1, 1], [2, 2], [3, 2], [4, 4], [5, 4], [6, 4], [7, 1], [10, 8], [11, 8], [12, 8]]
      .map(([type, size]) => ({ key: `ignored-${type}`, type, data: Buffer.alloc(size) }));
    entries.push({ key: "general.name", type: 8, data: ggufString("Modelo 🧠") });
    entries.push({ key: "tokens", type: 9, data: Buffer.concat([uint32(8), uint64(2), ggufString("one"), ggufString("two")]) });
    entries.push({ key: "nested", type: 9, data: Buffer.concat([uint32(9), uint64(1), uint32(4), uint64(2), uint32(7), uint32(8)]) });
    entries.push(layer(64)); h.model("Model", gguf(entries));
    assert.equal(totalLayers(h), 64);
  });

  test("caches a GGUF read and invalidates it when either modification time or size changes", t => {
    const h = create(t); const model = h.model();
    assert.equal(totalLayers(h), 32); assert.equal(totalLayers(h), 32); assert.equal(h.opens.length, 1);
    h.write(path.relative(h.root, model.path), gguf([layer(40)])); fs.utimesSync(model.path, 1700000001, 1700000001);
    assert.equal(totalLayers(h), 40); assert.equal(h.opens.length, 2);
    h.write(path.relative(h.root, model.path), gguf([{ key: "padding", type: 4, data: uint32(1) }, layer(80)]));
    fs.utimesSync(model.path, 1700000001, 1700000001);
    assert.equal(totalLayers(h), 80); assert.equal(h.opens.length, 3);
  });

  const invalidMetadataCount = gguf(); invalidMetadataCount.writeBigUInt64LE(2n ** 63n, 16);
  const excessiveNesting = Buffer.concat([
    ...Array.from({ length: 20 }, () => Buffer.concat([uint32(9), uint64(1)])),
    uint32(8), uint64(1), ggufString("leaf"),
  ]);
  const invalidFiles = [
    ["bad magic", Buffer.from("not GGUF")],
    ["no metadata", gguf([])],
    ["unrelated metadata", gguf([{ key: "general.alignment", type: 4, data: uint32(32) }])],
    ["unsupported block count", gguf([{ key: "llama.block_count", type: 8, data: ggufString("32") }])],
    ["truncated block count", gguf().subarray(0, -1)],
    ["zero block count", gguf([layer(0)])],
    ["negative int32 block count", gguf([{ key: "llama.block_count", type: 5, data: Buffer.from([255, 255, 255, 255]) }])],
    ["negative int64 block count", gguf([{ key: "llama.block_count", type: 11, data: Buffer.alloc(8, 255) }])],
    ["unsafe block count", gguf([layer(BigInt(Number.MAX_SAFE_INTEGER) + 1n, 10)])],
    ["unknown metadata type", gguf([{ key: "unknown", type: 99, data: Buffer.alloc(0) }, layer(32)])],
    ["unsafe key length", Buffer.concat([gguf().subarray(0, 24), uint64(BigInt(Number.MAX_SAFE_INTEGER) + 1n), Buffer.alloc(16)])],
    ["impossible metadata count", invalidMetadataCount],
    ["excessive array nesting", gguf([{ key: "array", type: 9, data: excessiveNesting }, layer(32)])],
    ["truncated string", gguf([{ key: "name", type: 8, data: uint64(500) }])],
    ["impossible array count", gguf([{ key: "array", type: 9, data: Buffer.concat([uint32(8), uint64(BigInt(Number.MAX_SAFE_INTEGER) + 1n)]) }])],
  ];
  for (const [label, data] of invalidFiles) {
    test(`rejects GGUF with ${label} without leaking file descriptors`, t => {
      const h = create(t); h.model("Invalid", data);
      assert.equal(totalLayers(h), null); assert.equal(h.descriptors.size, 0);
      assert.equal(h.opens.length, 1); assert.equal(h.closes.length, 1);
      assert.ok(h.reads < 100, "Malformed metadata must be rejected before excessive reads");
      assert.equal(totalLayers(h), null); assert.equal(h.opens.length, 1);
    });
  }

  test("a read failure closes the GGUF descriptor and a later changed file can recover", t => {
    const h = create(t); const model = h.model(); h.readError = new Error("Disk read failed");
    assert.equal(totalLayers(h), null); assert.equal(h.descriptors.size, 0);
    h.readError = null; fs.utimesSync(model.path, 1700000002, 1700000002);
    assert.equal(totalLayers(h), 32);
  });

  test("a short filesystem read cannot be interpreted as a complete GGUF header", t => {
    const h = create(t); h.model(); h.shortRead = true;
    assert.equal(totalLayers(h), null); assert.equal(h.descriptors.size, 0);
  });

  test("a file-open error preserves the list and reports unavailable layer information", t => {
    const h = create(t); h.model(); h.openError = new Error("Access denied");
    assert.equal(totalLayers(h), null); assert.equal(h.messages.at(-1).models.length, 1);
    assert.equal(h.descriptors.size, 0); assert.equal(h.closes.length, 0);
  });

  test("unknown model paths and models without a path do not change configuration or query hardware", t => {
    const h = create(t); h.models.push({ id: "no-path" });
    assert.equal(h.service.applySafeGpuLayersForModelPath(path.join(h.root, "missing.gguf")), null);
    assert.deepEqual(h.updates, []); assert.deepEqual(h.commands, []);
  });

  test("safe GPU configuration resolves equivalent paths and persists only its parameter and audit metadata", t => {
    const h = create(t); const model = h.model(); h.sizes.set(model.path, 16 * GiB); memory(h);
    const equivalent = path.join(path.dirname(model.path), "..", "models", path.basename(model.path));
    assert.equal(h.service.applySafeGpuLayersForModelPath(equivalent), 11);
    assert.deepEqual(h.updates, [{ id: model.id, patch: { parameters: { gpuLayers: 11 }, metadata: { gpuLayersAutoConfiguredAt: "2023-11-14T22:13:20.000Z", gpuLayersAutoConfiguredMode: "safe" } } }]);
  });

  test("small GPUs retain a minimum 512 MiB reserve when choosing safe layers", t => {
    const h = create(t); const model = h.model(); h.sizes.set(model.path, GiB); memory(h, 1024, 0);
    assert.equal(h.service.applySafeGpuLayersForModelPath(model.path), 11);
  });

  for (const [name, tag, expected] of [["70B", "", 80], ["Model", "32B", 64], ["13B", "", 40], ["7.5B", "", 32], ["Unknown", "", 32]]) {
    test(`infers ${expected} layers for safe GPU configuration when GGUF is unavailable (${name}/${tag})`, t => {
      const h = create(t); const model = h.model(name, "Not GGUF", { metadata: { tags: [tag] } }); memory(h);
      assert.equal(h.service.applySafeGpuLayersForModelPath(model.path), expected);
    });
  }

  for (const condition of ["unknown GPU", "insufficient VRAM", "empty file", "file unavailable"]) {
    test(`safe GPU layers fall back to zero with ${condition}`, t => {
      const h = create(t); const model = h.model();
      if (condition !== "unknown GPU") { memory(h, condition === "insufficient VRAM" ? 256 : 8192); }
      if (condition === "empty file") { h.sizes.set(model.path, 0); }
      if (condition === "file unavailable") { h.statError = new Error("Unavailable"); }
      assert.equal(h.service.applySafeGpuLayersForModelPath(model.path), 0);
      assert.equal(h.updates[0].patch.parameters.gpuLayers, 0);
    });
  }
});
