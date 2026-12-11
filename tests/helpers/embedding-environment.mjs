import fs from "node:fs";
import Module from "node:module";
import * as path from "node:path";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasEmbeddingService.ts", { mockImports: ["@huggingface/transformers"] });

export function createEmbeddingEnvironment(t) {
  const h = createStorageEnvironment(t);
  Object.assign(h, {
    config: { rag: { embeddingModel: "first" } },
    loads: [], inferences: [], outputs: [], discoveryCalls: [], initPaths: 0,
    activeInferences: 0, maxActiveInferences: 0,
    env: { allowRemoteModels: true, allowLocalModels: false, localModelPath: "original" },
  });
  h.modelPath = path.join(h.root, "models", "first");
  h.write("models/first/onnx/model_quantized.onnx", "ONNX fixture");
  h.discovery = {
    resolveActiveModelPath() {
      h.discoveryCalls.push(h.config.rag.embeddingModel);
      if (h.discoveryError) { throw h.discoveryError; }
      return { id: h.config.rag.embeddingModel, path: h.modelPath };
    },
  };
  h.output = value => {
    const output = {
      tolistCalls: 0, disposeCalls: 0,
      tolist() { output.tolistCalls++; if (h.tolistError) { throw h.tolistError; } return value; },
      dispose() { output.disposeCalls++; },
    };
    h.outputs.push(output);
    return output;
  };
  h.infer = texts => h.output(texts.map(text => [text.length, 1]));
  h.extractor = async (texts, options) => {
    h.inferences.push({ texts: [...texts], options });
    h.activeInferences++;
    h.maxActiveInferences = Math.max(h.maxActiveInferences, h.activeInferences);
    try { return await h.infer(texts); }
    finally { h.activeInferences--; }
  };
  h.factory = async () => h.extractor;
  const transformers = {
    env: h.env,
    pipeline(...args) { h.loads.push(args); return h.factory(...args); },
  };
  const originalNodePath = process.env.NODE_PATH;
  t.after(() => {
    if (originalNodePath === undefined) { delete process.env.NODE_PATH; }
    else { process.env.NODE_PATH = originalNodePath; }
  });
  t.mock.method(Module, "_initPaths", () => { h.initPaths++; });
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected network request in embedding unit test"); });
  const { AtlasEmbeddingService } = load({}, { imports: { "@huggingface/transformers": transformers } });
  h.service = new AtlasEmbeddingService(h.context, { getConfig: () => h.config }, h.discovery);
  h.installRuntime = () => {
    const runtime = path.join(h.extension, "resources", "embedding-runtime", "node_modules");
    fs.mkdirSync(runtime, { recursive: true });
    return runtime;
  };
  return h;
}
