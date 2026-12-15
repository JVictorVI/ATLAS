import * as path from "node:path";
import { loadTypeScript, projectRoot } from "./load-typescript.mjs";

const modules = ["AtlasRagIndexingState", "AtlasRagIndexPolicy", "AtlasRagFileService", "AtlasRagChunkStore", "AtlasRagDocumentIndexer", "AtlasRagIncrementalIndexer", "AtlasRagProjectIndexer", "AtlasRagResultSelector", "AtlasRagRetrievalService", "AtlasRagProjectWatcher"];
const load = await loadTypeScript("src/services/AtlasRagService.ts", { mockImports: modules.map(name => `./rag/${name}`) });

export function createRagFacadeUnitEnvironment(t) {
  const h = { constructed: {}, children: {}, calls: [], handlers: {}, projects: new Map(), documents: [], deleteErrors: new Map(), results: {}, events: [] };
  const record = (module, method, args) => h.calls.push({ module, method, args });
  const file = value => ({ fsPath: path.resolve(value), toString() { return this.fsPath; } });
  h.root = file(path.join(projectRoot, "fixture-workspace"));
  h.vscode = { Uri: { file }, window: {}, workspace: {
    workspaceFolders: [{ uri: h.root, name: "Fixture workspace" }], getWorkspaceFolder: () => h.activeFolder,
  } };
  h.configManager = { marker: "config" };
  h.runtime = { available: true, running: true, port: 8123 };
  h.chromaService = {
    async ensureReady() { record("chroma", "ensureReady", []); await h.ready?.(); },
    getStatus() { record("chroma", "getStatus", []); return h.runtime; },
    stop() { record("chroma", "stop", []); },
  };
  h.embeddingService = { getModelId: () => "fixture-embedding" };
  h.repository = {
    normalizeInterruptedIndexes() { record("repository", "normalizeInterruptedIndexes", []); },
    listProjects() { return [...h.projects.values()].map(project => structuredClone(project)); },
    getProject(id) { const project = h.projects.get(id); return project ? structuredClone(project) : null; },
    saveProject(project) { record("repository", "saveProject", [project]); h.projects.set(project.projectId, structuredClone(project)); },
    updateProjectStatus(id, status, reason) { record("repository", "updateProjectStatus", [id, status, reason]); Object.assign(h.projects.get(id), { status, reason }); },
    async deleteProject(id) {
      record("repository", "deleteProject", [id]); await h.beforeDelete?.(id);
      if (h.deleteErrors.has(id)) { throw h.deleteErrors.get(id); } h.projects.delete(id);
    },
  };
  const imports = {};
  for (const name of modules) {
    imports[`./rag/${name}`] = { [name]: class {
      constructor(...args) {
        h.constructed[name] = args;
        const initial = name === "AtlasRagIndexingState" ? { activeProjectIndexingOperations: 0, activeExternalIndexingOperations: 0 } : {};
        const child = new Proxy(initial, { get(target, key) {
          if (typeof key !== "string" || key === "then") { return undefined; }
          if (Object.hasOwn(target, key)) { return target[key]; }
          return (...values) => {
            record(name, key, values);
            const handler = h.handlers[`${name}.${key}`];
            return handler ? handler(...values) : h.results[`${name}.${key}`];
          };
        } });
        h.children[name] = child; return child;
      }
    } };
  }
  const { AtlasRagService } = load(h.vscode, { imports });
  h.service = new AtlasRagService(h.configManager, h.chromaService, h.embeddingService, h.repository);
  h.listen = () => h.service.onProjectsChanged(projects => h.events.push(projects));
  h.project = (id, status = "ready") => {
    const project = { projectId: id, name: `Project ${id}`, rootPath: path.join(h.root.fsPath, id), collectionName: `atlas_${id}`, status, embeddingModel: "fixture-embedding", embeddingDimensions: 3, sourceCount: 1, chunkCount: 2, sizeBytes: 10, createdAt: "2020-01-01", updatedAt: "2020-01-01" };
    h.projects.set(id, project); return project;
  };
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  return h;
}
