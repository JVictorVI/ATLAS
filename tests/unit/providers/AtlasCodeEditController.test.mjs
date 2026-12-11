import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createCodeEditEnvironment, editPlan } from "../../helpers/code-edit-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { until } from "../../helpers/async.mjs";

const load = await loadTypeScript("src/providers/AtlasCodeEditController.ts");
function create(t) {
  const h = createCodeEditEnvironment();
  const requests = [];
  const confirmation = { targetFile: "target.ts", summary: "Change", risk: "low", editCount: 1 };
  const editService = {
    applyEdit: async request => {
      requests.push(request);
      const approved = await request.confirm(confirmation);
      return { ...editPlan(), targetFile: "target.ts", documentUri: h.document.uri.toString(), approved, appliedEdits: approved ? 1 : 0 };
    },
  };
  const editor = { getChatEditorContext: () => h.getEditorContext(), getFullDocumentContext: () => h.getEditorContext() };
  const structure = {
    collect: async () => { h.calls.push(["structure"]); return {}; },
    buildSummary: () => "Structure", buildDiagnosticsSummary: () => "Diagnostics",
    buildSymbolRelationsSummary: async () => "Relations",
  };
  const { AtlasCodeEditController } = load(h.vscode);
  const controller = new AtlasCodeEditController(editService, editor, structure, h.deps.configManager, h.deps.inferenceService);
  t.after(() => {
    for (const generation of controller.serializeActiveGenerations()) { controller.cancelActiveEdit(generation); }
  });
  return Object.assign(h, { controller, editService, editor, structure, requests, Controller: AtlasCodeEditController });
}
const options = (generationId = "g1") => ({ userRequest: "Refatore o arquivo aberto", sessionId: "s1", generationId });
const waiting = h => h.controller.serializeActiveGenerations().some(item => item.pendingCodeEditConfirmation);

