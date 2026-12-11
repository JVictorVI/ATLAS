import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatCloudController");

describe("ChatCloudController", () => {
  test("saving cloud execution settings forwards only supported parameters", async () => {
    const h = create();
    let saved;
    h.deps.configManager.updateCloudConfigs = value => { saved = value; return { cloudConfigs: value }; };
    await h.controller.handleSaveCloudConfigs({ payload: { timeout: 90, temperature: 0, arbitrary: "discard" } }, h.webview);
    assert.equal(saved.timeout, 90);
    assert.equal(saved.temperature, 0);
    assert.equal("arbitrary" in saved, false);
    assert.deepEqual(h.last("configuracoesCloudSalvas").value, saved);
  });

  test("provider model labels fall back to IDs", async () => {
    const h = create();
    h.deps.cloudApiService.getModelsForCurrentProvider = async () => [{ id: "first", label: "Named" }, { id: "second" }];
    await h.controller.handleSelectCloudProvider({ providerId: "OpenAI" }, h.webview);
    assert.deepEqual(h.last("modelosCloudCarregados").value.models, [{ id: "first", name: "Named" }, { id: "second", name: "second" }]);
  });

  test("Hugging Face cannot be selected as a conversation provider", async () => {
    const h = create();
    let queried = false;
    h.deps.cloudApiService.getModelsForCurrentProvider = async () => { queried = true; return []; };
    await h.controller.handleSelectCloudProvider({ providerId: "HuggingFace" }, h.webview);
    assert.equal(queried, false);
    assert.equal(h.config.llms.selection.cloud.providerId, null);
    assert.match(h.last("modelosCloudErro").value.message, /não é um provedor de conversa/);
  });

  test("configuration failures return an error without claiming success", async () => {
    const h = create();
    h.deps.configManager.updateCloudConfigs = () => { throw new Error("Cannot persist"); };
    await h.controller.handleSaveCloudConfigs({ payload: {} }, h.webview);
    assert.equal(h.last("erro").value, "Cannot persist");
    assert.equal(h.last("configuracoesCloudSalvas"), undefined);
  });

  test("model behavior is loaded and saved through the customization service", async () => {
    const h = create();
    await h.controller.handleLoadModelBehavior(h.webview);
    assert.equal(h.last("comportamentoModeloCarregado").value.language, "pt");
    h.deps.promptCustomizationService.saveBehaviorConfig = payload => ({ ...payload, normalized: true });
    await h.controller.handleSaveModelBehavior({ payload: { language: "en" } }, h.webview);
    assert.deepEqual(h.last("comportamentoModeloSalvo").value, { language: "en", normalized: true });
  });
});
