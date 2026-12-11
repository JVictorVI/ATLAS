import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatSettingsPresenter");

describe("ChatSettingsPresenter", () => {
  test("engine payload distinguishes installation from whether an engine may be deleted", () => {
    const h = create();
    h.state.managed.delete("cuda");
    h.config.custom.localEngine.engineType = "cuda";
    h.engineState.configuredEngineDownloadStatus = { loading: true, message: "Downloading" };
    const payload = h.controller.getAtlasSettingsPayload();
    assert.equal(payload.engineType, "cuda");
    assert.deepEqual(payload.engineModeStates.cuda, { downloaded: true, deletable: false });
    assert.deepEqual(payload.engineModeStates.vulkan, { downloaded: false, deletable: false });
    assert.equal(payload.engineDownloadStatus.message, "Downloading");
  });

  test("context profiles gate static-analysis switches even if global switches are enabled", () => {
    const h = create();
    h.config.custom.staticAnalysis = {
      enabled: true, useInQuickAnalysis: true, useInArchitecturalAnalysis: true,
      useInRefactoring: true, includeDiagnostics: true, includeSymbolRelations: true,
    };
    h.config.custom.contextProfiles.local = { ...h.deps.configManager.getContextProfile(), mode: "custom", includeStaticAnalysis: false };
    const payload = h.controller.getAtlasSettingsPayload("local");
    for (const key of ["staticAnalysisEnabled", "staticAnalysisQuick", "staticAnalysisArchitectural", "staticAnalysisRefactoring", "staticAnalysisDiagnostics", "staticAnalysisRelations"]) {
      assert.equal(payload[key], false, key);
    }
  });

  test("switching a preset to custom starts from stored RAG recovery values", () => {
    const h = create();
    h.config.rag.topK = 10;
    h.config.rag.maxContextCharacters = 23000;
    const payload = h.controller.getAtlasSettingsPayload("cloud");
    assert.equal(payload.customContextProfiles.cloud.ragTopK, 10);
    assert.equal(payload.customContextProfiles.cloud.ragMaxContextCharacters, 23000);
    assert.equal(payload.contextProfiles.cloud.dynamicContextWindow, undefined);
    assert.equal(payload.contextProfiles.local.dynamicContextWindow, true);
  });

  test("custom profiles clamp out-of-range limits while preserving omitted settings", () => {
    const h = create();
    const current = h.deps.configManager.getContextProfile("local");
    const result = h.controller.normalizeContextProfilePayload({ contextProfileMode: "custom", contextHistoryWindow: -3, contextEditorLimit: 999999 }, "local");
    assert.equal(result.historyWindowSize, 0);
    assert.equal(result.maxEditorContextCharacters, 100000);
    assert.equal(result.includeEditorContext, current.includeEditorContext);
    assert.equal(result.mode, "custom");
  });
});
