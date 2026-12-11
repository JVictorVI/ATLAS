import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { deferred, until } from "../../helpers/async.mjs";
import { createApiEnvironment, question, openAiReply, jsonResponse, sseResponse, controlledSse, dataEvent, delta, waitForAbort } from "../../helpers/api-environment.mjs";

const { LocalApiService } = (await loadTypeScript("src/services/LocalApiService.ts"))({});
function create(t) {
  const h = createApiEnvironment(t);
  h.config.llms.selection.mode = "local";
  return Object.assign(h, { service: new LocalApiService(h.deps.configManager, h.engine) });
}
const overflow = (requested = 1500, available = 1024) => jsonResponse({ error: { message: `request (${requested} tokens) exceeds the available context size (${available} tokens)` } }, 400);
const engineCalls = (h, name) => h.calls.filter(call => call[0] === name);
function replyAfterOverflow(h, firstReply = () => overflow()) {
  const respond = h.respond;
  h.respond = request => request.method === "POST" && h.posts().length === 1 ? firstReply() : respond(request);
}

describe("LocalApiService", () => {
  test("pre-aborted requests and missing selections never start an engine or HTTP", async t => {
    const h = create(t);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.service.sendChat(question, undefined, { signal: controller.signal }), { name: "AbortError" });
    h.localSelection = false;
    await assert.rejects(h.service.sendChat(question), /seleção local está incompleta/);
    assert.equal(h.calls.length, 0);
    assert.equal(h.requests.length, 0);
  });

  test("engine startup failures propagate before readiness probes or generation", async t => {
    const h = create(t);
    h.engine.ensureEngine = async () => { throw new Error("Engine unavailable"); };
    await assert.rejects(h.service.sendChat(question), /Engine unavailable/);
    assert.equal(h.requests.length, 0);
  });

  test("cancellation during engine startup prevents subsequent HTTP", async t => {
    const h = create(t);
    const startup = deferred();
    const controller = new AbortController();
    h.engine.ensureEngine = () => startup.promise;
    const running = h.service.sendChat(question, undefined, { signal: controller.signal });
    controller.abort();
    startup.resolve();
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(h.requests.length, 0);
  });

  test("generation uses the selected API model, endpoint and parameters and normalizes usage", async t => {
    const h = create(t);
    const response = await h.service.sendChat(question);
    assert.equal(engineCalls(h, "ensureEngine")[0][1], h.model);
    const request = h.posts()[0];
    assert.equal(request.url, "http://127.0.0.1:18080/v1/chat/completions");
    assert.deepEqual(request.body, { model: "engine-model", messages: question, temperature: 0.2, top_p: 0.8, max_tokens: 256, stream: false });
    assert.equal(request.headers.get("content-type"), "application/json");
    assert.equal(response.content, "Ready");
    assert.equal(response.modelId, "local-model");
    assert.equal(response.providerKind, "local");
    assert.deepEqual(response.usage, { inputTokens: 3, outputTokens: 4, totalTokens: 7 });
  });

  test("custom and default base URLs and the model id act as fallbacks", async t => {
    const h = create(t);
    h.model.baseUrl = "  ";
    h.model.custom.baseUrl = " http://127.0.0.1:19090/v1/// ";
    h.model.apiModelName = undefined;
    await h.service.sendChat(question);
    assert.equal(h.posts()[0].url, "http://127.0.0.1:19090/v1/chat/completions");
    assert.equal(h.posts()[0].body.model, h.model.id);
    h.model.custom.baseUrl = "";
    await h.service.sendChat(question);
    assert.equal(h.posts()[1].url, "http://127.0.0.1:8080/v1/chat/completions");
  });

  test("missing and invalid generation parameters use defaults while explicit zero values survive", async t => {
    const h = create(t);
    h.model.parameters = { maxTokens: -1 };
    await h.service.sendChat(question);
    const defaults = h.config.llms.defaults;
    assert.equal(h.posts()[0].body.max_tokens, defaults.maxTokens);
    assert.equal(h.posts()[0].body.temperature, defaults.temperature);
    assert.equal(h.posts()[0].body.top_p, defaults.topP);
    h.model.parameters = { temperature: 0, topP: 0, maxTokens: "128.9" };
    await h.service.sendChat(question);
    assert.equal(h.posts()[1].body.temperature, 0);
    assert.equal(h.posts()[1].body.top_p, 0);
    assert.equal(h.posts()[1].body.max_tokens, 128);
  });

  test("messages consolidate system rules and adjacent roles without mutating history or sending metadata", async t => {
    const h = create(t);
    const messages = [
      { role: "system", content: " First policy " },
      { role: "assistant", content: " Previous answer ", metadata: { sessionId: "private" } },
      { role: "user", content: " Follow-up " },
      { role: "user", content: "More" },
      { role: "system", content: "Second policy" },
      { role: "assistant", content: " " },
      { role: "assistant", content: "Final" },
    ];
    const original = structuredClone(messages);
    await h.service.sendChat(messages);
    const sent = h.posts()[0].body.messages;
    assert.deepEqual(sent.map(message => message.role), ["system", "user", "assistant"]);
    assert.equal(sent[0].content, "First policy\n\nSecond policy");
    assert.match(sent[1].content, /Contexto anterior da conversa:\nPrevious answer/);
    assert.ok(sent[1].content.endsWith("Follow-up\n\nMore"));
    assert.equal(sent[2].content, "Final");
    assert.equal(JSON.stringify(sent).includes("private"), false);
    assert.deepEqual(messages, original);
  });

  test("custom model instructions supplement base policy and are skipped for JSON quick analysis", async t => {
    const h = create(t);
    h.model.custom.systemPrompt = "Be concise";
    await h.service.sendChat(question);
    assert.ok(h.posts()[0].body.messages[0].content.startsWith("Base policy\n\n"));
    assert.match(h.posts()[0].body.messages[0].content, /Be concise/);
    await h.service.sendChat([{ role: "user", content: "Retorne exclusivamente JSON valido: {}" }]);
    assert.deepEqual(h.posts()[1].body.messages, [{ role: "user", content: "Retorne exclusivamente JSON valido: {}" }]);
    await h.service.sendChat([question[1]]);
    assert.equal(h.posts()[2].body.messages[0].role, "system");
  });

  test("a healthy models endpoint allows generation when /health is unavailable", async t => {
    const h = create(t);
    const respond = h.respond;
    h.respond = request => request.url.endsWith("/health") ? jsonResponse({}, 404) : respond(request);
    await h.service.sendChat(question);
    assert.deepEqual(h.requests.filter(request => request.method === "GET").map(request => new URL(request.url).pathname).sort(), ["/health", "/v1/models"]);
    assert.equal(h.posts().length, 1);
  });

  test("a healthy health endpoint allows generation when model discovery fails", async t => {
    const h = create(t);
    const respond = h.respond;
    h.respond = request => request.url.endsWith("/models") ? Promise.reject(new TypeError("Catalog offline")) : respond(request);
    assert.equal((await h.service.sendChat(question)).content, "Ready");
  });

  test("failed readiness probes prevent generation", async t => {
    const h = create(t);
    h.respond = () => jsonResponse({}, 503);
    await assert.rejects(h.service.sendChat(question), /Timeout da execução local/);
    assert.equal(h.requests.length, 2);
    assert.equal(h.posts().length, 0);
  });

  test("cancellation aborts both pending readiness probes", async t => {
    const h = create(t);
    h.respond = request => waitForAbort(request.signal);
    const controller = new AbortController();
    const running = h.service.sendChat(question, undefined, { signal: controller.signal });
    await until(() => h.requests.length === 2);
    controller.abort();
    await assert.rejects(running, { name: "AbortError" });
    assert.ok(h.requests.every(request => request.signal.aborted));
    assert.equal(h.posts().length, 0);
  });

  test("non-streaming generation remains pending beyond the readiness timeout", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.custom.localEngine = { timeout: 1 };
    const response = deferred();
    const respond = h.respond;
    h.respond = request => request.method === "POST" ? response.promise : respond(request);
    const controller = new AbortController();
    const running = h.service.sendChat(question, undefined, { signal: controller.signal });
    await until(() => h.posts().length === 1);
    t.mock.timers.tick(60000);
    const wasAborted = h.posts()[0].signal.aborted;
    response.resolve(jsonResponse(openAiReply()));
    assert.equal((await running).content, "Ready");
    assert.equal(wasAborted, false);
  });

  test("streaming honors its configured request timeout and distinguishes caller cancellation", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.custom.localEngine = { timeout: 2 };
    h.respond = request => waitForAbort(request.signal);
    const running = h.service.sendChat(question, () => {});
    await until(() => h.posts().length === 1);
    const rejected = assert.rejects(running, /Timeout da execução local.*2 segundos/);
    t.mock.timers.tick(2000);
    await rejected;
    const controller = new AbortController();
    const canceled = h.service.sendChat(question, () => {}, { signal: controller.signal });
    await until(() => h.posts().length === 2);
    controller.abort();
    await assert.rejects(canceled, { name: "AbortError" });
    assert.equal(h.requests.some(request => request.method === "GET"), false);
  });

  test("timeout zero permits waiting indefinitely while retaining user cancellation", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.custom.localEngine = { timeout: 0 };
    h.respond = request => waitForAbort(request.signal);
    const controller = new AbortController();
    const running = h.service.sendChat(question, () => {}, { signal: controller.signal });
    await until(() => h.posts().length === 1);
    t.mock.timers.tick(600000);
    const timedOut = h.posts()[0].signal.aborted;
    controller.abort();
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(timedOut, false);
  });

  test("network failures and JSON or plain-text HTTP errors preserve useful details", async t => {
    const h = create(t);
    const respond = h.respond;
    h.respond = request => {
      if (request.method === "POST") { throw new TypeError("Connection refused"); }
      return respond(request);
    };
    await assert.rejects(h.service.sendChat(question), /Falha ao conectar.*Connection refused/);
    h.respond = request => request.method === "POST" ? jsonResponse({ error: { message: "Engine failed" } }, 500) : respond(request);
    await assert.rejects(h.service.sendChat(question), /HTTP 500.*Engine failed/);
    h.respond = request => request.method === "POST" ? new Response("Engine busy", { status: 503 }) : respond(request);
    await assert.rejects(h.service.sendChat(question), /HTTP 503.*Engine busy/);
  });

  for (const body of ["", "invalid JSON", JSON.stringify(openAiReply(" "))]) {
    test(`empty or invalid successful generation is rejected (${JSON.stringify(body)})`, async t => {
      const h = create(t);
      const respond = h.respond;
      h.respond = request => request.method === "POST" ? new Response(body) : respond(request);
      await assert.rejects(h.service.sendChat(question), /resposta vazia/);
    });
  }

  test("context overflow grows and persists the window, restarts once and retries the same request", async t => {
    const h = create(t);
    replyAfterOverflow(h);
    assert.equal((await h.service.sendChat(question)).content, "Ready");
    assert.equal(h.model.parameters.contextWindow, 2048);
    assert.deepEqual(engineCalls(h, "updateModel"), [["updateModel", h.model.id, { parameters: { contextWindow: 2048 } }]]);
    assert.equal(engineCalls(h, "restartEngine").length, 1);
    assert.deepEqual(engineCalls(h, "restartEngine")[0][2], { reason: "parameter-update" });
    assert.deepEqual(h.posts()[1].body, h.posts()[0].body);
  });

  test("OpenAI-style overflow diagnostics also trigger growth with completion-token headroom", async t => {
    const h = create(t);
    replyAfterOverflow(h, () => jsonResponse({ error: { message: "maximum context length is 1024 tokens. You requested 2000 tokens (1500 in the messages, 500 in the completion)" } }, 400));
    await h.service.sendChat(question);
    assert.equal(h.model.parameters.contextWindow, 4096);
  });

  test("fixed-context mode explains overflow without persisting or restarting", async t => {
    const h = create(t);
    h.config.custom.localEngine = { dynamicContextWindow: false };
    replyAfterOverflow(h);
    await assert.rejects(h.service.sendChat(question), /contexto fixo.*1500.*1024/);
    assert.equal(engineCalls(h, "updateModel").length, 0);
    assert.equal(engineCalls(h, "restartEngine").length, 0);
    assert.equal(h.posts().length, 1);
  });

  for (const current of [1024, 1000000]) {
    test(`overflow above the automatic ceiling fails without restarting (window ${current})`, async t => {
      const h = create(t);
      h.model.parameters.contextWindow = current;
      replyAfterOverflow(h, () => overflow(current === 1024 ? 1000000 : 1500, current));
      await assert.rejects(h.service.sendChat(question), /limite.*local|limite automático/);
      assert.equal(engineCalls(h, "updateModel").length, 0);
      assert.equal(engineCalls(h, "restartEngine").length, 0);
    });
  }

  test("overflow with unknown token counts doubles the context up to the ceiling", async t => {
    const h = create(t);
    h.model.parameters.contextWindow = 600000;
    replyAfterOverflow(h, () => jsonResponse({ error: { message: "context window exceeded" } }, 400));
    await h.service.sendChat(question);
    assert.equal(h.model.parameters.contextWindow, 1000000);
  });

  test("a repeated context overflow stops after one restart and two generation attempts", async t => {
    const h = create(t);
    const respond = h.respond;
    h.respond = request => request.method === "POST" ? overflow() : respond(request);
    await assert.rejects(h.service.sendChat(question), /HTTP 400/);
    assert.equal(engineCalls(h, "restartEngine").length, 1);
    assert.equal(h.posts().length, 2);
  });

  test("cancellation during a context restart prevents another generation attempt", async t => {
    const h = create(t);
    replyAfterOverflow(h);
    const controller = new AbortController();
    h.engine.restartEngine = async () => { controller.abort(); };
    await assert.rejects(h.service.sendChat(question, undefined, { signal: controller.signal }), { name: "AbortError" });
    assert.equal(h.posts().length, 1);
  });

  test("streaming decodes fragmented UTF-8, ignores malformed events and preserves finish reasons", async t => {
    const h = create(t);
    const encoded = new TextEncoder().encode(dataEvent(delta("Olá")) + "data: invalid\n\n" + dataEvent(delta("!", "length")) + dataEvent("[DONE]"));
    h.respond = () => sseResponse([...encoded].map(byte => Uint8Array.of(byte)));
    const chunks = [];
    const response = await h.service.sendChat(question, text => chunks.push(text));
    assert.deepEqual(chunks, ["Olá", "!"]);
    assert.equal(response.content, "Olá!");
    assert.equal(response.finishReason, "length");
    assert.equal(response.providerKind, "local");
    assert.equal(h.posts()[0].body.stream, true);
  });

  test("streaming accepts data fields without optional whitespace and flushes the final line", async t => {
    const h = create(t);
    h.respond = () => sseResponse([`data:${JSON.stringify(delta("Last event"))}`]);
    const chunks = [];
    assert.equal((await h.service.sendChat(question, text => chunks.push(text))).content, "Last event");
    assert.deepEqual(chunks, ["Last event"]);
  });

  test("canceling one chunk suppresses later events buffered in the same packet", async t => {
    const h = create(t);
    const controller = new AbortController();
    h.respond = () => sseResponse([dataEvent(delta("first")) + dataEvent(delta("must not be delivered"))]);
    const chunks = [];
    await assert.rejects(h.service.sendChat(question, text => { chunks.push(text); controller.abort(); }, { signal: controller.signal }), { name: "AbortError" });
    assert.deepEqual(chunks, ["first"]);
  });

  test("stream-consumer exceptions propagate and release the response body", async t => {
    const h = create(t);
    const response = sseResponse([dataEvent(delta("answer")) + dataEvent("[DONE]")]);
    h.respond = () => response;
    await assert.rejects(h.service.sendChat(question, () => { throw new Error("Consumer failed"); }), /Consumer failed/);
    assert.equal(response.body.locked, false);
  });

  test("canceling a blocked stream cancels the reader and releases its lock", async t => {
    const h = create(t);
    const stream = controlledSse();
    const controller = new AbortController();
    h.respond = () => stream.response;
    const running = h.service.sendChat(question, () => {}, { signal: controller.signal });
    await until(() => stream.response.body.locked);
    controller.abort();
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(stream.state.canceled, 1);
    assert.equal(stream.response.body.locked, false);
  });

  test("streaming without a body or with no generated text fails explicitly", async t => {
    const h = create(t);
    h.respond = () => new Response(null);
    await assert.rejects(h.service.sendChat(question, () => {}), /corpo de resposta/);
    h.respond = () => sseResponse([dataEvent("[DONE]")]);
    await assert.rejects(h.service.sendChat(question, () => {}), /resposta vazia/);
  });
});
