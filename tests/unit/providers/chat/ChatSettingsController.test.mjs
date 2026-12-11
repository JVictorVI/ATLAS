import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatSettingsController");

describe("ChatSettingsController", () => {
  test("a canceled settings reset leaves all settings untouched", async () => {
    const h = create();
    const before = structuredClone(h.config);
    await h.controller.handleRestoreAtlasSettings(h.webview);
    assert.deepEqual(h.config, before);
    assert.equal(h.calls.some(([name]) => name === "command"), false);
    assert.equal(h.messages.length, 0);
  });

  test("failed sidebar movement retains saved placement and reports the actual position", async () => {
    const h = create();
    h.vscode.commands.executeCommand = async () => { throw new Error("Move unavailable"); };
    await h.controller.handleChangeAtlasSideBarLocation({ location: "right" }, h.webview);
    assert.equal(h.config.ui.sideBarLocation, "left");
    assert.equal(h.last("posicaoAtlasAlterada").value.sideBarLocation, "left");
    assert.equal(h.last("erro").value, "Move unavailable");
  });

  test("invalid sidebar placement is rejected before executing a command", async () => {
    const h = create();
    await h.controller.handleChangeAtlasSideBarLocation({ location: "center" }, h.webview);
    assert.equal(h.calls.some(([name]) => name === "command"), false);
    assert.match(h.last("erro").value, /inválida/);
  });

  test("applying an advanced preset updates its analysis effects only for the selected profile", async () => {
    const h = create();
    const cloud = structuredClone(h.config.custom.contextProfiles.cloud);
    await h.controller.handleSaveAtlasSettings({ payload: {
      contextProfileTarget: "local", contextProfileMode: "advanced", applyContextProfilePreset: true,
      engineType: "cpu", staticAnalysisEnabled: false,
    } }, h.webview);
    assert.equal(h.config.custom.contextProfiles.local.mode, "advanced");
    assert.deepEqual(h.config.custom.contextProfiles.cloud, cloud);
    assert.equal(h.config.custom.staticAnalysis.enabled, true);
    assert.equal(h.config.custom.staticAnalysis.useInRefactoring, true);
    assert.ok(h.last("configuracoesAtlasSalvas"));
  });

  test("canceling either folder dialog leaves paths and engine status unchanged", async () => {
    const h = create();
    const before = structuredClone(h.config);
    h.engineState.configuredEngineDownloadStatus = { message: "Keep" };
    await h.controller.handleSelectLocalModelsFolder(h.webview);
    await h.controller.handleSelectLocalEnginesFolder(h.webview);
    assert.deepEqual(h.config, before);
    assert.equal(h.engineState.configuredEngineDownloadStatus.message, "Keep");
    assert.equal(h.calls.some(([name]) => name === "stopEngine"), false);
  });
});
