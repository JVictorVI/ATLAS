import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";
import { createChromaEnvironment } from "../../helpers/chroma-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasRagRepository } = (await loadTypeScript("src/repository/AtlasRagRepository.ts"))({});
function create(t) {
  const storage = createStorageEnvironment(t);
  const h = createChromaEnvironment();
  return { ...storage, ...h, repository: new AtlasRagRepository(storage.context, h.service) };
}
const project = (id, status = "ready") => ({ projectId: id, name: id, rootPath: `/project/${id}`, collectionName: `index-${id}`, status, createdAt: "2026-01-01", updatedAt: "2026-01-01" });
const source = (id, projectId, extra = {}) => ({ sourceId: id, projectId, type: "code", relativePath: `${id}.ts`, chunkIds: [`chunk-${id}`], sizeBytes: 10, modifiedAt: "2026-01-01", ...extra });

describe("AtlasRagRepository", () => {
  test("manifest updates persist projects without sharing mutable loaded objects", t => {
    const h = create(t);
    h.repository.saveProject(project("one"));
    h.repository.saveProject(project("two"));
    h.repository.getProject("one").name = "Unsaved";
    assert.equal(h.repository.getProject("one").name, "one");
    h.repository.updateProjectStatus("one", "outdated", "Changed");
    assert.equal(h.repository.getProject("one").errorMessage, "Changed");
    assert.equal(h.repository.listProjects().length, 2);
    assert.equal(JSON.parse(h.read("storage/rag/index-manifest.json")).projects.length, 2);
  });

  test("interrupted indexing and old metadata versions are marked outdated without losing sources", t => {
    const h = create(t);
    h.write("storage/rag/index-manifest.json", JSON.stringify({ version: "1.0.0", projects: [project("interrupted", "indexing"), project("old"), project("failed", "error")], sources: [source("keep", "old")] }));
    h.repository.normalizeInterruptedIndexes();
    assert.equal(h.repository.getProject("interrupted").status, "outdated");
    assert.equal(h.repository.getProject("old").status, "outdated");
    assert.equal(h.repository.getProject("failed").status, "error");
    assert.equal(h.repository.getSource("keep").sourceId, "keep");
    assert.equal(JSON.parse(h.read("storage/rag/index-manifest.json")).version, "1.1.0");
  });

  test("replacing code sources retains external documents and unrelated projects", t => {
    const h = create(t);
    h.repository.saveSources([source("old", "p1"), source("external", "p1", { externalDocument: true }), source("other", "p2")]);
    h.repository.replaceProjectSources("p1", [source("new", "p1")]);
    assert.equal(h.repository.getSource("old"), null);
    assert.equal(h.repository.getSource("external").externalDocument, true);
    assert.equal(h.repository.getSource("other").projectId, "p2");
    assert.deepEqual(h.repository.listProjectSources("p1").map(item => item.sourceId), ["new"]);
  });

  test("external source queries filter by project and embedding model", t => {
    const h = create(t);
    h.repository.saveSources([
      source("current", "p1", { externalDocument: true, embeddingModel: "current", displayName: "Guide" }),
      source("old", "p1", { externalDocument: true, embeddingModel: "old" }),
      source("other", "p2", { externalDocument: true, embeddingModel: "current" }),
    ]);
    assert.deepEqual(h.repository.listExternalSources("p1", "current").map(item => item.sourceId), ["current"]);
    assert.equal(h.repository.hasExternalDocuments("p1", "missing"), false);
    assert.equal(h.repository.listExternalDocuments("p1").length, 2);
    h.repository.deleteExternalSourcesFromManifest("p1");
    assert.deepEqual(h.repository.listExternalDocuments().map(item => item.sourceId), ["other"]);
  });

  test("vector upserts preserve parallel data and omit undefined optional metadata", async t => {
    const h = create(t);
    await h.repository.upsertChunks("index", [{ chunkId: "c1", projectId: "p1", sourceId: "s1", relativePath: "file.ts", sourceType: "code", chunkIndex: 0, contentHash: "hash", content: "code", embedding: [1, 0], startLine: 1, endLine: 2 }]);
    const row = h.collections.get("index").rows.get("c1");
    assert.deepEqual(row.embedding, [1, 0]);
    assert.equal(row.metadata.startLine, 1);
    assert.equal("language" in row.metadata, false);
    assert.equal(h.calls.find(([name]) => name === "getOrCreate")[1].embeddingFunction, null);
  });

  test("search skips incomplete rows while preserving query-to-result alignment", async t => {
    const h = create(t);
    const collection = h.makeCollection("index");
    const metadata = { projectId: "p1", sourceId: "s1", relativePath: "file.ts", sourceType: "code", startLine: 1, endLine: 1 };
    collection.queryResult = { ids: [["valid", "no-metadata", "no-document"]], documents: [["code", "code", null]], metadatas: [[metadata, null, metadata]], distances: [[0.2, 0.4, 0.6]] };
    const results = await h.repository.searchMany("index", [[1, 0], [0, 1]], 5);
    assert.deepEqual(results.map(items => items.map(item => item.chunkId)), [["valid"], []]);
    assert.equal(results[0][0].distance, 0.2);
    assert.equal(h.calls.find(([name]) => name === "query")[2].nResults, 5);
  });

  test("deleting a project removes its code index but retains its complementary documents", async t => {
    const h = create(t);
    h.repository.saveProject(project("p1"));
    h.repository.saveSources([source("code", "p1"), source("external", "p1", { externalDocument: true })]);
    h.makeCollection("index-p1");
    await h.repository.deleteProject("p1");
    assert.equal(h.repository.getProject("p1"), null);
    assert.equal(h.repository.getSource("code"), null);
    assert.equal(h.repository.getSource("external").externalDocument, true);
  });

  test("failed collection deletion cannot erase the project's manifest records", async t => {
    const h = create(t);
    h.repository.saveProject(project("p1"));
    h.repository.saveSources([source("code", "p1")]);
    h.makeCollection("index-p1");
    h.faults.beforeDelete = async () => { throw new Error("Storage unavailable"); };
    await assert.rejects(h.repository.deleteProject("p1"), /Storage unavailable/);
    assert.ok(h.repository.getProject("p1"));
    assert.ok(h.repository.getSource("code"));
  });

  test("collection existence checks distinguish a missing index from a backend failure", async t => {
    const h = create(t);
    assert.equal(await h.repository.collectionExists("missing"), false);
    h.faults.beforeGet = async () => { throw new Error("Network unavailable"); };
    await assert.rejects(h.repository.collectionExists("index"), /Network unavailable/);
  });

  test("successful replacement publishes staged vectors and removes the previous collection", async t => {
    const h = create(t);
    h.makeCollection("target").rows.set("old", { document: "Old content" });
    h.makeCollection("staging").rows.set("new", { document: "New content" });
    await h.repository.replaceCollection("staging", "target");
    assert.equal(h.collections.size, 1);
    assert.equal(h.collections.get("target").rows.has("new"), true);
    assert.equal(h.collections.has("staging"), false);
  });

  test("failed staging promotion restores the previously published vector collection", async t => {
    const h = create(t);
    h.makeCollection("target").rows.set("old", { document: "Keep this content" });
    h.makeCollection("staging").rows.set("new", { document: "Replacement" });
    h.faults.beforeModify = async (current, next) => { if (current === "staging" && next === "target") { throw new Error("Promotion failed"); } };
    await assert.rejects(h.repository.replaceCollection("staging", "target"), /Promotion failed/);
    assert.equal(h.collections.get("target")?.rows.get("old")?.document, "Keep this content");
    assert.equal(h.collections.get("target").rows.has("new"), false);
  });

  test("a first index can be promoted when no previous collection exists", async t => {
    const h = create(t);
    h.makeCollection("staging").rows.set("new", { document: "First index" });
    await h.repository.replaceCollection("staging", "target");
    assert.equal(h.collections.get("target").rows.get("new").document, "First index");
    assert.equal(h.collections.size, 1);
  });

  test("backup cleanup failure does not report failure after publishing the new index", async t => {
    const warn = t.mock.method(console, "warn", () => {});
    const h = create(t);
    h.makeCollection("target").rows.set("old", { document: "Old index" });
    h.makeCollection("staging").rows.set("new", { document: "Published index" });
    h.faults.beforeDelete = async () => { throw new Error("Cleanup unavailable"); };
    await h.repository.replaceCollection("staging", "target");
    assert.equal(h.collections.get("target").rows.get("new").document, "Published index");
    assert.ok([...h.collections.values()].some(collection => collection.rows.has("old")));
    assert.equal(warn.mock.callCount(), 1);
  });

  test("rollback failure retains recoverable old vectors and reports the backup location", async t => {
    const h = create(t);
    h.makeCollection("target").rows.set("old", { document: "Recoverable content" });
    h.makeCollection("staging").rows.set("new", { document: "Replacement" });
    h.faults.beforeModify = async (_current, next) => { if (next === "target") { throw new Error("Rename unavailable"); } };
    await assert.rejects(h.repository.replaceCollection("staging", "target"), /backup foi preservado/);
    assert.ok([...h.collections.values()].some(collection => collection.rows.get("old")?.document === "Recoverable content"));
  });
});
