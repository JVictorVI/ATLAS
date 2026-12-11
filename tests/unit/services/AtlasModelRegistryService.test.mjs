import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fs from "node:fs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { createConfigStore } from "../../helpers/config-store-environment.mjs";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";

const { AtlasModelRegistryService } = (await loadTypeScript("src/services/AtlasModelRegistryService.ts"))({});
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
const { AtlasConfigRepository } = (await loadTypeScript("src/repository/AtlasConfigRepository.ts"))({});
const now = "2023-11-14T22:13:20.000Z";

function model(id = "first") {
  return {
    id, name: `Model ${id}`, provider: "llama.cpp", enabled: true, source: "local",
    path: `/models/${id}.gguf`, parameters: { contextWindow: 4096, temperature: 0.4, gpuLayers: 20 },
    metadata: { installedAt: "2020-01-01T00:00:00.000Z", source: "download", tags: ["code"] },
    custom: { quantization: "Q4", keep: true },
  };
}

function create() {
  const h = createConfigStore();
  const config = h.stored();
  config.llms.localModels = { first: model(), second: model("second") };
  config.llms.selection.local.activeModelId = "first";
  config.llms.selection.cloud = { providerId: "openai", activeModelId: "cloud-model" };
  config.updatedAt = "2000-01-01T00:00:00.000Z";
  h.replaceStored(config);
  h.service = new AtlasModelRegistryService(h.repository);
  return h;
}

