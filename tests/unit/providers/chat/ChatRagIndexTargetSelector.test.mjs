import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatRagIndexTargetSelector");

describe("ChatRagIndexTargetSelector", () => {
  test("the active editor's workspace takes precedence over the first open workspace", () => {
    const h = create();
    const active = { uri: h.vscode.Uri.file("active-workspace") };
    h.vscode.window.activeTextEditor = { document: { uri: h.vscode.Uri.file("active-workspace/file.ts") } };
    h.vscode.workspace.getWorkspaceFolder = () => active;
    assert.equal(h.controller.resolveCurrentWorkspaceFolder(), active);
    h.vscode.window.activeTextEditor = undefined;
    assert.equal(h.controller.resolveCurrentWorkspaceFolder(), h.vscode.workspace.workspaceFolders[0]);
    h.vscode.workspace.workspaceFolders = undefined;
    assert.equal(h.controller.resolveCurrentWorkspaceFolder(), null);
  });

  test("target selection excludes dependencies and custom ignored folders and sorts names naturally", async () => {
    const h = create();
    const base = h.vscode.Uri.file("workspace");
    h.config.rag.ignoredPaths.push("generated");
    h.vscode.workspace.fs.readDirectory = async () => [["part10", 2], ["node_modules", 2], ["part2", 2], ["generated", 2], [".git", 2], ["readme.md", 1]];
    h.vscode.window.showQuickPick = async items => {
      assert.deepEqual(items.slice(1).map(item => path.basename(item.folderUri.fsPath)), ["part2", "part10"]);
      return [items[1]];
    };
    const selected = await h.controller.selectRagIndexTargets(base, new AbortController().signal);
    assert.equal(selected.length, 1);
    assert.equal(selected[0].name, "part2");
  });

  test("an already aborted selection does not inspect workspace contents", async () => {
    const h = create();
    let reads = 0;
    h.vscode.workspace.fs.readDirectory = async () => { reads++; return []; };
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.controller.selectRagIndexTargets(h.vscode.Uri.file("workspace"), controller.signal), { name: "AbortError" });
    assert.equal(reads, 0);
  });

  test("aborting the picker cancels its token and disposes its cancellation source", async () => {
    const h = create();
    const controller = new AbortController();
    let disposed = 0;
    h.vscode.CancellationTokenSource = class {
      token = { isCancellationRequested: false };
      cancel() { this.token.isCancellationRequested = true; }
      dispose() { disposed++; }
    };
    h.vscode.window.showQuickPick = async (_items, _options, token) => {
      controller.abort();
      assert.equal(token.isCancellationRequested, true);
      return undefined;
    };
    await assert.rejects(h.controller.selectRagIndexTargets(h.vscode.Uri.file("workspace"), controller.signal), { name: "AbortError" });
    assert.equal(disposed, 1);
  });

  test("large-folder estimates exclude lockfiles and allow an explicit whole-root decision", async () => {
    const h = create();
    const base = h.vscode.Uri.file("workspace");
    h.vscode.workspace.fs.readDirectory = async () => [["app", 2], ["lib", 2]];
    h.vscode.window.showQuickPick = async items => [items[0]];
    h.vscode.workspace.findFiles = async () => [h.vscode.Uri.joinPath(base, "package-lock.json"), ...Array.from({ length: 20 }, (_, i) => h.vscode.Uri.joinPath(base, `file-${i}.ts`))];
    h.vscode.workspace.fs.stat = async file => {
      assert.notEqual(path.basename(file.fsPath), "package-lock.json");
      return { size: 1024 * 1024 };
    };
    let warned = false;
    h.vscode.window.showWarningMessage = async (_message, options) => {
      warned = true;
      assert.match(options.detail, /20 arquivos textuais/);
      return "Indexar como pasta única";
    };
    const selected = await h.controller.selectRagIndexTargets(base, new AbortController().signal);
    assert.equal(warned, true);
    assert.equal(selected.length, 1);
    assert.equal(selected[0].folderUri.fsPath, base.fsPath);
  });

  test("canceling a large-root warning cancels selection instead of indexing implicitly", async () => {
    const h = create();
    h.vscode.workspace.fs.readDirectory = async () => Array.from({ length: 8 }, (_, i) => [`folder-${i}`, 2]);
    h.vscode.window.showQuickPick = async items => [items[0]];
    const selected = await h.controller.selectRagIndexTargets(h.vscode.Uri.file("workspace"), new AbortController().signal);
    assert.equal(selected, null);
  });
});
