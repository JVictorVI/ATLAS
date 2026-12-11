import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRagEnvironment } from "../../../helpers/rag-environment.mjs";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/rag/AtlasRagIndexPolicy.ts");
const create = h => {
  const { AtlasRagIndexPolicy } = load(h.vscode);
  return new AtlasRagIndexPolicy(h.deps.configManager, h.embeddingService, h.repository);
};

describe("AtlasRagIndexPolicy", () => {
  test("reordering, casing or duplicating filter lists does not force rebuilding indexes", t => {
    const h = createRagEnvironment(t);
    const policy = create(h);
    h.config.rag.allowedExtensions = [".ts", ".js"];
    h.config.rag.ignoredPaths = ["out", "dist"];
    const hash = policy.createIndexConfigHash();
    h.config.rag.allowedExtensions = [" .JS ", ".ts", ".ts"];
    h.config.rag.ignoredPaths = ["DIST", "out"];
    assert.equal(policy.createIndexConfigHash(), hash);
    h.config.rag.chunkOverlap++;
    assert.notEqual(policy.createIndexConfigHash(), hash);
  });

  test("only compatible ready or outdated projects with an existing collection can be incremental", async t => {
    const h = createRagEnvironment(t);
    const policy = create(h);
    const hash = policy.createIndexConfigHash();
    const previous = { status: "ready", embeddingModel: h.config.rag.embeddingModel, indexConfigHash: hash };
    assert.equal(await policy.canUseIncrementalIndex(previous, "index", hash), false);
    h.collections.set("index", new Map());
    assert.equal(await policy.canUseIncrementalIndex(previous, "index", hash), true);
    assert.equal(await policy.canUseIncrementalIndex({ ...previous, status: "outdated" }, "index", hash), true);
    for (const changed of [null, { ...previous, status: "error" }, { ...previous, embeddingModel: "other" }, { ...previous, indexConfigHash: "old" }]) {
      assert.equal(await policy.canUseIncrementalIndex(changed, "index", hash), false);
    }
  });

  test("explicit indexing modes take precedence and invalid values fall back to configuration", t => {
    const h = createRagEnvironment(t);
    const policy = create(h);
    h.config.rag.indexingMode = "full";
    assert.equal(policy.resolveIndexingMode("incremental"), "incremental");
    assert.equal(policy.resolveIndexingMode("unknown"), "full");
    h.config.rag.indexingMode = "incremental";
    assert.equal(policy.resolveIndexingMode(), "incremental");
  });
});
