import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatRagDocumentsController");

describe("ChatRagDocumentsController", () => {
  test("canceling file selection returns the existing documents without starting an import", async () => {
    const h = create();
    h.state.documents = [{ sourceId: "existing" }];
    let imports = 0;
    h.deps.addExternalRagDocuments = async () => { imports++; };
    await h.controller.handleAddExternalRagDocuments(h.webview);
    assert.equal(imports, 0);
    assert.equal(h.last("documentosExternosRagAtualizados").value.cancelled, true);
    assert.deepEqual(h.last("documentosExternosRagAtualizados").value.documents, h.state.documents);
  });

  test("an import reports progress, imported counts and skipped files, then releases cancellation state", async () => {
    const h = create();
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("guide.pdf")];
    h.deps.addExternalRagDocuments = async (uris, report, signal) => {
      assert.equal(uris.length, 1);
      assert.equal(signal.aborted, false);
      await report({ processedFiles: 1, totalFiles: 2, currentFile: "guide.pdf" });
      return { documents: [{ sourceId: "d1" }], imported: [{ sourceId: "d1" }], skipped: [{ path: "bad.pdf", reason: "Invalid" }] };
    };
    await h.controller.handleAddExternalRagDocuments(h.webview);
    assert.equal(h.last("progressoIndexacaoDocumentoExternoRag").value.currentFile, "guide.pdf");
    assert.equal(h.last("documentosExternosRagAtualizados").value.importedCount, 1);
    assert.equal(h.last("documentosExternosRagAtualizados").value.skipped[0].path, "bad.pdf");
    await h.controller.handleCancelExternalRagDocuments(h.webview);
    assert.ok(h.last("cancelamentoIndexacaoDocumentoExternoRagIndisponivel"));
  });

  test("import failures publish errors and release their cancellation handle", async () => {
    const h = create();
    h.vscode.window.showOpenDialog = async () => [h.vscode.Uri.file("guide.pdf")];
    h.deps.addExternalRagDocuments = async () => { throw new Error("Parser failed"); };
    await h.controller.handleAddExternalRagDocuments(h.webview);
    assert.equal(h.last("erro").value, "Parser failed");
    await h.controller.handleCancelExternalRagDocuments(h.webview);
    assert.ok(h.last("cancelamentoIndexacaoDocumentoExternoRagIndisponivel"));
  });

  test("declining document deletion returns a canceled result and preserves the document", async () => {
    const h = create();
    h.state.documents = [{ sourceId: "keep" }];
    await h.controller.handleDeleteExternalRagDocument({ sourceId: "keep" }, h.webview);
    assert.equal(h.last("documentosExternosRagAtualizados").value.cancelled, true);
    assert.deepEqual(h.state.documents, [{ sourceId: "keep" }]);
  });

  test("a failed clear operation reports failure without claiming documents were removed", async () => {
    const h = create();
    h.vscode.window.showWarningMessage = async () => "Remover todos";
    h.deps.clearExternalRagDocuments = async () => { throw new Error("Database locked"); };
    await h.controller.handleClearExternalRagDocuments(h.webview);
    assert.equal(h.last("erro").value, "Database locked");
    assert.equal(h.last("documentosExternosRagAtualizados"), undefined);
  });
});
