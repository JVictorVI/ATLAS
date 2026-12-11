import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { ragModuleHarness } from "../../../helpers/rag-module-harness.mjs";

const create = await ragModuleHarness("AtlasRagDocumentIndexer");
const external = (h, name, content) => h.put(path.resolve("external-documents", name), content);

describe("AtlasRagDocumentIndexer", () => {
  test("empty imports list existing documents without initializing storage", async t => {
    const h = create(t);
    assert.deepEqual(await h.controller.addExternalDocuments([]), { documents: [], imported: [], skipped: [] });
    assert.equal(h.calls.some(([name]) => name === "ensureReady" || name === "embed"), false);
    const release = h.indexingState.acquireIndexingSlot("project");
    release();
  });

  test("invalid documents are skipped individually while valid documents still import", async t => {
    const h = create(t);
    h.config.rag.externalDocumentMaxFileSizeBytes = 64;
    const files = [external(h, "empty.txt", ""), external(h, "large.txt", "x".repeat(128)), external(h, "archive.exe", "data"), external(h, "valid.txt", "Useful text")];
    const progress = [];
    const imported = await h.controller.addExternalDocuments(files, value => { progress.push(value); });
    assert.equal(imported.imported.length, 1);
    assert.equal(imported.imported[0].name, "valid.txt");
    assert.equal(imported.skipped.length, 3);
    assert.ok(imported.skipped.some(item => /vazio/.test(item.reason)));
    assert.ok(imported.skipped.some(item => /maior que o limite/.test(item.reason)));
    assert.ok(imported.skipped.some(item => /nao suportado/.test(item.reason)));
    assert.equal(progress.at(-1).processedFiles, 4);
  });

  test("changing the embedding model migrates a document into its new collection", async t => {
    const h = create(t);
    const file = external(h, "guide.txt", "Useful documentation");
    await h.controller.addExternalDocuments([file]);
    const old = structuredClone([...h.sources.values()][0]);
    h.config.rag.embeddingModel = "replacement-model";
    const imported = await h.controller.addExternalDocuments([file]);
    const updated = h.sources.get(old.sourceId);
    assert.equal(imported.imported.length, 1);
    assert.equal(updated.embeddingModel, "replacement-model");
    assert.notEqual(updated.collectionName, old.collectionName);
    assert.equal(h.collections.get(old.collectionName).size, 0);
    assert.ok(h.collections.get(updated.collectionName).size > 0);
  });

  test("source-manifest failure removes replacement chunks and retains the previous document", async t => {
    const h = create(t);
    const file = external(h, "guide.txt", "Previous document");
    await h.controller.addExternalDocuments([file]);
    const previous = structuredClone([...h.sources.values()][0]);
    const oldChunks = structuredClone([...h.collections.get(previous.collectionName)]);
    h.put(file.fsPath, "Replacement document");
    h.repository.saveSources = () => { throw new Error("Manifest cannot be saved"); };
    const imported = await h.controller.addExternalDocuments([file]);
    assert.equal(imported.skipped[0].reason, "Manifest cannot be saved");
    assert.equal(imported.imported.length, 0);
    assert.deepEqual(h.sources.get(previous.sourceId), previous);
    assert.deepEqual([...h.collections.get(previous.collectionName)], oldChunks);
  });

  test("document deletion cannot remove a project code source", async t => {
    const h = create(t);
    h.sources.set("code-source", { sourceId: "code-source", projectId: "p1", externalDocument: false, chunkIds: ["keep"] });
    await assert.rejects(h.controller.deleteExternalDocument("code-source"), /não encontrado/);
    assert.equal(h.sources.has("code-source"), true);
    assert.equal(h.calls.some(([name]) => name === "deleteSource"), false);
  });

  test("bulk deletion and document listing respect the active workspace boundary", async t => {
    const h = create(t);
    await h.controller.addExternalDocuments([external(h, "guide.txt", "Workspace document")]);
    h.sources.set("other-document", { sourceId: "other-document", projectId: "other-workspace", externalDocument: true, collectionName: "other-collection", displayName: "Other", chunkIds: ["other-chunk"] });
    h.collections.set("other-collection", new Map([["other-chunk", {}]]));
    assert.equal(h.controller.listExternalDocuments().length, 1);
    const folders = h.vscode.workspace.workspaceFolders;
    h.vscode.workspace.workspaceFolders = [];
    assert.equal(h.controller.listExternalDocuments().length, 2);
    h.vscode.workspace.workspaceFolders = folders;
    assert.deepEqual(await h.controller.deleteAllExternalDocuments(), []);
    assert.equal(h.sources.has("other-document"), true);
    assert.equal(h.collections.get("other-collection").size, 1);
  });

  test("canceling between documents preserves completed imports and releases the operation slot", async t => {
    const h = create(t);
    const controller = new AbortController();
    const files = [external(h, "first.txt", "First document"), external(h, "second.txt", "Second document")];
    await assert.rejects(h.controller.addExternalDocuments(files, progress => {
      if (progress.processedFiles === 1) { controller.abort(); }
    }, controller.signal), { name: "AbortError" });
    assert.deepEqual(h.controller.listExternalDocuments().map(item => item.name), ["first.txt"]);
    const release = h.indexingState.acquireIndexingSlot("project");
    release();
  });
});
