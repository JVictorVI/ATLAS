import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { createEmbeddingEnvironment } from "../../helpers/embedding-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

describe("AtlasEmbeddingService", () => {
  test("model identity and physical path follow configuration and discovery without loading a pipeline", t => {
    const h = createEmbeddingEnvironment(t);
    assert.equal(h.service.getModelId(), "first");
    assert.equal(h.service.getModelPath(), h.modelPath);
    h.config.rag.embeddingModel = "other";
    assert.equal(h.service.getModelId(), "other");
    assert.equal(h.loads.length, 0);
  });

  test("empty document batches return immediately without touching models or runtimes", async t => {
    const h = createEmbeddingEnvironment(t);
    assert.deepEqual(await h.service.embedDocuments([]), []);
    assert.equal(h.discoveryCalls.length, 0);
    assert.equal(h.loads.length, 0);
    assert.equal(h.inferences.length, 0);
  });

  test("pre-aborted requests never discover or load models", async t => {
    const h = createEmbeddingEnvironment(t);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.service.embedQuery("Question", controller.signal), { name: "AbortError" });
    assert.equal(h.discoveryCalls.length, 0);
    assert.equal(h.loads.length, 0);
  });

  test("model-discovery failures propagate without running inference", async t => {
    const h = createEmbeddingEnvironment(t);
    h.discoveryError = new Error("No active embedding model");
    await assert.rejects(h.service.embedQuery("Question"), /No active embedding model/);
    assert.equal(h.loads.length, 0);
    assert.equal(h.inferences.length, 0);
  });

  test("missing model directories fail before importing a runtime pipeline", async t => {
    const h = createEmbeddingEnvironment(t);
    h.modelPath = path.join(h.root, "missing-model");
    await assert.rejects(h.service.embedQuery("Question"), /Modelo local de embeddings não encontrado/);
    assert.equal(h.loads.length, 0);
  });

  test("directories without a compatible ONNX model fail before pipeline creation", async t => {
    const h = createEmbeddingEnvironment(t);
    fs.unlinkSync(path.join(h.modelPath, "onnx", "model_quantized.onnx"));
    await assert.rejects(h.service.embedQuery("Question"), /sem arquivo ONNX compatível/);
    assert.equal(h.loads.length, 0);
  });

  for (const [files, dtype] of [["quantized", "q8"], ["fp32", "fp32"], ["both", "q8"]]) {
    test(`${files} ONNX files select dtype ${dtype} and disallow remote model loading`, async t => {
      const h = createEmbeddingEnvironment(t);
      if (files === "fp32") { fs.unlinkSync(path.join(h.modelPath, "onnx", "model_quantized.onnx")); }
      if (files !== "quantized") { h.write("models/first/onnx/model.onnx", "ONNX fixture"); }
      await h.service.embedQuery("Question");
      assert.deepEqual(h.loads, [["feature-extraction", h.modelPath.replaceAll("\\", "/"), { local_files_only: true, dtype }]]);
      assert.equal(h.env.allowRemoteModels, false);
      assert.equal(h.env.allowLocalModels, true);
      assert.equal(h.env.localModelPath, path.dirname(h.modelPath));
    });
  }

  test("inference requests normalized mean pooling and disposes its output once", async t => {
    const h = createEmbeddingEnvironment(t);
    h.infer = () => h.output([[0.1, 0.2], [0.3, 0.4]]);
    const texts = ["one", "two"];
    assert.deepEqual(await h.service.embedDocuments(texts), [[0.1, 0.2], [0.3, 0.4]]);
    assert.deepEqual(h.inferences, [{ texts, options: { pooling: "mean", normalize: true } }]);
    assert.deepEqual(texts, ["one", "two"]);
    assert.equal(h.outputs[0].tolistCalls, 1);
    assert.equal(h.outputs[0].disposeCalls, 1);
  });

  test("large document sets are split into ordered batches of at most 16 texts", async t => {
    const h = createEmbeddingEnvironment(t);
    const texts = Array.from({ length: 35 }, (_, index) => "x".repeat(index + 1));
    const result = await h.service.embedDocuments(texts);
    assert.deepEqual(h.inferences.map(call => call.texts.length), [16, 16, 3]);
    assert.deepEqual(h.inferences.flatMap(call => call.texts), texts);
    assert.deepEqual(result, texts.map(text => [text.length, 1]));
    assert.equal(h.loads.length, 1);
    assert.ok(h.outputs.every(output => output.disposeCalls === 1));
  });

  test("embedQuery accepts a flat single-vector result", async t => {
    const h = createEmbeddingEnvironment(t);
    h.infer = () => h.output([0.1, 0.2, 0.3]);
    assert.deepEqual(await h.service.embedQuery("Question"), [0.1, 0.2, 0.3]);
  });

  test("repeated queries reuse the pipeline for the same physical model", async t => {
    const h = createEmbeddingEnvironment(t);
    await h.service.embedQuery("First");
    await h.service.embedQuery("Second");
    assert.equal(h.loads.length, 1);
    assert.equal(h.inferences.length, 2);
  });

  test("changing the active physical model loads a fresh pipeline", async t => {
    const h = createEmbeddingEnvironment(t);
    await h.service.embedQuery("First");
    h.modelPath = path.join(h.root, "models", "second");
    h.config.rag.embeddingModel = "second";
    h.write("models/second/onnx/model.onnx", "ONNX fixture");
    await h.service.embedQuery("Second");
    assert.equal(h.loads.length, 2);
    assert.equal(h.loads[1][1], h.modelPath.replaceAll("\\", "/"));
    assert.equal(h.loads[1][2].dtype, "fp32");
  });

  test("concurrent calls share model loading and serialize inference", async t => {
    const h = createEmbeddingEnvironment(t);
    const load = deferred();
    const inference = deferred();
    h.factory = () => load.promise;
    h.infer = () => inference.promise;
    const first = h.service.embedQuery("First");
    const second = h.service.embedQuery("Second");
    await until(() => h.loads.length === 1);
    assert.equal(h.inferences.length, 0);
    load.resolve(h.extractor);
    await until(() => h.inferences.length === 1);
    h.infer = texts => h.output(texts.map(text => [text.length, 1]));
    inference.resolve(h.output([[1, 2]]));
    assert.deepEqual(await first, [1, 2]);
    assert.deepEqual(await second, [6, 1]);
    assert.equal(h.loads.length, 1);
    assert.equal(h.maxActiveInferences, 1);
  });

  test("pipeline-load failures release the queue and allow a later load to retry", async t => {
    const h = createEmbeddingEnvironment(t);
    h.factory = async () => { throw new Error("Failed to load ONNX"); };
    await assert.rejects(h.service.embedQuery("First"), /Failed to load ONNX/);
    h.factory = async () => h.extractor;
    assert.deepEqual(await h.service.embedQuery("Second"), [6, 1]);
    assert.equal(h.loads.length, 2);
  });

  test("inference failures do not poison the queue or reload a healthy cached pipeline", async t => {
    const h = createEmbeddingEnvironment(t);
    const inference = deferred();
    h.infer = () => inference.promise;
    const first = h.service.embedQuery("First");
    const rejected = assert.rejects(first, /Inference failed/);
    const second = h.service.embedQuery("Second");
    await until(() => h.inferences.length === 1);
    h.infer = texts => h.output(texts.map(text => [text.length, 1]));
    inference.reject(new Error("Inference failed"));
    await rejected;
    assert.deepEqual(await second, [6, 1]);
    assert.equal(h.loads.length, 1);
    assert.equal(h.maxActiveInferences, 1);
  });

  test("cancellation during model loading prevents inference while retaining the usable pipeline", async t => {
    const h = createEmbeddingEnvironment(t);
    const load = deferred();
    h.factory = () => load.promise;
    const controller = new AbortController();
    const running = h.service.embedQuery("Canceled", controller.signal);
    await until(() => h.loads.length === 1);
    controller.abort();
    load.resolve(h.extractor);
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(h.inferences.length, 0);
    await h.service.embedQuery("Next");
    assert.equal(h.loads.length, 1);
  });

  test("cancellation during inference disposes the output without reading its vector", async t => {
    const h = createEmbeddingEnvironment(t);
    const inference = deferred();
    h.infer = () => inference.promise;
    const controller = new AbortController();
    const running = h.service.embedQuery("Canceled", controller.signal);
    await until(() => h.inferences.length === 1);
    controller.abort();
    const output = h.output([[1, 2]]);
    inference.resolve(output);
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(output.tolistCalls, 0);
    assert.equal(output.disposeCalls, 1);
  });

  test("cancellation while queued prevents that call from performing inference", async t => {
    const h = createEmbeddingEnvironment(t);
    const inference = deferred();
    h.infer = () => inference.promise;
    const first = h.service.embedQuery("First");
    await until(() => h.inferences.length === 1);
    const controller = new AbortController();
    const canceled = h.service.embedQuery("Canceled", controller.signal);
    controller.abort();
    inference.resolve(h.output([[1, 2]]));
    await first;
    await assert.rejects(canceled, { name: "AbortError" });
    assert.equal(h.inferences.length, 1);
    h.infer = texts => h.output(texts.map(text => [text.length, 1]));
    assert.deepEqual(await h.service.embedQuery("Next"), [4, 1]);
  });

  test("cancellation between document batches suppresses all remaining work", async t => {
    const h = createEmbeddingEnvironment(t);
    const controller = new AbortController();
    h.infer = texts => {
      const output = h.output(texts.map(() => [1, 2]));
      output.dispose = () => { output.disposeCalls++; controller.abort(); };
      return output;
    };
    await assert.rejects(h.service.embedDocuments(Array(20).fill("Text"), controller.signal), { name: "AbortError" });
    assert.equal(h.inferences.length, 1);
    assert.equal(h.outputs[0].disposeCalls, 1);
  });

  for (const [label, value, texts] of [
    ["non-array output", {}, ["one"]],
    ["empty vector", [], ["one"]],
    ["missing vectors", [[1, 2]], ["one", "two"]],
    ["extra vectors", [[1], [2]], ["one"]],
    ["string coordinates", [[1, "2"]], ["one"]],
    ["non-finite coordinates", [[1, Number.NaN]], ["one"]],
    ["infinite coordinates", [[1, Infinity]], ["one"]],
    ["inconsistent dimensions", [[1, 2], [3]], ["one", "two"]],
  ]) {
    test(`invalid embeddings are rejected and disposed: ${label}`, async t => {
      const h = createEmbeddingEnvironment(t);
      h.infer = () => h.output(value);
      await assert.rejects(h.service.embedDocuments(texts), /inválid/);
      assert.equal(h.outputs[0].disposeCalls, 1);
      h.infer = inputs => h.output(inputs.map(() => [1, 2]));
      assert.deepEqual(await h.service.embedQuery("Next"), [1, 2]);
    });
  }

  test("tensor conversion errors dispose the output and release the inference queue", async t => {
    const h = createEmbeddingEnvironment(t);
    h.tolistError = new Error("Tensor conversion failed");
    await assert.rejects(h.service.embedQuery("First"), /Tensor conversion failed/);
    assert.equal(h.outputs[0].disposeCalls, 1);
    h.tolistError = undefined;
    assert.deepEqual(await h.service.embedQuery("Next"), [4, 1]);
  });

  test("dimensions must remain consistent across separate document batches", async t => {
    const h = createEmbeddingEnvironment(t);
    h.infer = texts => h.output(texts.map(() => h.inferences.length === 1 ? [1, 2] : [1, 2, 3]));
    await assert.rejects(h.service.embedDocuments(Array(17).fill("Text")), /Dimensões.*inválidas/);
    assert.equal(h.inferences.length, 2);
    assert.ok(h.outputs.every(output => output.disposeCalls === 1));
  });

  test("no packaged runtime leaves NODE_PATH unchanged", async t => {
    const h = createEmbeddingEnvironment(t);
    const before = process.env.NODE_PATH;
    await h.service.embedQuery("Question");
    assert.equal(process.env.NODE_PATH, before);
    assert.equal(h.initPaths, 0);
  });

  test("packaged runtime paths are prepended once while preserving existing entries", async t => {
    const h = createEmbeddingEnvironment(t);
    const runtime = h.installRuntime();
    const previous = path.join(h.root, "other modules");
    process.env.NODE_PATH = previous;
    await h.service.embedQuery("First");
    h.modelPath = path.join(h.root, "models", "second");
    h.write("models/second/onnx/model.onnx", "ONNX fixture");
    await h.service.embedQuery("Second");
    assert.deepEqual(process.env.NODE_PATH.split(path.delimiter), [runtime, previous]);
    assert.equal(h.initPaths, 1);
  });

  test("an already configured packaged runtime is not duplicated or reinitialized", async t => {
    const h = createEmbeddingEnvironment(t);
    const runtime = h.installRuntime();
    process.env.NODE_PATH = runtime;
    await h.service.embedQuery("Question");
    assert.equal(process.env.NODE_PATH, runtime);
    assert.equal(h.initPaths, 0);
  });
});
