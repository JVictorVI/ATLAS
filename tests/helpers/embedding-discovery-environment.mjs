import fs from "node:fs";
import * as path from "node:path";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const { AtlasEmbeddingModelDiscoveryService } = (await loadTypeScript("src/services/AtlasEmbeddingModelDiscoveryService.ts"))({});
const removeSync = fs.rmSync.bind(fs);
const remove = fs.promises.rm.bind(fs.promises);
const rename = fs.promises.rename.bind(fs.promises);
const write = fs.promises.writeFile.bind(fs.promises);
export const defaultEmbeddingFiles = ["config.json", "special_tokens_map.json", "tokenizer.json", "tokenizer_config.json", "unigram.json", "onnx/model_quantized.onnx"];

export function createEmbeddingDiscoveryEnvironment(t) {
  const h = createStorageEnvironment(t);
  Object.assign(h, { config: { rag: { embeddingModel: "first", embeddingModelsDir: "" } }, requests: [], progress: [], removals: [], writes: [] });
  const checked = target => {
    const resolved = path.resolve(String(target));
    if (resolved !== h.root && !resolved.startsWith(h.root + path.sep)) { throw new Error("Unsafe operation outside the fixture root"); }
    return target;
  };
  t.mock.method(fs, "rmSync", (target, options) => { checked(target); h.removals.push(String(target)); return removeSync(target, options); });
  t.mock.method(fs.promises, "rm", (target, options) => { checked(target); return remove(target, options); });
  t.mock.method(fs.promises, "rename", async (from, to) => { checked(from); checked(to); await h.beforeRename?.(from, to); return rename(from, to); });
  t.mock.method(fs.promises, "writeFile", async (target, data, options) => {
    checked(target); h.writes.push(String(target));
    await h.beforeWrite?.(target, data);
    return write(target, data, options);
  });
  h.writeRaw = (target, data) => write(checked(target), data);
  h.reply = () => ({ ok: true, status: 200, arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer });
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    h.requests.push({ url: String(url), options });
    return h.reply(String(url), options);
  });
  h.service = new AtlasEmbeddingModelDiscoveryService(h.context, { getConfig: () => h.config });
  h.userRoot = h.service.getDefaultUserModelsDir();
  h.bundledRoot = h.service.getBundledModelsDir();
  h.target = path.join(h.userRoot, "atlas-embedding");
  h.model = (root, id, { tokenizer = "tokenizer.json", onnx = "model_quantized.onnx", metadata, onnxContent = "ONNX fixture" } = {}) => {
    const directory = path.join(root, id);
    const writeFixture = (name, content) => h.write(path.relative(h.root, path.join(directory, name)), content);
    writeFixture("config.json", "{}");
    writeFixture(tokenizer, "{}");
    writeFixture(path.join("onnx", onnx), onnxContent);
    if (metadata !== undefined) { writeFixture("atlas-model.json", typeof metadata === "string" ? metadata : JSON.stringify(metadata)); }
    return directory;
  };
  h.installDefaultFiles = () => {
    for (const file of defaultEmbeddingFiles) { h.write(path.relative(h.root, path.join(h.target, file)), "Existing file"); }
  };
  h.onProgress = progress => { h.progress.push(progress); };
  return h;
}
