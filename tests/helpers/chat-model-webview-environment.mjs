import fs from "node:fs";
import * as path from "node:path";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/providers/ChatModelWebviewService.ts", { mockImports: ["fs", "child_process"] });
export const MiB = 1024 ** 2;
export const GiB = 1024 ** 3;
export const uint32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
export const uint64 = value => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b; };
export const ggufString = value => { const b = Buffer.from(value); return Buffer.concat([uint64(b.length), b]); };
export function gguf(entries = [{ key: "llama.block_count", type: 4, data: uint32(32) }]) {
  const header = Buffer.alloc(24);
  header.write("GGUF"); header.writeUInt32LE(3, 4); header.writeBigUInt64LE(BigInt(entries.length), 16);
  return Buffer.concat([header, ...entries.map(({ key, type, data }) => Buffer.concat([ggufString(key), uint32(type), data]))]);
}

// The GGUF files are real; hardware commands, file faults and the clock are controlled.
export function createChatModelWebviewEnvironment(t, platform = "win32") {
  const h = createStorageEnvironment(t);
  Object.assign(h, {
    models: [], messages: [], commands: [], updates: [], opens: [], closes: [], sizes: new Map(),
    descriptors: new Set(), reads: 0, refreshes: 0, running: false, available: ["cpu"], activeId: null,
    config: { custom: { localEngine: { engineType: "cpu" } } },
    probe: () => { throw new Error("Hardware unavailable in fixture"); },
  });
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...descriptor, value: platform });
  t.after(() => Object.defineProperty(process, "platform", descriptor));
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1700000000000 });
  const filesystem = {
    ...fs,
    statSync(file) {
      if (h.statError) { throw h.statError; }
      const stat = fs.statSync(file);
      if (h.sizes.has(file)) { stat.size = h.sizes.get(file); }
      return stat;
    },
    openSync(file, flags) {
      if (h.openError) { throw h.openError; }
      const fd = fs.openSync(file, flags); h.opens.push(file); h.descriptors.add(fd); return fd;
    },
    readSync(fd, buffer, offset, length, position) {
      // A regression in malformed-array handling must fail without hanging the runner.
      if (++h.reads > 1000) { throw new Error("GGUF fixture exceeded its read budget"); }
      if (h.readError) { throw h.readError; }
      return fs.readSync(fd, buffer, offset, h.shortRead ? Math.max(0, length - 1) : length, position);
    },
    closeSync(fd) { fs.closeSync(fd); h.closes.push(fd); h.descriptors.delete(fd); },
  };
  const { ChatModelWebviewService } = load({}, { imports: {
    fs: filesystem,
    child_process: { execFileSync(command, args, options) {
      const call = { command, args, options }; h.commands.push(call); return h.probe(call);
    } },
  } });
  h.webview = { postMessage(message) {
    h.messages.push(structuredClone(message));
    return h.post ? h.post(message) : Promise.resolve(true);
  } };
  h.service = new ChatModelWebviewService({
    refreshLocalModels() { h.refreshes++; return h.models; },
    getModelsDir: () => path.join(h.root, "models"),
  }, {
    getConfig: () => h.config,
    getLocalModels: () => h.models,
    getActiveLocalModel: () => h.models.find(model => model.id === h.activeId),
    updateModel(id, patch) { h.updates.push({ id, patch: structuredClone(patch) }); },
  }, () => h.running, () => h.available);
  h.model = (name = "Llama 8B", content = gguf(), patch = {}) => {
    const id = `model-${h.models.length}`;
    const model = { id, name, path: h.write(`models/${name}.gguf`, content), ...patch };
    h.models.push(model); return model;
  };
  h.send = () => h.service.sendModelsToWebview(h.webview);
  h.enrich = () => { t.mock.timers.tick(250); return h.messages.at(-1); };
  return h;
}
