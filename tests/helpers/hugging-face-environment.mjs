import fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/HuggingFaceModelService.ts", { mockImports: ["axios"] });
const remove = fs.promises.rm.bind(fs.promises);
const rename = fs.promises.rename.bind(fs.promises);
export const axiosFailure = (status, code) => Object.assign(new Error("HTTP failed"), { isAxiosError: true, code, response: status ? { status } : undefined });
export const streamReply = (parts = ["GGUF"], size = parts.reduce((sum, part) => sum + Buffer.byteLength(part), 0)) => ({
  data: Readable.from(parts.map(part => Buffer.from(part))), headers: size === undefined ? {} : { "content-length": String(size) },
});
export const llm = (id = "owner/model", downloads = 10) => ({ id, downloads, pipeline_tag: "text-generation", description: "A generation model", siblings: [{ rfilename: "model-Q4_K_M.gguf", size: 4 }] });
export function embeddingModel(files = ["config.json", "tokenizer.json", "onnx/model_quantized.onnx"], id = "owner/embedding") {
  return { id, name: "Embedding model", format: "ONNX", pipelineTag: "feature-extraction", repositoryFiles: files, repositoryFileDetails: files.map(name => ({ name, sizeBytes: 4 })) };
}

export function createHuggingFaceEnvironment(t, { beforeCreate, embeddingDirectory = true } = {}) {
  const h = createStorageEnvironment(t);
  Object.assign(h, { models: path.join(h.root, "models"), embeddings: path.join(h.root, "embeddings"), token: undefined, requests: [], progress: [] });
  for (const name of ["ATLAS_HUGGINGFACE_API_KEY", "HUGGINGFACE_API_KEY", "HF_TOKEN"]) {
    const value = process.env[name];
    delete process.env[name];
    t.after(() => { if (value === undefined) { delete process.env[name]; } else { process.env[name] = value; } });
  }
  // Enforce the fixture boundary before any tested recursive deletion or move.
  const checked = target => {
    const resolved = path.resolve(String(target));
    if (!resolved.startsWith(h.root + path.sep)) { throw new Error("Unsafe fixture operation outside its root"); }
    return target;
  };
  t.mock.method(fs.promises, "rm", (target, options) => {
    checked(target);
    h.beforeRemove?.(target);
    return remove(target, options);
  });
  t.mock.method(fs.promises, "rename", (from, to) => {
    checked(from); checked(to);
    h.beforeRename?.(from, to);
    return rename(from, to);
  });
  t.mock.method(console, "warn", () => {});
  h.respond = request => request.options.responseType === "stream" ? streamReply() : { data: llm(), headers: {} };
  const axios = {
    async get(url, options = {}) {
      const request = { url, options };
      h.requests.push(request);
      if (options.signal?.aborted) { throw axiosFailure(undefined, "ERR_CANCELED"); }
      return h.respond(request);
    },
    isAxiosError: error => error?.isAxiosError === true,
    isCancel: error => error?.code === "ERR_CANCELED",
  };
  const { HuggingFaceModelService, getAtlasGgufCompatibilityError } = load({}, { imports: { axios } });
  beforeCreate?.(h);
  h.service = new HuggingFaceModelService(() => h.models, async () => h.token, embeddingDirectory ? () => h.embeddings : undefined);
  h.compatibilityError = getAtlasGgufCompatibilityError;
  h.onProgress = value => { h.progress.push(value); };
  return h;
}
