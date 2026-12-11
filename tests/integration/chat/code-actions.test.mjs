import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createHarness } from "../../helpers/chat-router-harness.mjs";

describe("code-actions", () => {
  test("quick analysis and code-edit confirmation retain generation identifiers", async () => {
    const h = createHarness();
    await h.send("executarAnaliseRapida", { generationId: "gen-1" });
    assert.deepEqual(h.calls.find(([name]) => name === "quickAnalysis")[2], { source: "button", sessionId: "session-1", generationId: "gen-1" });
    h.deps.configManager.requireResolvedSelectionForCurrentMode = () => { throw new Error("Choose a model"); };
    await h.send("executarAnaliseRapida", { sessionId: "other", generationId: "gen-2" });
    assert.equal(h.last("erro").generationId, "gen-2");
    assert.equal(h.calls.filter(([name]) => name === "quickAnalysis").length, 1);
    await h.send("responderConfirmacaoEdicaoCodigo", { approved: "yes", generationId: "gen-2" });
    assert.equal(h.last("edicaoCodigoConfirmacaoRecebida").value.accepted, false);
    assert.equal(h.calls.some(([name]) => name === "confirmation"), false);
    await h.send("cancelarGeracao", { sessionId: "session-1", generationId: "gen-1" });
    for (const name of ["cancelQuick", "cancelEdit"]) {
      assert.deepEqual(h.calls.find(([call]) => call === name)[1], { sessionId: "session-1", generationId: "gen-1" });
    }
  });

  test("architecture edits use the selected analysis, approved result and authorized RAG", async () => {
    const h = createHarness();
    h.config.rag.useInCodeEditing = true;
    h.state.sessions[0].messages = [
      { role: "assistant", content: "Selected analysis", metadata: { mode: "architectural-analysis", generationId: "analysis-1", refactorable: true, refactorContext: { fileName: "target.ts" } } },
      { role: "assistant", content: "Other analysis", metadata: { mode: "architectural-analysis", generationId: "analysis-2", refactorable: true, refactorContext: { fileName: "other.ts" } } },
    ];
    await h.send("executarRefatoracaoArquitetural", { analysisGenerationId: "analysis-1", generationId: "edit-1" });
    const edit = h.calls.find(([name]) => name === "architectureEdit")[2];
    assert.equal(edit.analysisContent, "Selected analysis");
    assert.deepEqual(edit.ragContext, ["RAG context"]);
    assert.equal(h.last("novaResposta").generationId, "edit-1");
    assert.equal(h.state.sessions[0].messages.at(-1).content, "Changes applied");
    h.deps.executeArchitectureGuidedEdit = async () => ({ approved: false });
    await h.send("executarRefatoracaoArquitetural", { generationId: "declined" });
    assert.equal(h.last("edicaoCodigoCancelada").generationId, "declined");
    assert.equal(h.state.sessions[0].messages.length, 4);
  });

  test("cloud refactoring omits RAG when cloud context is disabled", async () => {
    const h = createHarness();
    h.config.llms.selection.mode = "cloud";
    h.config.rag.useInCodeEditing = true;
    h.state.sessions[0].messages = [{ role: "assistant", content: "Analysis", metadata: { mode: "architectural-analysis", refactorable: true, refactorContext: {} } }];
    h.deps.getRagContext = async () => { throw new Error("Must not retrieve private context"); };
    await h.send("executarRefatoracaoArquitetural");
    assert.deepEqual(h.calls.find(([name]) => name === "architectureEdit")[2].ragContext, []);
  });
});
