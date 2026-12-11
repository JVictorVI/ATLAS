import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";
import { createChatEnvironment } from "../../../helpers/chat-environment.mjs";
import { deferred, until } from "../../../helpers/async.mjs";

const loadState = await loadTypeScript("src/providers/chat/ChatRagIndexingState.ts");
const loadDocuments = await loadTypeScript("src/providers/chat/ChatRagDocumentsController.ts");
const loadProjects = await loadTypeScript("src/providers/chat/ChatRagProjectsController.ts");
function create() {
  const h = createChatEnvironment();
  const state = new (loadState(h.vscode).ChatRagIndexingState)();
  return Object.assign(h, {
    indexingState: state,
    documents: new (loadDocuments(h.vscode).ChatRagDocumentsController)(h.deps, state),
    projects: new (loadProjects(h.vscode).ChatRagProjectsController)(h.deps, state, {}),
  });
}

describe("ChatRagIndexingState", () => {
  test("a completed import releases the shared deletion guard", async () => {
    const h = create();
    const pending = deferred();
    let importing = false;
    h.state.projects = [{ projectId: "keep" }];
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("guide.pdf")];
    h.vscode.window.showWarningMessage = async () => "Remover todos";
    h.deps.addExternalRagDocuments = async () => { importing = true; return pending.promise; };
    const running = h.documents.handleAddExternalRagDocuments(h.webview);
    await until(() => importing);
    await h.projects.handleDeleteAllRagProjects(h.webview);
    assert.ok(h.last("remocaoTodosProjetosRagCancelada"));
    assert.equal(h.state.projects.length, 1);
    pending.resolve({ documents: [], imported: [], skipped: [] });
    await running;
    await h.projects.handleDeleteAllRagProjects(h.webview);
    assert.equal(h.last("todosProjetosRagExcluidos").value.removedCount, 1);
  });

  test("finishing an older import cannot clear the guard of a newer import", async () => {
    const h = create();
    const first = deferred();
    const second = deferred();
    let imports = 0;
    h.state.projects = [{ projectId: "keep" }];
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("guide.pdf")];
    h.deps.addExternalRagDocuments = async () => { imports++; return imports === 1 ? first.promise : second.promise; };
    const firstRun = h.documents.handleAddExternalRagDocuments(h.webview);
    await until(() => imports === 1);
    const secondRun = h.documents.handleAddExternalRagDocuments(h.webview);
    await until(() => imports === 2);
    first.resolve({ documents: [], imported: [], skipped: [] });
    await firstRun;
    await h.projects.handleDeleteAllRagProjects(h.webview);
    assert.ok(h.last("remocaoTodosProjetosRagCancelada"));
    assert.equal(h.state.projects.length, 1);
    second.resolve({ documents: [], imported: [], skipped: [] });
    await secondRun;
  });
});