describe("AtlasModelRegistryService", () => {
  test("reads the model map, ordered list and individual records without writing", () => {
    const h = create();
    assert.deepEqual(h.service.getAllModels(), { first: model(), second: model("second") });
    assert.deepEqual(h.service.getLocalModels(), [model(), model("second")]);
    assert.deepEqual(h.service.getLocalModel("first"), model());
    assert.equal(h.service.getLocalModel("missing"), null);
    assert.equal(h.writes.length, 0);
  });

  test("reads fresh repository snapshots and cannot mutate saved records through results", () => {
    const h = create();
    h.service.getAllModels().first.name = "unsaved";
    h.service.getLocalModels()[0].parameters.temperature = 9;
    h.service.getLocalModel("first").metadata.source = "unsaved";
    assert.deepEqual(h.stored().llms.localModels.first, model());
    const config = h.stored();
    config.llms.localModels.first.enabled = false;
    h.replaceStored(config);
    assert.equal(h.service.getLocalModel("first").enabled, false);
  });

  test("an empty registry has an empty map and list and no selected record", () => {
    const h = createConfigStore();
    const service = new AtlasModelRegistryService(h.repository);
    assert.deepEqual(service.getAllModels(), {});
    assert.deepEqual(service.getLocalModels(), []);
    assert.equal(service.getLocalModel("first"), null);
  });

  test("inherited object names are not registered models", () => {
    const h = create();
    for (const id of ["toString", "constructor", "__proto__"]) {
      assert.equal(h.service.getLocalModel(id), null);
      assert.throws(() => h.service.updateModel(id, { enabled: false }), /não encontrado/);
    }
    assert.equal(h.writes.length, 0);
  });

  test("upsert registers a new model, timestamps it and preserves all other configuration", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const before = h.stored();
    const input = model("third");
    const original = structuredClone(input);
    const result = h.service.upsertModel(input);
    const expected = structuredClone(before);
    expected.llms.localModels.third = { ...input, metadata: { ...input.metadata, updatedAt: now } };
    expected.updatedAt = now;
    assert.deepEqual(result, expected);
    assert.deepEqual(h.stored(), expected);
    assert.deepEqual(input, original);
    assert.equal(h.writes.length, 1);
  });

  test("upsert merges parameters, metadata and custom fields while honoring explicit falsy values", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const result = h.service.upsertModel({
      id: "first", name: "Renamed", enabled: false,
      parameters: { temperature: 0, gpuLayers: 0 }, metadata: { tags: ["new"] }, custom: { keep: false },
    });
    assert.deepEqual(result.llms.localModels.first, {
      ...model(), name: "Renamed", enabled: false,
      parameters: { contextWindow: 4096, temperature: 0, gpuLayers: 0 },
      metadata: { ...model().metadata, tags: ["new"], updatedAt: now },
      custom: { quantization: "Q4", keep: false },
    });
  });

  test("upsert retains a supplied model timestamp and adds missing optional maps", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const input = model("third");
    delete input.custom;
    input.metadata = { updatedAt: "2021-01-01T00:00:00.000Z" };
    const result = h.service.upsertModel(input);
    assert.equal(result.llms.localModels.third.metadata.updatedAt, input.metadata.updatedAt);
    assert.deepEqual(result.llms.localModels.third.custom, {});
    assert.equal(result.updatedAt, now);
    h.service.upsertModel({ id: "fourth" });
    assert.deepEqual(h.service.getLocalModel("fourth"), { id: "fourth", parameters: {}, metadata: { updatedAt: now }, custom: {} });
  });

  test("repeated partial upserts retain fields saved by earlier calls", () => {
    const h = create();
    h.service.upsertModel({ id: "first", parameters: { threads: 8 } });
    h.service.upsertModel({ id: "first", custom: { imported: true } });
    const saved = h.service.getLocalModel("first");
    assert.equal(saved.parameters.threads, 8);
    assert.equal(saved.parameters.contextWindow, 4096);
    assert.equal(saved.custom.imported, true);
    assert.equal(h.writes.length, 2);
  });

  test("updates merge nested maps, refresh timestamps and preserve siblings and selections", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const before = h.stored();
    const patch = {
      enabled: false, parameters: { contextWindow: 8192, temperature: 0 },
      metadata: { description: "Updated", updatedAt: "old" }, custom: { keep: false },
    };
    const original = structuredClone(patch);
    const expected = structuredClone(before);
    expected.llms.localModels.first = {
      ...model(), enabled: false,
      parameters: { ...model().parameters, ...patch.parameters },
      metadata: { ...model().metadata, ...patch.metadata, updatedAt: now },
      custom: { ...model().custom, ...patch.custom },
    };
    expected.updatedAt = now;
    assert.deepEqual(h.service.updateModel("first", patch), expected);
    assert.deepEqual(h.stored(), expected);
    assert.deepEqual(patch, original);
    assert.equal(h.writes.length, 1);
  });

  test("an attempted ID change keeps the record, dictionary key and selection consistent", () => {
    const h = create();
    h.service.updateModel("first", { id: "renamed", name: "New label" });
    const saved = h.stored();
    assert.equal(saved.llms.localModels.first.id, "first");
    assert.equal(saved.llms.localModels.first.name, "New label");
    assert.equal(saved.llms.localModels.renamed, undefined);
    assert.equal(saved.llms.selection.local.activeModelId, "first");
  });

  test("updates work for records without optional parameters, metadata or custom maps", () => {
    const h = create();
    const config = h.stored();
    config.llms.localModels.first = { id: "first", name: "Legacy" };
    h.replaceStored(config);
    const saved = h.service.updateModel("first", { parameters: { threads: 4 } }).llms.localModels.first;
    assert.deepEqual(saved.parameters, { threads: 4 });
    assert.deepEqual(saved.custom, {});
    assert.equal(saved.name, "Legacy");
  });

  test("updating a missing model fails without saving", () => {
    const h = create();
    const before = h.stored();
    assert.throws(() => h.service.updateModel("missing", {}), /Modelo "missing" não encontrado/);
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  for (const method of ["upsertModel", "updateModel"]) {
    test(`${method} rejects invalid context windows without changing saved state`, () => {
      const h = create();
      const before = h.stored();
      for (const value of [0, -1, 1.5, 1_000_001, NaN, Infinity, "4096", null]) {
        const data = { id: "first", parameters: { contextWindow: value } };
        assert.throws(() => method === "upsertModel" ? h.service[method](data) : h.service[method]("first", data), /contexto local/);
      }
      assert.deepEqual(h.stored(), before);
      assert.equal(h.writes.length, 0);
    });

    test(`${method} accepts both context window boundaries`, () => {
      const h = create();
      for (const value of [1, 1_000_000]) {
        const data = { id: "first", parameters: { contextWindow: value } };
        if (method === "upsertModel") { h.service[method](data); } else { h.service[method]("first", data); }
        assert.equal(h.service.getLocalModel("first").parameters.contextWindow, value);
      }
    });

    test(`${method} rejects malformed records and nested maps before saving`, () => {
      const h = create();
      const before = h.stored();
      const invalid = [undefined, null, "text", 42, false, []];
      for (const data of [...invalid, ...["parameters", "metadata", "custom"].flatMap(key => invalid.filter(value => value !== undefined).map(value => ({ id: "first", [key]: value })))]) {
        assert.throws(() => method === "upsertModel" ? h.service[method](data) : h.service[method]("first", data), /objeto|inválid/);
      }
      assert.deepEqual(h.stored(), before);
      assert.equal(h.writes.length, 0);
    });
  }

  test("upsert rejects missing, blank or non-string model IDs", () => {
    const h = create();
    for (const id of [undefined, null, "", "  ", 1, false]) {
      assert.throws(() => h.service.upsertModel({ id }), /identificador|ID|inválid/);
    }
    assert.equal(h.writes.length, 0);
  });

  test("model IDs matching object properties can be registered, updated and removed safely", () => {
    const h = create();
    for (const id of ["__proto__", "constructor", "toString"]) {
      h.service.upsertModel(model(id));
      assert.equal(Object.hasOwn(h.service.getAllModels(), id), true);
      assert.equal(h.service.getLocalModel(id).id, id);
      h.service.updateModel(id, { enabled: false });
      assert.equal(h.service.getLocalModel(id).enabled, false);
      h.service.removeModel(id);
      assert.equal(h.service.getLocalModel(id), null);
    }
    assert.equal(Object.prototype.enabled, undefined);
    assert.deepEqual(Object.keys(h.service.getAllModels()), ["first", "second"]);
  });

  test("removing the selected model clears only the local selection and updates the timestamp", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const expected = h.stored();
    delete expected.llms.localModels.first;
    expected.llms.selection.local.activeModelId = null;
    expected.updatedAt = now;
    assert.deepEqual(h.service.removeModel("first"), expected);
    assert.deepEqual(h.stored(), expected);
  });

  test("removing an unselected or absent model preserves other models and both selections", () => {
    const h = create();
    const selection = h.stored().llms.selection;
    h.service.removeModel("second");
    h.service.removeModel("missing");
    assert.deepEqual(h.stored().llms.localModels, { first: model() });
    assert.deepEqual(h.stored().llms.selection, selection);
  });

  test("removing an absent model also clears a dangling selection for that same ID", () => {
    const h = create();
    const config = h.stored();
    config.llms.selection.local.activeModelId = "missing";
    h.replaceStored(config);
    assert.equal(h.service.removeModel("missing").llms.selection.local.activeModelId, null);
  });

  test("all public operations propagate repository read failures without writing", () => {
    const h = create();
    const error = new Error("Cannot read config");
    h.readError = error;
    for (const invoke of [() => h.service.getAllModels(), () => h.service.getLocalModels(), () => h.service.getLocalModel("first"), () => h.service.upsertModel(model()), () => h.service.updateModel("first", {}), () => h.service.removeModel("first")]) {
      assert.throws(invoke, thrown => thrown === error);
    }
    assert.equal(h.writes.length, 0);
  });

  test("write failures propagate, retain persisted state and allow retry for every mutation", () => {
    for (const invoke of [h => h.service.upsertModel(model("third")), h => h.service.updateModel("first", { enabled: false }), h => h.service.removeModel("first")]) {
      const h = create();
      const before = h.stored();
      const error = new Error("Disk full");
      h.writeError = error;
      assert.throws(() => invoke(h), thrown => thrown === error);
      assert.deepEqual(h.stored(), before);
      h.writeError = null;
      invoke(h);
      assert.equal(h.writes.length, 1);
      assert.notDeepEqual(h.stored(), before);
    }
  });

  test("the real repository persists model updates across instances without removing the GGUF file", t => {
    const env = createStorageEnvironment(t);
    const file = env.write("models/first.gguf", "fixture model");
    const repository = new AtlasConfigRepository(env.context, new AtlasConfigDefaults());
    const service = new AtlasModelRegistryService(repository);
    service.upsertModel({ ...model(), path: file });
    const config = repository.load();
    config.llms.selection.local.activeModelId = "first";
    repository.save(config);
    const reopened = new AtlasModelRegistryService(new AtlasConfigRepository(env.context, new AtlasConfigDefaults()));
    reopened.updateModel("first", { parameters: { contextWindow: 8192 } });
    assert.equal(service.getLocalModel("first").parameters.contextWindow, 8192);
    assert.equal(service.getLocalModel("first").path, file);
    reopened.removeModel("first");
    assert.equal(service.getLocalModel("first"), null);
    assert.equal(repository.load().llms.selection.local.activeModelId, null);
    assert.equal(fs.readFileSync(file, "utf8"), "fixture model");
  });

  test("special model IDs survive JSON persistence and reopening", t => {
    const env = createStorageEnvironment(t);
    const repository = new AtlasConfigRepository(env.context, new AtlasConfigDefaults());
    new AtlasModelRegistryService(repository).upsertModel(model("__proto__"));
    const reopened = new AtlasModelRegistryService(new AtlasConfigRepository(env.context, new AtlasConfigDefaults()));
    assert.equal(reopened.getLocalModel("__proto__").name, "Model __proto__");
    reopened.removeModel("__proto__");
    assert.equal(reopened.getLocalModel("__proto__"), null);
  });
});
