import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRagEnvironment, result } from "../../../helpers/rag-environment.mjs";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/rag/AtlasRagChunkStore.ts");
const create = h => new (load(h.vscode).AtlasRagChunkStore)(h.embeddingService, h.repository);

describe("AtlasRagChunkStore", () => {
  test("an abort during embedding prevents vector writes", async t => {
    const h = createRagEnvironment(t);
    const store = create(h);
    const controller = new AbortController();
    h.embeddingService.embedDocuments = async () => { controller.abort(); return [[1, 0, 0]]; };
    await assert.rejects(store.upsertChunks("index", [result()], controller.signal), { name: "AbortError" });
    assert.equal(h.calls.some(([name]) => name === "upsert"), false);
  });

  test("large cleanup operations use bounded batches and preserve every chunk ID", async t => {
    const h = createRagEnvironment(t);
    const store = create(h);
    const ids = Array.from({ length: 600 }, (_, index) => `chunk-${index}`);
    await store.deleteChunksInBatches("index", ids);
    const batches = h.calls.filter(([name]) => name === "deleteChunks");
    assert.deepEqual(batches.map(call => call[2].length), [256, 256, 88]);
    assert.deepEqual(batches.flatMap(call => call[2]), ids);
  });

  test("external collection names are stable per project and embedding model", t => {
    const h = createRagEnvironment(t);
    const store = create(h);
    assert.equal(store.getExternalCollectionName("p1"), store.getExternalCollectionName("p1", h.config.rag.embeddingModel));
    assert.notEqual(store.getExternalCollectionName("p1", "model-a"), store.getExternalCollectionName("p1", "model-b"));
    assert.notEqual(store.getExternalCollectionName("p1"), store.getExternalCollectionName("p2"));
  });
});
