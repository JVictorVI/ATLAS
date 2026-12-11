import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { createHarness } from "../../helpers/chat-router-harness.mjs";

describe("settings", () => {
  test("general settings keep context profiles separate and normalize local timeout", async () => {
    const h = createHarness();
    const localProfile = structuredClone(h.config.custom.contextProfiles.local);
    await h.send("salvarConfiguracoesAtlas", { payload: {
      contextProfileTarget: "cloud", contextProfileMode: "custom", contextHistoryWindow: 15,
      contextRagTopK: 9, contextRagLimit: 20000, localTimeout: 9999, engineType: "cuda",
    } });
    assert.deepEqual(h.config.custom.contextProfiles.local, localProfile);
    assert.equal(h.config.custom.contextProfiles.cloud.historyWindowSize, 15);
    assert.equal(h.last("configuracoesAtlasSalvas").value.contextProfileTarget, "cloud");
    assert.equal(h.config.custom.localEngine.timeout, 30);
    assert.equal(h.lastBroadcast("engineLocalSelecionada").value.engineType, "cuda");
  });

  test("restoring settings preserves engines, providers, documents and sessions", async () => {
    const h = createHarness();
    h.config.custom.localEngine = { ...h.config.custom.localEngine, engineType: "cuda", enginesDir: "custom-engines" };
    h.config.custom.localModels = { modelsDir: "custom-models", other: true };
    h.config.rag.ignoredPaths = ["custom-ignore"];
    h.state.projects = [{ projectId: "keep" }];
    h.state.documents = [{ sourceId: "keep" }];
    const engine = structuredClone(h.config.custom.localEngine);
    h.vscode.window.showWarningMessage = async () => "Restaurar";
    await h.send("restaurarConfiguracoesAtlas");
    assert.ok(h.last("configuracoesAtlasRestauradas"));
    assert.deepEqual(h.config.custom.localEngine, engine);
    assert.deepEqual(h.config.rag.ignoredPaths, ["custom-ignore"]);
    assert.deepEqual(h.config.custom.localModels, { other: true });
    assert.equal(h.state.projects[0].projectId, "keep");
    assert.equal(h.state.documents[0].sourceId, "keep");
    assert.equal(h.state.sessions.length, 1);
  });

  test("folder changes invalidate an engine download status across controllers", async () => {
    const h = createHarness();
    await h.send("baixarEngineConfigurada");
    assert.equal(h.last("configuracoesAtlasCarregadas").value.engineDownloadStatus.done, true);
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("new-engines")];
    await h.send("selecionarPastaEnginesLocais");
    assert.equal(h.last("configuracoesAtlasCarregadas").value.engineDownloadStatus, null);
    assert.equal(h.config.custom.localEngine.enginesDir, path.resolve("new-engines"));
    await h.send("selecionarPastaModelosLocais");
    assert.equal(h.config.custom.localModels.modelsDir, path.resolve("new-engines"));
  });
});
