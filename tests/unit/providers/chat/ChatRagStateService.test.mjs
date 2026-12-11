import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatRagStateService");

describe("ChatRagStateService", () => {
  test("existing embeddings do not rewrite settings or mark indexes outdated", () => {
    const h = create();
    const settings = h.config.rag;
    assert.equal(h.controller.reconcileRagEmbeddingModelSelection(settings, h.state.embeddingModels), settings);
    assert.equal(h.calls.some(([name]) => name === "markOutdated"), false);
  });

  test("missing embeddings select the available replacement and invalidate indexes once", () => {
    const h = create();
    h.config.rag.embeddingModel = "missing";
    const result = h.controller.reconcileRagEmbeddingModelSelection(h.config.rag, h.state.embeddingModels);
    assert.equal(result.embeddingModel, "atlas-embedding");
    h.controller.reconcileRagEmbeddingModelSelection(result, h.state.embeddingModels);
    assert.equal(h.calls.filter(([name]) => name === "markOutdated").length, 1);
  });

  test("an empty model library clears stale selection without repeated invalidation", () => {
    const h = create();
    h.controller.reconcileRagEmbeddingModelSelection(h.config.rag, []);
    assert.equal(h.config.rag.embeddingModel, "");
    h.controller.reconcileRagEmbeddingModelSelection(h.config.rag, []);
    assert.equal(h.calls.filter(([name]) => name === "markOutdated").length, 1);
  });

  test("custom recovery values are displayed without mutating the stored indexing settings", () => {
    const h = create();
    h.config.custom.contextProfiles.local = { ...h.deps.configManager.getContextProfile(), mode: "custom", ragTopK: 11, ragMaxContextCharacters: 21000 };
    const persistedTopK = h.config.rag.topK;
    const payload = h.controller.getRagStatePayload(h.state.runtime);
    assert.equal(payload.settings.topK, 11);
    assert.equal(payload.settings.maxContextCharacters, 21000);
    assert.equal(h.config.rag.topK, persistedTopK);
  });

  test("invalid indexing requests use the configured mode", () => {
    const h = create();
    h.config.rag.indexingMode = "full";
    assert.equal(h.controller.normalizeRagIndexingMode("invalid"), "full");
    assert.equal(h.controller.normalizeRagIndexingMode("incremental"), "incremental");
  });
});
