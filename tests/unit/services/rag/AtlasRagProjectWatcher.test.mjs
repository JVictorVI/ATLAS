import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { ragModuleHarness } from "../../../helpers/rag-module-harness.mjs";
import { until } from "../../../helpers/async.mjs";

const create = await ragModuleHarness("AtlasRagProjectWatcher");
function watch(h, status = "ready") {
  h.projects.set("project", { projectId: "project", name: "workspace", rootPath: h.root.fsPath, collectionName: "index", status });
  h.controller.refreshProjectWatchers();
  return h.watchers.at(-1);
}

describe("AtlasRagProjectWatcher", () => {
  test("refresh reuses active watchers and disposes watchers for removed projects", t => {
    const h = create(t);
    const watcher = watch(h);
    h.controller.refreshProjectWatchers();
    assert.equal(h.watchers.length, 1);
    h.projects.clear();
    h.controller.refreshProjectWatchers();
    assert.equal(watcher.disposed, true);
  });

  test("only eligible contained files invalidate a completed index", t => {
    const h = create(t);
    const watcher = watch(h);
    for (const file of ["node_modules/lib.ts", "image.png", "package-lock.json", path.resolve(h.root.fsPath, "..", "outside.ts")]) {
      watcher.emit("change", h.vscode.Uri.file(path.resolve(h.root.fsPath, file)));
    }
    assert.equal(h.projects.get("project").status, "ready");
    assert.equal(h.events.length, 0);
    watcher.emit("delete", h.vscode.Uri.joinPath(h.root, "removed.ts"));
    assert.equal(h.projects.get("project").status, "outdated");
    assert.equal(h.events.length, 1);
  });

  test("changes produced during indexing do not reschedule the same project", t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.rag.autoIndex = true;
    const watcher = watch(h);
    h.indexingState.indexingProjects.add("project");
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs);
    assert.equal(h.events.length, 0);
    assert.equal(h.calls.some(([name]) => name === "indexFolder"), false);
  });

  test("debouncing deduplicates changed files and reads the latest indexing mode", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.rag.autoIndex = true;
    const watcher = watch(h);
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs - 1);
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    watcher.emit("create", h.vscode.Uri.joinPath(h.root, "b.ts"));
    h.config.rag.indexingMode = "full";
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs - 1);
    assert.equal(h.calls.some(([name]) => name === "indexFolder"), false);
    t.mock.timers.tick(1);
    await until(() => h.calls.some(([name]) => name === "indexFolder"));
    const call = h.calls.find(([name]) => name === "indexFolder");
    assert.deepEqual(call[4], { mode: "full" });
    assert.ok(h.notifications.some(([, message]) => /2 arquivos: a.ts, b.ts/.test(message)));
    assert.equal(h.calls.filter(([name]) => name === "indexFolder").length, 1);
  });

  test("disabling automatic indexing before the timer fires suppresses the pending run", t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.rag.autoIndex = true;
    const watcher = watch(h);
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    h.config.rag.enabled = false;
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs);
    assert.equal(h.calls.some(([name]) => name === "indexFolder"), false);
  });

  test("declining a reindex prompt keeps a new project unindexed", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.rag.promptIndexOnChange = true;
    const watcher = watch(h, "not-indexed");
    h.vscode.window.showInformationMessage = async () => "Ignorar";
    watcher.emit("create", h.vscode.Uri.joinPath(h.root, "a.ts"));
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs);
    await Promise.resolve();
    assert.equal(h.projects.get("project").status, "not-indexed");
    assert.equal(h.calls.some(([name]) => name === "indexFolder"), false);
  });

  test("automatic indexing failures notify the user and allow a later change to retry", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.rag.autoIndex = true;
    const watcher = watch(h);
    let runs = 0;
    h.indexSelectedFolder = async () => { runs++; if (runs === 1) { throw new Error("Embedding unavailable"); } };
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs);
    await until(() => h.notifications.some(([level]) => level === "warning"));
    watcher.emit("change", h.vscode.Uri.joinPath(h.root, "b.ts"));
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs);
    await until(() => runs === 2);
    assert.ok(h.notifications.some(([, message]) => /falha na reindexação/.test(message)));
  });

  test("disposing a single project cancels its timer without stopping other projects", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.rag.autoIndex = true;
    const first = watch(h);
    h.projects.set("second", { projectId: "second", name: "other", rootPath: path.join(h.root.fsPath, "other"), status: "ready" });
    h.controller.refreshProjectWatchers();
    const second = h.watchers.at(-1);
    first.emit("change", h.vscode.Uri.joinPath(h.root, "a.ts"));
    second.emit("change", h.vscode.Uri.joinPath(h.root, "other", "b.ts"));
    h.controller.disposeProjectWatcher("project");
    t.mock.timers.tick(h.config.rag.autoIndexDebounceMs);
    await until(() => h.calls.some(([name]) => name === "indexFolder"));
    assert.equal(first.disposed, true);
    assert.equal(second.disposed, false);
    assert.equal(h.calls.filter(([name]) => name === "indexFolder").length, 1);
    assert.equal(h.calls.find(([name]) => name === "indexFolder")[1].fsPath, path.join(h.root.fsPath, "other"));
  });
});
