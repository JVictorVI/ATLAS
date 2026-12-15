import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createResponseUnitEnvironment as create, abortError, responseSource } from "../../helpers/response-unit-environment.mjs";
import { until } from "../../helpers/async.mjs";

const operations = (h, name) => h.operations.filter(call => call[0] === name);
async function pending(h, options = {}) {
  h.config.custom.localEngine.stream = true;
  const gate = h.defer(); h.infer = async (_messages, onChunk) => { await onChunk("  Partial answer  "); return gate.promise; };
  const task = h.send(options); await until(() => Boolean(h.last("respostaParcial")));
  return { gate, task, request: h.requests.at(-1) };
}

describe("ChatResponseController unit", () => {
  test("a nonstreaming question passes assembled messages to inference and persists both roles with metadata", async t => {
    const h = create(t); h.history = [{ role: "user", content: "Previous" }]; h.state.sessions[0].architecturalSummary = "Architectural memory";
    await h.send(); assert.equal(h.last("erro"), undefined); assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].messages, h.promptMessages); assert.equal(h.requests[0].onChunk, undefined);
    assert.equal(h.requests[0].options.signal.aborted, false);
    assert.deepEqual(h.prompts[0], {
      userQuestion: "Question", history: h.history, analysisContext: [], ragContext: [], hasCodeContext: false,
      forcedMode: undefined, architecturalSummary: "Architectural memory", contextProfile: h.profile,
    });
    const messages = h.state.sessions[0].messages;
    assert.deepEqual(messages.map(message => [message.role, message.content]), [["user", "Question"], ["assistant", "Answer"]]);
    assert.deepEqual(h.last("novaResposta").metadata, { ...messages[1].metadata, providerId: "local", providerKind: "local", modelId: "local-1", finishReason: "stop", usage: h.result.usage, createdAt: h.result.createdAt });
    assert.equal(h.last("novaResposta").sessionId, "session-1"); assert.equal(h.last("novaResposta").generationId, "generation-1");
    assert.deepEqual(h.controller.serializeActiveGenerations(), []); assert.equal(operations(h, "summarize")[0][2], h.profile.historyWindowSize);
  });

  test("trims supplied session/generation identifiers and falls back to the active session for blank IDs", async t => {
    const h = create(t); await h.send({ sessionId: " session-1 ", generationId: " gen " });
    assert.equal(h.last("novaResposta").generationId, "gen"); assert.equal(operations(h, "ensureSession").length, 0);
    await h.send({ sessionId: "  ", generationId: "  " });
    assert.equal(operations(h, "ensureSession").length, 1); assert.equal(h.last("novaResposta").generationId, undefined);
  });

  test("an unknown requested session fails without changing the active session or invoking inference", async t => {
    const h = create(t); await h.send({ sessionId: "missing" });
    assert.match(h.last("erro").value, /Sessão "missing" não encontrada/); assert.equal(h.state.activeSessionId, "session-1");
    assert.deepEqual(h.requests, []); assert.equal(operations(h, "append").length, 0);
  });

  test("selection validation runs before accessing session history, editor context or inference", async t => {
    const h = create(t); h.selectionError = new Error("Select a model"); await h.send();
    assert.equal(h.last("erro").value, "Select a model"); assert.deepEqual(h.operations, [["selection"]]); assert.deepEqual(h.requests, []);
  });

  test("an execution-mode configuration read failure follows the normal error protocol", async t => {
    const h = create(t); const error = new Error("Configuration unavailable"); h.deps.configManager.isLocalMode = () => { throw error; };
    await h.send(); assert.equal(h.last("erro").value, error.message); assert.deepEqual(h.requests, []);
  });

  for (const [mode, engine, cloudStream, expected] of [["local", { stream: false }, true, false], ["local", { stream: true }, false, true], ["local", null, false, true], ["cloud", { stream: false }, true, true], ["cloud", { stream: true }, false, false]]) {
    test(`selects ${expected ? "streaming" : "nonstreaming"} for ${mode} with engine=${JSON.stringify(engine)} and cloud stream=${cloudStream}`, async t => {
      const h = create(t); h.config.llms.selection.mode = mode; h.config.custom.localEngine = engine; h.config.cloudConfigs.stream = cloudStream;
      await h.send(); assert.equal(typeof h.requests[0].onChunk === "function", expected);
      assert.ok(h.last(expected ? "fimResposta" : "novaResposta"));
    });
  }

  test("streaming awaits webview delivery and exposes independent partial-generation snapshots", async t => {
    const h = create(t); h.config.custom.localEngine.stream = true; const gate = h.defer(); const delivery = h.defer();
    const post = h.webview.postMessage;
    h.webview.postMessage = async message => { await post(message); if (message.type === "respostaParcial") { await delivery.promise; } return true; };
    let chunkDelivered = false;
    h.infer = async (_messages, onChunk) => { await onChunk("Partial"); chunkDelivered = true; return gate.promise; };
    const task = h.send(); await until(() => Boolean(h.last("respostaParcial"))); assert.equal(chunkDelivered, false);
    const snapshot = h.controller.serializeActiveGenerations()[0]; assert.equal(snapshot.partialContent, "Partial"); assert.equal(snapshot.isStreaming, true);
    snapshot.partialContent = "Modified externally"; assert.equal(h.controller.serializeActiveGenerations()[0].partialContent, "Partial");
    delivery.resolve(); await until(() => chunkDelivered); gate.resolve(h.result); await task;
    assert.equal(h.last("fimResposta").metadata.modelId, "local-1"); assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("an inference failure reports its message and releases the active generation", async t => {
    const h = create(t); h.infer = async () => { throw new Error("Provider failed"); }; await h.send();
    assert.equal(h.last("erro").value, "Provider failed"); assert.deepEqual(h.controller.serializeActiveGenerations(), []);
    assert.equal(operations(h, "append").length, 0); assert.ok(h.notifications.some(([level]) => level === "error"));
  });

  test("an AbortError from inference uses the cancellation protocol without an error notification", async t => {
    const h = create(t); h.infer = async () => { throw abortError(); }; await h.send();
    assert.equal(h.last("erro"), undefined); assert.equal(h.last("geracaoCancelada").generationId, "generation-1");
    assert.equal(h.notifications.some(([level]) => level === "error"), false);
  });

  test("background summarization rejection is logged without turning a completed answer into a failure", async t => {
    const h = create(t); const error = new Error("Summary failed"); h.summarize = async () => { throw error; };
    await h.send(); await until(() => h.logs.some(log => log.args.includes(error)));
    assert.ok(h.last("novaResposta")); assert.equal(h.last("erro"), undefined);
  });

  test("notifications are suppressed while viewing the generated session", async t => {
    const h = create(t); await h.send(); assert.equal(h.notifications.some(([level]) => level === "info"), false);
  });

  test("a completed answer away from chat offers navigation and honors the selected action", async t => {
    const h = create(t); h.viewing = false; h.notificationAction = "Abrir chat"; h.state.sessions[0].title = "  Named session  ";
    await h.send(); assert.deepEqual(h.notifications.find(([level]) => level === "info"), ["info", 'ATLAS: resposta concluída em "Named session".', "Abrir chat"]);
    assert.ok(h.calls.some(([name]) => name === "focusChat"));
  });

  test("dismissing the completion notification does not focus chat and blank titles use a fallback", async t => {
    const h = create(t); h.viewing = false; h.state.sessions[0].title = "  "; await h.send();
    assert.ok(h.notifications.some(([, text]) => text.includes('em "chat"'))); assert.equal(h.calls.some(([name]) => name === "focusChat"), false);
  });

  test("RAG rebuilds the prompt with retrieved context and persists visible sources", async t => {
    const h = create(t); h.config.rag.enabled = true; h.profile.includeRagContext = true; h.config.rag.showSources = true;
    await h.send(); assert.equal(operations(h, "rag").length, 1); assert.equal(operations(h, "rag")[0][1], "Question");
    assert.equal(h.prompts.length, 2); assert.deepEqual(h.prompts[1].ragContext, ["Retrieved context"]);
    assert.deepEqual(h.state.sessions[0].messages[1].metadata.ragSources, [responseSource]);
  });

  const blockedRag = [
    ["disabled", h => { h.config.rag.enabled = false; }],
    ["profile disabled", h => { h.profile.mode = "balanced"; h.profile.includeRagContext = false; }],
    ["local destination forbidden", h => { h.config.rag.allowLocalContext = false; }],
    ["offline cloud", h => { h.config.llms.selection.mode = "cloud"; h.config.rag.offlineOnly = true; h.config.rag.allowCloudContext = true; }],
    ["cloud permission absent", h => { h.config.llms.selection.mode = "cloud"; h.config.rag.offlineOnly = false; h.config.rag.allowCloudContext = false; }],
  ];
  for (const [reason, configure] of blockedRag) {
    test(`RAG evidence is not retrieved or injected when ${reason}`, async t => {
      const h = create(t); h.config.rag.enabled = true; h.profile.includeRagContext = true; configure(h); await h.send();
      assert.deepEqual(operations(h, "rag"), []); assert.ok(h.prompts.every(prompt => prompt.ragContext.length === 0));
      assert.deepEqual(h.state.sessions[0].messages[1].metadata.ragSources, []);
    });
  }

  test("cloud RAG requires both destination permission and offline mode disabled", async t => {
    const h = create(t); h.config.llms.selection.mode = "cloud"; h.config.rag.enabled = true; h.config.rag.offlineOnly = false;
    h.config.rag.allowCloudContext = true; h.profile.includeRagContext = true; await h.send(); assert.equal(operations(h, "rag").length, 1);
  });

  test("custom profiles inherit enabled RAG for an allowed destination without mutating the original profile", async t => {
    const h = create(t); h.config.rag.enabled = true; h.profile.mode = "custom"; h.profile.includeRagContext = false; await h.send();
    assert.equal(operations(h, "rag").length, 1); assert.equal(h.prompts[0].contextProfile.includeRagContext, true); assert.equal(h.profile.includeRagContext, false);
  });

  test("hiding citations preserves retrieved prompt context while omitting persisted sources", async t => {
    const h = create(t); h.config.rag.enabled = true; h.profile.includeRagContext = true; h.config.rag.showSources = false;
    await h.send(); assert.deepEqual(h.prompts.at(-1).ragContext, ["Retrieved context"]); assert.deepEqual(h.last("novaResposta").metadata.ragSources, []);
  });

  test("ordinary retrieval failures log a warning and allow generation without RAG", async t => {
    const h = create(t); h.config.rag.enabled = true; h.profile.includeRagContext = true; const error = new Error("Index unavailable");
    h.retrieve = async () => { throw error; }; await h.send();
    assert.ok(h.last("novaResposta")); assert.equal(h.last("erro"), undefined); assert.ok(h.logs.some(log => log.args.includes(error)));
    assert.equal(h.prompts.length, 1);
  });

  test("editor context is limited at the original selection offset and omitted when its profile disables it", async t => {
    const h = create(t); h.editorContext = h.editor("line 🧠\n".repeat(100), { source: "selection", selection: { startLine: 50, endLine: 149 } });
    h.profile.includeEditorContext = true; h.profile.maxEditorContextCharacters = 100; await h.send();
    const limited = operations(h, "editorContext")[0][1]; assert.ok(limited.code.length <= 100); assert.equal(limited.truncation.segments[0].startLine, 50);
    assert.equal(h.editorContext.code.length, "line 🧠\n".repeat(100).length);
    h.profile.includeEditorContext = false; await h.send(); assert.equal(h.prompts.at(-1).hasCodeContext, false); assert.deepEqual(h.prompts.at(-1).analysisContext, []);
  });

  test("forced architectural analysis requires an editor before creating a generation", async t => {
    const h = create(t); await h.send({ forcedMode: "architectural-analysis" });
    assert.match(h.last("erro").value, /Abra um arquivo/); assert.deepEqual(h.controller.serializeActiveGenerations(), []); assert.deepEqual(h.requests, []);
  });

  test("inferred architectural analysis also rejects a missing editor", async t => {
    const h = create(t); h.promptMode = "architectural-analysis"; await h.send(); assert.match(h.last("erro").value, /Nenhum arquivo válido/); assert.deepEqual(h.requests, []);
  });

  test("architecture queries use full source and symbols while static/prompt context respects the character limit", async t => {
    const h = create(t); h.editorContext = h.editor("const component = value;\n".repeat(150)); h.promptMode = "architectural-analysis";
    h.profile.includeEditorContext = false; h.profile.maxEditorContextCharacters = 120; h.config.rag.enabled = true; h.profile.includeRagContext = true; h.staticEnabled = true;
    const range = line => ({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } });
    h.vscode.commands.executeCommand = async () => [{ range: range(0), children: [{ range: range(50), children: [] }] }, { location: { uri: h.editorContext.document.uri, range: range(100) } }];
    await h.send({ forcedMode: "architectural-analysis" });
    const retrieval = operations(h, "rag")[0]; assert.ok(Array.isArray(retrieval[1])); assert.ok(retrieval[1].length > 1);
    assert.ok(retrieval[1].every(query => query.length <= 1200)); assert.equal(retrieval[3], h.editorContext.document.uri.fsPath);
    const context = operations(h, "editorContext")[0][1]; assert.ok(context.code.length <= 120); assert.equal(operations(h, "structure")[0][1], h.editorContext.document);
    assert.ok(h.prompts.at(-1).analysisContext.some(text => text.includes("Static structure")));
    assert.equal(operations(h, "refactor")[0][1], h.editorContext); assert.deepEqual(h.last("novaResposta").metadata.refactorContext, h.refactorMetadata);
    assert.equal(h.last("novaResposta").metadata.refactorable, true); assert.equal(h.state.sessions[0].title, "Análise Arquitetural");
  });

  test("a symbol-provider failure falls back to source-line queries and still completes", async t => {
    const h = create(t); h.editorContext = h.editor(); h.promptMode = "architectural-analysis"; h.config.rag.enabled = true; h.profile.includeRagContext = true;
    const error = new Error("No symbols"); h.vscode.commands.executeCommand = async () => { throw error; }; await h.send({ forcedMode: "architectural-analysis" });
    assert.ok(Array.isArray(operations(h, "rag")[0][1])); assert.ok(h.last("novaResposta")); assert.ok(h.logs.some(log => log.args.includes(error)));
  });

  test("architectural completion notifications use the title assigned by this generation", async t => {
    const h = create(t); h.editorContext = h.editor(); h.promptMode = "architectural-analysis"; h.viewing = false;
    await h.send({ forcedMode: "architectural-analysis" }); assert.ok(h.notifications.some(([level, text]) => level === "info" && text.includes('"Análise Arquitetural"')));
  });

  test("disabled refactoring omits refactor metadata even for architectural responses", async t => {
    const h = create(t); h.editorContext = h.editor(); h.promptMode = "architectural-analysis"; h.config.custom.refactoring.enabled = false;
    await h.send({ forcedMode: "architectural-analysis" }); assert.equal(h.last("novaResposta").metadata.refactorable, false); assert.deepEqual(operations(h, "refactor"), []);
  });

  test("quick analysis records the question, delegates with its signal and avoids general inference and RAG", async t => {
    const h = create(t); h.promptMode = "quick-analysis"; h.config.rag.enabled = true; h.profile.includeRagContext = true;
    await h.send({ forcedMode: "quick-analysis" }); assert.deepEqual(h.requests, []); assert.deepEqual(operations(h, "rag"), []);
    assert.deepEqual(h.state.sessions[0].messages, [{ role: "user", content: "Question" }]);
    const quick = operations(h, "quick")[0]; assert.equal(quick[1], h.webview); assert.equal(quick[2].source, "chat"); assert.equal(quick[2].generationId, "generation-1");
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("an approved direct edit receives authorized RAG and records the user only after approval", async t => {
    const h = create(t); h.editorContext = h.editor(); h.intent = async () => true; h.config.rag.enabled = true; h.config.rag.useInCodeEditing = true; h.profile.includeRagContext = true;
    const gate = h.defer(); h.edit = () => gate.promise; const task = h.send(); await until(() => operations(h, "edit").length === 1);
    assert.equal(h.state.sessions[0].messages.length, 0); assert.equal(h.controller.serializeActiveGenerations()[0].forcedMode, "code-edit");
    const edit = operations(h, "edit")[0][2]; assert.deepEqual(edit.ragContext, ["Retrieved context"]); assert.equal(edit.signal.aborted, false);
    gate.resolve({ approved: true }); await task;
    assert.deepEqual(h.state.sessions[0].messages, [{ role: "user", content: "Question" }]); assert.ok(h.last("edicaoCodigoConcluida")); assert.deepEqual(h.requests, []);
  });

  test("declined edits do not record the question, summarize or emit completion", async t => {
    const h = create(t); h.editorContext = h.editor(); h.intent = async () => true; h.edit = async () => ({ approved: false }); await h.send();
    assert.equal(h.state.sessions[0].messages.length, 0); assert.deepEqual(operations(h, "summarize"), []); assert.ok(h.last("edicaoCodigoCancelada")); assert.equal(h.last("edicaoCodigoConcluida"), undefined);
  });

  test("direct edits honor the editing RAG switch and tolerate ordinary retrieval failure", async t => {
    const h = create(t); h.editorContext = h.editor(); h.intent = async () => true; h.config.rag.enabled = true; h.profile.includeRagContext = true; h.config.rag.useInCodeEditing = false;
    await h.send(); assert.deepEqual(operations(h, "rag"), []); assert.deepEqual(operations(h, "edit")[0][2].ragContext, []);
    h.config.rag.useInCodeEditing = true; h.retrieve = async () => { throw new Error("No RAG"); }; await h.send();
    assert.ok(h.last("edicaoCodigoConcluida")); assert.deepEqual(operations(h, "edit").at(-1)[2].ragContext, []);
  });

  test("an explicit mode bypasses automatic edit intent classification", async t => {
    const h = create(t); h.editorContext = h.editor(); h.intent = async () => true; await h.send({ forcedMode: "developer-assistant" });
    assert.deepEqual(operations(h, "intent"), []); assert.deepEqual(operations(h, "edit"), []); assert.equal(h.requests.length, 1);
  });

  test("canceling a response persists trimmed partial content exactly once and ignores late chunks/results", async t => {
    const h = create(t); const running = await pending(h); await h.cancel({ sessionId: "session-1", generationId: "generation-1" });
    assert.equal(running.request.options.signal.aborted, true); const partialCount = h.messages.filter(message => message.type === "respostaParcial").length;
    await running.request.onChunk("Late chunk"); running.gate.resolve(h.result); await running.task;
    assert.equal(h.messages.filter(message => message.type === "respostaParcial").length, partialCount); assert.equal(h.last("fimResposta"), undefined);
    assert.deepEqual(h.state.sessions[0].messages.map(message => [message.role, message.content]), [["user", "Question"], ["assistant", "Partial answer"]]);
    assert.equal(h.state.sessions[0].messages[1].metadata.interrupted, true); assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  for (const condition of ["disabled saving", "blank partial"]) {
    test(`canceling with ${condition} leaves history unchanged`, async t => {
      const h = create(t); if (condition === "disabled saving") { h.config.custom.saveInterruptedResponses = false; }
      const gate = h.defer(); h.config.custom.localEngine.stream = true;
      h.infer = async (_messages, onChunk) => { await onChunk(condition === "blank partial" ? "  \n " : "Partial"); return gate.promise; };
      const task = h.send(); await until(() => h.requests.length === 1); await h.cancel(); gate.reject(abortError()); await task;
      assert.deepEqual(h.state.sessions[0].messages, []);
    });
  }

  test("interrupted responses preserve RAG citation visibility", async t => {
    const h = create(t); h.config.rag.enabled = true; h.profile.includeRagContext = true; h.config.rag.showSources = true;
    const running = await pending(h); await h.cancel({ generationId: "generation-1" }); running.gate.reject(abortError()); await running.task;
    assert.deepEqual(h.state.sessions[0].messages[1].metadata.ragSources, [responseSource]);
  });

  test("a mismatched generation target acknowledges cancellation without stopping another active response", async t => {
    const h = create(t); const running = await pending(h); await h.cancel({ sessionId: "session-1", generationId: "wrong" });
    assert.equal(running.request.options.signal.aborted, false); assert.equal(h.controller.serializeActiveGenerations().length, 1);
    running.gate.resolve(h.result); await running.task; assert.ok(h.last("fimResposta"));
  });

  test("canceling an unknown generation or an empty active session is harmless", async t => {
    const h = create(t); await h.cancel({ generationId: "unknown" }); assert.equal(h.last("geracaoCancelada").generationId, "unknown");
    h.state.activeSessionId = null; await h.cancel(); assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("replacing a generation aborts the previous one and an old finally cannot delete the newer snapshot", async t => {
    const h = create(t); h.config.custom.saveInterruptedResponses = false; const first = await pending(h, { generationId: "first" });
    const secondGate = h.defer(); h.infer = async (_messages, onChunk) => { await onChunk("New partial"); return secondGate.promise; };
    const secondTask = h.send({ generationId: "second", value: "New question" }); await until(() => h.requests.length === 2);
    assert.equal(first.request.options.signal.aborted, true); first.gate.reject(abortError()); await first.task;
    assert.equal(h.controller.serializeActiveGenerations()[0].generationId, "second"); assert.equal(h.controller.serializeActiveGenerations()[0].partialContent, "New partial");
    secondGate.resolve({ ...h.result, content: "New answer" }); await secondTask;
    assert.deepEqual(h.state.sessions[0].messages.map(message => message.content), ["New question", "New answer"]);
  });

  test("separate sessions keep independent signals and cancellation targets", async t => {
    const h = create(t); h.config.custom.saveInterruptedResponses = false; h.config.custom.localEngine.stream = true;
    h.state.sessions.push({ ...structuredClone(h.state.sessions[0]), id: "session-2", messages: [] });
    const gates = [h.defer(), h.defer()]; h.infer = async () => gates[h.requests.length - 1].promise;
    const first = h.send({ generationId: "one" }); const second = h.send({ sessionId: "session-2", generationId: "two" });
    await until(() => h.requests.length === 2); await h.cancel({ sessionId: "session-1" });
    assert.equal(h.requests[0].options.signal.aborted, true); assert.equal(h.requests[1].options.signal.aborted, false);
    gates[0].reject(abortError()); gates[1].resolve(h.result); await Promise.all([first, second]);
    assert.equal(h.state.sessions[0].messages.length, 0); assert.equal(h.state.sessions[1].messages.length, 2);
  });

  for (const stage of ["intent", "retrieval", "static analysis"]) {
    test(`cancellation during ${stage} prevents subsequent inference and edits even if the collaborator later resolves`, async t => {
      const h = create(t); const gate = h.defer();
      if (stage === "intent") { h.editorContext = h.editor(); h.intent = () => gate.promise; }
      if (stage === "retrieval") { h.config.rag.enabled = true; h.profile.includeRagContext = true; h.retrieve = () => gate.promise; }
      if (stage === "static analysis") { h.editorContext = h.editor(); h.promptMode = "architectural-analysis"; h.staticEnabled = true; h.structure = () => gate.promise; }
      const task = h.send(stage === "static analysis" ? { forcedMode: "architectural-analysis" } : {});
      const operation = stage === "retrieval" ? "rag" : stage === "static analysis" ? "structure" : "intent";
      await until(() => operations(h, operation).length === 1); await h.cancel();
      gate.resolve(stage === "intent" ? true : stage === "retrieval" ? { context: ["Late"], sources: [] } : "Late static evidence"); await task;
      assert.deepEqual(h.requests, []); assert.deepEqual(operations(h, "edit"), []); assert.equal(h.last("novaResposta"), undefined);
    });
  }

  test("a late approved edit after cancellation cannot record the question or emit edit completion", async t => {
    const h = create(t); h.editorContext = h.editor(); h.intent = async () => true; const gate = h.defer(); h.edit = () => gate.promise;
    const task = h.send(); await until(() => operations(h, "edit").length === 1); await h.cancel(); gate.resolve({ approved: true }); await task;
    assert.equal(h.state.sessions[0].messages.length, 0); assert.equal(h.last("edicaoCodigoConcluida"), undefined);
  });

  test("cancellation while collecting architecture symbols prevents subsequent RAG retrieval", async t => {
    const h = create(t); h.editorContext = h.editor(); h.promptMode = "architectural-analysis"; h.config.rag.enabled = true; h.profile.includeRagContext = true;
    const gate = h.defer(); h.vscode.commands.executeCommand = () => { h.operations.push(["symbols"]); return gate.promise; };
    const task = h.send({ forcedMode: "architectural-analysis" }); await until(() => operations(h, "symbols").length === 1);
    await h.cancel(); gate.resolve([]); await task; assert.deepEqual(operations(h, "rag"), []); assert.deepEqual(h.requests, []);
  });

  test("cancellation during direct-edit retrieval prevents the edit even if RAG returns late", async t => {
    const h = create(t); h.editorContext = h.editor(); h.intent = async () => true; h.config.rag.enabled = true;
    h.config.rag.useInCodeEditing = true; h.profile.includeRagContext = true; const gate = h.defer(); h.retrieve = () => gate.promise;
    const task = h.send(); await until(() => operations(h, "rag").length === 1); await h.cancel();
    gate.resolve({ context: ["Late edit context"], sources: [] }); await task;
    assert.deepEqual(operations(h, "edit"), []); assert.deepEqual(h.requests, []); assert.equal(h.state.sessions[0].messages.length, 0);
  });

  test("quick analysis is not launched when canceled while recording its question", async t => {
    const h = create(t); h.promptMode = "quick-analysis"; const gate = h.defer(); h.beforeAppend = () => gate.promise;
    const task = h.send({ forcedMode: "quick-analysis" }); await until(() => operations(h, "append").length === 1); await h.cancel(); gate.resolve(); await task;
    assert.deepEqual(operations(h, "quick"), []); assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });
});
