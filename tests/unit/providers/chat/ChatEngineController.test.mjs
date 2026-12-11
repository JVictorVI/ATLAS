import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatEngineController");

describe("ChatEngineController", () => {
  test("startup failure resets the loading indicator without reporting a running engine", async () => {
    const h = create();
    h.deps.startLocalEngine = async () => { throw new Error("Executable missing"); };
    await h.controller.handleStartLocalEngineRequest(h.webview);
    assert.deepEqual(h.messages.filter(m => m.type === "engineControlStatus").map(m => [m.value.loading, m.value.running]), [[true, false], [false, false]]);
    assert.equal(h.last("erro").value, "Executable missing");
    assert.equal(h.calls.some(([name]) => name === "sendModels"), false);
  });

  test("uninstalled or invalid engine choices do not overwrite the configured engine", async () => {
    const h = create();
    const before = structuredClone(h.config.custom.localEngine);
    for (const engineType of ["vulkan", "gpu"]) {
      await h.controller.handleSelectLocalEngine({ engineType }, h.webview);
      assert.equal(h.last("engineLocalSelecionada").value.engineType, "cpu");
      assert.equal(h.last("engineLocalSelecionada").value.error, true);
      assert.deepEqual(h.config.custom.localEngine, before);
    }
    assert.equal(h.calls.some(([name]) => name === "stopEngine"), false);
  });

  test("selecting the same engine updates the UI without stopping the runtime", async () => {
    const h = create();
    await h.controller.handleSelectLocalEngine({ engineType: "cpu" }, h.webview);
    assert.equal(h.lastBroadcast("engineLocalSelecionada").value.changed, false);
    assert.equal(h.calls.some(([name]) => name === "stopEngine"), false);
  });

  test("custom executables cannot be removed through managed-engine deletion", async () => {
    const h = create();
    h.state.managed.delete("cuda");
    h.vscode.window.showWarningMessage = async () => { throw new Error("Should not ask to delete"); };
    await h.controller.handleDeleteConfiguredEngineRequest({ engineType: "cuda" }, h.webview);
    assert.equal(h.state.installed.has("cuda"), true);
    assert.equal(h.last("engineModoExecucaoExclusaoFinalizada").value.deletable, false);
    assert.equal(h.last("erro"), undefined);
  });

  test("declining deletion retains installation and reports current mode state", async () => {
    const h = create();
    await h.controller.handleDeleteConfiguredEngineRequest({ engineType: "cpu" }, h.webview);
    assert.equal(h.state.installed.has("cpu"), true);
    assert.equal(h.last("engineModoExecucaoExclusaoFinalizada").value.downloaded, true);
  });
});
