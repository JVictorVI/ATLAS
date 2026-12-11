import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { createRagEnvironment, result } from "../../../helpers/rag-environment.mjs";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/rag/AtlasRagUtils.ts");
const utils = load({});

describe("AtlasRagUtils", () => {
  test("project identity respects filesystem case rules and distinguishes directories", t => {
    const h = createRagEnvironment(t);
    const id = utils.getProjectId(h.root.fsPath);
    assert.equal(id.length, 24);
    assert.notEqual(id, utils.getProjectId(path.join(h.root.fsPath, "child")));
    assert.equal(id === utils.getProjectId(h.root.fsPath.toUpperCase()), process.platform === "win32");
  });

  test("workspace resolution follows the active editor and handles an empty workspace", t => {
    const h = createRagEnvironment(t);
    const scoped = load(h.vscode);
    const active = { uri: h.vscode.Uri.file("second-workspace") };
    h.vscode.window.activeTextEditor = { document: { uri: h.vscode.Uri.file("second-workspace/a.ts") } };
    h.vscode.workspace.getWorkspaceFolder = () => active;
    assert.equal(scoped.resolveCurrentWorkspaceFolder(), active);
    h.vscode.window.activeTextEditor = undefined;
    assert.equal(scoped.resolveCurrentWorkspaceFolder().uri.fsPath, h.root.fsPath);
    h.vscode.workspace.workspaceFolders = [];
    assert.equal(scoped.resolveCurrentWorkspaceFolder(), null);
  });

  test("ignore patterns cover nested dependencies without excluding similarly named directories", () => {
    const patterns = utils.expandIgnoredPattern(" ./node_modules/ ");
    assert.equal(utils.matchesIgnoredPath("app/node_modules/lib/index.js", patterns), true);
    assert.equal(utils.matchesIgnoredPath("app/node_modules_backup/index.js", patterns), false);
    assert.equal(utils.matchesIgnoredPath(".cache/generated.ts", utils.expandIgnoredPattern(".cache")), true);
    assert.equal(utils.matchesIgnoredPath("app/generated/a.ts", utils.expandIgnoredPattern("**/generated")), true);
    assert.deepEqual(utils.expandIgnoredPattern(" / "), []);
  });

  test("directory filters normalize separators and retain directory boundaries", () => {
    const patterns = utils.expandFilterPattern(" ./src\\core/ ");
    assert.equal(utils.matchesIgnoredPath("src/core/a.ts", patterns), true);
    assert.equal(utils.matchesIgnoredPath("src/core-extra/a.ts", patterns), false);
    assert.deepEqual(utils.expandFilterPattern(""), []);
  });

  test("chunk replacement removes only identifiers missing from the replacement", () => {
    assert.deepEqual(utils.getStaleChunkIds({ chunkIds: ["old", "keep"] }, { chunkIds: ["keep", "new"] }), ["old"]);
    assert.deepEqual(utils.getStaleChunkIds({ chunkIds: ["keep"] }, { chunkIds: ["keep"] }), []);
  });

  test("project size includes source bytes and float32 vector storage", () => {
    assert.equal(utils.calculateProjectSize([{ sizeBytes: 10, chunkIds: ["a", "b"] }, { sizeBytes: 20, chunkIds: ["c"] }], 3), 66);
    assert.equal(utils.calculateProjectSize([], 384), 0);
  });

  test("retrieval paths add only contained project prefixes and preserve external-document labels", t => {
    const h = createRagEnvironment(t);
    const hit = result({ projectId: "child" });
    const projects = [{ projectId: "child", rootPath: path.join(h.root.fsPath, "app") }];
    assert.equal(utils.getRetrievalDisplayPath(hit, h.root.fsPath, projects), "app/src/example.ts");
    assert.equal(utils.getRetrievalDisplayPath({ ...hit, externalDocument: true }, h.root.fsPath, projects), hit.relativePath);
    assert.equal(utils.getRetrievalDisplayPath(hit, path.join(h.root.fsPath, "other"), projects), hit.relativePath);
    assert.notEqual(utils.getRetrievalFileKey(hit), utils.getRetrievalFileKey({ ...hit, projectId: "other" }));
  });

  test("generated dependency recognition handles Windows and POSIX paths without matching source files", () => {
    for (const file of ["app/package-lock.json", "app\\PNPM-LOCK.YAML", "Cargo.lock"]) {
      assert.equal(utils.isGeneratedDependencyFile(file), true);
    }
    assert.equal(utils.isGeneratedDependencyFile("src/package-lock.json.ts"), false);
    assert.equal(utils.distanceToRelevance(-1), 1);
    assert.equal(utils.distanceToRelevance(2), 0);
    assert.equal(utils.distanceToRelevance(0.25), 0.75);
  });
});
