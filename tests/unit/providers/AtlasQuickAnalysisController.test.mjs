import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, test } from "node:test";
import { deferred, until } from "../../helpers/async.mjs";
import { createQuickAnalysisControllerEnvironment as create, quickIssue } from "../../helpers/quick-analysis-environment.mjs";
import { createRealPromptEnvironment } from "../../helpers/prompt-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const options = (generationId = "g1", sessionId = "s1") => ({ sessionId, generationId, source: "chat" });
const statuses = h => h.messages.filter(message => message.type === "analiseRapidaStatus").map(message => message.value.loading);
const canceled = h => h.messages.some(message => message.type === "geracaoCancelada");

describe("AtlasQuickAnalysisController", () => {
  test("creates distinct blue, yellow and red decorations and subscribes to editor/document lifecycle events", t => {
    const h = create(t);
    assert.equal(h.decorations.length, 3);
    assert.deepEqual(h.decorations.map(({ options: value }) => value.borderColor), ["rgba(37, 99, 235, 0.95)", "rgba(202, 138, 4, 0.98)", "rgba(185, 28, 28, 1)"]);
    assert.ok(h.decorations.every(({ options: value }) => value.overviewRulerLane === h.vscode.OverviewRulerLane.Right && value.isWholeLine === false));
    assert.deepEqual(Object.values(h.events).map(event => event.size()), [1, 1, 1, 1]);
    assert.equal(h.controller.hasActiveDecorations(), false);
    assert.equal(h.controller.hasAnalyzableEditor(), true);
  });

  test("missing or whitespace-only editors report a warning without starting analysis", async t => {
    const h = create(t);
    h.vscode.window.activeTextEditor = undefined;
    await h.execute(options());
    assert.match(h.last("erro").value, /Nenhum arquivo válido/);
    assert.equal(h.last("erro").sessionId, "s1");
    assert.equal(h.notifications.at(-1)[0], "warning");
    h.vscode.window.activeTextEditor = h.editor;
    h.document.setText(" \n \t");
    await h.execute(options());
    assert.equal(h.requests.length, 0);
    assert.deepEqual(h.controller.getActiveAnalyses(), []);
  });

  test("a context for a different document is rejected before invoking inference", async t => {
    const h = create(t);
    const other = h.makeDocument("other.ts");
    const context = h.editorContext.getFullDocumentContext();
    h.editorContext.getFullDocumentContext = () => ({ ...context, document: other });
    await h.execute(options());
    assert.match(h.last("erro").value, /editor ativo correspondente/);
    assert.equal(h.requests.length, 0);
  });

  test("successful execution analyzes the full document, posts statuses and applies source-aligned decoration ranges", async t => {
    const h = create(t);
    h.editor.selection = { isEmpty: false, start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const before = h.document.getText();
    await h.execute();
    assert.deepEqual(h.requests[0].slice(0, 4), [h.document, before, "typescript", "target.ts"]);
    assert.ok(h.requests[0][4] instanceof AbortSignal);
    assert.deepEqual(statuses(h), [true, false]);
    assert.deepEqual(h.last("analiseRapidaConcluida").value, { source: "button", total: 1, issues: [quickIssue()] });
    const range = h.ranges()[0].range;
    assert.deepEqual([range.start.line, range.start.character, range.end.line, range.end.character], [0, 0, 1, 6]);
    assert.deepEqual(h.availability.at(-1), [true, true]);
    assert.equal(h.controller.hasActiveDecorations(), true);
    assert.equal(h.document.getText(), before);
    assert.deepEqual(h.applied, []);
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("an empty result clears previous markings and reports zero findings", async t => {
    const h = create(t);
    await h.execute(options());
    h.analyze = async () => [];
    await h.execute(options("g2"));
    assert.deepEqual(h.last("analiseRapidaConcluida").value, { source: "chat", total: 0, issues: [] });
    assert.equal(h.controller.hasActiveDecorations(), false);
    assert.deepEqual(h.ranges(), []);
    assert.ok(h.notifications.some(([, message]) => /nenhuma evidência/.test(message)));
  });

  test("findings are clamped to document bounds, trimmed and filtered without mutating source records", async t => {
    const h = create(t);
    const findings = Object.freeze([
      Object.freeze(quickIssue({ startLine: -5, endLine: 999, message: "  First  ", impact: " Impact ", suggestion: " Fix " })),
      Object.freeze(quickIssue({ startLine: 3, endLine: 1, severity: "low", message: "Second" })),
      Object.freeze(quickIssue({ message: " \t " })),
    ]);
    h.analyze = async () => findings;
    await h.execute();
    assert.deepEqual(h.last("analiseRapidaConcluida").value.issues, [quickIssue({ startLine: 1, endLine: 3, message: "First", impact: "Impact", suggestion: "Fix" }), quickIssue({ startLine: 3, endLine: 3, severity: "low", message: "Second" })]);
    assert.equal(findings[0].startLine, -5);
    assert.equal(h.ranges().length, 2);
  });

  test("all severities are grouped separately and hover messages contain the observed problem, impact and suggestion", async t => {
    const h = create(t);
    h.analyze = async () => [quickIssue({ severity: "low", startLine: 1, endLine: 1 }), quickIssue(), quickIssue({ severity: "high", startLine: 3, endLine: 3 })];
    await h.execute(options());
    assert.deepEqual(h.decorations.map(type => h.editor.decorations.get(type).length), [1, 1, 1]);
    for (const [index, label] of ["Baixo impacto", "Médio impacto", "Alto impacto"].entries()) {
      const hover = h.editor.decorations.get(h.decorations[index])[0].hoverMessage;
      assert.ok(hover.value.includes(`ATLAS - ${label}`));
      assert.ok(hover.value.includes("Categoria:** Acoplamento"));
      assert.ok(hover.value.includes("Observed coupling"));
      assert.ok(hover.value.includes("Harder to test"));
      assert.ok(hover.value.includes("Isolate the dependency"));
      assert.ok(hover.value.includes("deve ser validada no contexto"));
      assert.notEqual(hover.isTrusted, true);
    }
    assert.match(h.ranges()[0].hoverMessage.value, /Linha 1/);
    assert.match(h.ranges()[1].hoverMessage.value, /Linhas 1-2/);
  });

  test("category labels cover the taxonomy and empty optional details do not create empty hover sections", async t => {
    const h = create(t);
    const labels = { coupling: "Acoplamento", cohesion: "Coesão", responsibility: "Responsabilidade", abstraction: "Abstração", dependency: "Dependência", layering: "Camadas", solid: "SOLID", grasp: "GRASP", maintainability: "Manutenibilidade" };
    for (const [category, label] of Object.entries(labels)) {
      h.analyze = async () => [quickIssue({ category, impact: "", suggestion: "" })];
      await h.execute();
      const hover = h.ranges()[0].hoverMessage.value;
      assert.ok(hover.includes(`Categoria:** ${label}`));
      assert.equal(hover.includes("Por que isso é um problema"), false);
      assert.equal(hover.includes("Como melhorar"), false);
    }
  });

  for (const failure of [new Error("Model unavailable"), "Unknown failure"]) {
    test(`analysis failure reports an error, clears loading and retains previous valid markings (${typeof failure})`, async t => {
      const h = create(t);
      await h.execute();
      const previous = h.ranges();
      h.analyze = async () => { throw failure; };
      await h.execute(options());
      assert.equal(h.last("erro").value, failure instanceof Error ? failure.message : "Erro ao executar análise rápida.");
      assert.equal(h.last("erro").generationId, "g1");
      assert.deepEqual(statuses(h), [true, false, true, false]);
      assert.deepEqual(h.ranges(), previous);
      assert.deepEqual(h.controller.getActiveAnalyses(), []);
    });
  }

  test("canceling by generation ignores unrelated targets and suppresses late findings", async t => {
    const h = create(t);
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute(options());
    await until(() => h.requests.length === 1);
    h.controller.cancelActiveAnalysis({ sessionId: "other" });
    h.controller.cancelActiveAnalysis({ sessionId: "s1", generationId: "old" });
    h.controller.cancelActiveAnalysis();
    assert.equal(h.requests[0][4].aborted, false);
    h.controller.cancelActiveAnalysis({ generationId: "g1" });
    assert.equal(h.requests[0][4].aborted, true);
    gate.resolve([quickIssue()]); await pending;
    assert.equal(canceled(h), true);
    assert.equal(h.last("analiseRapidaConcluida"), undefined);
    assert.deepEqual(h.ranges(), []);
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("an already aborted caller signal prevents analysis dispatch", async t => {
    const h = create(t);
    const parent = new AbortController(); parent.abort();
    await h.execute({ ...options(), signal: parent.signal });
    assert.equal(h.requests.length, 0);
    assert.equal(canceled(h), true);
    assert.deepEqual(statuses(h), [true, false]);
  });

  test("caller cancellation reaches inference and releases the external signal subscription", async t => {
    const h = create(t);
    const parent = new AbortController();
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute({ ...options(), signal: parent.signal });
    await until(() => h.requests.length === 1);
    parent.abort();
    assert.equal(h.requests[0][4].aborted, true);
    gate.resolve([quickIssue()]); await pending;
    assert.equal(canceled(h), true);
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
  });

  test("controller cancellation also stops a chat analysis supplied with an external signal without aborting its owner", async t => {
    const h = create(t);
    const parent = new AbortController();
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute({ ...options(), signal: parent.signal });
    await until(() => h.requests.length === 1);
    h.controller.cancelActiveAnalysis({ sessionId: "s1" });
    const aborted = h.requests[0][4].aborted;
    gate.resolve([]); await pending;
    assert.equal(aborted, true);
    assert.equal(parent.signal.aborted, false);
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
    assert.equal(canceled(h), true);
  });

  test("cancellation while initial status delivery is pending avoids calling the service", async t => {
    const h = create(t);
    const gate = deferred();
    const post = h.webview.postMessage;
    h.webview.postMessage = async message => { await post(message); if (message.type === "analiseRapidaStatus" && message.value.loading) { await gate.promise; } return true; };
    const pending = h.execute(options());
    h.controller.cancelActiveAnalysis({ sessionId: "s1" });
    gate.resolve(); await pending;
    assert.equal(h.requests.length, 0);
    assert.equal(canceled(h), true);
  });

  test("successful and failed executions release caller signal subscriptions without canceling their owner", async t => {
    const h = create(t);
    const parent = new AbortController();
    await h.execute({ ...options(), signal: parent.signal });
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
    assert.notEqual(h.requests[0][4], parent.signal);
    assert.equal(parent.signal.aborted, false);
    h.analyze = async () => { throw new Error("Inference failed"); };
    await h.execute({ ...options("failed"), signal: parent.signal });
    assert.equal(h.last("erro").value, "Inference failed");
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
    assert.equal(parent.signal.aborted, false);
  });

  test("replacing a generation aborts the previous chat request and its completion cannot clear the replacement", async t => {
    const h = create(t);
    const first = deferred(); const second = deferred();
    const parent = new AbortController(); const nextParent = new AbortController();
    h.analyze = () => h.requests.length === 1 ? first.promise : second.promise;
    const old = h.execute({ ...options("old"), signal: parent.signal });
    await until(() => h.requests.length === 1);
    const latest = h.execute({ ...options("new"), signal: nextParent.signal });
    await until(() => h.requests.length === 2);
    const oldAborted = h.requests[0][4].aborted;
    first.resolve([quickIssue({ message: "Old result" })]); await old;
    assert.deepEqual(h.controller.serializeActiveGenerations(), [{ sessionId: "s1", generationId: "new", userContent: "", partialContent: "", isStreaming: false, forcedMode: "quick-analysis" }]);
    second.resolve([quickIssue({ message: "Latest result" })]); await latest;
    assert.equal(oldAborted, true);
    assert.equal(parent.signal.aborted, false);
    assert.equal(h.last("analiseRapidaConcluida").value.issues[0].message, "Latest result");
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
    assert.equal(getEventListeners(nextParent.signal, "abort").length, 0);
  });

  test("different sessions can analyze different documents concurrently and retain their own results", async t => {
    const h = create(t);
    const first = deferred(); const second = deferred();
    const other = h.makeEditor(h.makeDocument("other.ts"));
    h.analyze = document => document === h.document ? first.promise : second.promise;
    const initial = h.execute(options("g1", "s1"));
    await until(() => h.requests.length === 1);
    h.activate(other);
    const next = h.execute(options("g2", "s2"));
    await until(() => h.requests.length === 2);
    assert.equal(h.controller.getActiveAnalyses().length, 2);
    first.resolve([quickIssue({ message: "First document" })]); await initial;
    assert.equal(h.controller.getActiveAnalyses().length, 1);
    second.resolve([quickIssue({ message: "Other document" })]); await next;
    assert.match(h.ranges(h.editor)[0].hoverMessage.value, /First document/);
    assert.match(h.ranges(other)[0].hoverMessage.value, /Other document/);
    assert.deepEqual(h.controller.getActiveAnalyses(), []);
  });

  test("a background document completing does not advertise markings for an unrelated active editor", async t => {
    const h = create(t);
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute(options());
    await until(() => h.requests.length === 1);
    h.activate(h.makeEditor(h.makeDocument("other.ts")));
    gate.resolve([quickIssue()]); await pending;
    assert.equal(h.controller.hasActiveDecorations(), false);
    assert.deepEqual(h.availability.at(-1), [false, true]);
    h.activate(h.editor);
    assert.equal(h.controller.hasActiveDecorations(), true);
  });

  test("editing a document cancels its pending analysis and prevents stale markings", async t => {
    const h = create(t);
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute(options());
    await until(() => h.requests.length === 1);
    h.change(h.document, "changed\nnew\ncontent");
    const aborted = h.requests[0][4].aborted;
    gate.resolve([quickIssue()]); await pending;
    assert.equal(aborted, true);
    assert.equal(h.last("analiseRapidaConcluida"), undefined);
    assert.equal(h.last("erro"), undefined);
    assert.equal(canceled(h), true);
    assert.deepEqual(h.ranges(), []);
  });

  test("version checks discard outdated results even if the document-change event was missed", async t => {
    const h = create(t);
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute(options());
    await until(() => h.requests.length === 1);
    h.document.setText("changed\nnew\ncontent");
    gate.resolve([quickIssue()]); await pending;
    assert.equal(h.last("analiseRapidaConcluida"), undefined);
    assert.equal(canceled(h), true);
    assert.deepEqual(h.ranges(), []);
  });

  test("editing one document cancels only its analysis while a different session can finish normally", async t => {
    const h = create(t);
    const first = deferred(); const second = deferred();
    const other = h.makeEditor(h.makeDocument("other.ts"));
    h.analyze = document => document === h.document ? first.promise : second.promise;
    const pending = h.execute(options("g1", "s1"));
    await until(() => h.requests.length === 1);
    h.activate(other);
    const next = h.execute(options("g2", "s2"));
    await until(() => h.requests.length === 2);
    h.change(h.document, "changed\nnew\ncontent");
    const aborted = h.requests.map(request => request[4].aborted);
    first.resolve([quickIssue()]); second.resolve([quickIssue()]);
    await Promise.all([pending, next]);
    assert.deepEqual(aborted, [true, false]);
    assert.deepEqual(h.messages.filter(message => message.type === "analiseRapidaConcluida").map(message => message.sessionId), ["s2"]);
    assert.equal(h.ranges(other).length, 1);
    assert.deepEqual(h.ranges(h.editor), []);
  });

  test("closing the document cancels pending work and prevents a late result from being applied", async t => {
    const h = create(t);
    const gate = deferred();
    h.analyze = () => gate.promise;
    const pending = h.execute(options());
    await until(() => h.requests.length === 1);
    h.close(h.document);
    const aborted = h.requests[0][4].aborted;
    gate.resolve([quickIssue()]); await pending;
    assert.equal(aborted, true);
    assert.equal(h.last("analiseRapidaConcluida"), undefined);
    assert.equal(canceled(h), true);
    assert.deepEqual(h.ranges(), []);
  });

  test("tab and visible-editor events restore cached decorations for the correct URI", async t => {
    const h = create(t);
    await h.execute();
    h.activate(undefined);
    assert.deepEqual(h.availability.at(-1), [false, false]);
    h.activate(h.makeEditor(h.makeDocument("other.ts")));
    assert.deepEqual(h.availability.at(-1), [false, true]);
    h.activate(h.editor);
    assert.deepEqual(h.availability.at(-1), [true, true]);
    const duplicate = h.makeEditor();
    h.show([h.editor, duplicate]);
    assert.equal(h.ranges(duplicate).length, 1);
    assert.equal(h.ranges(duplicate)[0].range.start.line, 0);
  });

  test("document edits clear cached markings in every visible copy while preserving unrelated documents", async t => {
    const h = create(t);
    await h.execute();
    const duplicate = h.makeEditor();
    h.show([h.editor, duplicate]);
    h.change(h.document, "changed\ncontent");
    assert.deepEqual(h.ranges(h.editor), []);
    assert.deepEqual(h.ranges(duplicate), []);
    assert.equal(h.controller.hasActiveDecorations(), false);
    assert.deepEqual(h.availability.at(-1), [false, true]);
    h.change(h.makeDocument("untracked.ts"), "unrelated");
    assert.deepEqual(h.ranges(), []);
  });

  test("clearing decorations handles missing editors, empty markings and optional availability callbacks", async t => {
    const h = create(t, { withAvailability: false });
    h.activate(undefined);
    h.controller.clearActiveDecorations();
    assert.equal(h.notifications.at(-1)[0], "warning");
    h.controller.clearDecorations();
    h.activate(h.editor);
    h.controller.clearActiveDecorations();
    assert.match(h.notifications.at(-1)[1], /não há marcações/);
    await h.execute();
    h.controller.clearActiveDecorations();
    assert.match(h.notifications.at(-1)[1], /marcações.*removidas/);
    assert.equal(h.controller.hasActiveDecorations(), false);
    assert.deepEqual(h.ranges(), []);
  });

  test("initial webview delivery errors do not start inference and are followed by loading cleanup", async t => {
    const h = create(t);
    const post = h.webview.postMessage;
    let first = true;
    h.webview.postMessage = async message => { if (first) { first = false; throw new Error("Webview failed"); } return post(message); };
    await h.execute(options());
    assert.equal(h.requests.length, 0);
    assert.equal(h.last("erro").value, "Webview failed");
    assert.deepEqual(statuses(h), [false]);
    assert.deepEqual(h.controller.getActiveAnalyses(), []);
  });

  test("disposal aborts running chat analyses, removes signal/event subscriptions and is idempotent", async t => {
    const h = create(t);
    const gate = deferred(); const parent = new AbortController();
    h.analyze = () => gate.promise;
    const pending = h.execute({ ...options(), signal: parent.signal });
    await until(() => h.requests.length === 1);
    h.controller.dispose();
    const aborted = h.requests[0][4].aborted;
    const active = h.controller.getActiveAnalyses();
    gate.resolve([quickIssue()]); await pending;
    assert.equal(aborted, true);
    assert.deepEqual(active, []);
    assert.equal(h.last("analiseRapidaConcluida"), undefined);
    assert.equal(h.last("erro"), undefined);
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
    assert.ok(Object.values(h.events).every(event => event.size() === 0));
    h.controller.dispose();
    assert.deepEqual(h.decorations.map(value => value.disposed), [1, 1, 1]);
  });

  test("a disposed controller does not accept new analysis work", async t => {
    const h = create(t);
    h.controller.dispose();
    await h.execute(options());
    assert.equal(h.requests.length, 0);
    assert.deepEqual(h.controller.getActiveAnalyses(), []);
    assert.deepEqual(h.messages, []);
  });

  test("real service, prompt assembly and editor context deliver normalized findings to the correct editor lines", async t => {
    const h = create(t);
    const realPrompt = createRealPromptEnvironment(t);
    const { AtlasQuickAnalysisService } = (await loadTypeScript("src/services/AtlasQuickAnalysisService.ts"))({});
    let sent;
    const service = new AtlasQuickAnalysisService(realPrompt.service, { sendChat: async messages => { sent = messages; return { content: JSON.stringify([quickIssue({ startLine: "2", endLine: "999", severity: "ALTA", category: "dependência" })]) }; } }, {}, { isStaticAnalysisEnabledFor: () => false });
    h.analyze = (...args) => service.analyzeCode(...args);
    await h.execute(options());
    assert.deepEqual(h.last("analiseRapidaConcluida").value.issues, [quickIssue({ startLine: 2, endLine: 3, severity: "high", category: "dependency" })]);
    assert.match(sent[0].content, /retornar exclusivamente uma lista JSON/);
    assert.equal(h.ranges()[0].range.start.line, 1);
    assert.equal(h.ranges()[0].range.end.line, 2);
    assert.equal(realPrompt.repositoryReads, 0);
  });
});
