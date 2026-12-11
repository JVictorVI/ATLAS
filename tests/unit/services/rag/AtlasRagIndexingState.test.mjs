import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/rag/AtlasRagIndexingState.ts");

describe("AtlasRagIndexingState", () => {
  test("project operations can coexist but block document imports until all have finished", () => {
    const { AtlasRagIndexingState } = load({});
    const state = new AtlasRagIndexingState();
    const first = state.acquireIndexingSlot("project");
    const second = state.acquireIndexingSlot("project");
    assert.throws(() => state.acquireIndexingSlot("external"), /indexação do projeto/);
    first();
    first();
    assert.throws(() => state.acquireIndexingSlot("external"), /indexação do projeto/);
    second();
    const release = state.acquireIndexingSlot("external");
    assert.throws(() => state.acquireIndexingSlot("project"), /materiais complementares/);
    release();
    state.acquireIndexingSlot("project")();
  });

  test("releasing an old import twice cannot release a newer import's lock", () => {
    const { AtlasRagIndexingState } = load({});
    const state = new AtlasRagIndexingState();
    const older = state.acquireIndexingSlot("external");
    older();
    const newer = state.acquireIndexingSlot("external");
    older();
    assert.throws(() => state.acquireIndexingSlot("project"), /materiais complementares/);
    newer();
    state.acquireIndexingSlot("project")();
  });
});
