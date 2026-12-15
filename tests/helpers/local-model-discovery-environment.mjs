import fs from "node:fs";
import * as path from "node:path";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const { AtlasConfigManager } = (await loadTypeScript("src/managers/AtlasConfigManager.ts"))({});
const load = await loadTypeScript("src/services/AtlasLocalModelDiscoveryService.ts", { mockImports: ["fs"] });

// Model files and configuration persistence are real and isolated in temporary storage.
// Only discovery's filesystem boundary is wrapped to reproduce sizes and IO failures.
export function createLocalModelDiscoveryEnvironment(t) {
  const h = createStorageEnvironment(t);
  Object.assign(h, { upserts: [], selections: [], saves: [], stats: new Map(), statCalls: [], directoryReads: [] });
  h.manager = new AtlasConfigManager(h.context);
  h.manager.getConfig();
  const upsert = h.manager.upsertModel.bind(h.manager);
  const select = h.manager.setActiveLocalModel.bind(h.manager);
  const save = h.manager.saveConfig.bind(h.manager);
  t.mock.method(h.manager, "upsertModel", model => { h.upserts.push(structuredClone(model)); return upsert(model); });
  t.mock.method(h.manager, "setActiveLocalModel", id => { h.selections.push(id); return select(id); });
  t.mock.method(h.manager, "saveConfig", config => { h.saves.push(structuredClone(config)); return save(config); });
  const { AtlasLocalModelDiscoveryService } = load({}, { imports: { fs: {
    ...fs,
    readdirSync(directory, options) {
      h.directoryReads.push(directory);
      if (h.directoryError) { throw h.directoryError; }
      return fs.readdirSync(directory, options);
    },
    mkdirSync(directory, options) {
      if (h.mkdirError) { throw h.mkdirError; }
      return fs.mkdirSync(directory, options);
    },
    statSync(file) {
      h.statCalls.push(file); h.beforeStat?.(file);
      if (h.statError) { throw h.statError; }
      return Object.assign(fs.statSync(file), h.stats.get(file));
    },
  } } });
  h.service = new AtlasLocalModelDiscoveryService(h.context, h.manager);
  h.config = () => h.manager.getConfig();
  h.persisted = () => JSON.parse(h.read("storage/config/atlas-config.json"));
  h.reopen = () => new AtlasConfigManager(h.context);
  h.resetCalls = () => { h.upserts.length = 0; h.selections.length = 0; h.saves.length = 0; h.statCalls.length = 0; h.directoryReads.length = 0; };
  h.configureDirectory = value => h.manager.updateCustomRoot({ localModels: { modelsDir: value } });
  h.writeModel = (name = "Llama-3.1-8B-Q4_K_M.gguf", content = "GGUF fixture", directory = h.service.getModelsDir()) => {
    return h.write(path.relative(h.root, path.join(directory, name)), content);
  };
  h.remove = file => {
    const target = path.resolve(file);
    if (!target.startsWith(h.root + path.sep)) { throw new Error("Unsafe removal outside the fixture root"); }
    fs.unlinkSync(target);
  };
  h.register = (id, patch = {}) => h.manager.upsertModel({ id, name: id, provider: "Local", source: "local", enabled: true, parameters: {}, ...patch });
  return h;
}
