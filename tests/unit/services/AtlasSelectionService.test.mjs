import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasSelectionService } = (await loadTypeScript("src/services/AtlasSelectionService.ts"))({});
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
function create() {
  let config = new AtlasConfigDefaults().createDefaultConfig();
  config.llms.localModels = { first: { id: "first", name: "First", enabled: true }, disabled: { id: "disabled", name: "Disabled", enabled: false } };
  const saves = [];
  const repository = { load: () => structuredClone(config), save: value => { config = structuredClone(value); saves.push(value); } };
  const providers = { getProvider: id => config.providers.find(provider => provider.id === id) };
  const models = { getLocalModel: id => config.llms.localModels[id] };
  return { get config() { return config; }, saves, providers, models, service: new AtlasSelectionService(repository, providers, models) };
}

describe("AtlasSelectionService", () => {
  test("an unknown local model is rejected without overwriting the saved selection", () => {
    const h = create();
    h.service.setActiveLocalModel("first");
    assert.throws(() => h.service.setActiveLocalModel("missing"), /não encontrado/);
    assert.equal(h.config.llms.selection.local.activeModelId, "first");
    assert.equal(h.saves.length, 1);
  });

  test("switching cloud providers clears the previous provider's active model", () => {
    const h = create();
    h.service.setSelectedCloudProvider("OpenAI");
    h.service.setActiveCloudModel("model-a");
    h.service.setSelectedCloudProvider("OpenAI");
    assert.equal(h.service.getSelectedCloudModelId(), "model-a");
    h.service.setSelectedCloudProvider("Claude");
    assert.equal(h.service.getSelectedCloudModelId(), null);
    assert.equal(h.service.getSelectedCloudProviderId(), "Claude");
  });

  test("unknown cloud providers and models without a selected provider cannot be persisted", () => {
    const h = create();
    assert.throws(() => h.service.setSelectedCloudProvider("missing"), /não encontrado/);
    assert.throws(() => h.service.setActiveCloudModel("model-a"), /Nenhum provedor/);
    assert.equal(h.saves.length, 0);
  });

  test("disabled and missing local models cannot be resolved for generation", () => {
    const h = create();
    h.service.setActiveLocalModel("disabled");
    assert.throws(() => h.service.requireResolvedSelectionForCurrentMode(), /desabilitado/);
    h.config.llms.selection.local.activeModelId = "missing";
    assert.throws(() => h.service.requireResolvedSelectionForCurrentMode(), /não encontrado/);
  });

  test("valid local and cloud selections resolve without mixing model identities", () => {
    const h = create();
    h.service.setActiveLocalModel("first");
    assert.equal(h.service.requireResolvedSelectionForCurrentMode().model.id, "first");
    h.service.setSelectedCloudProvider("OpenAI");
    h.service.setActiveCloudModel("remote-model");
    const cloud = h.service.requireResolvedSelectionForCurrentMode();
    assert.equal(cloud.mode, "cloud");
    assert.equal(cloud.provider.id, "OpenAI");
    assert.equal(cloud.modelId, "remote-model");
    assert.equal(h.service.getResolvedLocalSelection(), null);
  });

  test("missing selections produce mode-specific guidance and clearing a model is allowed", () => {
    const h = create();
    assert.throws(() => h.service.requireResolvedSelectionForCurrentMode(), /modelo local válido/);
    h.service.setMode("cloud");
    assert.throws(() => h.service.requireResolvedSelectionForCurrentMode(), /provedor e um modelo em nuvem/);
    h.service.setActiveLocalModel("first");
    h.service.setActiveLocalModel(null);
    assert.equal(h.service.getActiveLocalModel(), null);
  });

  test("a removed provider invalidates an otherwise complete cloud selection", () => {
    const h = create();
    h.service.setSelectedCloudProvider("OpenAI");
    h.service.setActiveCloudModel("remote-model");
    h.config.providers = [];
    assert.throws(() => h.service.requireResolvedSelectionForCurrentMode(), /Provedor.*não encontrado/);
  });
});
