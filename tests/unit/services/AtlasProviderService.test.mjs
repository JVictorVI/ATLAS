import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { createConfigStore } from "../../helpers/config-store-environment.mjs";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";

const { AtlasProviderService } = (await loadTypeScript("src/services/AtlasProviderService.ts"))({});
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
const { AtlasConfigRepository } = (await loadTypeScript("src/repository/AtlasConfigRepository.ts"))({});
const now = "2023-11-14T22:13:20.000Z";

function provider(id = "custom-primary") {
  return { id, label: `Provider ${id}`, baseUrl: `https://${id}.example/v1`, apiKeyPlaceholder: "key-...", kind: "openai-compatible" };
}

function create() {
  const h = createConfigStore();
  const config = h.stored();
  config.providers = [provider(), provider("custom-secondary")];
  config.llms.selection.mode = "cloud";
  config.llms.selection.local.activeModelId = "local-model";
  config.llms.selection.cloud = { providerId: "custom-primary", activeModelId: "cloud-model" };
  config.updatedAt = "2000-01-01T00:00:00.000Z";
  h.replaceStored(config);
  h.service = new AtlasProviderService(h.repository);
  return h;
}

describe("AtlasProviderService", () => {
  test("reads the catalog, individual providers and the selected provider without writing", () => {
    const h = create();
    assert.deepEqual(h.service.getAllProviders(), [provider(), provider("custom-secondary")]);
    assert.deepEqual(h.service.getProvider("custom-secondary"), provider("custom-secondary"));
    assert.deepEqual(h.service.getSelectedProvider(), provider());
    assert.equal(h.service.getProvider("missing"), null);
    assert.equal(h.writes.length, 0);
  });

  test("missing and empty catalogs return empty lists and null provider results", () => {
    const h = create();
    for (const providers of [undefined, []]) {
      const config = h.stored();
      config.providers = providers;
      h.replaceStored(config);
      assert.deepEqual(h.service.getAllProviders(), []);
      assert.equal(h.service.getProvider("custom-primary"), null);
      assert.equal(h.service.getSelectedProvider(), null);
    }
    assert.equal(h.writes.length, 0);
  });

  test("an unset or stale cloud provider selection returns null", () => {
    const h = create();
    for (const id of [null, "missing", ""]) {
      const config = h.stored();
      config.llms.selection.cloud.providerId = id;
      h.replaceStored(config);
      assert.equal(h.service.getSelectedProvider(), null);
    }
  });

  test("the saved cloud provider can still be read while local mode is active", () => {
    const h = create();
    const config = h.stored();
    config.llms.selection.mode = "local";
    h.replaceStored(config);
    assert.deepEqual(h.service.getSelectedProvider(), provider());
  });

  test("reads observe external changes and returned records cannot mutate persisted data", () => {
    const h = create();
    h.service.getAllProviders()[0].label = "unsaved";
    h.service.getProvider("custom-primary").baseUrl = "unsaved";
    h.service.getSelectedProvider().kind = "gemini";
    assert.deepEqual(h.stored().providers[0], provider());
    const config = h.stored();
    config.providers[0].label = "Changed elsewhere";
    h.replaceStored(config);
    assert.equal(h.service.getSelectedProvider().label, "Changed elsewhere");
  });

  test("adding a provider appends it and updates only the catalog and root timestamp", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const expected = h.stored();
    const input = provider("third");
    const original = structuredClone(input);
    expected.providers.push(input);
    expected.updatedAt = now;
    assert.deepEqual(h.service.addProvider(input), expected);
    assert.deepEqual(h.stored(), expected);
    assert.deepEqual(input, original);
    assert.equal(h.writes.length, 1);
  });

  test("adding to a missing provider catalog initializes it", () => {
    const h = create();
    const config = h.stored();
    delete config.providers;
    h.replaceStored(config);
    assert.deepEqual(h.service.addProvider(provider("third")).providers, [provider("third")]);
  });

  test("duplicate provider IDs fail without overwriting records or selections", () => {
    const h = create();
    const before = h.stored();
    assert.throws(() => h.service.addProvider({ ...provider(), label: "Duplicate" }), /Duplicate.*já existe/);
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  test("provider labels need not be unique when IDs are distinct", () => {
    const h = create();
    h.service.addProvider({ ...provider("third"), label: provider().label });
    assert.equal(h.service.getAllProviders().length, 3);
  });

  test("partial updates retain identity, ordering, unspecified fields and both selections", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const expected = h.stored();
    const patch = { id: "different", label: "Renamed", baseUrl: "http://localhost:9000/v1", apiKeyPlaceholder: "" };
    const original = structuredClone(patch);
    expected.providers[0] = { ...provider(), ...patch, id: "custom-primary" };
    expected.updatedAt = now;
    assert.deepEqual(h.service.updateProvider("custom-primary", patch), expected);
    assert.deepEqual(h.stored(), expected);
    assert.deepEqual(patch, original);
    assert.equal(h.writes.length, 1);
  });

  test("successive updates load the latest catalog and retain earlier changes", () => {
    const h = create();
    h.service.updateProvider("custom-primary", { label: "Renamed" });
    h.service.updateProvider("custom-primary", { kind: "claude" });
    assert.deepEqual(h.service.getSelectedProvider(), { ...provider(), label: "Renamed", kind: "claude" });
  });

  for (const method of ["updateProvider", "removeProvider"]) {
    test(`${method} rejects unknown IDs, including when the catalog is absent`, () => {
      const h = create();
      const before = h.stored();
      assert.throws(() => h.service[method]("missing", {}), /Provedor "missing" não encontrado/);
      assert.deepEqual(h.stored(), before);
      const empty = h.stored();
      delete empty.providers;
      h.replaceStored(empty);
      assert.throws(() => h.service[method]("missing", {}), /não encontrado/);
      assert.equal(h.writes.length, 0);
    });
  }

  test("removing the active provider clears the cloud provider and model, preserving local state and mode", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const expected = h.stored();
    expected.providers = [provider("custom-secondary")];
    expected.llms.selection.cloud = { providerId: null, activeModelId: null };
    expected.updatedAt = now;
    assert.deepEqual(h.service.removeProvider("custom-primary"), expected);
    assert.deepEqual(h.stored(), expected);
  });

  test("removing an unselected provider preserves the cloud model and provider", () => {
    const h = create();
    const selection = h.stored().llms.selection;
    h.service.removeProvider("custom-secondary");
    assert.deepEqual(h.stored().providers, [provider()]);
    assert.deepEqual(h.stored().llms.selection, selection);
  });

  test("removing the last provider leaves an empty catalog and clears its selection even in local mode", () => {
    const h = create();
    const config = h.stored();
    config.providers = [provider()];
    config.llms.selection.mode = "local";
    h.replaceStored(config);
    const result = h.service.removeProvider("custom-primary");
    assert.deepEqual(result.providers, []);
    assert.deepEqual(result.llms.selection.cloud, { providerId: null, activeModelId: null });
    assert.equal(result.llms.selection.mode, "local");
  });

  test("replacing the catalog preserves a retained provider selection and updates the timestamp", t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    const h = create();
    const expected = h.stored();
    const input = [provider("third"), { ...provider(), label: "Retained" }];
    const original = structuredClone(input);
    expected.providers = input;
    expected.updatedAt = now;
    assert.deepEqual(h.service.saveProviders(input), expected);
    assert.deepEqual(h.stored(), expected);
    assert.deepEqual(input, original);
    assert.equal(h.writes.length, 1);
  });

  test("replacing the catalog clears a removed provider and its model while preserving other state", () => {
    const h = create();
    const before = h.stored();
    const result = h.service.saveProviders([provider("third")]);
    assert.deepEqual(result.providers, [provider("third")]);
    assert.deepEqual(result.llms.selection, { ...before.llms.selection, cloud: { providerId: null, activeModelId: null } });
    assert.deepEqual(result.llms.localModels, before.llms.localModels);
    assert.deepEqual(result.general, before.general);
    assert.deepEqual(result.custom, before.custom);
  });

  test("saving an empty catalog clears a selected provider and works without a previous catalog", () => {
    const h = create();
    assert.deepEqual(h.service.saveProviders([]).llms.selection.cloud, { providerId: null, activeModelId: null });
    assert.deepEqual(h.stored().providers, []);
    const config = h.stored();
    delete config.providers;
    h.replaceStored(config);
    assert.deepEqual(h.service.saveProviders([provider()]).providers, [provider()]);
  });

  test("bulk replacement rejects duplicate IDs atomically, even if the duplicate follows valid providers", () => {
    const h = create();
    const before = h.stored();
    assert.throws(() => h.service.saveProviders([provider("third"), provider(), { ...provider(), label: "Duplicate" }]), /já existe|duplicad/);
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  test("bulk replacement requires an array and rejects malformed entries without saving", () => {
    const h = create();
    const before = h.stored();
    for (const input of [undefined, null, "text", 1, false, {}, [provider("third"), null], [[]], ["text"]]) {
      assert.throws(() => h.service.saveProviders(input), /lista|objeto|inválid/);
    }
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  test("adding providers and bulk replacement reject missing, blank or non-string IDs", () => {
    const h = create();
    const before = h.stored();
    for (const id of [undefined, null, "", "  ", 42, false]) {
      const input = { ...provider(), id };
      assert.throws(() => h.service.addProvider(input), /identificador|ID|inválid/);
      assert.throws(() => h.service.saveProviders([input]), /identificador|ID|inválid/);
    }
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  test("add and update reject malformed objects rather than persisting scalar properties", () => {
    const h = create();
    const before = h.stored();
    for (const input of [undefined, null, "text", 42, false, []]) {
      assert.throws(() => h.service.addProvider(input), /objeto|inválid/);
      assert.throws(() => h.service.updateProvider("custom-primary", input), /objeto|inválid/);
    }
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  test("IDs matching object properties remain ordinary provider IDs", () => {
    const h = create();
    for (const id of ["__proto__", "constructor", "toString"]) {
      h.service.addProvider(provider(id));
      assert.equal(h.service.getProvider(id).id, id);
      h.service.updateProvider(id, { label: "Updated" });
      assert.equal(h.service.getProvider(id).label, "Updated");
      h.service.removeProvider(id);
      assert.equal(h.service.getProvider(id), null);
    }
  });

  test("all operations propagate repository read errors without attempting a save", () => {
    const h = create();
    const error = new Error("Read failed");
    h.readError = error;
    for (const invoke of [() => h.service.getAllProviders(), () => h.service.getProvider("custom-primary"), () => h.service.getSelectedProvider(), () => h.service.saveProviders([]), () => h.service.addProvider(provider("third")), () => h.service.updateProvider("custom-primary", {}), () => h.service.removeProvider("custom-primary")]) {
      assert.throws(invoke, thrown => thrown === error);
    }
    assert.equal(h.writes.length, 0);
  });

  test("failed writes preserve the saved catalog and selection and every mutation can be retried", () => {
    for (const invoke of [h => h.service.saveProviders([]), h => h.service.addProvider(provider("third")), h => h.service.updateProvider("custom-primary", { label: "Renamed" }), h => h.service.removeProvider("custom-primary")]) {
      const h = create();
      const before = h.stored();
      const error = new Error("Write failed");
      h.writeError = error;
      assert.throws(() => invoke(h), thrown => thrown === error);
      assert.deepEqual(h.stored(), before);
      h.writeError = null;
      invoke(h);
      assert.equal(h.writes.length, 1);
      assert.notDeepEqual(h.stored(), before);
    }
  });

  test("the real repository persists custom providers, updates and removals across instances", t => {
    const env = createStorageEnvironment(t);
    const repository = new AtlasConfigRepository(env.context, new AtlasConfigDefaults());
    const service = new AtlasProviderService(repository);
    service.addProvider(provider());
    const config = repository.load();
    config.llms.selection.cloud = { providerId: "custom-primary", activeModelId: "cloud-model" };
    config.llms.selection.local.activeModelId = "local-model";
    repository.save(config);
    const reopened = new AtlasProviderService(new AtlasConfigRepository(env.context, new AtlasConfigDefaults()));
    reopened.updateProvider("custom-primary", { kind: "gemini", label: "Updated" });
    assert.equal(service.getSelectedProvider().kind, "gemini");
    assert.equal(service.getSelectedProvider().label, "Updated");
    reopened.removeProvider("custom-primary");
    assert.equal(service.getProvider("custom-primary"), null);
    assert.equal(service.getSelectedProvider(), null);
    assert.deepEqual(repository.load().llms.selection.cloud, { providerId: null, activeModelId: null });
    assert.equal(repository.load().llms.selection.local.activeModelId, "local-model");
  });

  test("real catalog replacement clears removed custom selections while default providers are restored on load", t => {
    const env = createStorageEnvironment(t);
    const repository = new AtlasConfigRepository(env.context, new AtlasConfigDefaults());
    const service = new AtlasProviderService(repository);
    service.addProvider(provider());
    const config = repository.load();
    config.llms.selection.cloud = { providerId: "custom-primary", activeModelId: "cloud-model" };
    config.general.theme = "dark";
    repository.save(config);
    service.saveProviders([]);
    const reopened = new AtlasProviderService(new AtlasConfigRepository(env.context, new AtlasConfigDefaults()));
    assert.equal(reopened.getSelectedProvider(), null);
    assert.equal(reopened.getProvider("custom-primary"), null);
    assert.ok(reopened.getProvider("OpenAI"));
    assert.deepEqual(repository.load().llms.selection.cloud, { providerId: null, activeModelId: null });
    assert.equal(repository.load().general.theme, "dark");
  });
});
