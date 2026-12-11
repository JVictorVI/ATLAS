import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";

const { AtlasSettingsService } = (await loadTypeScript("src/services/AtlasSettingsService.ts"))({});
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
const { AtlasConfigRepository } = (await loadTypeScript("src/repository/AtlasConfigRepository.ts"))({});
function create() {
  const defaults = new AtlasConfigDefaults();
  let stored = defaults.createDefaultConfig();
  const h = { reads: 0, writes: [], resets: 0 };
  h.repository = {
    load() { h.reads++; if (h.readError) { throw h.readError; } return structuredClone(stored); },
    save(config) { if (h.writeError) { throw h.writeError; } stored = structuredClone(config); h.writes.push(config); },
    reset() { h.resets++; if (h.resetError) { throw h.resetError; } stored = defaults.createDefaultConfig(); return structuredClone(stored); },
  };
  h.stored = () => structuredClone(stored);
  h.replaceStored = value => { stored = structuredClone(value); };
  h.service = new AtlasSettingsService(h.repository);
  return h;
}
const patches = [
  ["updateCloudConfigs", "cloudConfigs", { temperature: 0, stream: false, timeout: 55 }],
  ["updateRagSettings", "rag", { enabled: false, ignoredPaths: ["vendor"], topK: 2 }],
  ["updateUiSettings", "ui", { showTips: false, sideBarLocation: "right" }],
  ["updateGeneralSettings", "general", { autoSave: false, logLevel: "debug" }],
];

