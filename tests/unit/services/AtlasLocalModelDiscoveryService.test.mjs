import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createLocalModelDiscoveryEnvironment as create } from "../../helpers/local-model-discovery-environment.mjs";

const defaultParameters = { temperature: 0.4, maxTokens: 8192, topP: 0.95, gpuLayers: 0, contextWindow: 8192, threads: 0, batchSize: 0, microBatchSize: 0, flashAttention: "auto", kvCacheType: "auto", loadMode: "auto" };
const snapshot = h => h.read("storage/config/atlas-config.json");
const ioError = code => Object.assign(new Error(`Fixture ${code}`), { code });

describe("AtlasLocalModelDiscoveryService", () => {
  test("creates an empty default models directory in global storage without changing configuration", t => {
    const h = create(t); const before = snapshot(h);
    const directory = h.service.getModelsDir();
    assert.equal(directory, path.join(h.storage, "models")); assert.equal(fs.statSync(directory).isDirectory(), true);
    assert.equal(fs.existsSync(path.join(h.extension, "models")), false);
    assert.deepEqual(h.service.refreshLocalModels(), []); assert.equal(snapshot(h), before);
    assert.equal(h.upserts.length, 0);
  });

  test("uses a trimmed custom directory, creates missing parents and leaves the default directory unused", t => {
    const h = create(t); const directory = path.join(h.root, "custom models", "nested");
    h.configureDirectory(`  ${directory}  `);
    assert.equal(h.service.getModelsDir(), directory); assert.equal(fs.statSync(directory).isDirectory(), true);
    assert.equal(fs.existsSync(path.join(h.storage, "models")), false);
    const file = h.writeModel("Custom.gguf"); assert.equal(h.service.refreshLocalModels()[0].path, file);
  });

  for (const setting of [undefined, null, "invalid", [], {}, { modelsDir: 12 }, { modelsDir: null }, { modelsDir: "  " }]) {
    test(`falls back to global storage for localModels setting ${JSON.stringify(setting)}`, t => {
      const h = create(t); const config = h.config(); config.custom.localModels = setting; h.manager.saveConfig(config);
      assert.equal(h.service.getModelsDir(), path.join(h.storage, "models"));
    });
  }

  test("registers a GGUF with filename identity, inferred metadata, defaults and persisted local selection", t => {
    const h = create(t); const file = h.writeModel(); const stat = fs.statSync(file);
    const [model] = h.service.refreshLocalModels();
    assert.deepEqual(model, {
      id: "local/Llama-3.1-8B-Q4_K_M", name: "Llama-3.1-8B-Q4_K_M", provider: "Meta", enabled: true, source: "local", path: file, apiModelName: "Llama-3.1-8B-Q4_K_M",
      parameters: defaultParameters,
      metadata: { source: "models-folder", tags: ["8B"], quantization: "Q4_K_M", size: "12 B", installedAt: stat.birthtime.toISOString(), updatedAt: stat.mtime.toISOString() },
      custom: { baseUrl: "http://127.0.0.1:8080/v1", engine: "llama.cpp" },
    });
    assert.equal(h.upserts.length, 1);
    assert.equal(h.reopen().getActiveLocalModel().id, model.id);
    assert.deepEqual(h.persisted().llms.localModels[model.id], model);
  });

  test("recognizes extension case, spaces and Unicode while ignoring other files and nested directories", t => {
    const h = create(t); const directory = h.service.getModelsDir();
    const accepted = ["Local.GGUF", "Modelo 🧠.GgUf", "two words.gguf"];
    for (const name of [...accepted, "partial.gguf.part", "config.json", "notes.txt", "model.gguf.bak"]) { h.writeModel(name); }
    h.writeModel("nested/Hidden.gguf"); fs.mkdirSync(path.join(directory, "directory.gguf"));
    const models = h.service.refreshLocalModels();
    assert.deepEqual(models.map(model => path.basename(model.path)).sort(), [...accepted].sort());
    assert.ok(h.statCalls.every(file => accepted.includes(path.basename(file))));
    assert.equal(h.upserts.length, 3);
  });

  for (const [name, provider] of [["gemma-3-4b", "Google"], ["GOOGLE-custom", "Google"], ["llama-8b", "Meta"], ["META-model", "Meta"], ["Qwen2.5-7B", "Qwen"], ["mistral-7b", "Mistral AI"], ["MIXTRAL-8x7B", "Mistral AI"], ["Phi-4", "Microsoft"], ["Custom-model", "Local"]]) {
    test(`infers provider ${provider} for ${name}`, t => {
      const h = create(t); h.writeModel(`${name}.gguf`); assert.equal(h.service.refreshLocalModels()[0].provider, provider);
    });
  }

  for (const [name, tags, quantization] of [["model-1.5b-q4_0", ["1.5B"], "Q4_0"], ["model_13b_IQ3_XXS", ["13B"], "IQ3_XXS"], ["32b-model-Q5_K_M", ["32B"], "Q5_K_M"], ["model-8B.Q8_0", ["8B"], "Q8_0"], ["unknown-f16", ["GGUF"], "-"]]) {
    test(`infers parameter tag and quantization for ${name}`, t => {
      const h = create(t); h.writeModel(`${name}.gguf`); const metadata = h.service.refreshLocalModels()[0].metadata;
      assert.deepEqual(metadata.tags, tags); assert.equal(metadata.quantization, quantization);
    });
  }

  for (const [bytes, label] of [[0, "0 B"], [1023, "1023 B"], [1024, "1.00 KB"], [10 * 1024, "10.0 KB"], [1.5 * 1024 ** 2, "1.50 MB"], [20 * 1024 ** 3, "20.0 GB"], [2 * 1024 ** 4, "2.00 TB"]]) {
    test(`formats on-disk model size ${bytes} as ${label}`, t => {
      const h = create(t); const file = h.writeModel(); h.stats.set(file, { size: bytes });
      assert.equal(h.service.refreshLocalModels()[0].metadata.size, label);
    });
  }

  test("preserves user names, provider, disabled status, parameters, metadata and custom configuration", t => {
    const h = create(t); h.writeModel(); const [original] = h.service.refreshLocalModels();
    h.manager.updateModel(original.id, {
      name: "My model", provider: "User provider", enabled: false, apiModelName: "custom-api-name",
      parameters: { temperature: 0, gpuLayers: 12, contextWindow: 32768, seed: 42, stopSequences: ["STOP"] },
      metadata: { tags: [], quantization: "Custom quant", source: "manual", installedAt: "2020-01-01T00:00:00.000Z", description: "Keep description", extra: { keep: true } },
      custom: { baseUrl: "http://localhost:9999/v1", engine: "custom-engine", systemPrompt: "Keep my prompt", extra: { keep: true } },
    });
    const before = h.config().llms.localModels[original.id]; h.resetCalls(); const [model] = h.service.refreshLocalModels();
    assert.equal(model.name, "My model"); assert.equal(model.provider, "User provider"); assert.equal(model.enabled, false); assert.equal(model.apiModelName, "custom-api-name");
    assert.deepEqual(model.parameters, before.parameters); assert.deepEqual(model.custom, before.custom);
    assert.deepEqual({ ...model.metadata, updatedAt: before.metadata.updatedAt }, before.metadata);
    const saved = snapshot(h); h.resetCalls(); h.service.refreshLocalModels();
    assert.equal(snapshot(h), saved); assert.deepEqual(h.upserts, []);
  });

  test("an unchanged rescan is idempotent and does not rewrite config or reset an active model", t => {
    const h = create(t); h.writeModel(); h.service.refreshLocalModels();
    const before = snapshot(h); h.resetCalls();
    const first = h.service.refreshLocalModels(); const second = h.service.refreshLocalModels();
    assert.deepEqual(first, second); assert.equal(snapshot(h), before);
    assert.deepEqual(h.upserts, []); assert.deepEqual(h.selections, []); assert.deepEqual(h.saves, []);
  });

  test("a changed file size updates metadata without losing user parameters or installation date", t => {
    const h = create(t); const file = h.writeModel(); const [original] = h.service.refreshLocalModels();
    h.manager.updateModel(original.id, { parameters: { temperature: 0.15, contextWindow: 16384 }, custom: { systemPrompt: "Keep" } });
    h.writeModel(path.basename(file), "Changed model content"); fs.utimesSync(file, 1700000000, 1700000000); h.resetCalls();
    const [updated] = h.service.refreshLocalModels();
    assert.equal(updated.metadata.size, "21 B"); assert.equal(updated.metadata.installedAt, original.metadata.installedAt);
    assert.equal(updated.metadata.updatedAt, "2023-11-14T22:13:20.000Z"); assert.equal(updated.parameters.temperature, 0.15);
    assert.equal(updated.parameters.contextWindow, 16384); assert.equal(updated.custom.systemPrompt, "Keep"); assert.equal(h.upserts.length, 1);
  });

  test("a changed modification time is persisted even when the file size is unchanged", t => {
    const h = create(t); const file = h.writeModel(); h.service.refreshLocalModels();
    fs.utimesSync(file, 1700000001, 1700000001); h.resetCalls();
    const [updated] = h.service.refreshLocalModels();
    assert.equal(updated.metadata.updatedAt, "2023-11-14T22:13:21.000Z"); assert.equal(h.upserts.length, 1);
    const before = snapshot(h); h.resetCalls(); h.service.refreshLocalModels();
    assert.equal(snapshot(h), before); assert.deepEqual(h.upserts, []);
  });

  test("backfills missing default parameters in a legacy record without replacing its explicit values", t => {
    const h = create(t); h.writeModel(); const [original] = h.service.refreshLocalModels();
    const config = h.config(); config.llms.localModels[original.id].parameters = { temperature: 0, contextWindow: 16384, seed: 123 };
    h.manager.saveConfig(config); h.resetCalls();
    const [updated] = h.service.refreshLocalModels();
    assert.deepEqual(updated.parameters, { ...defaultParameters, temperature: 0, contextWindow: 16384, seed: 123 });
    assert.equal(h.upserts.length, 1); assert.deepEqual(h.reopen().getLocalModel(original.id).parameters, updated.parameters);
    h.resetCalls(); h.service.refreshLocalModels(); assert.deepEqual(h.upserts, []);
  });

  test("backfills installation metadata without rewriting already complete records on the next scan", t => {
    const h = create(t); const file = h.writeModel(); const [original] = h.service.refreshLocalModels();
    const config = h.config(); delete config.llms.localModels[original.id].metadata.installedAt;
    h.manager.saveConfig(config); h.resetCalls();
    assert.equal(h.service.refreshLocalModels()[0].metadata.installedAt, fs.statSync(file).birthtime.toISOString());
    assert.equal(h.upserts.length, 1); h.resetCalls(); h.service.refreshLocalModels(); assert.deepEqual(h.upserts, []);
  });

  test("changing the configured directory relocates the same model while preserving its identity and settings", t => {
    const h = create(t); h.writeModel("Same.gguf"); const [original] = h.service.refreshLocalModels();
    h.manager.updateModel(original.id, { name: "My renamed model", parameters: { gpuLayers: 8 } });
    const directory = path.join(h.root, "other models"); h.configureDirectory(directory); const file = h.writeModel("Same.gguf"); h.resetCalls();
    const [relocated] = h.service.refreshLocalModels();
    assert.equal(relocated.id, original.id); assert.equal(relocated.path, file); assert.equal(relocated.name, "My renamed model");
    assert.equal(relocated.parameters.gpuLayers, 8); assert.equal(relocated.metadata.installedAt, original.metadata.installedAt);
    assert.equal(h.config().llms.selection.local.activeModelId, original.id); assert.equal(h.upserts.length, 1);
  });

  test("one scan uses a consistent directory even if configuration changes before it finishes", t => {
    const h = create(t); const initialDirectory = h.service.getModelsDir();
    h.writeModel("First.gguf"); h.writeModel("Second.gguf"); const nextDirectory = path.join(h.root, "next models");
    h.writeModel("Next.gguf", "Next model", nextDirectory);
    h.beforeStat = () => { h.beforeStat = undefined; h.configureDirectory(nextDirectory); };
    const models = h.service.refreshLocalModels();
    assert.deepEqual(models.map(model => model.id).sort(), ["local/First", "local/Second"]);
    assert.ok(models.every(model => path.dirname(model.path) === initialDirectory));
    assert.equal(h.config().custom.localModels.modelsDir, nextDirectory);
    assert.deepEqual(h.service.refreshLocalModels().map(model => model.id), ["local/Next"]);
  });

  test("returns only discovered records and preserves unavailable records in the registry", t => {
    const h = create(t); h.register("manual/unavailable", { path: path.join(h.root, "unavailable.gguf"), custom: { keep: "settings" } });
    h.writeModel("Present.gguf"); const models = h.service.refreshLocalModels();
    assert.deepEqual(models.map(model => model.id), ["local/Present"]);
    assert.equal(h.reopen().getLocalModel("manual/unavailable").custom.keep, "settings");
  });

  test("retains an active discovered model instead of switching to another available model", t => {
    const h = create(t); h.writeModel("First.gguf"); h.writeModel("Second.gguf"); h.service.refreshLocalModels();
    h.manager.setActiveLocalModel("local/Second"); const before = snapshot(h); h.resetCalls(); h.service.refreshLocalModels();
    assert.equal(h.config().llms.selection.local.activeModelId, "local/Second"); assert.equal(snapshot(h), before);
  });

  test("a missing active file selects the remaining model without deleting the missing model's settings", t => {
    const h = create(t); const first = h.writeModel("First.gguf"); h.writeModel("Second.gguf"); h.service.refreshLocalModels();
    h.manager.setActiveLocalModel("local/First"); h.remove(first); h.resetCalls();
    assert.deepEqual(h.service.refreshLocalModels().map(model => model.id), ["local/Second"]);
    assert.equal(h.reopen().getActiveLocalModel().id, "local/Second"); assert.ok(h.reopen().getLocalModel("local/First"));
  });

  test("clears the local selection after the last active model disappears", t => {
    const h = create(t); const file = h.writeModel(); const [original] = h.service.refreshLocalModels(); h.remove(file);
    assert.deepEqual(h.service.refreshLocalModels(), []); assert.equal(h.config().llms.selection.local.activeModelId, null);
    assert.ok(h.reopen().getLocalModel(original.id));
  });

  test("clears a dangling selected ID even when no registry record or model file exists", t => {
    const h = create(t); const config = h.config(); config.llms.selection.local.activeModelId = "local/ghost"; h.manager.saveConfig(config);
    assert.deepEqual(h.service.refreshLocalModels(), []); assert.equal(h.config().llms.selection.local.activeModelId, null);
  });

  for (const scenario of ["first discovery", "replacement", "last removal"]) {
    test(`keeps cloud execution and cloud selection intact during ${scenario}`, t => {
      const h = create(t);
      if (scenario !== "first discovery") {
        const file = h.writeModel("Old.gguf"); h.service.refreshLocalModels(); h.remove(file);
      }
      if (scenario !== "last removal") { h.writeModel("New.gguf"); }
      const config = h.config(); config.llms.selection.mode = "cloud";
      config.llms.selection.cloud = { providerId: "OpenAI", activeModelId: "cloud-model" }; h.manager.saveConfig(config);
      h.service.refreshLocalModels();
      assert.equal(h.reopen().getCurrentMode(), "cloud");
      assert.deepEqual(h.config().llms.selection.cloud, { providerId: "OpenAI", activeModelId: "cloud-model" });
      assert.equal(h.config().llms.selection.local.activeModelId, scenario === "last removal" ? null : "local/New");
    });
  }

  test("a file disappearing between listing and stat does not suppress other discovered models", t => {
    const h = create(t); const gone = h.writeModel("Gone.gguf"); h.writeModel("Present.gguf");
    h.beforeStat = file => { if (file === gone && fs.existsSync(file)) { h.remove(file); } };
    assert.deepEqual(h.service.refreshLocalModels().map(model => model.id), ["local/Present"]);
    assert.equal(h.upserts.length, 1); assert.equal(h.reopen().getActiveLocalModel().id, "local/Present");
  });

  for (const failure of ["directory read", "file stat"]) {
    test(`propagates ${failure} failures without changing the registry or selection`, t => {
      const h = create(t); h.writeModel(); h.service.refreshLocalModels(); h.writeModel("New.gguf");
      const before = snapshot(h); const error = ioError("EACCES"); h.resetCalls();
      if (failure === "directory read") { h.directoryError = error; } else { h.statError = error; }
      assert.throws(() => h.service.refreshLocalModels(), candidate => candidate === error);
      assert.equal(snapshot(h), before); assert.deepEqual(h.upserts, []);
    });
  }

  test("directory creation errors are reported without changing configuration", t => {
    const h = create(t); const before = snapshot(h); const error = ioError("EACCES"); h.mkdirError = error;
    assert.throws(() => h.service.getModelsDir(), candidate => candidate === error); assert.equal(snapshot(h), before);
  });

  test("a configured path that points to a file fails without rewriting the registry", t => {
    const h = create(t); const file = h.write("not-a-directory", "content"); h.configureDirectory(file);
    const before = snapshot(h); h.resetCalls();
    assert.throws(() => h.service.refreshLocalModels(), { code: "ENOTDIR" });
    assert.equal(snapshot(h), before); assert.deepEqual(h.upserts, []);
  });

  test("mutating a returned model does not modify persisted configuration or subsequent results", t => {
    const h = create(t); h.writeModel(); const [model] = h.service.refreshLocalModels();
    model.parameters.contextWindow = 1; model.metadata.tags.push("modified"); model.custom.baseUrl = "changed";
    const [next] = h.service.refreshLocalModels();
    assert.equal(next.parameters.contextWindow, 8192); assert.deepEqual(next.metadata.tags, ["8B"]);
    assert.equal(next.custom.baseUrl, "http://127.0.0.1:8080/v1");
  });
});
