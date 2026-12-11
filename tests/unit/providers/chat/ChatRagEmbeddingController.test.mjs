import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatRagEmbeddingController");

describe("ChatRagEmbeddingController", () => {
  test("missing and path-like embedding selections do not replace the selected model", async () => {
    const h = create();
    for (const modelId of ["missing", "../model", "org/model"]) {
      await h.controller.handleSelectRagEmbeddingModel({ modelId }, h.webview);
      assert.equal(h.config.rag.embeddingModel, "atlas-embedding");
      assert.match(h.last("erro").value, /inválido ou não encontrado/);
    }
    assert.equal(h.calls.some(([name]) => name === "markOutdated"), false);
  });

  test("selecting the existing embedding does not invalidate indexed projects", async () => {
    const h = create();
    await h.controller.handleSelectRagEmbeddingModel({ modelId: "atlas-embedding" }, h.webview);
    assert.ok(h.last("estadoRagCarregado"));
    assert.equal(h.calls.some(([name]) => name === "markOutdated"), false);
  });

  test("failed embedding deletion keeps selection and does not claim completion", async () => {
    const h = create();
    h.vscode.window.showWarningMessage = async () => "Excluir";
    h.deps.deleteRagEmbeddingModel = () => { throw new Error("File locked"); };
    await h.controller.handleDeleteRagEmbeddingModel({ modelId: "atlas-embedding" }, h.webview);
    assert.equal(h.config.rag.embeddingModel, "atlas-embedding");
    assert.equal(h.last("erro").value, "File locked");
    assert.equal(h.last("modeloEmbeddingRagExcluido"), undefined);
  });

  test("notification cancellation aborts an embedding download without changing selection", async () => {
    const h = create();
    let cancel;
    const reports = [];
    h.vscode.window.withProgress = async (_options, action) => action(
      { report: value => reports.push(value) },
      { onCancellationRequested: callback => { cancel = callback; } },
    );
    h.deps.downloadDefaultRagEmbeddingModel = async (progress, signal) => {
      progress({ skipped: false, processedFiles: 1, totalFiles: 2, fileName: "model.onnx" });
      cancel();
      assert.equal(signal.aborted, true);
      throw new Error("Canceled");
    };
    await h.controller.handleDownloadDefaultRagEmbeddingModel(h.webview);
    assert.match(reports[0].message, /1\/2.*model.onnx/);
    assert.ok(h.last("downloadModeloEmbeddingRagCancelado"));
    assert.equal(h.last("erro"), undefined);
    assert.equal(h.config.rag.embeddingModel, "atlas-embedding");
  });

  test("silent refresh repairs a missing model without showing a notification", async () => {
    const h = create();
    h.config.rag.embeddingModel = "missing";
    await h.controller.handleRefreshRagEmbeddingModels({ silent: true }, h.webview);
    assert.equal(h.last("modelosEmbeddingRagAtualizados").value.selectedModelId, "atlas-embedding");
    assert.equal(h.last("modelosEmbeddingRagAtualizados").value.silent, true);
    assert.deepEqual(h.notifications, []);
  });
});
