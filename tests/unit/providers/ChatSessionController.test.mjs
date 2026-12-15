import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

const { ChatSessionController } = (await loadTypeScript("src/providers/ChatSessionController.ts"))({});
const { AtlasSessionService } = (await loadTypeScript("src/services/AtlasSessionService.ts"))({});
const { AtlasHistoryRepository } = (await loadTypeScript("src/repository/AtlasHistoryRepository.ts"))({});

const session = id => ({
  id, title: `Chat ${id}`, architecturalSummary: "PRIVATE_ARCHITECTURAL_SUMMARY", lastSummarizedIndex: 2,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", privateField: "PRIVATE_INTERNAL_FIELD",
  messages: [
    { role: "system", content: "PRIVATE_SYSTEM_POLICY" },
    { role: "user", content: `Question ${id}`, metadata: { requestId: "request" }, privateField: "PRIVATE_MESSAGE_FIELD" },
    { role: "assistant", content: `Answer ${id}`, metadata: { modelId: "local-model" } },
  ],
});
const visibleSession = value => ({
  id: value.id, title: value.title,
  messages: value.messages.filter(message => message.role !== "system").map(({ role, content, metadata }) => ({ role, content, metadata })),
  hasArchitecturalSummary: value.architecturalSummary.length > 0, createdAt: value.createdAt, updatedAt: value.updatedAt,
});

function create(realService) {
  const sessions = new Map(["first", "second", "third"].map(id => [id, session(id)]));
  const repository = {
    getSession: id => sessions.has(id) ? structuredClone(sessions.get(id)) : null,
    saveSession: value => sessions.set(value.id, structuredClone(value)),
    getAllSessions: () => structuredClone([...sessions.values()]),
    deleteSession: id => sessions.delete(id),
  };
  const service = realService ?? new AtlasSessionService(repository, { sendChat: async () => { throw new Error("Unexpected inference request"); } });
  if (!realService) { service.switchSession("second"); }
  const h = { sessions, repository, service, messages: [], errors: [], generations: [{ sessionId: "second", generationId: "g", userContent: "Question", partialContent: "Partial", source: "chat" }] };
  h.webview = { postMessage: async message => { h.messages.push(structuredClone(message)); return true; } };
  h.postError = async (webview, error, fallback) => { h.errors.push({ webview, error, fallback }); };
  h.controller = new ChatSessionController({ sessionService: service }, () => structuredClone(h.generations), (...args) => h.postError(...args));
  h.last = () => h.messages.at(-1);
  return h;
}

const handlers = [
  ["handleCreateSession", "createSession", { title: "New chat" }, "Erro ao criar sessao."],
  ["handleSwitchSession", "switchSession", { sessionId: "first" }, "Erro ao trocar sessao."],
  ["handleDeleteSession", "deleteSession", { sessionId: "first" }, "Erro ao excluir sessao."],
  ["handleRenameSession", "renameSession", { sessionId: "first", newTitle: "Renamed" }, "Erro ao renomear sessao."],
  ["handleListSessions", "getActiveSession", null, "Erro ao listar sessoes."],
];
const invoke = (h, method, data) => method === "handleListSessions" ? h.controller[method](h.webview) : h.controller[method](data, h.webview);

