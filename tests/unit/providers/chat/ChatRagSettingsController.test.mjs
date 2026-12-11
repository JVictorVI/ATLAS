import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatRagSettingsController");

describe("ChatRagSettingsController", () => {
  test("RAG settings cannot overwrite profile recovery values without the explicit recovery flag", async () => {
    const h = create();
    const before = { topK: h.config.rag.topK, limit: h.config.rag.maxContextCharacters };
    await h.controller.handleSaveRagSettings({ payload: { enabled: true, topK: 20, maxContextCharacters: 50000 } }, h.webview);
    assert.equal(h.config.rag.topK, before.topK);
    assert.equal(h.config.rag.maxContextCharacters, before.limit);
  });

  test("explicit recovery changes update only the current custom context profile", async () => {
    const h = create();
    h.config.custom.contextProfiles.local = { ...h.deps.configManager.getContextProfile(), mode: "custom" };
    const cloud = structuredClone(h.config.custom.contextProfiles.cloud);
    await h.controller.handleSaveRagSettings({ payload: {
      enabled: true, updateContextProfileRecovery: true, topK: 12, maxContextCharacters: 24000,
    } }, h.webview);
    assert.equal(h.config.custom.contextProfiles.local.ragTopK, 12);
    assert.equal(h.config.custom.contextProfiles.local.ragMaxContextCharacters, 24000);
    assert.deepEqual(h.config.custom.contextProfiles.cloud, cloud);
  });

  test("retrieval-only changes keep indexes current while indexing-shape changes invalidate them", async () => {
    const h = create();
    await h.controller.handleSaveRagSettings({ payload: { enabled: true, relevanceThreshold: 0.5 } }, h.webview);
    assert.equal(h.calls.some(([name]) => name === "markOutdated"), false);
    await h.controller.handleSaveRagSettings({ payload: { enabled: true, chunkSize: 1500 } }, h.webview);
    assert.equal(h.calls.filter(([name]) => name === "markOutdated").length, 1);
  });

  test("enabling starts an inactive runtime and disabling stops it", async () => {
    const h = create();
    h.state.runtime.running = false;
    let starts = 0;
    h.deps.initializeRag = async () => { starts++; h.state.runtime.running = true; return h.state.runtime; };
    await h.controller.handleSaveRagSettings({ payload: { enabled: true } }, h.webview);
    assert.equal(starts, 1);
    assert.equal(h.last("estadoRagCarregado").value.runtime.running, true);
    await h.controller.handleSaveRagSettings({ payload: { enabled: false } }, h.webview);
    assert.equal(h.last("estadoRagCarregado").value.runtime.running, false);
  });

  test("blank notifications are ignored and valid notifications retain their severity", () => {
    const h = create();
    for (const message of ["", "  ", null, 123]) { h.controller.handleRagNotification({ message }); }
    assert.deepEqual(h.notifications, []);
    for (const level of ["info", "warning", "error"]) { h.controller.handleRagNotification({ level, message: " Message " }); }
    assert.deepEqual(h.notifications.map(([level, message]) => [level, message]), [["info", "ATLAS: Message"], ["warning", "ATLAS: Message"], ["error", "ATLAS: Message"]]);
  });
});
