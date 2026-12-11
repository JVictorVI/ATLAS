import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ragModuleHarness } from "../../../helpers/rag-module-harness.mjs";

const create = await ragModuleHarness("AtlasRagIncrementalIndexer");
const run = (h, previous, onProgress, signal) => h.controller.indexFolderIncremental(
  h.root, "workspace", previous.projectId, previous.collectionName,
  previous, previous.indexConfigHash, onProgress, signal,
);

describe("AtlasRagIncrementalIndexer", () => {
  test("unchanged source content skips vector generation and keeps chunk identities", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const ids = [...h.sources.values()][0].chunkIds;
    const progress = [];
    const indexed = await run(h, previous, value => { progress.push(value); });
    assert.equal(h.calls.some(([name]) => name === "embed" || name === "upsert"), false);
    assert.deepEqual([...h.sources.values()][0].chunkIds, ids);
    assert.equal(indexed.embeddingDimensions, 3);
    assert.equal(progress.at(-1).skippedFiles, 1);
    assert.equal(progress.at(-1).changedFiles, 0);
  });

  test("changed chunks are stored before stale chunks are removed", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const oldIds = [...h.sources.values()][0].chunkIds;
    h.put("a.ts", "const replacement = 2;");
    const progress = [];
    const indexed = await run(h, previous, value => { progress.push(value); });
    const writes = h.calls.findIndex(([name]) => name === "upsert");
    const deletions = h.calls.findIndex(([name]) => name === "deleteChunks");
    assert.ok(writes >= 0 && deletions > writes);
    assert.ok(oldIds.every(id => !h.collections.get(previous.collectionName).has(id)));
    assert.equal(indexed.sourceCount, 1);
    assert.equal(progress.at(-1).changedFiles, 1);
    assert.equal(indexed.status, "ready");
  });

  test("files that become binary remove their old chunks and source records", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    h.put("a.ts", Buffer.from([0, 1, 2, 3]));
    const progress = [];
    const indexed = await run(h, previous, value => { progress.push(value); });
    assert.equal(indexed.sourceCount, 0);
    assert.equal(indexed.chunkCount, 0);
    assert.equal(progress.at(-1).deletedFiles, 1);
    assert.equal(h.sources.size, 0);
    assert.equal(h.collections.get(previous.collectionName).size, 0);
  });

  test("deleted files remove their old vectors even when there are no remaining files", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    h.files.clear();
    const indexed = await run(h, previous);
    assert.equal(indexed.status, "ready");
    assert.equal(indexed.sizeBytes, 0);
    assert.equal(h.sources.size, 0);
    assert.equal(h.collections.get(previous.collectionName).size, 0);
    assert.equal(h.calls.some(([name]) => name === "embed"), false);
  });

  test("embedding errors preserve old sources and release the per-project watcher guard", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const original = structuredClone([...h.sources.values()]);
    h.put("a.ts", "const replacement = 2;");
    h.embeddingService.embedDocuments = async () => { throw new Error("Embedding unavailable"); };
    await assert.rejects(run(h, previous), /Embedding unavailable/);
    assert.deepEqual([...h.sources.values()], original);
    assert.equal(h.projects.get(previous.projectId).status, "outdated");
    assert.equal(h.indexingState.indexingProjects.has(previous.projectId), false);
    assert.equal(h.calls.some(([name]) => name === "deleteChunks"), false);
  });

  test("cancellation during embedding does not write late vectors to the active collection", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const original = structuredClone([...h.collections.get(previous.collectionName)]);
    h.put("a.ts", "const replacement = 2;");
    const controller = new AbortController();
    h.embeddingService.embedDocuments = async texts => { controller.abort(); return texts.map(() => [0, 1, 0]); };
    await assert.rejects(run(h, previous, undefined, controller.signal), { name: "AbortError" });
    assert.equal(h.calls.some(([name]) => name === "upsert"), false);
    assert.deepEqual([...h.collections.get(previous.collectionName)], original);
    assert.deepEqual(h.projects.get(previous.projectId), previous);
    assert.equal(h.indexingState.indexingProjects.has(previous.projectId), false);
  });

  test("scan failures do not remove old vectors and a later run can retry", async t => {
    const h = create(t);
    const previous = await h.seedProject();
    const scan = h.fileService.scanFolder.bind(h.fileService);
    h.fileService.scanFolder = async () => { throw new Error("Filesystem unavailable"); };
    await assert.rejects(run(h, previous), /Filesystem unavailable/);
    assert.equal(h.calls.some(([name]) => name === "deleteChunks"), false);
    h.fileService.scanFolder = scan;
    assert.equal((await run(h, previous)).status, "ready");
  });
});
