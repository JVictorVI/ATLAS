import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";
import { deferred, until } from "../../../helpers/async.mjs";

const create = await moduleHarness("ChatHuggingFaceController");
const request = { modelId: "org/model", fileName: "model.gguf" };
const result = { targetPath: "model.gguf", format: "GGUF" };

describe("ChatHuggingFaceController", () => {
  test("search bounds pagination and returns the request identifier without changing its correlation", async () => {
    const h = create();
    await h.controller.handleSearchHuggingFaceModels({ query: "q", offset: "4.9", limit: 100, requestId: 42, modelFilter: "unknown" }, h.webview);
    assert.deepEqual(h.calls.find(([name]) => name === "search"), ["search", "q", "all", 4, 50]);
    assert.equal(h.last("modelosHuggingFaceEncontrados").value.requestId, "42");
  });

  test("an invalid download request reports failure without starting a download", async () => {
    const h = create();
    await h.controller.handleDownloadHuggingFaceModel({ modelId: "org/model" }, h.webview);
    assert.equal(h.calls.some(([name]) => name === "downloadModel"), false);
    assert.match(h.lastBroadcast("downloadModeloHuggingFaceConcluido").value.error, /inválido/);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloading, false);
  });

  test("a failed model download releases deduplication state so the same file can be retried", async () => {
    const h = create();
    let attempts = 0;
    h.deps.downloadHuggingFaceModel = async () => {
      attempts++;
      if (attempts === 1) { throw new Error("Connection lost"); }
      return result;
    };
    await h.controller.handleDownloadHuggingFaceModel(request, h.webview);
    assert.equal(h.lastBroadcast("downloadModeloHuggingFaceConcluido").value.error, "Connection lost");
    await h.controller.handleDownloadHuggingFaceModel(request, h.webview);
    assert.equal(attempts, 2);
    assert.equal(h.lastBroadcast("downloadModeloHuggingFaceConcluido").value.error, undefined);
  });

  test("canceling one concurrent GGUF download leaves the other download running", async () => {
    const h = create();
    const first = deferred();
    const second = deferred();
    const signals = new Map();
    h.deps.downloadHuggingFaceModel = async (_id, file, _name, _progress, signal) => {
      signals.set(file, signal);
      return file === "first.gguf" ? first.promise : second.promise;
    };
    const data = fileName => ({ modelId: "org/model", fileName });
    const firstRun = h.controller.handleDownloadHuggingFaceModel(data("first.gguf"), h.webview);
    const secondRun = h.controller.handleDownloadHuggingFaceModel(data("second.gguf"), h.webview);
    await until(() => signals.size === 2);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads.length, 2);
    await h.controller.handleCancelHuggingFaceModelDownload(data("first.gguf"));
    assert.equal(signals.get("first.gguf").aborted, true);
    assert.equal(signals.get("second.gguf").aborted, false);
    first.reject(new Error("Download cancelado"));
    await firstRun;
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads[0].fileName, "second.gguf");
    second.resolve(result);
    await secondRun;
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloading, false);
  });

  test("progress bursts are coalesced and publish the latest progress when the timer expires", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
    const h = create();
    const pending = deferred();
    let report;
    h.deps.downloadHuggingFaceModel = async (_id, _file, _name, progress) => { report = progress; return pending.promise; };
    const running = h.controller.handleDownloadHuggingFaceModel(request, h.webview);
    await until(() => report);
    const progress = percent => ({ percent, downloadedBytes: percent, totalBytes: 100, fileName: "model.gguf", fileIndex: 1, totalFiles: 1 });
    report(progress(10));
    report(progress(20));
    report(progress(30));
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads[0].percent, 10);
    t.mock.timers.tick(249);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads[0].percent, 10);
    t.mock.timers.tick(1);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads[0].percent, 30);
    pending.resolve(result);
    await running;
  });
});
