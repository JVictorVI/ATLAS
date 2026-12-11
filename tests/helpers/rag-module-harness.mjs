import { loadTypeScript } from "./load-typescript.mjs";
import { createRagEnvironment } from "./rag-environment.mjs";

const collaborators = {
  indexingState: "AtlasRagIndexingState",
  fileService: "AtlasRagFileService",
  indexPolicy: "AtlasRagIndexPolicy",
  chunkStore: "AtlasRagChunkStore",
  incrementalIndexer: "AtlasRagIncrementalIndexer",
  resultSelector: "AtlasRagResultSelector",
};
const parameters = {
  AtlasRagIndexingState: [],
  AtlasRagResultSelector: [],
  AtlasRagFileService: ["configManager"],
  AtlasRagIndexPolicy: ["configManager", "embeddingService", "repository"],
  AtlasRagChunkStore: ["embeddingService", "repository"],
  AtlasRagDocumentIndexer: ["configManager", "embeddingService", "repository", "indexingState", "chunkStore", "initialize"],
  AtlasRagIncrementalIndexer: ["embeddingService", "repository", "indexingState", "fileService", "chunkStore", "lifecycle"],
  AtlasRagProjectIndexer: ["embeddingService", "repository", "indexingState", "fileService", "indexPolicy", "incrementalIndexer", "lifecycle"],
  AtlasRagRetrievalService: ["configManager", "embeddingService", "repository", "chunkStore", "resultSelector"],
  AtlasRagProjectWatcher: ["configManager", "repository", "indexingState", "fileService", "indexPolicy", "indexSelectedFolder", "emitProjectsChanged"],
};

// Build just the selected module and its real collaborators; no AtlasRagService instance.
export async function ragModuleHarness(name) {
  const loaders = new Map();
  async function prepare(moduleName) {
    if (loaders.has(moduleName)) { return; }
    loaders.set(moduleName, await loadTypeScript(`src/services/rag/${moduleName}.ts`));
    for (const field of parameters[moduleName]) {
      if (collaborators[field]) { await prepare(collaborators[field]); }
    }
  }
  await prepare(name);
  const loadUtils = await loadTypeScript("src/services/rag/AtlasRagUtils.ts");
  return t => {
    const h = createRagEnvironment(t);
    const instances = new Map();
    h.initialize = async () => {
      await h.chromaService.ensureReady();
      return h.chromaService.getStatus();
    };
    h.emitProjectsChanged = () => { h.events.push(h.repository.listProjects()); };
    h.lifecycle = {
      initialize: () => h.initialize(),
      refreshProjectWatchers: () => { h.calls.push(["refreshWatchers"]); },
      emitProjectsChanged: () => h.emitProjectsChanged(),
    };
    h.indexSelectedFolder = async (...args) => { h.calls.push(["indexFolder", ...args]); };
    function instance(moduleName) {
      if (!instances.has(moduleName)) {
        const args = parameters[moduleName].map(field => {
          if (collaborators[field]) { return instance(collaborators[field]); }
          if (field === "configManager") { return h.deps.configManager; }
          if (field === "initialize") { return () => h.initialize(); }
          if (field === "emitProjectsChanged") { return () => h.emitProjectsChanged(); }
          if (field === "indexSelectedFolder") { return (...values) => h.indexSelectedFolder(...values); }
          return h[field];
        });
        instances.set(moduleName, new (loaders.get(moduleName)(h.vscode)[moduleName])(...args));
      }
      return instances.get(moduleName);
    }
    h.controller = instance(name);
    for (const [field, moduleName] of Object.entries(collaborators)) {
      if (instances.has(moduleName)) { h[field] = instances.get(moduleName); }
    }
    if (h.controller.dispose) { t.after(() => h.controller.dispose()); }
    h.seedProject = async (relativePath = "a.ts", content = "const value = 1;") => {
      const utils = loadUtils(h.vscode);
      const projectId = utils.getProjectId(h.root.fsPath);
      const file = h.put(relativePath, content);
      const prepared = await h.fileService.prepareSource(h.root, projectId, file);
      const project = {
        projectId, name: "workspace", rootPath: h.root.fsPath, collectionName: `atlas_${projectId}`,
        status: "ready", embeddingModel: h.embeddingService.getModelId(), embeddingDimensions: 3,
        sourceCount: 1, chunkCount: prepared.chunks.length, sizeBytes: 100,
        indexConfigHash: h.indexPolicy?.createIndexConfigHash() ?? "compatible-index",
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      };
      h.repository.saveProject(project);
      h.repository.saveSources([prepared.source]);
      h.collections.set(project.collectionName, new Map(prepared.chunks.map(chunk => [chunk.chunkId, { ...chunk, embedding: [1, 0, 0] }])));
      return project;
    };
    return h;
  };
}
