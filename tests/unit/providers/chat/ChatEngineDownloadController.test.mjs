import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";
import { deferred, until } from "../../../helpers/async.mjs";

const create = await moduleHarness("ChatEngineDownloadController");
const update = { engineType: "cpu", installed: true, managed: true, updateAvailable: true, currentVersion: "1", latestVersion: "2" };

describe("ChatEngineDownloadController", () => {
  test("download failure publishes a terminal error and permits a new attempt", async () => {
    const h = create();
    let attempts = 0;
    h.deps.downloadConfiguredLlamaEngine = async () => {
      attempts++;
      if (attempts === 1) { throw new Error("Network unavailable"); }
    };
    await h.controller.handleDownloadConfiguredEngineRequest(h.webview);
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.error, true);
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.loading, false);
    await h.controller.handleDownloadConfiguredEngineRequest(h.webview);
    assert.equal(attempts, 2);
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.error, undefined);
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.done, true);
  });

  test("concurrent update checks reuse the active query and permit checking again afterward", async () => {
    const h = create();
    const pending = deferred();
    let checks = 0;
    h.deps.checkConfiguredLlamaEngineUpdate = async () => { checks++; return pending.promise; };
    const running = h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    await until(() => checks === 1);
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    assert.equal(checks, 1);
    assert.equal(h.last("atualizacaoEngineStatus").value.checking, true);
    pending.resolve(update);
    await running;
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    assert.equal(checks, 2);
  });

  test("a check completed for a different engine cannot authorize installing an update", async () => {
    const h = create();
    h.deps.checkConfiguredLlamaEngineUpdate = async () => ({ ...update, engineType: "cuda" });
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    await h.controller.handleUpdateConfiguredEngineRequest(h.webview);
    assert.equal(h.last("atualizacaoEngineStatus").value.error, true);
    assert.equal(h.calls.some(([name]) => name === "updateEngine"), false);
  });

  test("changing installation directories invalidates a previously authorized update", async () => {
    const h = create();
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    h.config.custom.localEngine.enginesDir = "another-directory";
    await h.controller.handleUpdateConfiguredEngineRequest(h.webview);
    assert.equal(h.last("atualizacaoEngineStatus").value.updateAvailable, false);
    assert.equal(h.calls.some(([name]) => name === "updateEngine"), false);
  });

  test("canceling an update preserves availability so the user can retry installation", async () => {
    const h = create();
    const pending = deferred();
    let signal;
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    h.deps.updateConfiguredLlamaEngine = async (_progress, value) => { signal = value; return pending.promise; };
    const running = h.controller.handleUpdateConfiguredEngineRequest(h.webview);
    await until(() => signal);
    await h.controller.handleCancelConfiguredEngineDownload(h.webview);
    assert.equal(signal.aborted, true);
    pending.reject(new Error("Canceled"));
    await running;
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.canceled, true);
    assert.equal(h.last("atualizacaoEngineStatus").value.updateAvailable, true);
    h.deps.updateConfiguredLlamaEngine = async () => {};
    await h.controller.handleUpdateConfiguredEngineRequest(h.webview);
    assert.equal(h.last("atualizacaoEngineStatus").value.updateAvailable, false);
  });

  test("a failed update check releases its lock for a later successful query", async () => {
    const h = create();
    h.deps.checkConfiguredLlamaEngineUpdate = async () => { throw new Error("Check failed"); };
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    assert.equal(h.last("atualizacaoEngineStatus").value.error, true);
    h.deps.checkConfiguredLlamaEngineUpdate = async () => update;
    await h.controller.handleCheckConfiguredEngineUpdate(h.webview);
    assert.equal(h.last("atualizacaoEngineStatus").value.updateAvailable, true);
  });
});
