import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deferred, until } from "../../helpers/async.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasSessionService } = (await loadTypeScript("src/services/AtlasSessionService.ts"))({});
function create(t) {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  const sessions = new Map();
  const calls = [];
  const copy = value => structuredClone(value);
  const repository = {
    saveSession: session => sessions.set(session.id, copy(session)),
    getSession: id => sessions.has(id) ? copy(sessions.get(id)) : null,
    deleteSession: id => sessions.delete(id),
    getAllSessions: () => copy([...sessions.values()]),
  };
  const inference = { sendChat: async messages => { calls.push(messages); return { content: "  New summary  " }; } };
  const service = new AtlasSessionService(repository, inference);
  const session = service.createSession("Nova Sessão");
  return { sessions, calls, repository, inference, service, session };
}
function seed(h, count = 4) {
  const session = h.repository.getSession(h.session.id);
  session.messages = Array.from({ length: count }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `Message ${index}` }));
  h.repository.saveSession(session);
  return session;
}

describe("AtlasSessionService", () => {
  test("session lifecycle preserves the active session when an unrelated session is deleted", t => {
    const h = create(t);
    const second = h.service.createSession("  Another  ");
    assert.notEqual(second.id, h.session.id);
    assert.equal(second.title, "Another");
    h.service.deleteSession(h.session.id);
    assert.equal(h.service.getActiveSessionId(), second.id);
    assert.throws(() => h.service.switchSession("missing"), /não encontrada/);
    assert.equal(h.service.getActiveSessionId(), second.id);
    h.service.deleteSession(second.id);
    assert.equal(h.service.getActiveSessionId(), null);
    assert.ok(h.service.ensureActiveSession().id);
  });

  test("the first user message generates a readable title without fenced code", t => {
    const h = create(t);
    h.service.appendMessage(h.session.id, { role: "user", content: "```ts\nconst value = 1;\n```\ndiscutir arquitetura" });
    assert.equal(h.service.getSession(h.session.id).title, "Discutir arquitetura");
    h.service.renameSession(h.session.id, "Manual title");
    h.service.appendMessage(h.session.id, { role: "user", content: "Another question" });
    assert.equal(h.service.getSession(h.session.id).title, "Manual title");
  });

  test("message windows and archived ranges exclude system messages and already summarized content", t => {
    const h = create(t);
    const session = seed(h, 5);
    session.messages.unshift({ role: "system", content: "Policy" });
    session.lastSummarizedIndex = 1;
    assert.deepEqual(h.service.getWindowMessages(session, 2).map(message => message.content), ["Message 3", "Message 4"]);
    assert.deepEqual(h.service.getMessagesToSummarize(session, 2).map(message => message.content), ["Message 1", "Message 2"]);
    assert.deepEqual(h.service.getWindowMessages(session, 0), []);
  });

  test("summarization combines existing memory with only newly archived messages", async t => {
    const h = create(t);
    const session = seed(h, 5);
    session.architecturalSummary = "Existing memory";
    session.lastSummarizedIndex = 1;
    h.repository.saveSession(session);
    const updated = await h.service.summarizeIfNeeded(session.id, 2);
    const prompt = h.calls[0][1].content;
    assert.ok(prompt.includes("Existing memory"));
    assert.ok(prompt.includes("Message 1"));
    assert.equal(prompt.includes("Message 0"), false);
    assert.equal(prompt.includes("Message 3"), false);
    assert.equal(updated.architecturalSummary, "New summary");
    assert.equal(updated.lastSummarizedIndex, 3);
  });

  test("failed summarization retains existing history and can be retried", async t => {
    const h = create(t);
    const session = seed(h);
    h.inference.sendChat = async () => { throw new Error("Model unavailable"); };
    assert.equal((await h.service.summarizeIfNeeded(session.id, 2)).lastSummarizedIndex, 0);
    assert.deepEqual(h.repository.getSession(session.id).messages, session.messages);
    h.inference.sendChat = async () => ({ content: "Recovered summary" });
    assert.equal((await h.service.summarizeIfNeeded(session.id, 2)).architecturalSummary, "Recovered summary");
  });

  test("sessions without archived messages do not invoke the inference service", async t => {
    const h = create(t);
    seed(h, 2);
    await h.service.summarizeIfNeeded(h.session.id, 10);
    assert.equal(h.calls.length, 0);
  });

  test("background summaries cannot overwrite messages and titles added while inference is pending", async t => {
    const h = create(t);
    seed(h);
    const pending = deferred();
    let started = false;
    h.inference.sendChat = async () => { started = true; return pending.promise; };
    const running = h.service.summarizeIfNeeded(h.session.id, 2);
    await until(() => started);
    h.service.appendMessage(h.session.id, { role: "user", content: "New message while summarizing" });
    h.service.renameSession(h.session.id, "Updated title");
    pending.resolve({ content: "Background summary" });
    await running;
    const saved = h.repository.getSession(h.session.id);
    assert.equal(saved.messages.at(-1).content, "New message while summarizing");
    assert.equal(saved.title, "Updated title");
    assert.equal(saved.lastSummarizedIndex, 2);
  });

  test("finishing a summary cannot resurrect a session deleted during inference", async t => {
    const h = create(t);
    seed(h);
    const pending = deferred();
    h.inference.sendChat = async () => pending.promise;
    const running = h.service.summarizeIfNeeded(h.session.id, 2);
    h.service.deleteSession(h.session.id);
    pending.resolve({ content: "Obsolete summary" });
    await running;
    assert.equal(h.repository.getSession(h.session.id), null);
    assert.equal(h.service.getActiveSessionId(), null);
  });

  test("an older summary completing later cannot replace newer architectural memory", async t => {
    const h = create(t);
    seed(h);
    const first = deferred();
    const second = deferred();
    let requests = 0;
    h.inference.sendChat = async () => ++requests === 1 ? first.promise : second.promise;
    const oldRun = h.service.summarizeIfNeeded(h.session.id, 2);
    await until(() => requests === 1);
    h.service.appendMessage(h.session.id, { role: "user", content: "New user message" });
    h.service.appendMessage(h.session.id, { role: "assistant", content: "New assistant message" });
    const newRun = h.service.summarizeIfNeeded(h.session.id, 2);
    await until(() => requests === 2);
    second.resolve({ content: "Newer summary" });
    await newRun;
    first.resolve({ content: "Older summary" });
    await oldRun;
    const saved = h.repository.getSession(h.session.id);
    assert.equal(saved.architecturalSummary, "Newer summary");
    assert.equal(saved.lastSummarizedIndex, 4);
    assert.equal(saved.messages.length, 6);
  });
});