describe("ChatSessionController", () => {
  test("creates a session using the requested title and includes the current catalog and active generations", async () => {
    const h = create();
    const data = Object.freeze({ title: "  New chat  " });
    await h.controller.handleCreateSession(data, h.webview);
    const created = h.service.getActiveSession();
    assert.equal(created.title, "New chat");
    assert.deepEqual(h.last(), { type: "sessaoCriada", value: { session: visibleSession(created), sessions: h.service.listSessions(), activeGenerations: h.generations } });
    assert.equal(h.service.listSessions().length, 4);
    assert.deepEqual(h.errors, []);
  });

  test("missing or null titles use the service's default title so the first user message can name the chat", async () => {
    const h = create();
    for (const data of [{}, { title: null }]) {
      await h.controller.handleCreateSession(data, h.webview);
      const created = h.service.getActiveSession();
      assert.equal(created.title, "Nova Sessão");
      assert.equal(created.architecturalSummary, "");
      assert.equal(h.last().value.session.hasArchitecturalSummary, false);
      h.service.appendMessage(created.id, { role: "user", content: "hello world" });
      assert.equal(h.service.getSession(created.id).title, "Hello world");
    }
  });

  test("an explicitly empty title uses the service default without changing existing sessions", async () => {
    const h = create();
    const before = h.repository.getSession("first");
    await h.controller.handleCreateSession({ title: "" }, h.webview);
    assert.equal(h.last().value.session.title, "Nova Sessão");
    assert.deepEqual(h.repository.getSession("first"), before);
  });

  test("switches to the requested session and sends only its visible history", async () => {
    const h = create();
    await h.controller.handleSwitchSession({ sessionId: "first" }, h.webview);
    assert.equal(h.service.getActiveSessionId(), "first");
    assert.deepEqual(h.last(), { type: "sessaoTrocada", value: { session: visibleSession(session("first")), sessions: h.service.listSessions(), activeGenerations: h.generations } });
  });

  test("switching to an unknown session reports an error and preserves the active chat", async () => {
    const h = create();
    await h.controller.handleSwitchSession({ sessionId: "missing" }, h.webview);
    assert.equal(h.service.getActiveSessionId(), "second");
    assert.equal(h.messages.length, 0);
    assert.match(h.errors[0].error.message, /não encontrada/);
    assert.equal(h.errors[0].fallback, "Erro ao trocar sessao.");
  });

  test("deleting an inactive session preserves the active chat even when it is not first in the list", async () => {
    const h = create();
    const active = h.service.getActiveSession();
    await h.controller.handleDeleteSession({ sessionId: "third" }, h.webview);
    assert.equal(h.service.getSession("third"), null);
    assert.equal(h.service.getActiveSessionId(), "second");
    assert.deepEqual(h.last(), { type: "sessaoExcluida", value: { deletedSessionId: "third", sessions: h.service.listSessions(), activeSession: visibleSession(active), activeGenerations: h.generations } });
  });

  test("deleting the active session selects the first remaining chat and preserves its history", async () => {
    const h = create();
    const before = h.repository.getSession("first");
    await h.controller.handleDeleteSession({ sessionId: "second" }, h.webview);
    assert.equal(h.service.getActiveSessionId(), "first");
    assert.equal(h.last().value.activeSession.id, "first");
    assert.deepEqual(h.repository.getSession("first"), before);
    assert.equal(h.last().value.deletedSessionId, "second");
  });

  test("deleting the last session returns null active state without creating a replacement", async () => {
    const h = create();
    h.service.deleteSession("first"); h.service.deleteSession("third");
    await h.controller.handleDeleteSession({ sessionId: "second" }, h.webview);
    assert.equal(h.service.getActiveSessionId(), null);
    assert.equal(h.last().value.activeSession, null);
    assert.deepEqual(h.last().value.sessions, []);
    assert.deepEqual(h.service.listSessions(), []);
  });

  test("repeating deletion for an absent ID preserves the current session and its generation snapshot", async () => {
    const h = create();
    const before = h.repository.getAllSessions();
    await h.controller.handleDeleteSession({ sessionId: "missing" }, h.webview);
    assert.deepEqual(h.repository.getAllSessions(), before);
    assert.equal(h.service.getActiveSessionId(), "second");
    assert.deepEqual(h.last().value.activeGenerations, h.generations);
  });

  test("when there is no active chat deletion selects a remaining one", async () => {
    const h = create();
    h.service.deleteSession("second");
    await h.controller.handleDeleteSession({ sessionId: "third" }, h.webview);
    assert.equal(h.service.getActiveSessionId(), "first");
    assert.equal(h.last().value.activeSession.id, "first");
  });

  test("rename updates the requested title and list while preserving the active session and messages", async () => {
    const h = create();
    const before = h.service.getSession("first");
    await h.controller.handleRenameSession({ sessionId: "first", newTitle: "  Renamed  " }, h.webview);
    const renamed = h.service.getSession("first");
    assert.equal(renamed.title, "Renamed");
    assert.deepEqual(renamed.messages, before.messages);
    assert.equal(h.service.getActiveSessionId(), "second");
    assert.deepEqual(h.last(), { type: "sessaoRenomeada", value: { session: visibleSession(renamed), sessions: h.service.listSessions() } });
  });

  test("an empty rename retains the saved title and unknown sessions produce no successful response", async () => {
    const h = create();
    await h.controller.handleRenameSession({ sessionId: "first", newTitle: "  " }, h.webview);
    assert.equal(h.last().value.session.title, "Chat first");
    h.messages.length = 0;
    await h.controller.handleRenameSession({ sessionId: "missing", newTitle: "Other" }, h.webview);
    assert.equal(h.messages.length, 0);
    assert.match(h.errors[0].error.message, /não encontrada/);
  });

  test("list includes the latest active session, generation snapshot and updated history without caching", async () => {
    const h = create();
    await h.controller.handleListSessions(h.webview);
    assert.deepEqual(h.last(), { type: "sessoesListadas", value: { sessions: h.service.listSessions(), activeSessionId: "second", activeSession: visibleSession(session("second")), activeGenerations: h.generations } });
    h.service.appendMessage("second", { role: "assistant", content: "New answer" });
    h.generations = [];
    await h.controller.handleListSessions(h.webview);
    assert.equal(h.last().value.activeSession.messages.at(-1).content, "New answer");
    assert.deepEqual(h.last().value.activeGenerations, []);
  });

  test("list does not automatically activate existing sessions when none is selected", async () => {
    const h = create();
    h.service.deleteSession("second");
    await h.controller.handleListSessions(h.webview);
    assert.equal(h.last().value.activeSessionId, null);
    assert.equal(h.last().value.activeSession, null);
    assert.equal(h.last().value.sessions.length, 2);
    h.service.deleteSession("first"); h.service.deleteSession("third");
    await h.controller.handleListSessions(h.webview);
    assert.deepEqual(h.last().value.sessions, []);
  });

  test("session payloads omit system prompts, summary text and internal fields while preserving message metadata", async () => {
    const h = create();
    const before = h.repository.getSession("second");
    await h.controller.handleListSessions(h.webview);
    const payload = h.last().value.activeSession;
    assert.deepEqual(payload, visibleSession(before));
    for (const value of ["PRIVATE_SYSTEM_POLICY", "PRIVATE_ARCHITECTURAL_SUMMARY", "PRIVATE_INTERNAL_FIELD", "PRIVATE_MESSAGE_FIELD"]) { assert.equal(JSON.stringify(h.last()).includes(value), false); }
    assert.deepEqual(payload.messages[0].metadata, { requestId: "request" });
    assert.deepEqual(h.repository.getSession("second"), before);
  });

  test("system-only sessions serialize as empty visible history without claiming an architectural summary", async () => {
    const h = create();
    const updated = session("second");
    updated.messages = [{ role: "system", content: "PRIVATE_SYSTEM_POLICY" }];
    updated.architecturalSummary = "";
    h.repository.saveSession(updated);
    await h.controller.handleListSessions(h.webview);
    assert.deepEqual(h.last().value.activeSession.messages, []);
    assert.equal(h.last().value.activeSession.hasArchitecturalSummary, false);
    assert.equal(h.last().value.sessions.find(item => item.id === "second").messageCount, 0);
  });

  for (const [method, serviceMethod, data, fallback] of handlers) {
    test(`${method} forwards the original service failure with its specific fallback and webview`, async t => {
      const h = create();
      const before = h.repository.getAllSessions();
      const error = new Error("Service unavailable");
      t.mock.method(h.service, serviceMethod, () => { throw error; });
      await invoke(h, method, data);
      assert.deepEqual(h.errors, [{ webview: h.webview, error, fallback }]);
      assert.equal(h.errors[0].error, error);
      assert.deepEqual(h.messages, []);
      assert.deepEqual(h.repository.getAllSessions(), before);
    });
  }

  test("invalid title values are reported before the session service can persist partial changes", async () => {
    const h = create();
    const before = h.repository.getAllSessions();
    await h.controller.handleCreateSession({ title: 42 }, h.webview);
    await h.controller.handleRenameSession({ sessionId: "first", newTitle: null }, h.webview);
    assert.equal(h.errors.length, 2);
    assert.deepEqual(h.messages, []);
    assert.deepEqual(h.repository.getAllSessions(), before);
  });

  test("a follow-up catalog failure reports the error after an already completed rename without sending success", async t => {
    const h = create();
    const error = new Error("Cannot list sessions");
    t.mock.method(h.service, "listSessions", () => { throw error; });
    await h.controller.handleRenameSession({ sessionId: "first", newTitle: "Saved" }, h.webview);
    assert.equal(h.service.getSession("first").title, "Saved");
    assert.equal(h.errors[0].error, error);
    assert.deepEqual(h.messages, []);
  });

  test("webview rejections are passed to the matching error handler for every operation", async t => {
    const h = create();
    const error = new Error("Webview closed");
    t.mock.method(h.webview, "postMessage", async () => { throw error; });
    for (const [method, , data, fallback] of handlers) {
      h.repository.saveSession(session("first"));
      await invoke(h, method, data);
      assert.equal(h.errors.at(-1).error, error);
      assert.equal(h.errors.at(-1).fallback, fallback);
    }
  });

  test("handlers wait for webview completion and propagate a failure in the error reporter", async t => {
    const h = create();
    const gate = deferred();
    let entered = false;
    let finished = false;
    t.mock.method(h.webview, "postMessage", () => { entered = true; return gate.promise; });
    const pending = h.controller.handleListSessions(h.webview).then(() => { finished = true; });
    await until(() => entered);
    assert.equal(finished, false);
    gate.resolve(true); await pending;
    assert.equal(finished, true);
    const error = new Error("Error reporting failed");
    h.postError = async () => { throw error; };
    await assert.rejects(h.controller.handleSwitchSession({ sessionId: "missing" }, h.webview), thrown => thrown === error);
  });

  test("real history persistence retains messages and the active chat when deleting a different session", async t => {
    const env = createStorageEnvironment(t);
    const repository = new AtlasHistoryRepository(env.context);
    repository.saveSession(session("first")); repository.saveSession(session("second")); repository.saveSession(session("third"));
    const service = new AtlasSessionService(repository, { sendChat: async () => { throw new Error("Unexpected inference"); } });
    service.switchSession("second");
    const h = create(service);
    await h.controller.handleDeleteSession({ sessionId: "first" }, h.webview);
    assert.equal(service.getActiveSessionId(), "second");
    await h.controller.handleRenameSession({ sessionId: "second", newTitle: "Saved title" }, h.webview);
    const reopened = new AtlasHistoryRepository(env.context);
    assert.equal(reopened.getSession("first"), null);
    assert.equal(reopened.getSession("second").title, "Saved title");
    assert.deepEqual(reopened.getSession("second").messages, session("second").messages);
    assert.ok(reopened.getSession("third"));
  });
});
