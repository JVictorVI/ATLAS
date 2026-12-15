import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createEmbeddingDiscoveryEnvironment as create, defaultEmbeddingFiles } from "../../helpers/embedding-discovery-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

describe("AtlasEmbeddingModelDiscoveryService", () => {
  test("default user and bundled paths are derived from the extension context and only user storage is created", t => {
    const h = create(t);
    assert.equal(h.userRoot, path.join(h.storage, "rag", "embedding-models"));
    assert.equal(h.bundledRoot, path.join(h.extension, "resources", "embeddings"));
    assert.equal(fs.existsSync(h.userRoot), false);
    assert.equal(h.service.getModelsDir(), h.userRoot);
    assert.equal(fs.statSync(h.userRoot).isDirectory(), true);
    assert.equal(fs.existsSync(h.bundledRoot), false);
  });

  test("configured model folders are trimmed and supersede both user and bundled discovery", t => {
    const h = create(t);
    h.model(h.userRoot, "user"); h.model(h.bundledRoot, "bundled");
    const configured = path.join(h.root, "configured");
    h.config.rag.embeddingModelsDir = `  ${configured}  `;
    assert.equal(h.service.getModelsDir(), configured);
    h.model(configured, "custom");
    assert.deepEqual(h.service.refreshEmbeddingModels().map(model => model.id), ["custom"]);
    assert.equal(h.service.isKnownModel("user"), false);
  });

  test("blank and non-string configured paths fall back to the default folder", t => {
    const h = create(t);
    for (const configured of [undefined, null, "", "  ", 42, {}]) {
      h.config.rag.embeddingModelsDir = configured;
      assert.equal(h.service.getModelsDir(), h.userRoot);
    }
  });

  test("an empty installation returns no models or known IDs without accessing the network", t => {
    const h = create(t);
    assert.deepEqual(h.service.refreshEmbeddingModels(), []);
    assert.equal(h.service.isKnownModel("missing"), false);
    assert.equal(h.requests.length, 0);
  });

  test("user models take precedence over duplicate bundled IDs and catalogs sort custom models first by display name", t => {
    const h = create(t);
    h.model(h.userRoot, "zeta", { metadata: { name: "Zeta" } });
    h.model(h.userRoot, "alpha", { metadata: { name: "Alpha" } });
    h.model(h.bundledRoot, "alpha", { metadata: { name: "Bundled duplicate" } });
    h.model(h.bundledRoot, "bundled", { metadata: { name: "A bundled model" } });
    assert.deepEqual(h.service.refreshEmbeddingModels().map(({ id, name, source }) => [id, name, source]), [["alpha", "Alpha", "custom"], ["zeta", "Zeta", "custom"], ["bundled", "A bundled model", "bundled"]]);
  });

  test("a configured root can itself be a model instead of a container of model folders", t => {
    const h = create(t);
    const directory = h.model(h.root, "direct-model");
    h.config.rag.embeddingModelsDir = directory;
    h.config.rag.embeddingModel = "direct-model";
    assert.deepEqual(h.service.refreshEmbeddingModels().map(model => model.path), [directory]);
    assert.deepEqual(h.service.resolveActiveModelPath(), { id: "direct-model", path: directory });
    assert.equal(h.service.resolveActiveModel().source, "custom");
  });

  test("discovery requires config, a tokenizer and an ONNX file and ignores unrelated or nested folders", t => {
    const h = create(t);
    h.model(h.userRoot, "valid", { tokenizer: "tokenizer_config.json", onnx: "MODEL.ONNX" });
    h.write(path.relative(h.root, path.join(h.userRoot, "no-config/tokenizer.json")), "{}");
    h.write(path.relative(h.root, path.join(h.userRoot, "no-config/onnx/model.onnx")), "data");
    h.write(path.relative(h.root, path.join(h.userRoot, "no-tokenizer/config.json")), "{}");
    h.write(path.relative(h.root, path.join(h.userRoot, "no-tokenizer/onnx/model.onnx")), "data");
    h.write(path.relative(h.root, path.join(h.userRoot, "no-onnx/config.json")), "{}");
    h.write(path.relative(h.root, path.join(h.userRoot, "no-onnx/tokenizer.json")), "{}");
    h.model(path.join(h.userRoot, "nested"), "too-deep");
    h.write(path.relative(h.root, path.join(h.userRoot, "file.onnx")), "data");
    assert.deepEqual(h.service.refreshEmbeddingModels().map(model => model.id), ["valid"]);
  });

  test("small ONNX files referencing external data are usable only after every companion file exists", t => {
    const h = create(t);
    const directory = h.model(h.userRoot, "external", { onnxContent: "model.onnx_data weights.onnx_data model.onnx_data" });
    assert.deepEqual(h.service.refreshEmbeddingModels(), []);
    h.write(path.relative(h.root, path.join(directory, "onnx/model.onnx_data")), "data");
    assert.deepEqual(h.service.refreshEmbeddingModels(), []);
    h.write(path.relative(h.root, path.join(directory, "onnx/weights.onnx_data")), "data");
    assert.equal(h.service.isKnownModel("external"), true);
  });

  test("large ONNX files are discovered without scanning their binary contents for companion names", t => {
    const h = create(t);
    const directory = h.model(h.userRoot, "large", { onnxContent: "missing.onnx_data" });
    fs.truncateSync(path.join(directory, "onnx/model_quantized.onnx"), 10 * 1024 * 1024 + 1);
    assert.equal(h.service.isKnownModel("large"), true);
  });

  test("model metadata, recursive byte size and directory timestamp are reported without modifying files", t => {
    const h = create(t);
    const metadata = { name: "Fixture embedding", source: "org/model", task: "feature-extraction", dimensions: 384, quantization: "int8" };
    const directory = h.model(h.userRoot, "first", { metadata });
    h.write(path.relative(h.root, path.join(directory, "nested/more.bin")), "extra");
    const expectedBytes = 2 + 2 + Buffer.byteLength("ONNX fixture") + Buffer.byteLength(JSON.stringify(metadata)) + 5;
    const model = h.service.refreshEmbeddingModels()[0];
    assert.deepEqual(model, { id: "first", name: metadata.name, path: directory, source: "custom", sizeBytes: expectedBytes, sizeLabel: `${expectedBytes} B`, updatedAt: fs.statSync(directory).mtime.toISOString(), task: metadata.task, dimensions: 384, quantization: "int8", sourceModel: "org/model" });
    assert.equal(h.writes.length, 0);
  });

  test("malformed metadata falls back to the directory name and invalid field types are ignored", t => {
    const h = create(t);
    const directory = h.model(h.userRoot, "first");
    const metadataPath = path.relative(h.root, path.join(directory, "atlas-model.json"));
    for (const content of ["{broken", "null", "42", "[]", JSON.stringify({ name: 42, source: false, task: [], dimensions: "384", quantization: {} })]) {
      h.write(metadataPath, content);
      const model = h.service.refreshEmbeddingModels()[0];
      assert.equal(model.name, "first");
      for (const key of ["task", "dimensions", "quantization", "sourceModel"]) { assert.equal(model[key], undefined); }
    }
  });

  test("default model IDs and matching source metadata receive the standard display name", t => {
    const h = create(t);
    h.model(h.userRoot, "atlas-embedding");
    h.model(h.userRoot, "alias", { metadata: { source: "Xenova/paraphrase-multilingual-MiniLM-L12-v2" } });
    assert.ok(h.service.refreshEmbeddingModels().every(model => model.name === "Modelo padrão (paraphrase-multilingual-MiniLM-L12-v2)"));
  });

  test("byte labels handle kilobytes and megabytes without loading a model", t => {
    const h = create(t);
    const directory = h.model(h.userRoot, "first", { onnxContent: "" });
    const file = path.join(directory, "onnx/model_quantized.onnx");
    fs.truncateSync(file, 1020);
    assert.equal(h.service.refreshEmbeddingModels()[0].sizeLabel, "1.0 KB");
    fs.truncateSync(file, 1024 * 1024 - 4);
    assert.equal(h.service.refreshEmbeddingModels()[0].sizeLabel, "1.0 MB");
  });

  test("active models resolve from user or bundled roots and follow subsequent configuration changes", t => {
    const h = create(t);
    const custom = h.model(h.userRoot, "first");
    const bundled = h.model(h.bundledRoot, "second");
    assert.deepEqual(h.service.resolveActiveModelPath(), { id: "first", path: custom });
    h.config.rag.embeddingModel = "second";
    assert.deepEqual(h.service.resolveActiveModelPath(), { id: "second", path: bundled });
    assert.equal(h.service.resolveActiveModel().source, "bundled");
    h.config.rag.embeddingModel = "missing";
    assert.throws(() => h.service.resolveActiveModelPath(), /não encontrado/);
  });

  test("active model IDs reject traversal, separators, absolute paths and malformed identities", t => {
    const h = create(t);
    const configured = path.join(h.root, "models");
    const outside = h.model(h.root, "outside");
    h.config.rag.embeddingModelsDir = configured;
    for (const id of ["../outside", "..\\outside", outside, "C:outside", ".", "..", "", "  ", "a/b", "a\\b", "bad\0id", null, undefined, 42]) {
      h.config.rag.embeddingModel = id;
      assert.throws(() => h.service.resolveActiveModelPath(), /identificador|inválid/);
    }
  });

  test("dot-prefixed model names remain valid custom models and can be deleted within their root", t => {
    const h = create(t);
    h.model(h.userRoot, "..model");
    h.config.rag.embeddingModel = "..model";
    assert.equal(h.service.resolveActiveModel().source, "custom");
    assert.deepEqual(h.service.deleteEmbeddingModel("..model"), []);
  });

  test("deleting one custom model preserves sibling models, bundled files and the saved selection", t => {
    const h = create(t);
    const first = h.model(h.userRoot, "first");
    const second = h.model(h.userRoot, "second");
    const bundled = h.model(h.bundledRoot, "bundled");
    const before = structuredClone(h.config);
    assert.deepEqual(h.service.deleteEmbeddingModel("first").map(model => model.id), ["second", "bundled"]);
    assert.equal(fs.existsSync(first), false);
    assert.equal(fs.existsSync(second), true);
    assert.equal(fs.existsSync(bundled), true);
    assert.deepEqual(h.config, before);
    assert.deepEqual(h.removals, [first]);
  });

  test("deleting a bundled model affects only its folder and keeps the extension and user roots", t => {
    const h = create(t);
    const directory = h.model(h.bundledRoot, "bundled");
    h.model(h.userRoot, "custom");
    assert.deepEqual(h.service.deleteEmbeddingModel("bundled").map(model => model.id), ["custom"]);
    assert.equal(fs.existsSync(directory), false);
    assert.equal(fs.existsSync(h.extension), true);
    assert.equal(fs.existsSync(h.userRoot), true);
  });

  test("unknown IDs and a configured root that is itself a model cannot trigger recursive root deletion", t => {
    const h = create(t);
    const directory = h.model(h.root, "direct");
    h.config.rag.embeddingModelsDir = directory;
    assert.throws(() => h.service.deleteEmbeddingModel("missing"), /não encontrado/);
    assert.throws(() => h.service.deleteEmbeddingModel("direct"), /subpastas/);
    assert.equal(fs.existsSync(directory), true);
    assert.deepEqual(h.removals, []);
  });

  test("a default download requests the expected files and publishes metadata with progress while preserving configuration", async t => {
    const h = create(t);
    const before = structuredClone(h.config);
    const controller = new AbortController();
    const result = await h.service.downloadDefaultEmbeddingModel(h.onProgress, controller.signal);
    assert.equal(result.id, "atlas-embedding");
    assert.equal(result.source, "custom");
    assert.equal(result.path, h.target);
    assert.equal(result.dimensions, 384);
    assert.equal(result.quantization, "int8");
    assert.deepEqual(h.requests.map(({ url }) => url), defaultEmbeddingFiles.map(file => `https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/main/${file}`));
    assert.ok(h.requests.every(({ options }) => options.signal === controller.signal));
    assert.deepEqual(h.progress, defaultEmbeddingFiles.flatMap((fileName, index) => [{ fileName, processedFiles: index, totalFiles: 6, skipped: false }, { fileName, processedFiles: index + 1, totalFiles: 6, skipped: false }]));
    const metadata = JSON.parse(fs.readFileSync(path.join(h.target, "atlas-model.json"), "utf8"));
    assert.equal(metadata.revision, "main");
    assert.equal(metadata.task, "feature-extraction");
    assert.deepEqual(h.config, before);
    assert.equal(h.service.isKnownModel("atlas-embedding"), true);
  });

  test("downloads use a configured directory and reuse already installed nonempty files", async t => {
    const h = create(t);
    h.config.rag.embeddingModelsDir = path.join(h.root, "configured");
    const target = path.join(h.config.rag.embeddingModelsDir, "atlas-embedding");
    h.write(path.relative(h.root, path.join(target, "config.json")), "Keep configuration");
    assert.equal((await h.service.downloadDefaultEmbeddingModel(h.onProgress)).path, target);
    assert.equal(h.requests.length, 5);
    assert.equal(h.progress[0].skipped, true);
    assert.equal(fs.readFileSync(path.join(target, "config.json"), "utf8"), "Keep configuration");
    await h.service.downloadDefaultEmbeddingModel();
    assert.equal(h.requests.length, 5);
  });

  test("zero-byte files are downloaded again instead of being treated as completed artifacts", async t => {
    const h = create(t);
    h.installDefaultFiles();
    fs.truncateSync(path.join(h.target, "config.json"), 0);
    await h.service.downloadDefaultEmbeddingModel(h.onProgress);
    assert.equal(h.requests.length, 1);
    assert.match(h.requests[0].url, /config\.json$/);
    assert.equal(fs.statSync(path.join(h.target, "config.json")).size, 4);
    assert.equal(h.progress[0].skipped, false);
  });

  test("HTTP failures report the failing file, omit completion metadata and allow resuming", async t => {
    const h = create(t);
    const success = h.reply;
    h.reply = url => url.endsWith("tokenizer.json") ? { ok: false, status: 503 } : success();
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(), /tokenizer\.json: HTTP 503/);
    assert.equal(fs.existsSync(path.join(h.target, "atlas-model.json")), false);
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), true);
    h.requests.length = 0;
    h.reply = success;
    await h.service.downloadDefaultEmbeddingModel();
    assert.equal(h.requests.length, 4);
    assert.equal(h.service.isKnownModel("atlas-embedding"), true);
  });

  test("network and response-body failures propagate without writing a completed artifact", async t => {
    const h = create(t);
    const error = new Error("Connection lost");
    h.reply = () => { throw error; };
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(), thrown => thrown === error);
    h.reply = () => ({ ok: true, arrayBuffer: async () => { throw error; } });
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(), thrown => thrown === error);
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), false);
    assert.equal(fs.existsSync(path.join(h.target, "atlas-model.json")), false);
  });

  test("empty HTTP response bodies are rejected before publishing a file", async t => {
    const h = create(t);
    h.reply = () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) });
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(), /vazio|vazia/);
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), false);
  });

  test("an already canceled download does not create the user model directory or send requests", async t => {
    const h = create(t);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(undefined, controller.signal), /cancelado/);
    assert.equal(h.requests.length, 0);
    assert.equal(fs.existsSync(h.userRoot), false);
  });

  test("canceling from a pre-file progress callback prevents a fetch", async t => {
    const h = create(t);
    const controller = new AbortController();
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(() => controller.abort(), controller.signal), /cancelado/);
    assert.equal(h.requests.length, 0);
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), false);
  });

  test("canceling while a response body is pending prevents writing the received file", async t => {
    const h = create(t);
    const gate = deferred();
    const controller = new AbortController();
    let reading = false;
    h.reply = () => ({ ok: true, arrayBuffer: () => { reading = true; return gate.promise; } });
    const pending = h.service.downloadDefaultEmbeddingModel(undefined, controller.signal);
    const rejected = assert.rejects(pending, /cancelado/);
    await until(() => reading);
    controller.abort(); gate.resolve(Uint8Array.from([1, 2]).buffer);
    await rejected;
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), false);
  });

  test("cancellation on the last progress update cannot publish completion metadata", async t => {
    const h = create(t);
    h.installDefaultFiles();
    const controller = new AbortController();
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(update => { if (update.processedFiles === 6) { controller.abort(); } }, controller.signal), /cancelado/);
    assert.equal(fs.existsSync(path.join(h.target, "atlas-model.json")), false);
    assert.equal(h.requests.length, 0);
  });

  test("progress callback errors propagate and do not publish completion metadata", async t => {
    const h = create(t);
    const error = new Error("Progress consumer failed");
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(() => { throw error; }), thrown => thrown === error);
    assert.equal(h.requests.length, 0);
    assert.equal(fs.existsSync(path.join(h.target, "atlas-model.json")), false);
  });

  test("failed writes cannot leave a partial final file that would be skipped on retry", async t => {
    const h = create(t);
    const error = new Error("Disk full");
    h.beforeWrite = async target => { await h.writeRaw(target, "partial"); throw error; };
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(), thrown => thrown === error);
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), false);
    assert.deepEqual(fs.readdirSync(h.target), []);
    h.beforeWrite = undefined;
    h.requests.length = 0;
    await h.service.downloadDefaultEmbeddingModel();
    assert.equal(h.requests.length, 6);
    assert.equal(fs.statSync(path.join(h.target, "config.json")).size, 4);
  });

  test("cancellation after writing bytes prevents file publication and cleans the temporary artifact", async t => {
    const h = create(t);
    const controller = new AbortController();
    h.beforeWrite = () => controller.abort();
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(undefined, controller.signal), /cancelado/);
    assert.equal(fs.existsSync(path.join(h.target, "config.json")), false);
    assert.deepEqual(fs.readdirSync(h.target), []);
  });

  test("failed publication cleans temporary artifacts and preserves a preexisting empty target", async t => {
    const h = create(t);
    h.write(path.relative(h.root, path.join(h.target, "config.json")), "");
    const error = new Error("Rename failed");
    h.beforeRename = () => { throw error; };
    await assert.rejects(h.service.downloadDefaultEmbeddingModel(), thrown => thrown === error);
    assert.equal(fs.statSync(path.join(h.target, "config.json")).size, 0);
    assert.deepEqual(fs.readdirSync(h.target), ["config.json"]);
  });
});