describe("AtlasCodeEditController", () => {
  test("deterministic intent guards distinguish editing from explanations and broad project requests", t => {
    const h = create(t);
    for (const request of ["Corrija o arquivo aberto", "Refatore esta função", "Aplique esta mudança no arquivo atual"]) {
      assert.equal(h.controller.isOperationalEditRequest(request), true, request);
    }
    for (const request of ["Não altere o código, apenas explique", "Como posso refatorar?", "Refatore o projeto inteiro"]) {
      assert.equal(h.controller.isOperationalEditRequest(request), false, request);
    }
  });

  test("explicit no-edit requests and disabled refactoring bypass the model classifier", async t => {
    const h = create(t);
    h.deps.configManager.useModelIntentDetectionForCodeEditing = () => true;
    assert.equal(await h.controller.shouldApplyDirectEditRequest("Não edite este arquivo"), false);
    h.config.custom.refactoring.enabled = false;
    assert.equal(await h.controller.shouldApplyDirectEditRequest("Refatore o arquivo aberto"), false);
    assert.equal(h.calls.some(([name]) => name === "infer"), false);
  });

  test("low-confidence model intent is rejected and malformed intent falls back to local heuristics", async t => {
    const h = create(t);
    h.deps.configManager.useModelIntentDetectionForCodeEditing = () => true;
    h.response = JSON.stringify({ shouldApplyCodeEdit: true, confidence: "low" });
    assert.equal(await h.controller.shouldApplyDirectEditRequest("Refatore o arquivo aberto"), false);
    h.response = "not JSON";
    assert.equal(await h.controller.shouldApplyDirectEditRequest("Refatore o arquivo aberto"), true);
  });

  test("classifier failure falls back to heuristics while cancellation is propagated", async t => {
    t.mock.method(console, "warn", () => {});
    const h = create(t);
    h.deps.configManager.useModelIntentDetectionForCodeEditing = () => true;
    h.deps.inferenceService.sendChat = async () => { throw new Error("Unavailable"); };
    assert.equal(await h.controller.shouldApplyDirectEditRequest("Refatore o arquivo aberto"), true);
    h.deps.inferenceService.sendChat = async () => { throw Object.assign(new Error("Canceled"), { name: "AbortError" }); };
    await assert.rejects(h.controller.shouldApplyDirectEditRequest("Refatore o arquivo aberto"), { name: "AbortError" });
  });

  test("missing editor context or disabled refactoring fails before calling the edit service", async t => {
    const h = create(t);
    h.editor.getChatEditorContext = () => null;
    await assert.rejects(h.controller.executeDirectEdit(h.webview, options()), /Abra um arquivo/);
    h.config.custom.refactoring.enabled = false;
    await assert.rejects(h.controller.executeDirectEdit(h.webview, options()), /desativada/);
    assert.equal(h.requests.length, 0);
  });

  test("architecture refactors reject a different file and code changed since the analysis", async t => {
    const h = create(t);
    const metadata = h.Controller.buildRefactorMetadata(h.getEditorContext());
    await assert.rejects(h.controller.executeArchitectureGuidedEdit(h.webview, { ...options(), analysisContent: "Analysis", refactorMetadata: { ...metadata, documentUri: "file:///different.ts" } }), /não corresponde/);
    h.document.setText("Changed since analysis");
    await assert.rejects(h.controller.executeArchitectureGuidedEdit(h.webview, { ...options(), analysisContent: "Analysis", refactorMetadata: metadata }), /mudou desde a análise/);
    assert.equal(h.requests.length, 0);
  });

  test("confirmation is tied to both session and generation and is consumed once", async t => {
    const h = create(t);
    const running = h.controller.executeDirectEdit(h.webview, { ...options(), ragContext: ["Relevant context"] });
    await until(() => waiting(h));
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "other", generationId: "g1" }, true), false);
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "s1", generationId: "old" }, true), false);
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "s1", generationId: "g1" }, true), true);
    assert.equal((await running).approved, true);
    assert.deepEqual(h.requests[0].ragContext, ["Relevant context"]);
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "s1" }, true), false);
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
    assert.equal(h.last("edicaoCodigoStatus").value.loading, false);
  });

  test("canceling the active generation rejects pending confirmation and cleans its status", async t => {
    const h = create(t);
    const running = h.controller.executeDirectEdit(h.webview, options());
    await until(() => waiting(h));
    h.controller.cancelActiveEdit({ sessionId: "s1", generationId: "wrong" });
    assert.equal(waiting(h), true);
    h.controller.cancelActiveEdit({ sessionId: "s1", generationId: "g1" });
    await assert.rejects(running, { name: "AbortError" });
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
    assert.equal(h.last("edicaoCodigoStatus").value.loading, false);
  });

  test("an external signal also releases pending confirmations when it is aborted", async t => {
    const h = create(t);
    const signal = new AbortController();
    const running = h.controller.executeDirectEdit(h.webview, { ...options(), signal: signal.signal });
    await until(() => waiting(h));
    signal.abort();
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "s1" }, true), false);
  });

  test("failed confirmation delivery rejects the operation instead of waiting indefinitely", async t => {
    const h = create(t);
    h.webview.postMessage = async message => {
      h.messages.push(message);
      return message.type !== "edicaoCodigoAguardandoConfirmacao";
    };
    await assert.rejects(h.controller.executeDirectEdit(h.webview, options()), /confirmação da edição visível/);
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("a superseded generation cannot clear the new generation's active confirmation", async t => {
    const h = create(t);
    const first = h.controller.executeDirectEdit(h.webview, options("old"));
    await until(() => waiting(h));
    const second = h.controller.executeDirectEdit(h.webview, options("new"));
    await assert.rejects(first, { name: "AbortError" });
    await until(() => h.controller.serializeActiveGenerations().some(item => item.generationId === "new" && item.pendingCodeEditConfirmation));
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "s1", generationId: "old" }, true), false);
    assert.equal(h.controller.resolvePendingConfirmation({ sessionId: "s1", generationId: "new" }, false), true);
    assert.equal((await second).approved, false);
  });

  test("an edit-service failure releases the active generation and resets loading", async t => {
    const h = create(t);
    h.editService.applyEdit = async () => { throw new Error("Invalid plan"); };
    await assert.rejects(h.controller.executeDirectEdit(h.webview, options()), /Invalid plan/);
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
    assert.equal(h.last("edicaoCodigoStatus").value.loading, false);
  });

  test("static analysis is supplied only when authorized by both settings and context profile", async t => {
    const h = create(t);
    h.config.custom.contextProfiles.local = { ...h.deps.configManager.getContextProfile(), mode: "custom", includeStaticAnalysis: true };
    h.config.custom.staticAnalysis.includeDiagnostics = true;
    h.config.custom.staticAnalysis.includeSymbolRelations = true;
    const running = h.controller.executeDirectEdit(h.webview, options());
    await until(() => waiting(h));
    assert.equal(h.requests[0].structureContext, "Structure\n\nDiagnostics\n\nRelations");
    h.controller.resolvePendingConfirmation({ sessionId: "s1", generationId: "g1" }, false);
    await running;
  });
});
