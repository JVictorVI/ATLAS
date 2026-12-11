import * as path from "node:path";
import { createChatEnvironment } from "./chat-environment.mjs";

export function createRagEnvironment(t, initialProjects = []) {
  const h = createChatEnvironment();
  const root = h.vscode.workspace.workspaceFolders[0].uri;
  h.vscode.workspace.workspaceFolders[0].name = "workspace";
  h.config.rag.autoIndex = false;
  const files = new Map();
  const projects = new Map(initialProjects.map(project => [project.projectId, structuredClone(project)]));
  const sources = new Map();
  const collections = new Map();
  const calls = [];
  const events = [];
  const watchers = [];
  const queryResults = new Map();
  const logs = [];
  for (const name of ["log", "warn", "error", "group", "groupEnd", "groupCollapsed"]) {
    t.mock.method(console, name, (...args) => { logs.push([name, ...args]); });
  }
  const copy = value => value === undefined ? undefined : structuredClone(value);
  const documents = projectId => [...sources.values()]
    .filter(source => source.externalDocument && (!projectId || source.projectId === projectId))
    .map(source => ({ sourceId: source.sourceId, projectId: source.projectId, name: source.displayName, absolutePath: source.absolutePath, chunkCount: source.chunkIds.length }));
  const repository = {
    normalizeInterruptedIndexes: () => { calls.push(["normalize"]); },
    listProjects: () => copy([...projects.values()]),
    getProject: id => copy(projects.get(id) ?? null),
    saveProject: project => { projects.set(project.projectId, copy(project)); },
    updateProjectStatus: (id, status, errorMessage) => {
      const project = projects.get(id);
      if (!project) { return null; }
      Object.assign(project, { status, errorMessage });
      return copy(project);
    },
    getSource: id => copy(sources.get(id) ?? null),
    listProjectSources: id => copy([...sources.values()].filter(source => source.projectId === id && !source.externalDocument)),
    replaceProjectSources: (id, next) => {
      for (const [key, source] of sources) {
        if (source.projectId === id && !source.externalDocument) { sources.delete(key); }
      }
      for (const source of next) { sources.set(source.sourceId, copy(source)); }
    },
    saveSources: next => { for (const source of next) { sources.set(source.sourceId, copy(source)); } },
    listExternalDocuments: id => copy(documents(id)),
    listExternalSources: (id, model) => copy([...sources.values()].filter(source => source.externalDocument && (!id || source.projectId === id) && (!model || source.embeddingModel === model))),
    deleteSourceFromManifest: id => { const previous = sources.get(id); sources.delete(id); return copy(previous); },
    deleteExternalSourcesFromManifest: id => {
      const deleted = [...sources.values()].filter(source => source.projectId === id && source.externalDocument);
      for (const source of deleted) { sources.delete(source.sourceId); }
      return copy(deleted);
    },
    collectionExists: async name => collections.has(name),
    upsertChunks: async (name, chunks) => {
      calls.push(["upsert", name, copy(chunks)]);
      if (!collections.has(name)) { collections.set(name, new Map()); }
      for (const chunk of chunks) { collections.get(name).set(chunk.chunkId, copy(chunk)); }
    },
    deleteChunks: async (name, ids) => {
      calls.push(["deleteChunks", name, [...ids]]);
      for (const id of ids) { collections.get(name)?.delete(id); }
    },
    replaceCollection: async (staging, target) => {
      calls.push(["replaceCollection", staging, target]);
      collections.set(target, collections.get(staging) ?? new Map());
      collections.delete(staging);
    },
    deleteCollection: async name => { calls.push(["deleteCollection", name]); collections.delete(name); },
    deleteSource: async (name, id) => {
      calls.push(["deleteSource", name, id]);
      for (const [key, chunk] of collections.get(name) ?? []) {
        if (chunk.sourceId === id) { collections.get(name).delete(key); }
      }
    },
    deleteProject: async id => {
      calls.push(["deleteProject", id]);
      collections.delete(projects.get(id)?.collectionName);
      projects.delete(id);
      for (const [key, source] of sources) {
        if (source.projectId === id && !source.externalDocument) { sources.delete(key); }
      }
    },
    search: async (name, embedding, topK) => { calls.push(["search", name, embedding, topK]); return queryResults.get(name)?.[0] ?? []; },
    searchMany: async (name, embeddings, topK) => {
      calls.push(["searchMany", name, copy(embeddings), topK]);
      return embeddings.map((_, index) => copy(queryResults.get(name)?.[index] ?? []));
    },
  };
  const embeddingService = {
    getModelId: () => h.config.rag.embeddingModel,
    embedDocuments: async (texts, signal) => { calls.push(["embed", [...texts], signal]); return texts.map(() => [1, 0, 0]); },
    embedQuery: async (query, signal) => { calls.push(["embedQuery", query, signal]); return [1, 0, 0]; },
  };
  const chromaService = {
    ensureReady: async () => { calls.push(["ensureReady"]); },
    getStatus: () => h.state.runtime,
    stop: () => { calls.push(["stop"]); },
  };
  h.vscode.workspace.fs.readFile = async uri => {
    const file = files.get(uri.fsPath);
    if (!file) { throw new Error(`Missing fixture: ${uri.fsPath}`); }
    return Buffer.from(file.bytes);
  };
  h.vscode.workspace.fs.stat = async uri => {
    const file = files.get(uri.fsPath);
    if (!file) { throw new Error(`Missing fixture: ${uri.fsPath}`); }
    return { size: file.bytes.length, mtime: file.mtime };
  };
  h.vscode.workspace.findFiles = async pattern => [...files.keys()]
    .filter(file => file.startsWith(pattern.base.fsPath + path.sep))
    .map(file => h.vscode.Uri.file(file));
  h.vscode.workspace.asRelativePath = uri => path.relative(root.fsPath, uri.fsPath).replaceAll("\\", "/");
  h.vscode.workspace.createFileSystemWatcher = pattern => {
    const handlers = {};
    const watcher = {
      pattern, disposed: false,
      onDidCreate: callback => { handlers.create = callback; },
      onDidChange: callback => { handlers.change = callback; },
      onDidDelete: callback => { handlers.delete = callback; },
      emit: (event, uri) => handlers[event](uri),
      dispose: () => { watcher.disposed = true; },
    };
    watchers.push(watcher);
    return watcher;
  };
  return {
    ...h, root, repository, embeddingService, chromaService,
    files, projects, sources, collections, calls, events, watchers, queryResults, logs,
    put(relativePath, text, mtime = 1700000000000) {
      const uri = h.vscode.Uri.file(path.isAbsolute(relativePath) ? relativePath : path.join(root.fsPath, relativePath));
      files.set(uri.fsPath, { bytes: Buffer.from(text), mtime });
      return uri;
    },
  };
}

export function result(overrides = {}) {
  return {
    chunkId: "chunk-1", sourceId: "source-1", projectId: "project-1",
    relativePath: "src/example.ts", sourceType: "code", language: "typescript",
    content: "const value = 1;", distance: 0.2, startLine: 1, endLine: 1,
    ...overrides,
  };
}
