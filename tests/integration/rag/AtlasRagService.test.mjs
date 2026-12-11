import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { createRagHarness, result } from "../../helpers/rag-harness.mjs";
import { deferred, until } from "../../helpers/async.mjs";

describe("AtlasRagService", () => {
  test("startup normalizes interrupted indexes and preserves runtime and project APIs", async t => {
    const h = createRagHarness(t);
    assert.deepEqual(h.calls[0], ["normalize"]);
    assert.equal(await h.service.initialize(), h.state.runtime);
    assert.equal(h.service.getRuntimeStatus(), h.state.runtime);
    assert.deepEqual(h.service.listProjects(), []);
    assert.deepEqual(h.service.listExternalDocuments(), []);
  });

  test("full indexing publishes progress and replaces the collection only after successful embedding", async t => {
    const h = createRagHarness(t);
    h.put("src/main.ts", "const value = 1;\n  console.log(value);\n");
    h.put("README.md", "# Project\nDocumentation");
    h.put("node_modules/skip.ts", "excluded");
    h.put("package-lock.json", "excluded");
    h.put("binary.ts", Buffer.from([65, 0, 66]));
    const progress = [];
    const project = await h.service.indexCurrentWorkspace(value => { progress.push(value); }, undefined, { mode: "full" });
    assert.equal(project.status, "ready");
    assert.equal(project.sourceCount, 2);
    assert.equal(project.embeddingDimensions, 3);
    assert.equal(h.collections.size, 1);
    assert.ok(h.calls.some(([name]) => name === "replaceCollection"));
    assert.deepEqual([...new Set(progress.map(value => value.phase))], ["scanning", "chunking", "embedding", "saving", "completed"]);
    const code = [...h.sources.values()].find(source => source.relativePath === "src/main.ts");
    const chunk = h.collections.get(project.collectionName).get(code.chunkIds[0]);
    assert.equal(chunk.startLine, 1);
    assert.equal(chunk.content.split("\n\n")[1], "const value = 1;\n  console.log(value);\n");
    assert.equal(h.watchers.length, 1);
    assert.equal(h.events.at(-1)[0].status, "ready");
  });

  test("incremental indexing embeds only changed files and removes deleted source chunks", async t => {
    const h = createRagHarness(t);
    const a = h.put("a.ts", "const a = 1;");
    const b = h.put("b.ts", "const b = 1;");
    const project = await h.service.indexSelectedFolder(h.root, undefined, undefined, { mode: "full" });
    const oldA = [...h.sources.values()].find(source => source.relativePath === "a.ts");
    const oldB = [...h.sources.values()].find(source => source.relativePath === "b.ts");
    h.calls.length = 0;
    h.put("a.ts", "const a = 2;");
    h.files.delete(b.fsPath);
    h.put("c.ts", "const c = 3;");
    const progress = [];
    const updated = await h.service.indexProject(project.projectId, value => { progress.push(value); });
    assert.equal(updated.sourceCount, 2);
    assert.equal(h.calls.filter(([name]) => name === "replaceCollection").length, 0);
    const deleted = h.calls.filter(([name]) => name === "deleteChunks").flatMap(call => call[2]);
    assert.ok(oldA.chunkIds.every(id => deleted.includes(id)));
    assert.ok(oldB.chunkIds.every(id => deleted.includes(id)));
    assert.equal(progress.at(-1).mode, "incremental");
    assert.equal(progress.at(-1).changedFiles, 2);
    assert.equal(progress.at(-1).deletedFiles, 1);
    assert.equal(h.files.has(a.fsPath), true);
  });

  test("unchanged incremental indexes skip embeddings and keep stable chunk identities", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const project = await h.service.indexCurrentWorkspace();
    const source = structuredClone([...h.sources.values()][0]);
    h.calls.length = 0;
    const progress = [];
    await h.service.indexProject(project.projectId, value => { progress.push(value); });
    assert.equal(h.calls.some(([name]) => name === "embed"), false);
    assert.deepEqual([...h.sources.values()][0].chunkIds, source.chunkIds);
    assert.equal(progress.at(-1).skippedFiles, 1);
  });

  test("embedding model or index-shape changes rebuild instead of reusing incompatible collections", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const project = await h.service.indexCurrentWorkspace();
    h.calls.length = 0;
    h.config.rag.chunkSize += 100;
    await h.service.indexProject(project.projectId);
    assert.equal(h.calls.filter(([name]) => name === "replaceCollection").length, 1);
    h.calls.length = 0;
    h.config.rag.embeddingModel = "another-model";
    const updated = await h.service.indexProject(project.projectId);
    assert.equal(updated.embeddingModel, "another-model");
    assert.ok(h.calls.some(([name]) => name === "replaceCollection"));
  });

  test("failed full rebuild preserves the previous collection and marks it outdated", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const previous = await h.service.indexCurrentWorkspace();
    const oldChunks = structuredClone([...h.collections.get(previous.collectionName)]);
    h.embeddingService.embedDocuments = async () => { throw new Error("Embedding failed"); };
    await assert.rejects(h.service.indexProject(previous.projectId, undefined, undefined, { mode: "full" }), /Embedding failed/);
    assert.deepEqual([...h.collections.get(previous.collectionName)], oldChunks);
    assert.equal(h.collections.size, 1);
    assert.equal(h.projects.get(previous.projectId).status, "outdated");
    assert.equal(h.projects.get(previous.projectId).errorMessage, "Embedding failed");
  });

  test("canceling a rebuild restores previous metadata and releases the indexing guard", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const previous = await h.service.indexCurrentWorkspace();
    const controller = new AbortController();
    h.put("b.ts", "const b = 2;");
    await assert.rejects(h.service.indexProject(previous.projectId, value => {
      if (value.phase === "scanning") { controller.abort(); }
    }, controller.signal, { mode: "full" }), { name: "AbortError" });
    assert.deepEqual(h.projects.get(previous.projectId), previous);
    assert.equal(h.collections.size, 1);
    await h.service.deleteAllProjectIndexes();
    assert.equal(h.projects.size, 0);
  });

  test("new failed and canceled indexes retain their distinct project statuses", async t => {
    const h = createRagHarness(t);
    const project = h.service.registerSelectedFolder(h.root);
    assert.equal(project.status, "not-indexed");
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.service.indexProject(project.projectId, undefined, controller.signal), { name: "AbortError" });
    assert.equal(h.projects.get(project.projectId).status, "not-indexed");
    await assert.rejects(h.service.indexProject(project.projectId), /Nenhum arquivo textual/);
    assert.equal(h.projects.get(project.projectId).status, "error");
  });

  test("project indexing blocks document import and bulk deletion until completion", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const document = h.put("guide.txt", "Additional documentation");
    const pending = deferred();
    h.embeddingService.embedDocuments = async () => pending.promise;
    const running = h.service.indexCurrentWorkspace();
    await until(() => h.projects.size > 0);
    await assert.rejects(h.service.addExternalDocuments([document]), /indexação do projeto/);
    await assert.rejects(h.service.deleteAllProjectIndexes(), /indexações em andamento/);
    pending.resolve([[1, 0, 0], [1, 0, 0]]);
    await running;
    await h.service.deleteAllProjectIndexes();
    assert.equal(h.projects.size, 0);
  });

  test("external imports use isolated collections, skip invalid files and preserve project sources", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const project = await h.service.indexCurrentWorkspace();
    const document = h.put(path.resolve("outside-workspace", "guide.txt"), "Useful documentation");
    const unsupported = h.put(path.resolve("outside-workspace", "archive.exe"), "invalid");
    const progress = [];
    const imported = await h.service.addExternalDocuments([document, unsupported], value => { progress.push(value); });
    assert.equal(imported.imported.length, 1);
    assert.equal(imported.skipped.length, 1);
    assert.equal(imported.documents.length, 1);
    assert.ok(progress.some(value => value.processedChunks > 0));
    const external = [...h.sources.values()].find(source => source.externalDocument);
    assert.notEqual(external.collectionName, project.collectionName);
    assert.equal(h.repository.listProjectSources(project.projectId).length, 1);
    assert.equal(h.collections.size, 2);
    await h.service.deleteProjectIndex(project.projectId);
    assert.equal(h.service.listExternalDocuments().length, 1);
    assert.equal(h.watchers[0].disposed, true);
  });

  test("document import errors clean newly written chunks and release cross-operation locks", async t => {
    const h = createRagHarness(t);
    const document = h.put(path.resolve("external", "guide.txt"), "Useful documentation");
    const originalUpsert = h.repository.upsertChunks;
    h.repository.upsertChunks = async (...args) => { await originalUpsert(...args); throw new Error("Storage failed"); };
    const imported = await h.service.addExternalDocuments([document]);
    assert.equal(imported.imported.length, 0);
    assert.equal(imported.skipped[0].reason, "Storage failed");
    assert.equal(h.sources.size, 0);
    assert.ok([...h.collections.values()].every(collection => collection.size === 0));
    h.repository.upsertChunks = originalUpsert;
    h.put("a.ts", "const a = 1;");
    assert.equal((await h.service.indexCurrentWorkspace()).status, "ready");
  });

  test("reimported documents replace stale chunks and deleting all documents preserves project data", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const project = await h.service.indexCurrentWorkspace();
    const uri = h.put(path.resolve("external", "guide.txt"), "Old document");
    await h.service.addExternalDocuments([uri]);
    const old = [...h.sources.values()].find(source => source.externalDocument);
    h.put(uri.fsPath, "New document");
    const imported = await h.service.addExternalDocuments([uri]);
    assert.equal(imported.documents.length, 1);
    assert.ok(h.calls.filter(([name]) => name === "deleteChunks").some(call => call[2].includes(old.chunkIds[0])));
    assert.deepEqual(await h.service.deleteAllExternalDocuments(), []);
    assert.equal(h.repository.listProjectSources(project.projectId).length, 1);
    assert.equal(h.collections.has(project.collectionName), true);
    await assert.rejects(h.service.deleteExternalDocument("missing"), /não encontrado/);
  });

  test("empty inputs and missing workspaces preserve their public results and errors", async t => {
    const h = createRagHarness(t);
    assert.deepEqual(await h.service.addExternalDocuments([]), { imported: [], skipped: [], documents: [] });
    h.vscode.workspace.workspaceFolders = undefined;
    await assert.rejects(h.service.indexCurrentWorkspace(), /Abra uma pasta/);
    await assert.rejects(h.service.addExternalDocuments([h.vscode.Uri.file("guide.txt")]), /Abra uma pasta/);
    await assert.rejects(h.service.deleteAllExternalDocuments(), /Abra uma pasta/);
    await assert.rejects(h.service.indexProject("missing"), /não encontrado/);
  });

  test("retrieval respects disabled RAG, empty queries and local/cloud authorization", async t => {
    const h = createRagHarness(t);
    const empty = { context: [], sources: [] };
    assert.deepEqual(await h.service.retrieveContext("  "), empty);
    h.config.rag.enabled = false;
    assert.deepEqual(await h.service.retrieveContext("query"), empty);
    h.config.rag.enabled = true;
    h.config.rag.allowLocalContext = false;
    assert.deepEqual(await h.service.retrieveContext("query"), empty);
    h.config.llms.selection.mode = "cloud";
    assert.deepEqual(await h.service.retrieveContext("query"), empty);
    assert.equal(h.calls.some(([name]) => name === "embed"), false);
  });

  test("retrieval combines descendant projects, deduplicates results and restores code line numbers", async t => {
    const h = createRagHarness(t);
    const project = { projectId: "p1", name: "app", rootPath: path.join(h.root.fsPath, "app"), collectionName: "app-index", status: "ready" };
    h.projects.set(project.projectId, project);
    h.put("app/src/example.ts", "  const value = 1;\n");
    const hit = result({ projectId: "p1", content: "const value = 1;" });
    h.queryResults.set("app-index", [[hit, { ...hit, distance: 0.5 }], [hit]]);
    const context = await h.service.retrieveContext(["query1", "query2"]);
    assert.equal(context.sources.length, 1);
    assert.equal(context.sources[0].relativePath, "app/src/example.ts");
    assert.match(context.context[0], /Código numerado:/);
    assert.match(context.context[0], /  const value = 1;/);
    assert.equal(context.sources[0].relevance, 0.8);
  });

  test("exact workspace indexes take precedence over descendant indexes", async t => {
    const h = createRagHarness(t);
    h.projects.set("root", { projectId: "root", rootPath: h.root.fsPath, collectionName: "root-index", status: "outdated" });
    h.projects.set("child", { projectId: "child", rootPath: path.join(h.root.fsPath, "child"), collectionName: "child-index", status: "ready" });
    await h.service.retrieveContext("query");
    assert.deepEqual(h.calls.filter(([name]) => name === "searchMany").map(call => call[1]), ["root-index"]);
  });

  test("result filters exclude active files, lockfiles and low relevance without losing valid context", async t => {
    const h = createRagHarness(t);
    h.projects.set("project-1", { projectId: "project-1", rootPath: h.root.fsPath, collectionName: "index", status: "ready" });
    h.config.rag.excludeActiveFile = true;
    h.queryResults.set("index", [[
      result({ chunkId: "active", relativePath: "active.ts" }),
      result({ chunkId: "lock", relativePath: "package-lock.json" }),
      result({ chunkId: "far", distance: 1.8 }),
      result({ chunkId: "good", relativePath: "valid.ts" }),
    ]]);
    const context = await h.service.retrieveContext("query", undefined, path.join(h.root.fsPath, "active.ts"));
    assert.deepEqual(context.sources.map(source => source.chunkId), ["good"]);
  });

  test("inconsistent code ranges are skipped while external search failures do not hide project hits", async t => {
    const h = createRagHarness(t);
    h.config.rag.includeExternalDocuments = true;
    h.projects.set("project-1", { projectId: "project-1", rootPath: h.root.fsPath, collectionName: "index", status: "ready" });
    h.sources.set("external", { sourceId: "external", projectId: "other", externalDocument: true, embeddingModel: h.config.rag.embeddingModel, collectionName: "external-index", chunkIds: [] });
    h.queryResults.set("index", [[result({ chunkId: "bad", endLine: 2 }), result({ chunkId: "good", relativePath: "other.ts" })]]);
    const search = h.repository.searchMany;
    h.repository.searchMany = async (name, ...args) => {
      if (name === "external-index") { throw new Error("External unavailable"); }
      return search(name, ...args);
    };
    const context = await h.service.retrieveContext("query");
    assert.deepEqual(context.sources.map(source => source.chunkId), ["good"]);
  });

  test("direct chunk storage and search preserve batches, vectors and cancellation", async t => {
    const h = createRagHarness(t);
    const chunks = Array.from({ length: 35 }, (_, index) => ({ ...result(), chunkId: `c${index}` }));
    await h.service.upsertChunks("test", chunks);
    assert.equal(h.collections.get("test").size, 35);
    assert.equal(h.calls.filter(([name]) => name === "embed").length, 3);
    h.queryResults.set("test", [[result()]]);
    assert.equal((await h.service.search("test", "query", 3)).length, 1);
    assert.equal(h.calls.find(([name]) => name === "search")[3], 3);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.service.upsertChunks("test", chunks, controller.signal), { name: "AbortError" });
  });

  test("watchers invalidate only eligible file changes and dispose when a project is removed", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    const project = await h.service.indexCurrentWorkspace();
    const watcher = h.watchers[0];
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "node_modules/skip.ts"));
    assert.equal(h.projects.get(project.projectId).status, "ready");
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    assert.equal(h.projects.get(project.projectId).status, "outdated");
    assert.equal(h.events.at(-1)[0].status, "outdated");
    await h.service.deleteProjectIndex(project.projectId);
    assert.equal(watcher.disposed, true);
  });

  test("automatic indexing debounces changes and asks before reindexing when configured", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    await h.service.indexCurrentWorkspace();
    h.config.rag.promptIndexOnChange = true;
    h.config.rag.autoIndexDebounceMs = 500;
    h.vscode.window.showInformationMessage = async message => { h.notifications.push(["info", message]); return "Reindexar"; };
    h.calls.length = 0;
    h.watchers[0].emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    h.watchers[0].emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    t.mock.timers.tick(499);
    assert.equal(h.calls.some(([name]) => name === "ensureReady"), false);
    t.mock.timers.tick(1);
    await until(() => h.notifications.some(([, message]) => message.includes("reindexação concluída")));
    assert.equal(h.calls.filter(([name]) => name === "ensureReady").length, 1);
    assert.equal(h.notifications.filter(([, message]) => message.includes("Deseja reindexar?")).length, 1);
  });

  test("bulk deletion continues after a failed project and reports partial failure", async t => {
    const h = createRagHarness(t);
    const first = h.service.registerSelectedFolder(h.vscode.Uri.joinPath(h.root, "one"));
    const second = h.service.registerSelectedFolder(h.vscode.Uri.joinPath(h.root, "two"));
    const remove = h.repository.deleteProject;
    h.repository.deleteProject = async id => {
      if (id === first.projectId) { throw new Error("Busy"); }
      return remove(id);
    };
    await assert.rejects(h.service.deleteAllProjectIndexes(), /one: Busy/);
    assert.equal(h.projects.has(first.projectId), true);
    assert.equal(h.projects.has(second.projectId), false);
    assert.equal(h.events.at(-1).length, 1);
  });

  test("canceling incremental preparation preserves the old sources and permits retry", async t => {
    const h = createRagHarness(t);
    h.put("a.ts", "const a = 1;");
    h.put("b.ts", "const b = 1;");
    const previous = await h.service.indexCurrentWorkspace();
    const oldSources = structuredClone([...h.sources]);
    h.put("a.ts", "const a = 2;");
    const controller = new AbortController();
    await assert.rejects(h.service.indexProject(previous.projectId, value => {
      if (value.phase === "chunking") { controller.abort(); }
    }, controller.signal), { name: "AbortError" });
    assert.deepEqual(h.projects.get(previous.projectId), previous);
    assert.deepEqual([...h.sources], oldSources);
    assert.equal((await h.service.indexProject(previous.projectId)).status, "ready");
  });

  test("canceling a document replacement removes new chunks and retains the previous document", async t => {
    const h = createRagHarness(t);
    const uri = h.put(path.resolve("external", "guide.txt"), "Previous documentation");
    await h.service.addExternalDocuments([uri]);
    const previous = structuredClone([...h.sources.values()][0]);
    const oldChunks = structuredClone([...h.collections.get(previous.collectionName)]);
    h.put(uri.fsPath, "Updated documentation");
    const controller = new AbortController();
    await assert.rejects(h.service.addExternalDocuments([uri], value => {
      if (value.processedChunks > 0) { controller.abort(); }
    }, controller.signal), { name: "AbortError" });
    assert.deepEqual([...h.sources.values()][0], previous);
    assert.deepEqual([...h.collections.get(previous.collectionName)], oldChunks);
    h.put("a.ts", "const a = 1;");
    assert.equal((await h.service.indexCurrentWorkspace()).status, "ready");
  });

  test("aborting retrieval during embedding prevents database queries", async t => {
    const h = createRagHarness(t);
    h.projects.set("p1", { projectId: "p1", rootPath: h.root.fsPath, collectionName: "index", status: "ready" });
    const controller = new AbortController();
    h.embeddingService.embedDocuments = async () => { controller.abort(); return [[1, 0, 0]]; };
    await assert.rejects(h.service.retrieveContext("query", controller.signal), { name: "AbortError" });
    assert.equal(h.calls.some(([name]) => name === "searchMany"), false);
  });

  for (const mode of ["full", "incremental"]) {
    test(`canceling ${mode} embeddings preserves the published index through the public API`, async t => {
      const h = createRagHarness(t);
      h.put("a.ts", "const original = 1;");
      const previous = await h.service.indexCurrentWorkspace();
      const sources = structuredClone([...h.sources]);
      const chunks = structuredClone([...h.collections.get(previous.collectionName)]);
      h.put("a.ts", "const replacement = 2;");
      const controller = new AbortController();
      const embed = h.embeddingService.embedDocuments;
      h.embeddingService.embedDocuments = async texts => {
        controller.abort();
        return texts.map(() => [0, 1, 0]);
      };
      await assert.rejects(h.service.indexProject(previous.projectId, undefined, controller.signal, { mode }), { name: "AbortError" });
      assert.deepEqual(h.projects.get(previous.projectId), previous);
      assert.deepEqual([...h.sources], sources);
      assert.deepEqual([...h.collections.get(previous.collectionName)], chunks);
      h.embeddingService.embedDocuments = embed;
      assert.equal((await h.service.indexProject(previous.projectId, undefined, undefined, { mode })).status, "ready");
    });
  }

  test("disposing the service cancels pending reindex timers and stops the runtime", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = createRagHarness(t);
    const uri = h.put("a.ts", "const a = 1;");
    await h.service.indexCurrentWorkspace();
    h.config.rag.autoIndex = true;
    h.calls.length = 0;
    h.watchers[0].emit("change", uri);
    h.service.dispose();
    t.mock.timers.tick(10000);
    assert.equal(h.calls.some(([name]) => name === "ensureReady"), false);
    assert.ok(h.calls.some(([name]) => name === "stop"));
    assert.equal(h.watchers[0].disposed, true);
  });
});
