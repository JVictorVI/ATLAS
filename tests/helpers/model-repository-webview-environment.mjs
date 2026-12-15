import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";
import { loadTypeScript, projectRoot } from "./load-typescript.mjs";

const load = await loadTypeScript("src/providers/ChatPanelManager.ts");
export const repositoryModel = (patch = {}) => ({
  id: "org/model", name: "Model", author: "org", format: "GGUF", tags: [], description: "A local model.", downloads: 100, likes: 3,
  updatedAt: "2026-01-01T00:00:00Z", pipelineTag: "text-generation",
  ggufFiles: [{ name: "weights-Q4.gguf", quantization: "Q4_K_M", size: "1 MB", sizeBytes: 1024 ** 2 }, { name: "weights-Q8.gguf", quantization: "Q8_0", size: "2 MB", sizeBytes: 2 * 1024 ** 2 }],
  onnxFiles: [{ name: "onnx/model.onnx", quantization: "FP32", size: "1 MB", sizeBytes: 1024 ** 2 }, { name: "onnx/model_quantized.onnx", quantization: "INT8", size: "500 KB", sizeBytes: 512000 }],
  ...patch,
});
export const activeDownload = (patch = {}) => ({ modelId: "org/model", modelName: "Model", fileName: "weights-Q4.gguf", format: "GGUF", state: "baixando", percent: 5, downloadedBytes: 50, totalBytes: 1000, currentFileName: "weights-Q4.gguf", fileIndex: 1, totalFiles: 1, ...patch });

// Loads actual HTML and exactly the scripts served by ChatPanelManager, in browser order.
// The VS Code bridge is simulated; resources are local and network access is disabled.
export function createModelRepositoryWebviewEnvironment(t, { view = "search", models = [repositoryModel()], detailOnly = false } = {}) {
  const h = { sent: [], errors: [] };
  const file = fsPath => ({ fsPath, toString: () => pathToFileURL(fsPath).href });
  const { ChatPanelManager } = load({ Uri: { file, joinPath: (uri, ...parts) => file(path.join(uri.fsPath, ...parts)) } });
  const manager = new ChatPanelManager({ extensionUri: file(projectRoot) }, {});
  const html = manager.getHtmlForWebview({ cspSource: "https://atlas.test", asWebviewUri: uri => uri }, view, detailOnly ? { initialSearchModelId: models[0].id } : {});
  const virtualConsole = new VirtualConsole(); virtualConsole.on("jsdomError", error => h.errors.push(error));
  const dom = new JSDOM(html, { url: "https://atlas.test", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole });
  h.window = dom.window; h.document = dom.window.document;
  h.window.acquireVsCodeApi = () => ({ postMessage: message => h.sent.push(structuredClone(message)), getState: () => ({}), setState() {} });
  h.window.fetch = () => { throw new Error("Unexpected network request in webview regression test"); };
  h.window.Element.prototype.scrollTo = function (options) { this.scrollTop = options.top ?? this.scrollTop; };
  h.window.addEventListener("error", event => h.errors.push(event.error ?? new Error(event.message)));
  h.window.localStorage.setItem("atlas.huggingFaceModelFilter", "all");
  t.after(() => { dom.window.close(); assert.deepEqual(h.errors.map(error => error.message), []); });
  const context = dom.getInternalVMContext();
  for (const script of h.document.querySelectorAll("script")) {
    const filePath = script.src ? fileURLToPath(script.src) : null;
    vm.runInContext(filePath ? fs.readFileSync(filePath, "utf8") : script.textContent, context, { filename: filePath ?? "webview-inline.js" });
  }
  h.$ = selector => h.document.querySelector(selector);
  h.click = selector => { const element = h.$(selector); assert.ok(element, `Missing control ${selector}`); element.click(); return element; };
  h.post = message => h.window.dispatchEvent(new h.window.MessageEvent("message", { data: structuredClone(message) }));
  h.last = type => h.sent.filter(message => message.type === type).at(-1);
  h.progress = downloads => h.post({ type: "statusDownloadModeloHuggingFace", value: { downloads } });
  h.finish = (patch = {}) => h.post({ type: "downloadModeloHuggingFaceConcluido", value: { modelId: "org/model", fileName: "weights-Q4.gguf", ...patch } });
  if (view === "chat") { h.post({ type: "mostrarRepositorioHuggingFace", showDownloads: false }); }
  if (!detailOnly) {
    h.post({ type: "modelosHuggingFaceEncontrados", value: { models, requestId: h.last("buscarModelosHuggingFace")?.requestId, modelFilter: "all", pagination: { offset: 0, limit: 25, hasNextPage: true } } });
  }
  if (view === "search") { h.post({ type: "modeloHuggingFaceDetalhado", value: { model: models[0] } }); }
  return h;
}
