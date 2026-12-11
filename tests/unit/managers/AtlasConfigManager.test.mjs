import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasConfigManager } = (await loadTypeScript("src/managers/AtlasConfigManager.ts"))({});
const localModel = (id = "first") => ({ id, name: id, enabled: true, parameters: { contextWindow: 4096, temperature: 0.2 }, metadata: { author: "Author" }, custom: { marker: "keep" } });
const provider = (id = "custom") => ({ id, label: id, kind: "openai-compatible", baseUrl: "https://provider.example.test/v1" });
function create(t) {
  const h = createStorageEnvironment(t);
  return Object.assign(h, {
    manager: new AtlasConfigManager(h.context),
    reopen: () => new AtlasConfigManager(h.context),
    persisted: () => JSON.parse(h.read("storage/config/atlas-config.json")),
  });
}

describe("AtlasConfigManager", () => {
  test("initialization persists defaults in global storage and returns independent snapshots", t => {
    const h = create(t);
    const config = h.manager.getConfig();
    assert.equal(config.version, "1.0.0");
    assert.equal(h.persisted().version, config.version);
    config.general.theme = "modified";
    assert.notEqual(h.manager.getConfig().general.theme, "modified");
    const defaults = h.manager.getDefaultConfig();
    defaults.custom.localEngine.timeout = 99;
    assert.notEqual(h.manager.getDefaultConfig().custom.localEngine.timeout, 99);
    assert.equal(fs.existsSync(path.join(h.extension, "config/atlas-config.json")), false);
  });

  test("saveConfig persists preferences and refreshes timestamps through the real collaborators", t => {
    const h = create(t);
    const config = h.manager.getConfig();
    config.updatedAt = "2000-01-01T00:00:00.000Z";
    config.ui.sideBarLocation = "right";
    config.custom.marker = "saved";
    h.manager.saveConfig(config);
    assert.equal(h.reopen().getConfig().ui.sideBarLocation, "right");
    assert.equal(h.persisted().custom.marker, "saved");
    assert.notEqual(h.persisted().updatedAt, config.updatedAt);
    assert.ok(Number.isFinite(Date.parse(h.persisted().updatedAt)));
  });

  test("resetConfig restores defaults on disk and removes custom models and preferences", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.updateCloudConfigs({ timeout: 91 });
    h.manager.updateCustomRoot({ marker: true });
    const reset = h.manager.resetConfig();
    assert.equal(reset.cloudConfigs.timeout, 30);
    assert.deepEqual(h.reopen().getAllModels(), {});
    assert.equal(h.manager.getConfig().custom.marker, undefined);
  });

  for (const [method, section, patch] of [
    ["updateCloudConfigs", "cloudConfigs", { timeout: 77 }],
    ["updateRagSettings", "rag", { chunkSize: 733 }],
    ["updateUiSettings", "ui", { sideBarLocation: "right" }],
    ["updateGeneralSettings", "general", { autoSave: false }],
  ]) {
    test(`${method} persists a partial section without discarding sibling settings`, t => {
      const h = create(t);
      const before = h.manager.getConfig();
      const updated = h.manager[method](patch);
      assert.deepEqual(updated[section], { ...before[section], ...patch });
      assert.deepEqual(h.reopen().getSection(section), updated[section]);
      assert.deepEqual(updated.llms, before.llms);
    });
  }

  test("generic section updates reject scalar, array and unknown sections without writing", t => {
    const h = create(t);
    h.manager.getConfig();
    const before = h.read("storage/config/atlas-config.json");
    for (const section of ["version", "providers", "missing"]) {
      assert.throws(() => h.manager.updateSection(section, {}), /não é atualizável/);
    }
    assert.equal(h.read("storage/config/atlas-config.json"), before);
    assert.equal(h.manager.updateSection("general", { logLevel: "debug" }).general.logLevel, "debug");
  });

  test("updating LLM defaults and custom root preserves models, selections and unrelated custom fields", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.setActiveLocalModel("first");
    const before = h.manager.getConfig();
    h.manager.updateLlmDefaults({ maxTokens: 512 });
    h.manager.updateCustomRoot({ marker: true });
    const actual = h.reopen().getConfig();
    assert.equal(actual.llms.defaults.maxTokens, 512);
    assert.equal(actual.llms.defaults.topP, before.llms.defaults.topP);
    assert.deepEqual(actual.llms.localModels, before.llms.localModels);
    assert.deepEqual(actual.llms.selection, before.llms.selection);
    assert.deepEqual(actual.custom.localEngine, before.custom.localEngine);
    assert.equal(actual.custom.marker, true);
  });

  test("storage errors propagate through the public save API", t => {
    const h = create(t);
    const defaults = h.manager.getDefaultConfig();
    fs.mkdirSync(path.join(h.storage, "config/atlas-config.json"), { recursive: true });
    assert.throws(() => h.manager.saveConfig(defaults));
  });

  test("local selection resolves the persisted model and clearing it restores missing-selection guidance", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.setActiveLocalModel("first");
    assert.equal(h.manager.getCurrentMode(), "local");
    assert.equal(h.manager.isLocalMode(), true);
    assert.equal(h.manager.isCloudMode(), false);
    assert.equal(h.manager.getActiveLocalModel().id, "first");
    assert.equal(h.manager.getResolvedLocalSelection().model.id, "first");
    assert.equal(h.manager.getResolvedSelectionForCurrentMode().mode, "local");
    assert.equal(h.manager.requireResolvedSelectionForCurrentMode().model.id, "first");
    assert.equal(h.manager.getResolvedCloudSelection(), null);
    h.manager.setActiveLocalModel(null);
    assert.equal(h.manager.getActiveLocalModel(), null);
    assert.throws(() => h.manager.requireResolvedSelectionForCurrentMode(), /modelo local válido/);
  });

  test("cloud selection persists provider/model identity and preserves the saved local choice", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.setActiveLocalModel("first");
    h.manager.addProvider(provider());
    h.manager.setSelectedCloudProvider("custom");
    h.manager.setActiveCloudModel("remote");
    const reopened = h.reopen();
    assert.equal(reopened.getCurrentMode(), "cloud");
    assert.equal(reopened.isCloudMode(), true);
    assert.deepEqual(reopened.getSelectedCloudSelection(), { providerId: "custom", modelId: "remote" });
    assert.equal(reopened.getSelectedCloudProviderId(), "custom");
    assert.equal(reopened.getSelectedCloudModelId(), "remote");
    assert.equal(reopened.getSelectedProvider().id, "custom");
    assert.equal(reopened.getResolvedCloudSelection().modelId, "remote");
    assert.equal(reopened.getResolvedLocalSelection(), null);
    reopened.setMode("local");
    assert.equal(reopened.requireResolvedSelectionForCurrentMode().model.id, "first");
  });

  test("changing providers clears only the cloud model and incomplete selections stay unresolved", t => {
    const h = create(t);
    assert.equal(h.manager.getSelectedProvider(), null);
    assert.equal(h.manager.getSelectedCloudSelection(), null);
    h.manager.setSelectedCloudProvider("OpenAI");
    h.manager.setActiveCloudModel("remote");
    h.manager.setSelectedCloudProvider("OpenAI");
    assert.equal(h.manager.getSelectedCloudModelId(), "remote");
    h.manager.setSelectedCloudProvider("Claude");
    assert.equal(h.manager.getSelectedCloudModelId(), null);
    assert.equal(h.manager.getResolvedCloudSelection(), null);
    assert.throws(() => h.manager.requireResolvedSelectionForCurrentMode(), /provedor e um modelo/);
    h.manager.setSelectedCloudProvider(null);
    h.manager.setActiveCloudModel(null);
    assert.equal(h.manager.getSelectedCloudProviderId(), null);
  });

  test("invalid selections and disabled models cannot be used for inference", t => {
    const h = create(t);
    h.manager.getConfig();
    const before = h.read("storage/config/atlas-config.json");
    assert.throws(() => h.manager.setActiveLocalModel("missing"), /não encontrado/);
    assert.throws(() => h.manager.setSelectedCloudProvider("missing"), /não encontrado/);
    assert.throws(() => h.manager.setActiveCloudModel("remote"), /Nenhum provedor/);
    assert.equal(h.read("storage/config/atlas-config.json"), before);
    h.manager.upsertModel({ ...localModel(), enabled: false });
    h.manager.setActiveLocalModel("first");
    assert.throws(() => h.manager.requireResolvedSelectionForCurrentMode(), /desabilitado/);
  });

  test("model creation, listing and updates merge parameters, metadata and custom data", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.upsertModel({ id: "first", name: "Renamed", parameters: { maxTokens: 800 } });
    h.manager.updateModel("first", { parameters: { contextWindow: 8192 }, metadata: { license: "MIT" }, custom: { second: true } });
    const model = h.reopen().getLocalModel("first");
    assert.equal(model.name, "Renamed");
    assert.equal(model.parameters.temperature, 0.2);
    assert.equal(model.parameters.maxTokens, 800);
    assert.equal(model.parameters.contextWindow, 8192);
    assert.equal(model.metadata.author, "Author");
    assert.equal(model.metadata.license, "MIT");
    assert.deepEqual(model.custom, { marker: "keep", second: true });
    assert.deepEqual(h.manager.getLocalModels(), [model]);
    assert.deepEqual(h.manager.getAllModels(), { first: model });
    assert.equal(h.manager.getLocalModel("missing"), null);
  });

  test("invalid model updates leave saved data unchanged", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    const before = h.read("storage/config/atlas-config.json");
    assert.throws(() => h.manager.updateModel("missing", { name: "No" }), /não encontrado/);
    for (const contextWindow of [0, -1, 1.5, 1000001, "4096"]) {
      assert.throws(() => h.manager.updateModel("first", { parameters: { contextWindow } }), /inteiro entre/);
    }
    assert.equal(h.read("storage/config/atlas-config.json"), before);
  });

  test("removing inactive models preserves selection and removing the active model clears it", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.upsertModel(localModel("second"));
    h.manager.setActiveLocalModel("first");
    h.manager.removeModel("second");
    assert.equal(h.manager.getActiveLocalModel().id, "first");
    h.manager.removeModel("first");
    assert.equal(h.reopen().getActiveLocalModel(), null);
    assert.deepEqual(h.manager.getAllModels(), {});
  });

  test("provider CRUD persists custom endpoints and keeps identity stable on update", t => {
    const h = create(t);
    h.manager.addProvider(provider());
    h.manager.updateProvider("custom", { id: "changed", label: "New label", baseUrl: "https://new.example.test/v1" });
    const saved = h.reopen().getProvider("custom");
    assert.equal(saved.id, "custom");
    assert.equal(saved.label, "New label");
    assert.equal(saved.baseUrl, "https://new.example.test/v1");
    assert.ok(h.manager.getAllProviders().some(item => item.id === "custom"));
    h.manager.removeProvider("custom");
    assert.equal(h.manager.getProvider("custom"), null);
  });

  test("duplicate and missing provider operations fail without replacing configuration", t => {
    const h = create(t);
    h.manager.addProvider(provider());
    const before = h.read("storage/config/atlas-config.json");
    assert.throws(() => h.manager.addProvider(provider()), /já existe/);
    assert.throws(() => h.manager.updateProvider("missing", {}), /não encontrado/);
    assert.throws(() => h.manager.removeProvider("missing"), /não encontrado/);
    assert.equal(h.read("storage/config/atlas-config.json"), before);
  });

  test("removing the selected provider clears its cloud model but keeps local selection", t => {
    const h = create(t);
    h.manager.upsertModel(localModel());
    h.manager.setActiveLocalModel("first");
    h.manager.addProvider(provider());
    h.manager.setSelectedCloudProvider("custom");
    h.manager.setActiveCloudModel("remote");
    h.manager.removeProvider("custom");
    assert.equal(h.reopen().getSelectedCloudSelection(), null);
    assert.equal(h.manager.getSelectedCloudProviderId(), null);
    assert.equal(h.manager.getSelectedCloudModelId(), null);
    assert.equal(h.manager.getActiveLocalModel().id, "first");
  });

  test("saveProviders persists a supplied catalog without changing model configuration", t => {
    const h = create(t);
    const before = h.manager.getConfig();
    h.manager.saveProviders([provider("first"), provider("second")]);
    assert.deepEqual(h.persisted().providers.map(item => item.id), ["first", "second"]);
    assert.ok(h.reopen().getProvider("second"));
    assert.deepEqual(h.manager.getConfig().llms, before.llms);
  });

  test("local and cloud context profiles persist independently and follow the current execution mode", t => {
    const h = create(t);
    h.manager.updateCustomRoot({ marker: true });
    h.manager.setContextProfile({ mode: "light" }, "local");
    h.manager.setContextProfile({ mode: "advanced" }, "cloud");
    const reopened = h.reopen();
    assert.equal(reopened.getContextProfile("local").mode, "light");
    assert.equal(reopened.getContextProfile("cloud").mode, "advanced");
    assert.deepEqual(reopened.getContextProfileRag("local"), { topK: 2, maxContextCharacters: 4000 });
    assert.deepEqual(reopened.getContextProfileRag("cloud"), { topK: 6, maxContextCharacters: 20000 });
    reopened.setMode("cloud");
    assert.equal(reopened.getContextProfile().mode, "advanced");
    assert.equal(reopened.getContextProfileRag().topK, 6);
    assert.equal(reopened.getConfig().custom.marker, true);
  });

  test("custom context values are bounded and partial changes preserve unspecified switches", t => {
    const h = create(t);
    h.manager.setContextProfile({ mode: "custom", historyWindowSize: 999, ragTopK: 999, maxEditorContextCharacters: 0, ragMaxContextCharacters: 999999, includeArchitecturalMemory: true, includeRagContext: true, includeEditorContext: false, includeStaticAnalysis: true }, "local");
    const before = h.manager.getContextProfile("local");
    assert.equal(before.historyWindowSize, 30);
    assert.equal(before.ragTopK, 30);
    assert.equal(before.maxEditorContextCharacters, 1000);
    assert.equal(before.ragMaxContextCharacters, 100000);
    h.manager.setContextProfile({ ragTopK: 7 }, "local");
    assert.deepEqual(h.reopen().getContextProfile("local"), { ...before, ragTopK: 7 });
  });

  test("implicit context profile updates affect only the active execution mode", t => {
    const h = create(t);
    h.manager.setMode("cloud");
    h.manager.setContextProfile({ mode: "light" });
    assert.equal(h.manager.getContextProfile("cloud").mode, "light");
    assert.equal(h.manager.getContextProfile("local").mode, "balanced");
  });

  test("refactoring feature flags use explicit opt-in and opt-out semantics", t => {
    const h = create(t);
    assert.equal(h.manager.isRefactoringEnabled(), true);
    assert.equal(h.manager.useModelIntentDetectionForCodeEditing(), true);
    h.manager.updateCustomRoot({ refactoring: { enabled: false, useModelIntentDetection: false } });
    assert.equal(h.reopen().isRefactoringEnabled(), false);
    assert.equal(h.manager.useModelIntentDetectionForCodeEditing(), false);
    h.manager.updateCustomRoot({ refactoring: { enabled: true, useModelIntentDetection: true } });
    assert.equal(h.manager.isRefactoringEnabled(), true);
    assert.equal(h.manager.useModelIntentDetectionForCodeEditing(), true);
  });

  test("static analysis follows light/advanced presets separately for local and cloud", t => {
    const h = create(t);
    h.manager.setContextProfile({ mode: "light" }, "local");
    h.manager.setContextProfile({ mode: "advanced" }, "cloud");
    assert.equal(h.manager.getStaticAnalysisConfig("local").enabled, false);
    assert.equal(h.manager.getStaticAnalysisConfig("cloud").includeDiagnostics, true);
    assert.equal(h.manager.isStaticAnalysisEnabledFor("quick-analysis"), false);
    h.manager.setMode("cloud");
    assert.equal(h.manager.isStaticAnalysisEnabledFor("quick-analysis"), true);
    assert.equal(h.manager.isStaticAnalysisEnabledFor("architectural-analysis"), true);
  });

  test("custom static-analysis settings honor global, per-mode and profile switches", t => {
    const h = create(t);
    h.manager.setContextProfile({ mode: "custom", includeStaticAnalysis: true });
    h.manager.updateCustomRoot({ staticAnalysis: { enabled: true, useInQuickAnalysis: false, useInArchitecturalAnalysis: true, includeDiagnostics: true } });
    assert.equal(h.manager.getStaticAnalysisConfig().includeDiagnostics, true);
    assert.equal(h.manager.isStaticAnalysisEnabledFor("quick-analysis"), false);
    assert.equal(h.manager.isStaticAnalysisEnabledFor("architectural-analysis"), true);
    h.manager.setContextProfile({ mode: "custom", includeStaticAnalysis: false });
    assert.equal(h.manager.isStaticAnalysisEnabledFor("architectural-analysis"), false);
    h.manager.setContextProfile({ mode: "custom", includeStaticAnalysis: true });
    h.manager.updateCustomRoot({ staticAnalysis: { enabled: false } });
    assert.equal(h.manager.isStaticAnalysisEnabledFor("quick-analysis"), false);
  });
});
