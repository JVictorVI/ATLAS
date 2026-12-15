import * as path from "node:path";
import { createChatEnvironment } from "./chat-environment.mjs";
import { deferred } from "./async.mjs";
import { loadTypeScript, projectRoot } from "./load-typescript.mjs";

const load = await loadTypeScript("src/providers/ChatResponseController.ts", { mockImports: ["./AtlasCodeEditController"] });
export const abortError = () => Object.assign(new Error("Canceled"), { name: "AbortError" });
export const responseSource = { projectId: "project", filePath: "related.ts", relativePath: "related.ts", startLine: 1, endLine: 3, content: "Related code", relevance: 0.9 };

export function createResponseUnitEnvironment(t) {
  const h = createChatEnvironment();
  Object.assign(h, { requests: [], prompts: [], operations: [], logs: [], gates: [], tasks: [], history: [], viewing: true });
  for (const level of ["log", "warn", "error"]) { t.mock.method(console, level, (...args) => h.logs.push({ level, args })); }
  h.config.rag.enabled = false; h.config.custom.localEngine.stream = false;
  h.profile = structuredClone(h.deps.configManager.getContextProfile());
  h.deps.configManager.getContextProfile = () => structuredClone(h.profile);
  h.deps.configManager.requireResolvedSelectionForCurrentMode = () => { h.operations.push(["selection"]); if (h.selectionError) { throw h.selectionError; } return { model: h.state.models[0] }; };
  h.deps.configManager.isStaticAnalysisEnabledFor = () => h.staticEnabled === true;
  const getSession = id => { const session = h.state.sessions.find(item => item.id === id); return session ? structuredClone(session) : null; };
  Object.assign(h.deps.sessionService, {
    getSession,
    ensureActiveSession() { h.operations.push(["ensureSession"]); return getSession(h.state.activeSessionId); },
    getWindowMessages(session, count) { h.operations.push(["history", session, count]); return structuredClone(h.history); },
    renameSession(id, title) { h.operations.push(["rename", id, title]); h.state.sessions.find(session => session.id === id).title = title; return getSession(id); },
    async appendMessage(id, message) {
      h.operations.push(["append", id, structuredClone(message)]); await h.beforeAppend?.(id, message);
      const session = h.state.sessions.find(item => item.id === id); if (!session) { throw new Error("Session missing"); }
      session.messages.push(structuredClone(message));
    },
    async summarizeIfNeeded(id, count) { h.operations.push(["summarize", id, count]); await h.summarize?.(id, count); },
  });
  h.promptMode = "developer-assistant";
  h.promptMessages = [{ role: "system", content: "Fixture policy" }, { role: "user", content: "Question" }];
  h.deps.promptAssemblyService.buildMessages = input => {
    h.prompts.push(structuredClone(input)); return h.assemble ? h.assemble(input) : { mode: h.promptMode, messages: h.promptMessages };
  };
  h.result = { content: "Answer", providerId: "local", providerKind: "local", modelId: "local-1", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 3 }, createdAt: "2026-01-01T00:00:00Z" };
  h.deps.inferenceService.sendChat = (messages, onChunk, options) => {
    h.requests.push({ messages, onChunk, options }); return h.infer ? h.infer(messages, onChunk, options) : Promise.resolve(h.result);
  };
  h.deps.getChatEditorContext = () => h.editorContext ?? null;
  h.deps.buildEditorAnalysisContext = editor => { h.operations.push(["editorContext", editor]); return `Editor context:\n${editor.code}`; };
  h.deps.buildDocumentStructureContext = async document => { h.operations.push(["structure", document]); return h.structure ? h.structure(document) : "Static structure"; };
  h.deps.getRagContext = async (...args) => { h.operations.push(["rag", ...args]); return h.retrieve ? h.retrieve(...args) : { context: ["Retrieved context"], sources: [responseSource] }; };
  h.deps.isOperationalCodeEditRequest = async (...args) => { h.operations.push(["intent", ...args]); return h.intent ? h.intent(...args) : false; };
  h.deps.executeDirectCodeEdit = async (...args) => { h.operations.push(["edit", ...args]); return h.edit ? h.edit(...args) : { approved: true }; };
  h.deps.executeQuickAnalysis = async (...args) => { h.operations.push(["quick", ...args]); await h.quick?.(...args); };
  h.vscode.window.showInformationMessage = async (...args) => { h.notifications.push(["info", ...args]); return h.notificationAction; };
  h.refactorMetadata = { documentUri: "fixture", contentHash: "fixture-hash" };
  const { ChatResponseController } = load(h.vscode, { imports: { "./AtlasCodeEditController": { AtlasCodeEditController: {
    buildRefactorMetadata(editor) { h.operations.push(["refactor", editor]); return h.refactorMetadata; },
  } } } });
  h.controller = new ChatResponseController(h.deps, id => { h.operations.push(["viewing", id]); return h.viewing; });
  h.send = (data = {}) => {
    const task = h.controller.handleSendQuestion({ value: "Question", sessionId: "session-1", generationId: "generation-1", ...data }, h.webview);
    h.tasks.push(task); task.catch(() => {}); return task;
  };
  h.cancel = (target = {}) => h.controller.handleCancelGeneration(h.webview, target);
  h.defer = () => { const gate = deferred(); h.gates.push(gate); return gate; };
  h.editor = (code = "const one = 1;\nconst two = 2;", options = {}) => {
    const fileName = path.join(projectRoot, "fixture-workspace", "source.ts");
    const document = { uri: h.vscode.Uri.file(fileName), getText: () => code, languageId: "typescript", version: 1 };
    return { code, document, fileName, languageId: "typescript", source: "document", ...options };
  };
  t.after(async () => {
    for (const gate of h.gates) { gate.reject(abortError()); }
    await Promise.allSettled(h.controller.serializeActiveGenerations().map(generation => h.cancel(generation)));
    await Promise.allSettled(h.tasks);
  });
  return h;
}
