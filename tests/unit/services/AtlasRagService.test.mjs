import assert from "node:assert/strict";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createRagFacadeUnitEnvironment as create } from "../../helpers/rag-facade-unit-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

const callsTo = (h, module, method) => h.calls.filter(call => call.module === module && call.method === method);
const indexingResult = { projectId: "indexed", status: "ready" };

describe("AtlasRagService unit", () => {
  test("composes isolated collaborators with shared state and normalizes interrupted indexes before refreshing watchers", t => {
    const h = create(t); const c = h.children; const a = h.constructed;
    assert.equal(Object.keys(c).length, 10);
    assert.deepEqual(a.AtlasRagIndexPolicy, [h.configManager, h.embeddingService, h.repository]);
    assert.deepEqual(a.AtlasRagChunkStore, [h.embeddingService, h.repository]);
    assert.deepEqual(a.AtlasRagDocumentIndexer.slice(0, 5), [h.configManager, h.embeddingService, h.repository, c.AtlasRagIndexingState, c.AtlasRagChunkStore]);
    assert.deepEqual(a.AtlasRagProjectIndexer.slice(0, 7), [h.embeddingService, h.repository, c.AtlasRagIndexingState, c.AtlasRagFileService, c.AtlasRagIndexPolicy, c.AtlasRagIncrementalIndexer, a.AtlasRagIncrementalIndexer[5]]);
    assert.deepEqual(a.AtlasRagRetrievalService, [h.configManager, h.embeddingService, h.repository, c.AtlasRagChunkStore, c.AtlasRagResultSelector]);
    assert.deepEqual(h.calls.map(call => [call.module, call.method]), [["repository", "normalizeInterruptedIndexes"], ["AtlasRagProjectWatcher", "refreshProjectWatchers"]]);
  });

  test("initialize awaits runtime readiness before reading its current status", async t => {
    const h = create(t); const gate = deferred(); h.ready = () => gate.promise; h.calls.length = 0;
    const task = h.service.initialize(); assert.deepEqual(h.calls.map(call => call.method), ["ensureReady"]);
    gate.resolve(); assert.equal(await task, h.runtime); assert.deepEqual(h.calls.map(call => call.method), ["ensureReady", "getStatus"]);
  });

  test("runtime initialization errors propagate without returning a stale status", async t => {
    const h = create(t); const error = new Error("Runtime unavailable"); h.ready = async () => { throw error; }; h.calls.length = 0;
    await assert.rejects(h.service.initialize(), candidate => candidate === error); assert.equal(callsTo(h, "chroma", "getStatus").length, 0);
  });

  test("runtime/project reads delegate without starting indexing or initialization", t => {
    const h = create(t); const project = h.project("one"); h.calls.length = 0;
    assert.equal(h.service.getRuntimeStatus(), h.runtime); assert.deepEqual(h.service.listProjects(), [project]);
    assert.deepEqual(h.calls.map(call => call.method), ["getStatus"]);
  });

  const forwarding = [
    ["listExternalDocuments", "AtlasRagDocumentIndexer", "listExternalDocuments", () => [], [{ sourceId: "external" }]],
    ["addExternalDocuments", "AtlasRagDocumentIndexer", "addExternalDocuments", h => [[h.root], () => {}, new AbortController().signal], { documents: [], imported: [], skipped: [] }],
    ["deleteExternalDocument", "AtlasRagDocumentIndexer", "deleteExternalDocument", () => ["source-id"], []],
    ["deleteAllExternalDocuments", "AtlasRagDocumentIndexer", "deleteAllExternalDocuments", () => [], []],
    ["upsertChunks", "AtlasRagChunkStore", "upsertChunks", () => ["collection", [{ chunkId: "one" }], new AbortController().signal], undefined],
    ["search", "AtlasRagRetrievalService", "search", () => ["collection", "query", 7, new AbortController().signal], [{ chunkId: "found" }]],
    ["retrieveContext", "AtlasRagRetrievalService", "retrieveContext", () => [["first", "second"], new AbortController().signal, "active.ts"], { context: ["Found"], sources: [] }],
  ];
  for (const [method, module, childMethod, argumentsFor, result] of forwarding) {
    test(`${method} preserves collaborator arguments and results`, async t => {
      const h = create(t); h.results[`${module}.${childMethod}`] = result; h.calls.length = 0; const args = argumentsFor(h);
      assert.equal(await h.service[method](...args), result);
      assert.deepEqual(h.calls, [{ module, method: childMethod, args }]);
    });
  }

  for (const [method, module, childMethod, argumentsFor] of forwarding.filter(([method]) => ["addExternalDocuments", "upsertChunks", "retrieveContext"].includes(method))) {
    test(`${method} propagates collaborator failures without retrying or altering them`, async t => {
      const h = create(t); const error = new Error(`${method} failed`); h.handlers[`${module}.${childMethod}`] = () => Promise.reject(error); h.calls.length = 0;
      await assert.rejects(h.service[method](...argumentsFor(h)), candidate => candidate === error); assert.equal(h.calls.length, 1);
    });
  }

  test("indexCurrentWorkspace forwards the workspace name, options, callback and signal", async t => {
    const h = create(t); const progress = () => {}; const signal = new AbortController().signal; const options = { mode: "full" };
    h.results["AtlasRagProjectIndexer.indexFolder"] = indexingResult; h.calls.length = 0;
    assert.equal(await h.service.indexCurrentWorkspace(progress, signal, options), indexingResult);
    assert.deepEqual(h.calls, [{ module: "AtlasRagProjectIndexer", method: "indexFolder", args: [h.root, "Fixture workspace", progress, signal, options] }]);
  });

  test("workspace indexing chooses the active editor's workspace when available", async t => {
    const h = create(t); h.activeFolder = { uri: h.vscode.Uri.file(path.join(h.root.fsPath, "other")), name: "Active workspace" };
    h.vscode.window.activeTextEditor = { document: { uri: h.root } }; await h.service.indexCurrentWorkspace();
    assert.equal(h.calls.at(-1).args[0], h.activeFolder.uri); assert.equal(h.calls.at(-1).args[1], "Active workspace");
  });

  test("indexing without any workspace fails before invoking the indexer", async t => {
    const h = create(t); h.vscode.workspace.workspaceFolders = []; h.calls.length = 0;
    await assert.rejects(h.service.indexCurrentWorkspace(), /Abra uma pasta ou workspace/); assert.deepEqual(h.calls, []);
  });

  test("folder indexing derives its name and forwards progress, signal and options", async t => {
    const h = create(t); const uri = h.vscode.Uri.file(path.join(h.root.fsPath, "folder 🧠")); const progress = () => {}; const signal = new AbortController().signal; const options = { mode: "incremental" };
    h.results["AtlasRagProjectIndexer.indexFolder"] = indexingResult;
    assert.equal(await h.service.indexSelectedFolder(uri, progress, signal, options), indexingResult);
    assert.deepEqual(h.calls.at(-1).args, [uri, "folder 🧠", progress, signal, options]);
  });

  test("invalid unnamed folders fail before registration or indexing", async t => {
    const h = create(t); const uri = { fsPath: "" }; h.calls.length = 0;
    await assert.rejects(h.service.indexSelectedFolder(uri), /nome válido/); assert.throws(() => h.service.registerSelectedFolder(uri), /nome válido/);
    assert.deepEqual(h.calls, []); assert.equal(h.projects.size, 0);
  });

  test("project indexing resolves the registered path/name and preserves all execution options", async t => {
    const h = create(t); const project = h.project("registered"); const progress = () => {}; const signal = new AbortController().signal; const options = { mode: "full" };
    h.results["AtlasRagProjectIndexer.indexFolder"] = indexingResult;
    assert.equal(await h.service.indexProject(project.projectId, progress, signal, options), indexingResult);
    const args = h.calls.at(-1).args; assert.equal(args[0].fsPath, project.rootPath); assert.deepEqual(args.slice(1), [project.name, progress, signal, options]);
  });

  test("an unknown project ID fails before invoking the indexer", async t => {
    const h = create(t); h.calls.length = 0; await assert.rejects(h.service.indexProject("missing"), /Projeto RAG não encontrado/); assert.deepEqual(h.calls, []);
  });

  test("registration saves a stable unindexed project without starting the runtime or embedding", t => {
    const h = create(t); h.listen(); const project = h.service.registerSelectedFolder(h.root);
    assert.match(project.projectId, /^[a-f0-9]{24}$/); assert.equal(project.collectionName, `atlas_${project.projectId}`);
    assert.deepEqual({ ...project, projectId: "id", collectionName: "collection" }, {
      projectId: "id", collectionName: "collection", name: path.basename(h.root.fsPath), rootPath: h.root.fsPath, status: "not-indexed",
      embeddingModel: "fixture-embedding", embeddingDimensions: 0, sourceCount: 0, chunkCount: 0, sizeBytes: 0,
      createdAt: "2023-11-14T22:13:20.000Z", updatedAt: "2023-11-14T22:13:20.000Z",
    });
    assert.deepEqual(h.events, [[project]]); assert.equal(callsTo(h, "chroma", "ensureReady").length, 0);
  });

  test("re-registering an existing project preserves its index identity, timestamps and metadata", t => {
    const h = create(t); const original = h.service.registerSelectedFolder(h.root);
    const existing = { ...original, status: "ready", chunkCount: 99, embeddingDimensions: 384, updatedAt: "2020-01-01", extra: "keep" }; h.projects.set(existing.projectId, existing);
    assert.deepEqual(h.service.registerSelectedFolder(h.root), existing);
    assert.equal(h.projects.size, 1);
  });

  test("lifecycle callbacks initialize the facade, refresh shared watchers and emit current projects", async t => {
    const h = create(t); h.listen(); const lifecycle = h.constructed.AtlasRagIncrementalIndexer[5];
    assert.equal(await lifecycle.initialize(), h.runtime); assert.equal(await h.constructed.AtlasRagDocumentIndexer[5](), h.runtime);
    const refreshes = callsTo(h, "AtlasRagProjectWatcher", "refreshProjectWatchers").length; lifecycle.refreshProjectWatchers();
    assert.equal(callsTo(h, "AtlasRagProjectWatcher", "refreshProjectWatchers").length, refreshes + 1);
    const project = h.project("changed"); lifecycle.emitProjectsChanged(); assert.deepEqual(h.events.at(-1), [project]);
  });

  test("the watcher callback routes indexing through the facade's folder-name resolution", async t => {
    const h = create(t); const progress = () => {}; const signal = new AbortController().signal; const options = { mode: "incremental" };
    h.results["AtlasRagProjectIndexer.indexFolder"] = indexingResult;
    assert.equal(await h.constructed.AtlasRagProjectWatcher[5](h.root, progress, signal, options), indexingResult);
    assert.deepEqual(h.calls.at(-1).args, [h.root, path.basename(h.root.fsPath), progress, signal, options]);
  });

  test("marking all projects outdated updates only ready projects and emits one fresh snapshot", t => {
    const h = create(t); h.project("ready-a"); h.project("ready-b"); h.project("running", "indexing"); h.project("old", "outdated"); h.listen(); h.calls.length = 0;
    h.service.markAllProjectsOutdated("Settings changed");
    assert.deepEqual(callsTo(h, "repository", "updateProjectStatus").map(call => call.args), [["ready-a", "outdated", "Settings changed"], ["ready-b", "outdated", "Settings changed"]]);
    assert.equal(h.events.length, 1); assert.equal(h.events[0].find(project => project.projectId === "running").status, "indexing");
  });

  test("marking an empty/already outdated catalog does not emit redundant notifications", t => {
    const h = create(t); h.listen(); h.service.markAllProjectsOutdated("reason"); h.project("old", "outdated"); h.service.markAllProjectsOutdated("reason"); assert.deepEqual(h.events, []);
  });

  test("replacing the change listener sends future updates only to the new listener", t => {
    const h = create(t); const old = []; const next = []; h.service.onProjectsChanged(value => old.push(value)); h.service.onProjectsChanged(value => next.push(value));
    assert.deepEqual(next, []); h.service.registerSelectedFolder(h.root); assert.deepEqual(old, []); assert.equal(next.length, 1);
  });

  test("single-project deletion disposes its watcher and notifies only after repository deletion succeeds", async t => {
    const h = create(t); h.project("one"); h.listen(); const gate = deferred(); h.beforeDelete = () => gate.promise; h.calls.length = 0;
    const task = h.service.deleteProjectIndex("one"); assert.equal(callsTo(h, "AtlasRagProjectWatcher", "disposeProjectWatcher").length, 0); assert.deepEqual(h.events, []);
    gate.resolve(); await task; assert.deepEqual(h.events, [[]]);
    assert.deepEqual(h.calls.map(call => [call.module, call.method]), [["repository", "deleteProject"], ["AtlasRagProjectWatcher", "disposeProjectWatcher"]]);
  });

  test("failed project deletion preserves its watcher and does not emit a success notification", async t => {
    const h = create(t); h.project("one"); h.listen(); const error = new Error("Delete failed"); h.deleteErrors.set("one", error); h.calls.length = 0;
    await assert.rejects(h.service.deleteProjectIndex("one"), candidate => candidate === error);
    assert.equal(callsTo(h, "AtlasRagProjectWatcher", "disposeProjectWatcher").length, 0); assert.deepEqual(h.events, []); assert.equal(h.projects.size, 1);
  });

  for (const field of ["activeProjectIndexingOperations", "activeExternalIndexingOperations"]) {
    test(`bulk removal is blocked while ${field} is positive`, async t => {
      const h = create(t); h.project("one"); h.children.AtlasRagIndexingState[field] = 1; h.calls.length = 0;
      await assert.rejects(h.service.deleteAllProjectIndexes(), /Aguarde as indexações/); assert.deepEqual(h.calls, []); assert.equal(h.projects.size, 1);
    });
  }

  test("bulk deletion is sequential and emits a single final catalog", async t => {
    const h = create(t); h.project("one"); h.project("two"); h.listen(); const gate = deferred(); h.beforeDelete = id => id === "one" ? gate.promise : undefined; h.calls.length = 0;
    const task = h.service.deleteAllProjectIndexes(); await until(() => callsTo(h, "repository", "deleteProject").length === 1);
    assert.deepEqual(h.events, []); gate.resolve(); await task;
    assert.deepEqual(h.calls.map(call => [call.module, call.method, call.args[0]]), [
      ["repository", "deleteProject", "one"], ["AtlasRagProjectWatcher", "disposeProjectWatcher", "one"],
      ["repository", "deleteProject", "two"], ["AtlasRagProjectWatcher", "disposeProjectWatcher", "two"],
    ]); assert.deepEqual(h.events, [[]]);
  });

  test("bulk deletion continues after failures, preserves failed watchers and reports the remaining catalog", async t => {
    const h = create(t); h.project("bad"); h.project("good"); h.listen(); h.deleteErrors.set("bad", new Error("Locked")); h.calls.length = 0;
    await assert.rejects(h.service.deleteAllProjectIndexes(), /1 projeto: Project bad: Locked/);
    assert.deepEqual(callsTo(h, "repository", "deleteProject").map(call => call.args[0]), ["bad", "good"]);
    assert.deepEqual(callsTo(h, "AtlasRagProjectWatcher", "disposeProjectWatcher").map(call => call.args[0]), ["good"]);
    assert.deepEqual(h.events[0].map(project => project.projectId), ["bad"]);
  });

  test("multiple bulk failures retain each project name and a fallback for non-Error failures", async t => {
    const h = create(t); h.project("one"); h.project("two"); h.deleteErrors.set("one", new Error("Locked")); h.deleteErrors.set("two", "unknown failure");
    await assert.rejects(h.service.deleteAllProjectIndexes(), /2 projetos: Project one: Locked \| Project two: Falha desconhecida/);
  });

  test("disposing releases filesystem watchers and stops the runtime", t => {
    const h = create(t); h.calls.length = 0; h.service.dispose();
    assert.deepEqual(h.calls.map(call => [call.module, call.method]), [["AtlasRagProjectWatcher", "dispose"], ["chroma", "stop"]]);
  });

  test("runtime shutdown is still attempted when disposing a watcher throws", t => {
    const h = create(t); const error = new Error("Watcher disposal failed"); h.handlers["AtlasRagProjectWatcher.dispose"] = () => { throw error; }; h.calls.length = 0;
    assert.throws(() => h.service.dispose(), candidate => candidate === error); assert.equal(callsTo(h, "chroma", "stop").length, 1);
  });
});
