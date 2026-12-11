import assert from "node:assert/strict";
import { describe, test } from "node:test";
import fs from "node:fs";
import * as path from "node:path";
import { Readable, PassThrough } from "node:stream";
import { createHuggingFaceEnvironment, axiosFailure, streamReply, llm, embeddingModel } from "../../helpers/hugging-face-environment.mjs";
import { until } from "../../helpers/async.mjs";

const observe = promise => promise.then(value => ({ value }), error => ({ error }));
const read = target => fs.readFileSync(target, "utf8");

describe("HuggingFaceModelService", () => {
  for (const [filter, count] of [["all", 3], ["llm", 1], ["embedding", 2]]) {
    test(`${filter} searches use the appropriate API filters and encoded query parameters`, async t => {
      const h = createHuggingFaceEnvironment(t);
      h.respond = () => ({ data: [] });
      const result = await h.service.searchModels("  model query  ", filter);
      assert.equal(h.requests.length, count);
      assert.ok(h.requests.every(request => request.url === "https://huggingface.co/api/models" && request.options.params.search === "model query" && request.options.timeout === 30000));
      assert.deepEqual(h.requests.map(request => request.options.params.filter ?? request.options.params.pipeline_tag), filter === "all" ? ["gguf", "feature-extraction", "sentence-similarity"] : filter === "llm" ? ["gguf"] : ["feature-extraction", "sentence-similarity"]);
      assert.deepEqual(result, { models: [], offset: 0, limit: 25, hasNextPage: false });
    });
  }

  test("search results deduplicate repositories, sort downloads and paginate after compatibility filtering", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = () => ({ data: [llm("owner/low", 5), llm("owner/high", 100), llm("owner/high", 100), { ...llm("owner/unsupported"), pipeline_tag: "text-classification" }, llm("owner/middle", 50)] });
    const result = await h.service.searchModels("", "all", 1, 1);
    assert.deepEqual(result.models.map(model => model.id), ["owner/middle"]);
    assert.equal(result.hasNextPage, true);
    assert.equal(h.requests[0].options.params.search, "gguf");
    assert.equal(h.requests[1].options.params.search, undefined);
  });

  test("search pagination bounds offset, page size and upstream request size", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = () => ({ data: [] });
    const first = await h.service.searchModels("", "llm", -5, 200);
    assert.equal(first.offset, 0);
    assert.equal(first.limit, 50);
    const second = await h.service.searchModels("", "llm", 999, 0);
    assert.equal(second.limit, 1);
    assert.equal(h.requests[1].options.params.limit, 500);
  });

  test("embedding searches require compatible config, tokenizer and ONNX files", async t => {
    const h = createHuggingFaceEnvironment(t);
    const compatible = { id: "owner/embed", pipeline_tag: "feature-extraction", siblings: embeddingModel().repositoryFiles.map(rfilename => ({ rfilename })) };
    h.respond = () => ({ data: [compatible, { ...compatible, id: "owner/missing", siblings: [{ rfilename: "onnx/model.onnx" }] }, { ...llm("owner/projector"), siblings: [{ rfilename: "mmproj.gguf" }] }] });
    const result = await h.service.searchModels("", "embedding");
    assert.deepEqual(result.models.map(model => model.id), ["owner/embed"]);
    assert.equal(result.models[0].format, "ONNX");
  });

  test("API-token callbacks take precedence over environment tokens", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.token = "callback-test-token";
    process.env.ATLAS_HUGGINGFACE_API_KEY = "environment-test-token";
    await h.service.getModelDetails("owner/model");
    assert.equal(h.requests[0].options.headers.Authorization, "Bearer callback-test-token");
  });

  test("environment-token fallback respects precedence and anonymous requests send no authorization", async t => {
    const h = createHuggingFaceEnvironment(t);
    await h.service.getModelDetails("owner/model");
    assert.deepEqual(h.requests[0].options.headers, {});
    process.env.HF_TOKEN = "hf-test";
    process.env.HUGGINGFACE_API_KEY = "huggingface-test";
    process.env.ATLAS_HUGGINGFACE_API_KEY = "atlas-test";
    await h.service.getModelDetails("owner/model");
    assert.equal(h.requests[1].options.headers.Authorization, "Bearer atlas-test");
    delete process.env.ATLAS_HUGGINGFACE_API_KEY;
    await h.service.getModelDetails("owner/model");
    assert.equal(h.requests[2].options.headers.Authorization, "Bearer huggingface-test");
    delete process.env.HUGGINGFACE_API_KEY;
    await h.service.getModelDetails("owner/model");
    assert.equal(h.requests[3].options.headers.Authorization, "Bearer hf-test");
  });

  test("model details map metadata, supported variants, quantization and encoded links", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = () => ({ data: { ...llm("owner/model name"), gated: "manual", private: true, likes: 4, safetensors: { parameters: { F32: 100, F16: 200, bad: -1 } }, siblings: [{ rfilename: "folder/model-Q4_K_M.gguf", size: 4096 }, { rfilename: "model-Q8_0.gguf", size: 8192 }, { rfilename: "mmproj.gguf" }, { rfilename: "model-00001-of-00002.gguf" }] } });
    const model = await h.service.getModelDetails("owner/model name");
    assert.ok(h.requests[0].url.endsWith("owner/model%20name"));
    assert.equal(h.requests[0].options.params.blobs, true);
    assert.equal(model.parameterCount, 300);
    assert.equal(model.gated, true);
    assert.equal(model.private, true);
    assert.deepEqual(model.ggufFiles.map(file => file.quantization), ["Q8_0", "Q4_K_M"]);
    assert.ok(model.ggufFiles[1].downloadUrl.endsWith("owner/model%20name/resolve/main/folder/model-Q4_K_M.gguf"));
    assert.equal(model.ggufFiles.length, 2);
  });

  test("details use a normalized README when metadata has no description", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = request => request.options.responseType === "text" ? { data: "---\nlicense: MIT\n---\r\n\r\n# Model\nDescription" } : { data: { ...llm(), description: undefined } };
    assert.equal((await h.service.getModelDetails("owner/model")).description, "# Model\nDescription");
    assert.ok(h.requests[1].url.endsWith("/raw/main/README.md"));
    assert.equal(h.requests[1].options.timeout, 15000);
  });

  test("README failures retain usable model details", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = request => {
      if (request.options.responseType === "text") { throw axiosFailure(404); }
      return { data: { ...llm(), description: undefined } };
    };
    assert.match((await h.service.getModelDetails("owner/model")).description, /Modelo compatível/);
  });

  for (const [status, code, pattern] of [[401, undefined, /chave de API/], [403, undefined, /chave de API/], [404, undefined, /não encontrado/], [429, undefined, /limitou/], [503, undefined, /indisponivel/], [undefined, "ENOTFOUND", /conectar/], [undefined, "ECONNRESET", /conectar/], [undefined, "ECONNABORTED", /demorou demais/]]) {
    test(`HTTP/network errors produce actionable messages (${status ?? code})`, async t => {
      const h = createHuggingFaceEnvironment(t);
      h.respond = () => { throw axiosFailure(status, code); };
      await assert.rejects(h.service.searchModels("query"), pattern);
      await assert.rejects(h.service.getModelDetails("owner/model"), pattern);
    });
  }

  for (const [file, pattern] of [["model.bin", /Apenas arquivos/], ["mmproj.gguf", /Projetores/], ["model-MTP.gguf", /MTP/], ["mtp/model.gguf", /MTP/], ["model-00001-of-00002.gguf", /divididos/], ["adapters/model.gguf", /Adaptadores/], ["lora-model.gguf", /Adaptadores/]]) {
    test(`incompatible GGUF files are rejected without HTTP: ${file}`, async t => {
      const h = createHuggingFaceEnvironment(t);
      assert.match(h.compatibilityError(file), pattern);
      await assert.rejects(h.service.downloadGguf("owner/model", file), pattern);
      assert.equal(h.requests.length, 0);
    });
  }

  test("GGUF downloads stream into a partial file and publish bytes with progress", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = () => streamReply(["GG", "UF"]);
    const target = await h.service.downloadGguf("owner/model name", "folder/model-Q4.gguf", h.onProgress);
    assert.equal(target, path.join(h.models, "model-Q4.gguf"));
    assert.equal(read(target), "GGUF");
    assert.equal(fs.existsSync(`${target}.part`), false);
    assert.ok(h.requests[0].url.endsWith("owner/model%20name/resolve/main/folder/model-Q4.gguf"));
    assert.equal(h.requests[0].options.responseType, "stream");
    assert.equal(h.progress.at(-1).percent, 100);
    assert.equal(h.progress.at(-1).downloadedBytes, 4);
    assert.equal(h.progress.at(-1).totalFiles, 1);
  });

  test("GGUF destinations remain inside the model directory even for repository subpaths", async t => {
    const h = createHuggingFaceEnvironment(t);
    assert.equal(await h.service.downloadGguf("owner/model", "../../elsewhere/model.gguf"), path.join(h.models, "model.gguf"));
    await assert.rejects(h.service.downloadGguf("owner/model", "model..gguf"), /Nome de arquivo/);
  });

  test("unknown response lengths allow a valid GGUF download without invented percentage progress", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = () => ({ data: Readable.from(["GGUF"]), headers: {} });
    const target = await h.service.downloadGguf("owner/model", "model.gguf", h.onProgress);
    assert.equal(read(target), "GGUF");
    assert.deepEqual(h.progress, []);
  });

  test("a truncated GGUF is rejected without replacing a previous file", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    h.respond = () => streamReply(["GG"], 4);
    await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf"), /Download incompleto/);
    assert.equal(read(target), "old model");
    assert.equal(fs.existsSync(`${target}.part`), false);
  });

  test("stream errors clean partial files and preserve the previously downloaded model", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    h.respond = () => ({ data: Readable.from((async function* () { yield "GG"; throw new Error("Stream interrupted"); })()), headers: { "content-length": "4" } });
    await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf"), /Stream interrupted/);
    assert.equal(read(target), "old model");
    assert.equal(fs.existsSync(`${target}.part`), false);
  });

  test("pre-aborted GGUF downloads perform no HTTP and preserve existing files", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf", undefined, controller.signal), /cancelado/);
    assert.equal(h.requests.length, 0);
    assert.equal(read(target), "old model");
  });

  test("cancellation interrupts a blocked response stream and prevents publication", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    const source = new PassThrough();
    h.respond = () => ({ data: source, headers: { "content-length": "4" } });
    const controller = new AbortController();
    let outcome;
    const running = observe(h.service.downloadGguf("owner/model", "model.gguf", h.onProgress, controller.signal)).then(result => { outcome = result; });
    await until(() => source.readableFlowing === true);
    controller.abort();
    const interrupted = source.destroyed;
    source.end("GGUF");
    await running;
    assert.equal(interrupted, true);
    assert.match(outcome?.error?.message ?? "", /cancelado/);
    assert.equal(read(target), "old model");
    assert.equal(fs.existsSync(`${target}.part`), false);
  });

  test("cancellation from the last GGUF progress callback cannot promote the partial file", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    const controller = new AbortController();
    await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf", () => controller.abort(), controller.signal), /cancelado/);
    assert.equal(read(target), "old model");
  });

  test("failed GGUF promotion restores the original published file", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    h.beforeRename = (from, to) => {
      if (from === `${target}.part` && to === target) { throw new Error("Promotion failed"); }
    };
    await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf"), /Promotion failed/);
    assert.equal(read(target), "old model");
    assert.equal(fs.existsSync(`${target}.part`), false);
  });

  test("progress consumer exceptions reject the download and preserve the previous model", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf", () => { throw new Error("Progress consumer failed"); }), /Progress consumer failed/);
    assert.equal(read(target), "old model");
    assert.equal(fs.existsSync(`${target}.part`), false);
  });

  test("successful replacement removes its backup after publishing the new model", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    await h.service.downloadGguf("owner/model", "model.gguf");
    assert.equal(read(target), "GGUF");
    assert.deepEqual(fs.readdirSync(h.models), ["model.gguf"]);
  });

  test("backup cleanup failures retain a successful download and a recoverable copy", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    h.beforeRemove = file => { if (file.includes(".backup-")) { throw new Error("Backup busy"); } };
    assert.equal(await h.service.downloadGguf("owner/model", "model.gguf"), target);
    assert.equal(read(target), "GGUF");
    const backup = fs.readdirSync(h.models).find(name => name.includes(".backup-"));
    assert.ok(backup);
    assert.equal(read(path.join(h.models, backup)), "old model");
  });

  test("failed restoration retains the backup and reports its exact recovery location", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    h.beforeRename = (from, to) => {
      if (to === target && (from.endsWith(".part") || from.includes(".backup-"))) { throw new Error("Target locked"); }
    };
    const result = await observe(h.service.downloadGguf("owner/model", "model.gguf"));
    const backup = fs.readdirSync(h.models).find(name => name.includes(".backup-"));
    assert.ok(backup);
    assert.equal(read(path.join(h.models, backup)), "old model");
    assert.ok(result.error.message.includes(path.join(h.models, backup)));
    assert.equal(fs.existsSync(`${target}.part`), false);
  });

  test("a cancellation cannot hide the backup location when restoration fails", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = h.write("models/model.gguf", "old model");
    const controller = new AbortController();
    h.beforeRename = from => {
      if (from === target) { controller.abort(); }
      if (from.includes(".backup-")) { throw new Error("Restore failed"); }
    };
    const result = await observe(h.service.downloadGguf("owner/model", "model.gguf", undefined, controller.signal));
    const backup = fs.readdirSync(h.models).find(name => name.includes(".backup-"));
    assert.ok(backup);
    assert.equal(read(path.join(h.models, backup)), "old model");
    assert.ok(result.error.message.includes(path.join(h.models, backup)));
  });

  for (const phase of ["before promotion", "after promotion"]) {
    test(`cancellation ${phase} restores the previously published GGUF`, async t => {
      const h = createHuggingFaceEnvironment(t);
      const target = h.write("models/model.gguf", "old model");
      const controller = new AbortController();
      h.beforeRename = (from, to) => {
        if ((phase === "before promotion" && from === target) || (phase === "after promotion" && from === `${target}.part` && to === target)) { controller.abort(); }
      };
      await assert.rejects(h.service.downloadGguf("owner/model", "model.gguf", undefined, controller.signal), /cancelado/);
      assert.equal(read(target), "old model");
      assert.deepEqual(fs.readdirSync(h.models), ["model.gguf"]);
    });
  }

  test("downloadModel dispatches GGUF models through the streaming file flow", async t => {
    const h = createHuggingFaceEnvironment(t);
    const target = await h.service.downloadModel({ id: "owner/model", format: "GGUF" }, "model.gguf");
    assert.equal(read(target), "GGUF");
    assert.equal(target, path.join(h.models, "model.gguf"));
  });

  test("embedding downloads stage config, tokenizer and ONNX files before publishing metadata", async t => {
    const h = createHuggingFaceEnvironment(t);
    const model = embeddingModel();
    const target = await h.service.downloadModel(model, "onnx/model_quantized.onnx", h.onProgress);
    assert.equal(target, path.join(h.embeddings, "embedding"));
    for (const name of model.repositoryFiles) { assert.equal(read(path.join(target, name)), "GGUF"); }
    const metadata = JSON.parse(read(path.join(target, "atlas-model.json")));
    assert.equal(metadata.source, model.id);
    assert.equal(metadata.task, "feature-extraction");
    assert.equal(metadata.quantization, "int8");
    assert.equal(metadata.files.length, 3);
    assert.equal(h.progress.at(-1).percent, 100);
    assert.equal(h.progress.at(-1).downloadedBytes, 12);
    assert.equal(fs.existsSync(`${target}.download`), false);
  });

  test("quantized ONNX downloads include selected companion data and exclude other ONNX variants", async t => {
    const h = createHuggingFaceEnvironment(t);
    const files = ["config.json", "tokenizer.json", "onnx/model_quantized.onnx", "onnx/model_quantized.onnx_data", "onnx/model.onnx", "onnx/model.onnx_data", "onnx/README.md"];
    const target = await h.service.downloadEmbeddingModel(embeddingModel(files), "onnx/model_quantized.onnx");
    assert.equal(fs.existsSync(path.join(target, "onnx/model_quantized.onnx_data")), true);
    assert.equal(fs.existsSync(path.join(target, "onnx/model.onnx")), false);
    assert.equal(fs.existsSync(path.join(target, "onnx/model.onnx_data")), false);
    assert.equal(fs.existsSync(path.join(target, "onnx/README.md")), false);
  });

  test("unsupported, missing ONNX selections and absent destinations fail before HTTP", async t => {
    const h = createHuggingFaceEnvironment(t, { embeddingDirectory: false });
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "wrong.onnx"), /Apenas arquivos ONNX/);
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "onnx/model_quantized.onnx"), /Pasta.*nao configurada/);
    assert.equal(h.requests.length, 0);
  });

  test("an ONNX filename absent from repository metadata cannot be downloaded", async t => {
    const h = createHuggingFaceEnvironment(t);
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "onnx/model.onnx"), /nao existe no repositorio/);
    assert.equal(h.requests.length, 0);
  });

  for (const id of ["owner/..", "owner/.", "owner/..."]) {
    test(`invalid model directory identities are rejected without publishing outside the model folder: ${id}`, async t => {
      const h = createHuggingFaceEnvironment(t);
      const sentinel = h.write("embeddings/keep/data.txt", "preserve");
      await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(undefined, id), "onnx/model_quantized.onnx"), /identificador|nome.*inv[aá]lid|diretório/i);
      assert.equal(h.requests.length, 0);
      assert.equal(read(sentinel), "preserve");
    });
  }

  test("failed embedding downloads remove staging and preserve a previously published directory", async t => {
    const h = createHuggingFaceEnvironment(t);
    const old = h.write("embeddings/embedding/keep.txt", "old embedding");
    h.respond = request => {
      if (request.url.endsWith("tokenizer.json")) { throw axiosFailure(503); }
      return streamReply();
    };
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "onnx/model_quantized.onnx"), /indisponivel/);
    assert.equal(read(old), "old embedding");
    assert.equal(fs.existsSync(path.join(h.embeddings, "embedding.download")), false);
  });

  test("repository file sizes detect truncated embedding downloads", async t => {
    const h = createHuggingFaceEnvironment(t);
    h.respond = () => streamReply(["GG"], 2);
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "onnx/model_quantized.onnx"), /Download incompleto/);
    assert.equal(fs.existsSync(path.join(h.embeddings, "embedding")), false);
    assert.equal(fs.existsSync(path.join(h.embeddings, "embedding.download")), false);
  });

  test("cancellation from final embedding progress preserves the existing published model", async t => {
    const h = createHuggingFaceEnvironment(t);
    const old = h.write("embeddings/embedding/keep.txt", "old embedding");
    const controller = new AbortController();
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "onnx/model_quantized.onnx", progress => { if (progress.percent === 100) { controller.abort(); } }, controller.signal), /cancelado/);
    assert.equal(read(old), "old embedding");
    assert.equal(fs.existsSync(path.join(h.embeddings, "embedding.download")), false);
  });

  test("failed embedding promotion restores the old model directory", async t => {
    const h = createHuggingFaceEnvironment(t);
    const old = h.write("embeddings/embedding/keep.txt", "old embedding");
    const target = path.dirname(old);
    h.beforeRename = (from, to) => {
      if (from === `${target}.download` && to === target) { throw new Error("Embedding promotion failed"); }
    };
    await assert.rejects(h.service.downloadEmbeddingModel(embeddingModel(), "onnx/model_quantized.onnx"), /Embedding promotion failed/);
    assert.equal(read(old), "old embedding");
    assert.equal(fs.existsSync(`${target}.download`), false);
  });

  test("startup cleanup removes orphaned partial downloads while preserving published models", async t => {
    const h = createHuggingFaceEnvironment(t, { beforeCreate(h) {
      h.write("models/orphan.gguf.part", "partial");
      h.write("models/keep.gguf", "published");
      h.write("embeddings/orphan.download/file", "partial");
      h.write("embeddings/keep/config.json", "published");
    } });
    await assert.rejects(h.service.downloadGguf("owner/model", "invalid.bin"), /Apenas arquivos/);
    assert.equal(fs.existsSync(path.join(h.models, "orphan.gguf.part")), false);
    assert.equal(fs.existsSync(path.join(h.embeddings, "orphan.download")), false);
    assert.equal(read(path.join(h.models, "keep.gguf")), "published");
    assert.equal(read(path.join(h.embeddings, "keep/config.json")), "published");
  });
});
