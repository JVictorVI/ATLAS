import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createHarness, deferred, until } from "../../helpers/chat-router-harness.mjs";

describe("downloads", () => {
  test("engine download is exclusive, blocks mode changes and exposes cancellation", async () => {
    const h = createHarness();
    const pending = deferred();
    let signal;
    let downloads = 0;
    h.deps.downloadConfiguredLlamaEngine = async (_progress, value) => { downloads++; signal = value; await pending.promise; };
    const running = h.send("baixarEngineConfigurada");
    await until(() => signal);
    await h.send("baixarEngineConfigurada");
    assert.equal(downloads, 1);
    await h.send("selecionarEngineLocal", { engineType: "cuda" });
    assert.equal(h.last("engineLocalSelecionada").value.error, true);
    await h.send("excluirEngineModoExecucao", { engineType: "cpu" });
    assert.equal(h.state.installed.has("cpu"), true);
    await h.send("cancelarDownloadEngineConfigurada");
    assert.equal(signal.aborted, true);
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.canceling, true);
    pending.reject(new Error("Canceled"));
    await running;
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.canceled, true);
    h.deps.downloadConfiguredLlamaEngine = async () => {};
    await h.send("baixarEngineConfigurada");
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.done, true);
    assert.equal(h.last("downloadEngineConfiguradaStatus").value.canceled, undefined);
  });

  test("updates require a matching check and force-stop the engine before installation", async () => {
    const h = createHarness();
    await h.send("atualizarEngineAgora");
    assert.equal(h.last("atualizacaoEngineStatus").value.error, true);
    assert.equal(h.calls.some(([name]) => name === "updateEngine"), false);
    await h.send("procurarAtualizacaoEngine");
    assert.equal(h.last("atualizacaoEngineStatus").value.updateAvailable, true);
    await h.send("atualizarEngineAgora");
    assert.ok(h.calls.some(([name, options]) => name === "stopEngine" && options.force));
    assert.ok(h.calls.some(([name]) => name === "updateEngine"));
    assert.equal(h.last("atualizacaoEngineStatus").value.updateAvailable, false);
    assert.equal(h.last("configuracoesAtlasCarregadas").value.engineDownloadStatus.operation, "update");
  });

  test("engine selection and confirmed deletion share installation state", async () => {
    const h = createHarness();
    await h.send("selecionarEngineLocal", { engineType: "cuda" });
    assert.equal(h.lastBroadcast("engineLocalSelecionada").value.changed, true);
    assert.equal(h.config.custom.localEngine.engineType, "cuda");
    h.vscode.window.showWarningMessage = async () => "Excluir";
    await h.send("excluirEngineModoExecucao", { engineType: "cuda" });
    assert.equal(h.last("engineModoExecucaoExclusaoFinalizada").value.downloaded, false);
    assert.ok(h.calls.some(([name, options]) => name === "stopEngine" && options?.force));
  });

  test("Hugging Face download status, deduplication and cancellation stay coordinated", async () => {
    const h = createHarness();
    const pending = deferred();
    let signal;
    let progress;
    let downloads = 0;
    h.deps.downloadHuggingFaceModel = async (_id, _file, _name, onProgress, abortSignal) => {
      downloads++; signal = abortSignal; progress = onProgress;
      return pending.promise;
    };
    const data = { modelId: "org/model", fileName: "model.onnx", format: "ONNX" };
    const running = h.send("baixarModeloHuggingFace", data);
    await until(() => signal);
    progress({ percent: 50, downloadedBytes: 50, totalBytes: 100, fileName: "model.onnx", fileIndex: 1, totalFiles: 1 });
    await h.send("baixarModeloHuggingFace", data);
    await h.send("baixarModeloHuggingFace", { ...data, fileName: "quantized.onnx" });
    assert.equal(downloads, 1);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads[0].percent, 50);
    await h.send("cancelarDownloadModeloHuggingFace", data);
    assert.equal(signal.aborted, true);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads[0].state, "cancelando");
    pending.reject(new Error("Download cancelado"));
    await running;
    assert.equal(h.lastBroadcast("downloadModeloHuggingFaceConcluido").value.canceled, true);
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloading, false);
  });

  test("successful model downloads broadcast completion and refresh the library", async () => {
    const h = createHarness();
    await h.send("baixarModeloHuggingFace", { modelId: "org/model", fileName: "model.gguf" });
    assert.equal(h.lastBroadcast("downloadModeloHuggingFaceConcluido").value.targetPath, "model.gguf");
    assert.equal(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloading, false);
    assert.ok(h.calls.some(([name]) => name === "sendModels"));
    await h.send("solicitarStatusDownloadHuggingFace");
    await h.send("cancelarDownloadModeloHuggingFace", { modelId: "missing", fileName: "missing" });
    assert.deepEqual(h.lastBroadcast("statusDownloadModeloHuggingFace").value.downloads, []);
    await h.send("abrirArquivoHuggingFace", { url: "https://huggingface.co/org/model" });
    assert.ok(h.calls.some(([name]) => name === "openExternal"));
    await assert.rejects(h.send("abrirArquivoHuggingFace", { url: "https://example.com" }), /inválida/);
  });
});
