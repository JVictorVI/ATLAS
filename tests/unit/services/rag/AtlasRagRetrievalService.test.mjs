import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { ragModuleHarness } from "../../../helpers/rag-module-harness.mjs";
import { result } from "../../../helpers/rag-environment.mjs";

const create = await ragModuleHarness("AtlasRagRetrievalService");
function searchable(h) {
  h.projects.set("project-1", { projectId: "project-1", rootPath: h.root.fsPath, collectionName: "project-index", status: "ready" });
}

describe("AtlasRagRetrievalService", () => {
  test("disabled or unauthorized retrieval never sends private queries to embeddings", async t => {
    const h = create(t);
    searchable(h);
    h.config.rag.enabled = false;
    assert.deepEqual(await h.controller.retrieveContext("private query"), { context: [], sources: [] });
    h.config.rag.enabled = true;
    h.config.llms.selection.mode = "cloud";
    assert.deepEqual(await h.controller.retrieveContext("private query"), { context: [], sources: [] });
    assert.equal(h.calls.some(([name]) => name === "embed" || name === "searchMany"), false);
  });

  test("direct search forwards the query vector, collection and result limit", async t => {
    const h = create(t);
    const hit = result();
    h.queryResults.set("selected-index", [[hit]]);
    const controller = new AbortController();
    assert.deepEqual(await h.controller.search("selected-index", "query", 7, controller.signal), [hit]);
    assert.deepEqual(h.calls.find(([name]) => name === "search"), ["search", "selected-index", [1, 0, 0], 7]);
    assert.equal(h.calls.find(([name]) => name === "embedQuery")[2], controller.signal);
  });

  test("multiple queries retain the nearest duplicate and discard empty query strings", async t => {
    const h = create(t);
    searchable(h);
    const hit = result({ sourceType: "document", content: "Documentation" });
    h.queryResults.set("project-index", [[{ ...hit, distance: 0.6 }], [{ ...hit, distance: 0.1 }]]);
    const retrieved = await h.controller.retrieveContext([" first ", "  ", "second"]);
    assert.deepEqual(h.calls.find(([name]) => name === "embed")[1], ["first", "second"]);
    assert.equal(retrieved.sources.length, 1);
    assert.equal(retrieved.sources[0].distance, 0.1);
    assert.equal(retrieved.sources[0].relevance, 0.9);
  });

  test("context uses profile-specific recovery limits and keeps source records aligned", async t => {
    const h = create(t);
    searchable(h);
    h.config.rag.maxContextCharacters = 50000;
    h.config.custom.contextProfiles.local = { ...h.deps.configManager.getContextProfile(), mode: "custom", ragTopK: 3, ragMaxContextCharacters: 1000 };
    h.queryResults.set("project-index", [[0, 1, 2].map(index => result({ chunkId: `doc-${index}`, relativePath: `doc-${index}.txt`, sourceType: "document", content: "x".repeat(700) }))]);
    const retrieved = await h.controller.retrieveContext("query");
    assert.equal(retrieved.context.length, 1);
    assert.equal(retrieved.sources.length, 1);
    assert.ok(retrieved.context[0].length <= 1000);
    assert.equal(retrieved.sources[0].chunkId, "doc-0");
  });

  test("architectural queries exclude the active file even if general exclusion is disabled", async t => {
    const h = create(t);
    searchable(h);
    h.config.rag.excludeActiveFile = false;
    h.put("active.ts", "const value = 1;");
    h.put("safe.ts", "const value = 1;");
    h.queryResults.set("project-index", [[result({ chunkId: "active", relativePath: "active.ts" }), result({ chunkId: "safe", relativePath: "safe.ts" })]]);
    const retrieved = await h.controller.retrieveContext(["editor code"], undefined, path.join(h.root.fsPath, "active.ts"));
    assert.deepEqual(retrieved.sources.map(item => item.chunkId), ["safe"]);
  });

  test("several chunks from a source share one filesystem read when restoring line numbers", async t => {
    const h = create(t);
    searchable(h);
    h.put("src/file.ts", "  const a = 1;\n  const b = 2;");
    h.queryResults.set("project-index", [[
      result({ chunkId: "first", relativePath: "src/file.ts", content: "const a = 1;", startLine: 1, endLine: 1 }),
      result({ chunkId: "second", relativePath: "src/file.ts", content: "const b = 2;", startLine: 2, endLine: 2 }),
    ]]);
    const read = h.vscode.workspace.fs.readFile;
    let reads = 0;
    h.vscode.workspace.fs.readFile = async file => { reads++; return read(file); };
    const retrieved = await h.controller.retrieveContext("query");
    assert.equal(reads, 1);
    assert.equal(retrieved.context.length, 2);
    assert.ok(retrieved.context.some(content => content.includes("  const a = 1;")));
    assert.ok(retrieved.context.some(content => content.includes("  const b = 2;")));
  });

  test("vector results cannot make code restoration read outside the indexed project", async t => {
    const h = create(t);
    searchable(h);
    h.put(path.resolve(h.root.fsPath, "..", "secret.ts"), "TOP SECRET");
    h.queryResults.set("project-index", [[result({ relativePath: "../secret.ts", content: "const harmless = 1;" })]]);
    let reads = 0;
    h.vscode.workspace.fs.readFile = async () => { reads++; throw new Error("Unexpected read"); };
    const retrieved = await h.controller.retrieveContext("query");
    assert.equal(reads, 0);
    assert.equal(retrieved.context.some(content => content.includes("TOP SECRET")), false);
  });

  test("external-only retrieval queries only collections for the configured embedding model", async t => {
    const h = create(t);
    h.vscode.workspace.workspaceFolders = [];
    h.sources.set("current", { sourceId: "current", projectId: "p", externalDocument: true, embeddingModel: h.config.rag.embeddingModel, collectionName: "current-model", chunkIds: ["external"] });
    h.sources.set("old", { sourceId: "old", projectId: "p", externalDocument: true, embeddingModel: "old-model", collectionName: "old-model", chunkIds: ["old"] });
    h.queryResults.set("current-model", [[result({ projectId: "p", chunkId: "external", relativePath: "guide.txt", sourceType: "document", externalDocument: true })]]);
    const retrieved = await h.controller.retrieveContext("query");
    assert.deepEqual(h.calls.filter(([name]) => name === "searchMany").map(call => call[1]), ["current-model"]);
    assert.deepEqual(retrieved.sources.map(item => item.chunkId), ["external"]);
  });
});
