import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRagEnvironment, result } from "../../../helpers/rag-environment.mjs";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/rag/AtlasRagResultSelector.ts");
const create = h => new (load(h.vscode).AtlasRagResultSelector)();

describe("AtlasRagResultSelector", () => {
  test("diversification and per-file limits distinguish identical paths from different projects", t => {
    const h = createRagEnvironment(t);
    const selector = create(h);
    const candidates = [result({ chunkId: "a" }), result({ chunkId: "b" }), result({ chunkId: "c", projectId: "p2" }), result({ chunkId: "d", relativePath: "other.ts" })];
    const settings = { ...h.config.rag, diversifyFiles: true, maxChunksPerFile: 2, topK: 4 };
    assert.deepEqual(selector.selectRetrievalResults(candidates, settings, []).map(hit => hit.chunkId), ["a", "c", "d", "b"]);
    settings.maxChunksPerFile = 1;
    assert.deepEqual(selector.selectRetrievalResults(candidates, settings, []).map(hit => hit.chunkId), ["a", "c", "d"]);
  });

  test("directory, language and minimum-relevance filters apply together", t => {
    const h = createRagEnvironment(t);
    const selector = create(h);
    const settings = { ...h.config.rag, directoryFilters: ["src"], languageFilters: ["typescript"], relevanceMode: "minRelevance", relevanceThreshold: 0.7 };
    const candidates = [result(), result({ chunkId: "directory", relativePath: "docs/example.ts" }), result({ chunkId: "language", language: "python" }), result({ chunkId: "far", distance: 0.4 })];
    assert.deepEqual(selector.selectRetrievalResults(candidates, settings, []).map(hit => hit.chunkId), ["chunk-1"]);
  });

  test("documentation priority promotes documents while honoring the external-document switch", t => {
    const h = createRagEnvironment(t);
    const selector = create(h);
    const settings = { ...h.config.rag, includeExternalDocuments: false, sourcePriority: "documentation", diversifyFiles: false, topK: 3 };
    const candidates = [result(), result({ chunkId: "doc", sourceType: "document", relativePath: "README.md", distance: 0.3 }), result({ chunkId: "external", sourceType: "document", externalDocument: true, relativePath: "guide.txt" })];
    assert.deepEqual(selector.selectRetrievalResults(candidates, settings, []).map(hit => hit.chunkId), ["doc", "chunk-1"]);
    settings.includeExternalDocuments = true;
    assert.deepEqual(selector.selectRetrievalResults(candidates, settings, []).map(hit => hit.chunkId), ["external", "doc", "chunk-1"]);
  });
});
