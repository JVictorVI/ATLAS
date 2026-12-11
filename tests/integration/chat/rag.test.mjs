import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { createHarness, deferred, until } from "../../helpers/chat-router-harness.mjs";

describe("rag", () => {
  test("RAG model reconciliation marks indexes outdated and respects custom recovery settings", async () => {
    const h = createHarness();
    h.config.rag.embeddingModel = "missing";
    h.config.custom.contextProfiles.local = { ...h.deps.configManager.getContextProfile(), mode: "custom", ragTopK: 9, ragMaxContextCharacters: 19000 };
    await h.send("carregarEstadoRag");
    assert.equal(h.config.rag.embeddingModel, "atlas-embedding");
    assert.equal(h.last("estadoRagCarregado").value.settings.topK, 9);
    assert.equal(h.last("estadoRagCarregado").value.settings.maxContextCharacters, 19000);
    assert.ok(h.calls.some(([name]) => name === "markOutdated"));
  });

  test("RAG settings sanitize paths, extensions and bounds without enabling conflicting indexing modes", async () => {
    const h = createHarness();
    await h.send("salvarConfiguracoesRag", { payload: {
      enabled: true, chunkSize: 500, chunkOverlap: 999, allowedExtensions: [" TS ", ".js", "TS", "bad extension"],
      ignoredPaths: [" node_modules ", "..", "../private", "src\\generated", "node_modules"],
      autoIndex: true, promptIndexOnChange: true, allowCloudContext: true,
    } });
    assert.deepEqual(h.config.rag.allowedExtensions, [".ts", ".js"]);
    assert.deepEqual(h.config.rag.ignoredPaths, ["node_modules", "src/generated"]);
    assert.equal(h.config.rag.chunkOverlap, 200);
    assert.equal(h.config.rag.autoIndex, false);
    assert.equal(h.config.rag.offlineOnly, false);
    assert.ok(h.last("configuracoesRagSalvas"));
  });

  test("RAG runtime startup failures remain visible in the status payload", async () => {
    const h = createHarness();
    h.state.runtime.running = false;
    h.deps.initializeRag = async () => { throw new Error("Chroma unavailable"); };
    await h.send("carregarEstadoRag");
    assert.equal(h.last("estadoRagCarregado").value.runtime.errorMessage, "Chroma unavailable");
    await h.send("salvarConfiguracoesRag", { payload: { enabled: false } });
    assert.equal(h.last("estadoRagCarregado").value.runtime.running, false);
  });

  test("external-document indexing blocks project removal and releases its lock after cancellation", async () => {
    const h = createHarness();
    const pending = deferred();
    let signal;
    h.state.projects = [{ projectId: "keep" }];
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("guide.pdf")];
    h.deps.addExternalRagDocuments = async (_uris, _progress, value) => { signal = value; return pending.promise; };
    const running = h.send("adicionarDocumentoExternoRag");
    await until(() => signal);
    await h.send("removerTodosProjetosRag");
    assert.ok(h.last("remocaoTodosProjetosRagCancelada"));
    assert.equal(h.state.projects.length, 1);
    await h.send("cancelarIndexacaoDocumentoExternoRag");
    assert.equal(signal.aborted, true);
    pending.reject(new Error("Canceled"));
    await running;
    assert.equal(h.last("documentosExternosRagAtualizados").value.cancelled, true);
    h.vscode.window.showWarningMessage = async () => "Remover todos";
    await h.send("removerTodosProjetosRag");
    assert.equal(h.last("todosProjetosRagExcluidos").value.removedCount, 1);
  });

  test("project indexing is exclusive, forwards progress and recovers after cancellation", async () => {
    const h = createHarness();
    const pending = deferred();
    let signal;
    h.deps.indexRagProject = async (id, progress, value, options) => {
      signal = value;
      assert.equal(id, "project-1");
      assert.equal(options.mode, "full");
      await progress({ phase: "embedding", processedFiles: 1 });
      return pending.promise;
    };
    const running = h.send("reindexarProjetoRag", { projectId: "project-1", indexingMode: "full" });
    await until(() => signal);
    await h.send("reindexarProjetoRag", { projectId: "project-2" });
    assert.match(h.last("erro").value, /Já existe uma indexação/);
    assert.equal(h.last("progressoIndexacaoRag").value.processedFiles, 1);
    await h.send("removerTodosProjetosRag");
    assert.ok(h.last("remocaoTodosProjetosRagCancelada"));
    h.vscode.window.showWarningMessage = async () => "Cancelar indexação";
    await h.send("cancelarIndexacaoRag");
    assert.equal(signal.aborted, true);
    pending.reject(new Error("Canceled"));
    await running;
    assert.ok(h.last("indexacaoRagCancelada"));
    h.deps.indexRagProject = async id => ({ projectId: id });
    await h.send("reindexarProjetoRag", { projectId: "project-2" });
    assert.equal(h.last("indexacaoRagConcluida").value.project.projectId, "project-2");
  });

  test("workspace indexing filters ignored folders, prevents duplicate targets and continues a batch after failure", async t => {
    t.mock.method(console, "warn", () => {});
    const h = createHarness();
    h.vscode.workspace.fs.readDirectory = async () => [["node_modules", 2], [".git", 2], ["app", 2], ["lib", 2], ["readme.md", 1]];
    let picks = 0;
    h.vscode.window.showQuickPick = async items => {
      assert.equal(items.length, 3);
      picks++;
      return picks === 1 ? [items[0], items[1]] : [items[1], items[2]];
    };
    h.deps.indexSelectedFolder = async (folder, progress) => {
      if (path.basename(folder.fsPath) === "app") { throw new Error("Bad folder"); }
      await progress({ phase: "completed" });
      return { projectId: "lib" };
    };
    await h.send("indexarWorkspaceRag", { indexingMode: "incremental" });
    const result = h.last("indexacaoRagConcluida").value;
    assert.equal(result.failedProjects[0].name, "app");
    assert.equal(result.indexedProjects[0].projectId, "lib");
    assert.equal(h.last("progressoIndexacaoRag").value.totalProjects, 2);
    assert.equal(picks, 2);
  });

  test("large root selection can switch to sequential subfolder indexing", async () => {
    const h = createHarness();
    h.vscode.workspace.fs.readDirectory = async () => Array.from({ length: 8 }, (_, i) => [`folder-${i}`, 2]);
    h.vscode.window.showQuickPick = async items => [items[0]];
    h.vscode.window.showWarningMessage = async () => "Indexar por subpastas (recomendado)";
    await h.send("indexarWorkspaceRag");
    assert.equal(h.last("indexacaoRagConcluida").value.indexedProjects.length, 8);
  });

  test("project and document deletion retain their separate scopes", async () => {
    const h = createHarness();
    h.state.projects = [{ projectId: "p1" }, { projectId: "p2" }];
    h.state.documents = [{ sourceId: "d1" }, { sourceId: "d2" }];
    h.vscode.window.showWarningMessage = async (_message, _options, action) => action;
    await h.send("excluirProjetoRag", { projectId: "p1" });
    assert.deepEqual(h.state.projects, [{ projectId: "p2" }]);
    assert.equal(h.state.documents.length, 2);
    await h.send("excluirDocumentoExternoRag", { sourceId: "d1" });
    assert.deepEqual(h.state.documents, [{ sourceId: "d2" }]);
    await h.send("removerTodosDocumentosExternosRag");
    assert.deepEqual(h.state.documents, []);
    assert.equal(h.state.projects.length, 1);
  });

  test("embedding folder changes and deletion reconcile the selected model", async () => {
    const h = createHarness();
    h.state.embeddingModels = [{ id: "new-model", name: "New", source: "custom" }];
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("new-embeddings")];
    await h.send("selecionarPastaModelosEmbeddingRag");
    assert.equal(h.config.rag.embeddingModel, "new-model");
    assert.equal(h.last("estadoRagCarregado").value.embeddingModels[0].id, "new-model");
    h.vscode.window.showWarningMessage = async () => "Excluir";
    await h.send("excluirModeloEmbeddingRag", { modelId: "new-model" });
    assert.equal(h.config.rag.embeddingModel, "");
    assert.ok(h.last("modeloEmbeddingRagExcluido"));
  });
});