describe("AtlasSettingsService", () => {
  test("configuration and section reads use the current repository contents without writing", () => {
    const h = create();
    assert.equal(h.service.getConfig().general.theme, "system");
    const changed = h.stored();
    changed.general.theme = "dark";
    h.replaceStored(changed);
    assert.equal(h.service.getSection("general").theme, "dark");
    assert.equal(h.service.getSection("missing"), undefined);
    assert.equal(h.reads, 3);
    assert.equal(h.writes.length, 0);
  });

  test("saveConfig refreshes updatedAt without mutating the supplied configuration", t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
    const h = create();
    const config = h.stored();
    config.updatedAt = "2000-01-01T00:00:00.000Z";
    config.general.theme = "dark";
    const original = structuredClone(config);
    h.service.saveConfig(config);
    assert.deepEqual(config, original);
    assert.equal(h.stored().updatedAt, "2023-11-14T22:13:20.000Z");
    assert.equal(h.stored().general.theme, "dark");
    assert.equal(h.writes.length, 1);
  });

  test("resetConfig restores persisted defaults and removes custom models and selections", () => {
    const h = create();
    const config = h.stored();
    config.llms.localModels.first = { id: "first", enabled: true };
    config.llms.selection.local.activeModelId = "first";
    config.custom.marker = "custom";
    h.replaceStored(config);
    const result = h.service.resetConfig();
    assert.equal(h.resets, 1);
    assert.deepEqual(result, h.stored());
    assert.deepEqual(result.llms.localModels, {});
    assert.equal(result.llms.selection.local.activeModelId, null);
    assert.equal(result.custom.marker, undefined);
    assert.equal(h.reads, 0);
  });

  for (const [method, section, patch] of patches) {
    test(`${method} persists its partial section while retaining siblings and all other sections`, t => {
      t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
      const h = create();
      const before = h.stored();
      t.mock.timers.tick(1000);
      const input = structuredClone(patch);
      const result = h.service[method](input);
      assert.deepEqual(result[section], { ...before[section], ...patch });
      assert.deepEqual(h.stored(), result);
      assert.equal(result.updatedAt, "2023-11-14T22:13:21.000Z");
      for (const other of ["general", "cloudConfigs", "rag", "ui", "llms", "custom", "providers"].filter(key => key !== section)) { assert.deepEqual(result[other], before[other]); }
      assert.deepEqual(input, patch);
      assert.equal(h.writes.length, 1);
    });
  }

  test("repeated partial updates load the latest state without losing earlier changes", () => {
    const h = create();
    h.service.updateCloudConfigs({ timeout: 71 });
    h.service.updateCloudConfigs({ temperature: 0.8 });
    assert.equal(h.stored().cloudConfigs.timeout, 71);
    assert.equal(h.stored().cloudConfigs.temperature, 0.8);
    assert.equal(h.writes.length, 2);
  });

  test("generic updates reject missing, scalar, array and null sections before saving", () => {
    const h = create();
    const before = h.stored();
    for (const section of ["missing", "version", "providers"]) { assert.throws(() => h.service.updateSection(section, {}), /não é atualizável/); }
    const noCustom = h.stored();
    noCustom.custom = null;
    h.replaceStored(noCustom);
    assert.throws(() => h.service.updateSection("custom", {}), /não é atualizável/);
    h.replaceStored(before);
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  for (const method of ["updateCloudConfigs", "updateRagSettings", "updateUiSettings", "updateGeneralSettings", "updateLlmDefaults", "updateCustomRoot"]) {
    test(`${method} rejects malformed patches without changing saved configuration`, () => {
      const h = create();
      const before = h.stored();
      for (const patch of [undefined, null, "text", 42, false, []]) { assert.throws(() => h.service[method](patch), /objeto|inválid/); }
      assert.deepEqual(h.stored(), before);
      assert.equal(h.writes.length, 0);
    });
  }

  test("LLM defaults preserve model identities, selection and unspecified generation values", () => {
    const h = create();
    const before = h.stored();
    before.llms.localModels.first = { id: "first", parameters: { contextWindow: 4096 } };
    before.llms.selection.local.activeModelId = "first";
    h.replaceStored(before);
    const result = h.service.updateLlmDefaults({ temperature: 0, stream: false });
    assert.equal(result.llms.defaults.temperature, 0);
    assert.equal(result.llms.defaults.stream, false);
    assert.equal(result.llms.defaults.maxTokens, before.llms.defaults.maxTokens);
    assert.deepEqual(result.llms.localModels, before.llms.localModels);
    assert.deepEqual(result.llms.selection, before.llms.selection);
    assert.deepEqual(result.cloudConfigs, before.cloudConfigs);
    assert.deepEqual(h.stored(), result);
  });

  test("custom root updates merge root keys and replace explicitly supplied subtrees", () => {
    const h = create();
    const before = h.stored();
    const result = h.service.updateCustomRoot({ marker: { enabled: true }, localEngine: { timeout: 0 } });
    assert.deepEqual(result.custom.marker, { enabled: true });
    assert.deepEqual(result.custom.localEngine, { timeout: 0 });
    assert.deepEqual(result.custom.contextProfiles, before.custom.contextProfiles);
    assert.deepEqual(result.custom.staticAnalysis, before.custom.staticAnalysis);
    assert.deepEqual(result.llms, before.llms);
  });

  test("custom root can be initialized when the optional section is absent", () => {
    const h = create();
    const config = h.stored();
    delete config.custom;
    h.replaceStored(config);
    assert.deepEqual(h.service.updateCustomRoot({ marker: false }).custom, { marker: false });
  });

  test("read failures propagate through readers and update operations without saving", () => {
    const h = create();
    h.readError = new Error("Read failed");
    for (const operation of [() => h.service.getConfig(), () => h.service.getSection("general"), () => h.service.updateUiSettings({ showTips: false }), () => h.service.updateLlmDefaults({ stream: false }), () => h.service.updateCustomRoot({ marker: true })]) { assert.throws(operation, /Read failed/); }
    assert.equal(h.writes.length, 0);
  });

  for (const method of ["saveConfig", "updateCloudConfigs", "updateLlmDefaults", "updateCustomRoot"]) {
    test(`${method} propagates storage failures without claiming a persisted change`, () => {
      const h = create();
      const before = h.stored();
      h.writeError = new Error("Disk full");
      const argument = method === "saveConfig" ? { ...before, ui: { ...before.ui, sideBarLocation: "right" } } : method === "updateLlmDefaults" ? { stream: false } : method === "updateCloudConfigs" ? { timeout: 99 } : { marker: true };
      assert.throws(() => h.service[method](argument), /Disk full/);
      assert.deepEqual(h.stored(), before);
      assert.equal(h.writes.length, 0);
    });
  }

  test("reset failures propagate without silently saving an alternative configuration", () => {
    const h = create();
    const before = h.stored();
    h.resetError = new Error("Reset failed");
    assert.throws(() => h.service.resetConfig(), /Reset failed/);
    assert.deepEqual(h.stored(), before);
    assert.equal(h.writes.length, 0);
  });

  test("real repository round trips preserve settings across new service instances", t => {
    const h = createStorageEnvironment(t);
    const defaults = new AtlasConfigDefaults();
    const reopen = () => new AtlasSettingsService(new AtlasConfigRepository(h.context, defaults));
    const service = reopen();
    service.updateGeneralSettings({ autoSave: false });
    service.updateCloudConfigs({ timeout: 54 });
    service.updateRagSettings({ chunkSize: 2048 });
    service.updateLlmDefaults({ maxTokens: 128 });
    service.updateCustomRoot({ marker: "persisted" });
    const result = reopen().getConfig();
    assert.equal(result.general.autoSave, false);
    assert.equal(result.cloudConfigs.timeout, 54);
    assert.equal(result.rag.chunkSize, 2048);
    assert.equal(result.llms.defaults.maxTokens, 128);
    assert.equal(result.custom.marker, "persisted");
    assert.equal(fs.existsSync(path.join(h.extension, "config/atlas-config.json")), false);
    assert.equal(JSON.parse(h.read("storage/config/atlas-config.json")).custom.marker, "persisted");
    assert.equal(reopen().resetConfig().custom.marker, undefined);
    assert.equal(reopen().getConfig().general.autoSave, true);
  });

  test("a malformed provider catalog in a real config file cannot reset unrelated user preferences", t => {
    const h = createStorageEnvironment(t);
    h.write("storage/config/atlas-config.json", JSON.stringify({ general: { theme: "dark" }, ui: { sideBarLocation: "right" }, providers: {} }));
    const service = new AtlasSettingsService(new AtlasConfigRepository(h.context, new AtlasConfigDefaults()));
    const config = service.getConfig();
    assert.equal(config.general.theme, "dark");
    assert.equal(config.ui.sideBarLocation, "right");
    assert.equal(JSON.parse(h.read("storage/config/atlas-config.json")).general.theme, "dark");
    service.updateCloudConfigs({ timeout: 45 });
    assert.equal(service.getConfig().general.theme, "dark");
  });
});
