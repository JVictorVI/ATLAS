import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";
import { deferred, until } from "../../../helpers/async.mjs";

const create = await moduleHarness("ChatRagProjectsController");

describe("ChatRagProjectsController", () => {
  test("invalid reindex requests fail before the service is invoked", async () => {
    const h = create();
    let indexes = 0;
    h.deps.indexRagProject = async () => { indexes++; };
    await h.controller.handleIndexWorkspaceRag(h.webview, "project");
    assert.equal(indexes, 0);
    assert.match(h.last("erro").value, /inválido para reindexação/);
    await h.controller.handleCancelRagIndexing(h.webview);
    assert.ok(h.last("cancelamentoIndexacaoRagIndisponivel"));
  });

  test("index service failures release the operation for a later retry", async () => {
    const h = create();
    h.deps.indexRagProject = async () => { throw new Error("Embedding failed"); };
    await h.controller.handleIndexWorkspaceRag(h.webview, "project", "p1", "full");
    assert.equal(h.last("erro").value, "Embedding failed");
    h.deps.indexRagProject = async (id, _progress, signal, options) => {
      assert.equal(options.mode, "incremental");
      assert.equal(signal.aborted, false);
      return { projectId: id };
    };
    await h.controller.handleIndexWorkspaceRag(h.webview, "project", "p1", "incremental");
    assert.equal(h.last("indexacaoRagConcluida").value.project.projectId, "p1");
  });

  test("declining cancellation keeps the active index operation running", async () => {
    const h = create();
    const pending = deferred();
    let signal;
    h.deps.indexRagProject = async (_id, _progress, value) => { signal = value; return pending.promise; };
    const running = h.controller.handleIndexWorkspaceRag(h.webview, "project", "p1");
    await until(() => signal);
    await h.controller.handleCancelRagIndexing(h.webview);
    assert.equal(signal.aborted, false);
    assert.ok(h.last("cancelamentoIndexacaoRagRecusado"));
    pending.resolve({ projectId: "p1" });
    await running;
  });

  test("clearing an empty project library does not prompt or delete complementary documents", async () => {
    const h = create();
    h.state.documents = [{ sourceId: "keep" }];
    h.vscode.window.showWarningMessage = async () => { throw new Error("Unexpected confirmation"); };
    await h.controller.handleDeleteAllRagProjects(h.webview);
    assert.deepEqual(h.last("todosProjetosRagExcluidos").value, { removedCount: 0, projects: [], externalDocuments: [{ sourceId: "keep" }] });
  });

  test("failed bulk deletion refreshes the unchanged project list and reports failure", async () => {
    const h = create();
    h.state.projects = [{ projectId: "keep" }];
    h.vscode.window.showWarningMessage = async () => "Remover todos";
    h.deps.deleteAllRagProjects = async () => { throw new Error("Database locked"); };
    await h.controller.handleDeleteAllRagProjects(h.webview);
    assert.equal(h.last("erro").value, "Database locked");
    assert.deepEqual(h.last("projetosRagAtualizados").value.projects, [{ projectId: "keep" }]);
    assert.equal(h.last("todosProjetosRagExcluidos"), undefined);
  });
});
