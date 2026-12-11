import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatCodeActionController");
function addAnalysis(h) {
  h.state.sessions[0].messages.push({ role: "assistant", content: "Analysis", metadata: {
    mode: "architectural-analysis", generationId: "analysis", refactorable: true, refactorContext: { fileName: "target.ts" },
  } });
}

describe("ChatCodeActionController", () => {
  test("stale confirmations are acknowledged without claiming an edit was accepted", async () => {
    const h = create();
    h.deps.resolveCodeEditConfirmation = () => false;
    await h.controller.handleCodeEditConfirmation({ approved: true, generationId: "stale" }, h.webview);
    assert.deepEqual(h.last("edicaoCodigoConfirmacaoRecebida").value, {
      accepted: false, approved: true, message: "Esta confirmação não está mais disponível.",
    });
  });

  test("disabled refactoring fails before calling the edit service", async () => {
    const h = create();
    h.config.custom.refactoring.enabled = false;
    await h.controller.handleArchitectureGuidedRefactor({ generationId: "edit" }, h.webview);
    assert.match(h.last("erro").value, /desativada/);
    assert.equal(h.calls.some(([name]) => name === "architectureEdit"), false);
  });

  test("an explicit missing analysis cannot silently fall back to a different analysis", async () => {
    const h = create();
    addAnalysis(h);
    await h.controller.handleArchitectureGuidedRefactor({ analysisGenerationId: "missing", generationId: "edit" }, h.webview);
    assert.match(h.last("erro").value, /localizar a análise/);
    assert.equal(h.last("erro").generationId, "edit");
    assert.equal(h.calls.some(([name]) => name === "architectureEdit"), false);
  });

  test("RAG retrieval failure allows an authorized refactor to continue without context", async t => {
    t.mock.method(console, "warn", () => {});
    const h = create();
    addAnalysis(h);
    h.config.rag.useInCodeEditing = true;
    h.deps.getRagContext = async () => { throw new Error("RAG unavailable"); };
    await h.controller.handleArchitectureGuidedRefactor({ generationId: "edit" }, h.webview);
    assert.deepEqual(h.calls.find(([name]) => name === "architectureEdit")[2].ragContext, []);
    assert.ok(h.last("novaResposta"));
  });

  test("an aborted edit reports cancellation without writing messages into session history", async () => {
    const h = create();
    addAnalysis(h);
    h.deps.executeArchitectureGuidedEdit = async () => { throw Object.assign(new Error("Canceled"), { name: "AbortError" }); };
    await h.controller.handleArchitectureGuidedRefactor({ generationId: "edit" }, h.webview);
    assert.equal(h.last("geracaoCancelada").generationId, "edit");
    assert.equal(h.state.sessions[0].messages.length, 1);
    assert.equal(h.last("erro"), undefined);
  });
});
