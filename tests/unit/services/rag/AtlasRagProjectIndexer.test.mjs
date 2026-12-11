import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ragModuleHarness } from "../../../helpers/rag-module-harness.mjs";

const create = await ragModuleHarness("AtlasRagProjectIndexer");
const run = (h, onProgress, signal, mode = "full") => h.controller.indexFolder(h.root, "workspace", onProgress, signal, { mode });

describe("AtlasRagProjectIndexer", () => {
  test("compatible incremental requests delegate without replacing the collection", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    let received;
    h.incrementalIndexer.indexFolderIncremental = async (...args) => { received = args; return previous; };
    assert.deepEqual(await run(h, undefined, undefined, "incremental"), previous);
    assert.equal(received[2], previous.projectId);
    assert.equal(received[3], previous.collectionName);
    assert.equal(h.calls.some(([name]) => name === "replaceCollection"), false);
    const release = h.indexingState.acquireIndexingSlot("external");
    release();
  });

  test("full rebuilds write into staging and promote only after the saving phase", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const original = structuredClone([...h.collections.get(previous.collectionName)]);
    h.put("a.ts", "const replacement = 2;");
    let checkedSaving = false;
    const indexed = await run(h, progress => {
      if (progress.phase === "saving") {
        checkedSaving = true;
        assert.deepEqual([...h.collections.get(previous.collectionName)], original);
        assert.equal(h.calls.some(([name]) => name === "replaceCollection"), false);
      }
    });
    assert.equal(checkedSaving, true);
    assert.equal(indexed.status, "ready");
    assert.equal(indexed.createdAt, previous.createdAt);
    assert.equal(h.collections.size, 1);
    assert.equal(h.calls.filter(([name]) => name === "replaceCollection").length, 1);
  });

  test("empty scans report a new index failure and release the cross-operation guard", async t => {
    const h = create(t);
    await assert.rejects(run(h), /Nenhum arquivo textual/);
    assert.equal([...h.projects.values()][0].status, "error");
    const release = h.indexingState.acquireIndexingSlot("external");
    release();
    h.put("valid.ts", "const valid = true;");
    assert.equal((await run(h)).status, "ready");
  });

  test("failed promotion preserves old chunks and source manifest", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const originalSources = [...h.sources.values()];
    const originalChunks = [...h.collections.get(previous.collectionName)];
    h.put("a.ts", "const replacement = 2;");
    h.repository.replaceCollection = async () => { throw new Error("Promotion failed"); };
    await assert.rejects(run(h), /Promotion failed/);
    assert.deepEqual([...h.sources.values()], originalSources);
    assert.deepEqual([...h.collections.get(previous.collectionName)], originalChunks);
    assert.equal(h.projects.get(previous.projectId).status, "outdated");
    assert.equal(h.collections.size, 1);
    assert.equal(h.indexingState.indexingProjects.has(previous.projectId), false);
  });

  test("canceling while embeddings are in flight cannot publish a rebuilt index", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const originalChunks = structuredClone([...h.collections.get(previous.collectionName)]);
    const controller = new AbortController();
    h.put("a.ts", "const replacement = 2;");
    h.embeddingService.embedDocuments = async texts => { controller.abort(); return texts.map(() => [0, 1, 0]); };
    await assert.rejects(run(h, undefined, controller.signal), { name: "AbortError" });
    assert.deepEqual(h.projects.get(previous.projectId), previous);
    assert.deepEqual([...h.collections.get(previous.collectionName)], originalChunks);
    assert.equal(h.calls.some(([name]) => name === "replaceCollection"), false);
    assert.equal(h.calls.some(([name]) => name === "upsert"), false);
  });

  test("canceling from the saving progress callback prevents promotion", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const originalChunks = structuredClone([...h.collections.get(previous.collectionName)]);
    const controller = new AbortController();
    h.put("a.ts", "const replacement = 2;");
    await assert.rejects(run(h, progress => {
      if (progress.phase === "saving") { controller.abort(); }
    }, controller.signal), { name: "AbortError" });
    assert.deepEqual(h.projects.get(previous.projectId), previous);
    assert.deepEqual([...h.collections.get(previous.collectionName)], originalChunks);
    assert.equal(h.collections.size, 1);
  });

  test("initialization failure does not leave an indexing slot acquired", async t => {
    const h = create(t);
    h.initialize = async () => { throw new Error("Chroma unavailable"); };
    await assert.rejects(run(h), /Chroma unavailable/);
    assert.equal(h.projects.size, 0);
    const release = h.indexingState.acquireIndexingSlot("external");
    release();
  });
});
