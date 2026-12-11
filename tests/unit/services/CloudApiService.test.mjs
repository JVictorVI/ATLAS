import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { deferred, until } from "../../helpers/async.mjs";
import { createApiEnvironment, question, openAiReply, jsonResponse, sseResponse, controlledSse, dataEvent, delta, waitForAbort } from "../../helpers/api-environment.mjs";

const { CloudApiService } = (await loadTypeScript("src/services/CloudApiService.ts"))({});
function create(t) {
  const h = createApiEnvironment(t);
  return Object.assign(h, { service: new CloudApiService(h.deps.configManager, h.keys) });
}
const claudeReply = { content: [{ type: "text", text: " One " }, { type: "tool_use", text: "Ignore" }, { type: "text", text: "Two" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 4 } };
const geminiReply = { candidates: [{ content: { parts: [{ text: " One " }, { text: "Two" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 } };

describe("CloudApiService", () => {
  test("wrong mode, incomplete selection and missing API keys fail before HTTP", async t => {
    const h = create(t);
    h.config.llms.selection.mode = "local";
    await assert.rejects(h.service.sendChat(question), /não está configurado/);
    h.config.llms.selection.mode = "cloud";
    h.cloudSelection = false;
    await assert.rejects(h.service.sendChat(question), /incompleta/);
    h.cloudSelection = true;
    h.apiKey = undefined;
    await assert.rejects(h.service.sendChat(question), /Nenhuma chave/);
    assert.equal(h.requests.length, 0);
  });

  test("OpenAI requests use the selected endpoint and strip internal message metadata", async t => {
    const h = create(t);
    const messages = [...question, { role: "assistant", content: "Earlier answer", metadata: { sessionId: "private-session" } }];
    const original = structuredClone(messages);
    const response = await h.service.sendChat(messages);
    const request = h.posts()[0];
    assert.equal(request.url, "https://provider.example.test/v1/chat/completions");
    assert.equal(request.headers.get("authorization"), "Bearer test-secret-key");
    assert.deepEqual(request.body.messages, messages.map(({ role, content }) => ({ role, content })));
    assert.equal(request.body.model, "remote-model");
    assert.equal("max_tokens" in request.body, false);
    assert.deepEqual(messages, original);
    assert.equal(response.content, "Ready");
    assert.equal(response.providerKind, "openai-compatible");
    assert.deepEqual(response.usage, { inputTokens: 3, outputTokens: 4, totalTokens: 7 });
  });

  test("required-only compatibility mode omits optional parameters and delivers one completed callback", async t => {
    const h = create(t);
    h.config.cloudConfigs.sendOnlyRequiredParameters = true;
    h.config.cloudConfigs.limitPayload = true;
    const chunks = [];
    await h.service.sendChat(question, chunk => chunks.push(chunk));
    assert.deepEqual(Object.keys(h.posts()[0].body).sort(), ["messages", "model"]);
    assert.deepEqual(chunks, ["Ready"]);
  });

  test("configured output limits are normalized without fetching a model catalog", async t => {
    const h = create(t);
    h.config.cloudConfigs.limitPayload = true;
    h.config.cloudConfigs.maxTokens = "321.9";
    await h.service.sendChat(question);
    assert.equal(h.posts()[0].body.max_tokens, 321);
    assert.equal(h.requests.some(request => request.method === "GET"), false);
  });

  test("dynamic token limits are cached separately for each provider and model", async t => {
    const h = create(t);
    h.config.cloudConfigs.limitPayload = true;
    h.config.cloudConfigs.dynamicMaxTokens = true;
    await h.service.sendChat(question);
    await h.service.sendChat(question);
    assert.equal(h.requests.filter(request => request.method === "GET").length, 1);
    assert.equal(h.posts()[0].body.max_tokens, 4096);
    h.remoteModelId = "another-model";
    await h.service.sendChat(question);
    assert.equal(h.requests.filter(request => request.method === "GET").length, 2);
    h.provider.id = "another-provider";
    await h.service.sendChat(question);
    assert.equal(h.requests.filter(request => request.method === "GET").length, 3);
  });

  test("catalog failures fall back to the configured token limit", async t => {
    const h = create(t);
    h.config.cloudConfigs.limitPayload = true;
    h.config.cloudConfigs.dynamicMaxTokens = true;
    h.config.cloudConfigs.maxTokens = 512;
    h.respond = request => request.method === "GET" ? jsonResponse({ error: { message: "Catalog unavailable" } }, 503) : jsonResponse(openAiReply());
    await h.service.sendChat(question);
    assert.equal(h.posts()[0].body.max_tokens, 512);
  });

  test("unsupported output-token parameters are retried and remembered for subsequent requests", async t => {
    const h = create(t);
    h.config.cloudConfigs.limitPayload = true;
    h.respond = request => "max_tokens" in request.body
      ? jsonResponse({ error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } }, 400)
      : jsonResponse(openAiReply());
    await h.service.sendChat(question);
    await h.service.sendChat(question);
    assert.equal(h.posts().length, 3);
    assert.equal("max_tokens" in h.posts()[1].body, false);
    assert.equal(h.posts()[1].body.max_completion_tokens, h.config.cloudConfigs.maxTokens);
    assert.equal("max_completion_tokens" in h.posts()[2].body, true);
  });

  test("unsupported optional parameters can be removed without dropping required messages", async t => {
    const h = create(t);
    h.respond = request => "temperature" in request.body
      ? jsonResponse({ error: { message: "Unsupported parameter: 'temperature'" } }, 400)
      : jsonResponse(openAiReply());
    await h.service.sendChat(question);
    assert.equal(h.posts().length, 2);
    assert.equal("temperature" in h.posts()[1].body, false);
    assert.deepEqual(h.posts()[1].body.messages, question);
  });

  test("required fields cannot be removed by compatibility retries", async t => {
    const h = create(t);
    h.respond = () => jsonResponse({ error: { message: "Unsupported parameter: 'model'" } }, 400);
    await assert.rejects(h.service.sendChat(question), /HTTP 400/);
    assert.equal(h.posts().length, 1);
  });

  for (const [status, pattern] of [[401, /autenticação/], [403, /autenticação/], [429, /Limite de requisições/], [503, /Indisponibilidade/]]) {
    test(`HTTP ${status} returns an actionable error without compatibility retries`, async t => {
      const h = create(t);
      h.respond = () => jsonResponse({ error: { message: "Provider detail" } }, status);
      await assert.rejects(h.service.sendChat(question), error => pattern.test(error.message) && error.message.includes("Provider detail"));
      assert.equal(h.posts().length, 1);
    });
  }

  test("network errors and invalid or empty successful responses do not return a fake answer", async t => {
    const h = create(t);
    h.respond = () => { throw new TypeError("Connection refused"); };
    await assert.rejects(h.service.sendChat(question), /Falha de rede.*Connection refused/);
    h.respond = () => new Response("not JSON");
    await assert.rejects(h.service.sendChat(question), /resposta vazia/);
    h.respond = () => jsonResponse(openAiReply("  "));
    await assert.rejects(h.service.sendChat(question), /resposta vazia/);
  });

  test("OpenAI streaming decodes fragmented UTF-8 and ignores malformed events", async t => {
    const h = create(t);
    const encoded = new TextEncoder().encode(dataEvent(delta("Olá")) + "data: not-json\n\n" + dataEvent(delta(" mundo", "length")) + dataEvent("[DONE]"));
    h.respond = () => sseResponse([...encoded].map(byte => Uint8Array.of(byte)));
    const chunks = [];
    const response = await h.service.sendChat(question, text => chunks.push(text));
    assert.deepEqual(chunks, ["Olá", " mundo"]);
    assert.equal(response.content, "Olá mundo");
    assert.equal(response.finishReason, "length");
    assert.equal(h.posts()[0].body.stream, true);
  });

  test("OpenAI streaming accepts data fields without optional whitespace and flushes the final line", async t => {
    const h = create(t);
    h.respond = () => sseResponse([`data:${JSON.stringify(delta("Final answer"))}`]);
    const chunks = [];
    const response = await h.service.sendChat(question, text => chunks.push(text));
    assert.equal(response.content, "Final answer");
    assert.deepEqual(chunks, ["Final answer"]);
  });

  test("canceling one event stops later events already buffered in the same HTTP packet", async t => {
    const h = create(t);
    const controller = new AbortController();
    h.respond = () => sseResponse([dataEvent(delta("first")) + dataEvent(delta("must not be delivered"))]);
    const chunks = [];
    await assert.rejects(h.service.sendChat(question, text => { chunks.push(text); controller.abort(); }, { signal: controller.signal }), { name: "AbortError" });
    assert.deepEqual(chunks, ["first"]);
  });

  test("stream-consumer failures propagate rather than being mistaken for malformed JSON", async t => {
    const h = create(t);
    h.respond = () => sseResponse([dataEvent(delta("answer")) + dataEvent("[DONE]")]);
    await assert.rejects(h.service.sendChat(question, () => { throw new Error("Consumer failed"); }), /Consumer failed/);
  });

  test("aborting a blocked stream cancels its reader and releases the body lock", async t => {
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

  test("a pre-aborted request performs neither credential reads nor catalog or chat HTTP", async t => {
    const h = create(t);
    h.config.cloudConfigs.limitPayload = true;
    h.config.cloudConfigs.dynamicMaxTokens = true;
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(h.service.sendChat(question, undefined, { signal: controller.signal }), { name: "AbortError" });
    assert.equal(h.requests.length, 0);
    assert.equal(h.secretReads.length, 0);
  });

  test("canceling during credential lookup prevents subsequent HTTP", async t => {
    const h = create(t);
    const credentials = deferred();
    h.keys.getRawKey = () => credentials.promise;
    const controller = new AbortController();
    const running = h.service.sendChat(question, undefined, { signal: controller.signal });
    controller.abort();
    credentials.resolve(h.apiKey);
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(h.requests.length, 0);
  });

  test("canceling dynamic token discovery aborts the catalog request without starting chat", async t => {
    const h = create(t);
    h.config.cloudConfigs.limitPayload = true;
    h.config.cloudConfigs.dynamicMaxTokens = true;
    const controller = new AbortController();
    const catalog = deferred();
    const respond = h.respond;
    h.respond = () => catalog.promise;
    const running = h.service.sendChat(question, undefined, { signal: controller.signal });
    await until(() => h.requests.length > 0);
    controller.abort();
    const catalogAborted = h.requests[0].signal.aborted;
    catalog.resolve(jsonResponse({ data: [] }));
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(catalogAborted, true);
    assert.equal(h.posts().length, 0);
    h.respond = respond;
    await h.service.sendChat(question);
    assert.equal(h.requests.filter(request => request.method === "GET").length, 2);
    assert.equal(h.posts()[0].body.max_tokens, 4096);
  });

  test("request timeout differs from caller cancellation", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = create(t);
    h.config.cloudConfigs.timeout = 2;
    h.respond = request => waitForAbort(request.signal);
    const running = h.service.sendChat(question);
    await until(() => h.requests.length > 0);
    const rejected = assert.rejects(running, /Timeout da requisição.*2 segundos/);
    t.mock.timers.tick(2000);
    await rejected;
    const controller = new AbortController();
    const canceled = h.service.sendChat(question, undefined, { signal: controller.signal });
    await until(() => h.requests.length === 2);
    controller.abort();
    await assert.rejects(canceled, { name: "AbortError" });
  });

  test("Claude separates system context, keeps mandatory max_tokens and normalizes usage", async t => {
    const h = create(t);
    h.selectProvider("claude");
    h.config.cloudConfigs.sendOnlyRequiredParameters = true;
    h.respond = () => jsonResponse(claudeReply);
    const response = await h.service.sendChat([...question, { role: "system", content: "Additional policy" }]);
    const request = h.posts()[0];
    assert.equal(new URL(request.url).pathname, "/v1/messages");
    assert.equal(request.headers.get("x-api-key"), h.apiKey);
    assert.equal(request.body.system, "Base policy\n\nAdditional policy");
    assert.deepEqual(request.body.messages, [question[1]]);
    assert.equal(request.body.max_tokens, h.config.cloudConfigs.maxTokens);
    assert.equal("temperature" in request.body, false);
    assert.equal(response.content, "One\n\nTwo");
    assert.deepEqual(response.usage, { inputTokens: 3, outputTokens: 4, totalTokens: 7 });
  });

  test("Claude streaming joins text blocks and deltas and updates final token usage", async t => {
    const h = create(t);
    h.selectProvider("claude");
    h.respond = () => sseResponse([
      dataEvent({ type: "message_start", message: { usage: { input_tokens: 3, output_tokens: 0 } } }),
      dataEvent({ type: "content_block_start", content_block: { type: "text", text: "Olá" } }),
      dataEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "!" } }),
      `data:${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } })}`,
    ]);
    const chunks = [];
    const response = await h.service.sendChat(question, chunk => chunks.push(chunk));
    assert.deepEqual(chunks, ["Olá", "!"]);
    assert.equal(response.finishReason, "end_turn");
    assert.equal(response.usage.totalTokens, 7);
  });

  test("Gemini maps assistant roles and system instructions without exposing internal metadata", async t => {
    const h = create(t);
    h.selectProvider("gemini");
    h.remoteModelId = "model/name";
    h.respond = () => jsonResponse(geminiReply);
    const response = await h.service.sendChat([...question, { role: "assistant", content: "Earlier answer", metadata: { sessionId: "private" } }]);
    const request = h.posts()[0];
    assert.ok(request.url.includes("model%2Fname:generateContent"));
    assert.equal(new URL(request.url).searchParams.get("key"), h.apiKey);
    assert.deepEqual(request.body.systemInstruction, { parts: [{ text: "Base policy" }] });
    assert.deepEqual(request.body.contents.map(item => item.role), ["user", "model"]);
    assert.equal(JSON.stringify(request.body).includes("private"), false);
    assert.equal(response.content, "One\n\nTwo");
    assert.equal(response.usage.totalTokens, 7);
  });

  test("Gemini streaming combines parts and token usage", async t => {
    const h = create(t);
    h.selectProvider("gemini");
    h.respond = () => sseResponse([dataEvent({ candidates: [{ content: { parts: [{ text: "one" }, { text: "two" }] } }] }), dataEvent({ candidates: [{ finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 } })]);
    const response = await h.service.sendChat(question, () => {});
    assert.equal(response.content, "onetwo");
    assert.equal(response.finishReason, "STOP");
    assert.equal(response.usage.totalTokens, 7);
    assert.equal(new URL(h.posts()[0].url).searchParams.get("alt"), "sse");
  });

  for (const kind of ["claude", "gemini"]) {
    test(`${kind} dynamic token lookup forwards cancellation to HTTP`, async t => {
      const h = create(t);
      h.selectProvider(kind);
      h.config.cloudConfigs.limitPayload = true;
      h.config.cloudConfigs.dynamicMaxTokens = true;
      const controller = new AbortController();
      const catalog = deferred();
      h.respond = () => catalog.promise;
      const running = h.service.sendChat(question, undefined, { signal: controller.signal });
      await until(() => h.requests.length > 0);
      controller.abort();
      const catalogAborted = h.requests[0].signal.aborted;
      catalog.resolve(jsonResponse(kind === "claude" ? { data: [] } : { models: [] }));
      await assert.rejects(running, { name: "AbortError" });
      assert.equal(catalogAborted, true);
      assert.equal(h.posts().length, 0);
    });

    test(`${kind} cancellation stops later events in the same packet`, async t => {
      const h = create(t);
      h.selectProvider(kind);
      const controller = new AbortController();
      const event = text => kind === "claude" ? { type: "content_block_delta", delta: { type: "text_delta", text } } : { candidates: [{ content: { parts: [{ text }] } }] };
      h.respond = () => sseResponse([dataEvent(event("first")) + dataEvent(event("must not be delivered"))]);
      const chunks = [];
      await assert.rejects(h.service.sendChat(question, text => { chunks.push(text); controller.abort(); }, { signal: controller.signal }), { name: "AbortError" });
      assert.deepEqual(chunks, ["first"]);
    });

    test(`${kind} stream errors remain errors even after partial content`, async t => {
      const h = create(t);
      h.selectProvider(kind);
      const event = kind === "claude" ? { type: "content_block_delta", delta: { type: "text_delta", text: "Partial" } } : { candidates: [{ content: { parts: [{ text: "Partial" }] } }] };
      h.respond = () => sseResponse([dataEvent(event) + dataEvent({ type: "error", error: { message: "Upstream failed" } })]);
      await assert.rejects(h.service.sendChat(question, () => {}), /Upstream failed/);
    });
  }

  test("OpenAI model listing validates the catalog and retains token metadata", async t => {
    const h = create(t);
    const models = await h.service.getModelsForCurrentProvider();
    assert.equal(models[0].id, h.remoteModelId);
    assert.equal(models[0].maxTokens, 4096);
    assert.equal(h.requests[0].headers.get("authorization"), `Bearer ${h.apiKey}`);
    h.respond = () => jsonResponse({ data: "invalid" });
    await assert.rejects(h.service.getModelsForCurrentProvider(), /Formato inesperado/);
  });

  test("Claude catalog pagination follows after_id and uses provider labels", async t => {
    const h = create(t);
    h.selectProvider("claude");
    h.respond = request => new URL(request.url).searchParams.has("after_id")
      ? jsonResponse({ data: [{ id: "second", display_name: "Second" }], has_more: false })
      : jsonResponse({ data: [{ id: "first", display_name: "First" }], has_more: true, last_id: "first" });
    assert.deepEqual((await h.service.getModelsForCurrentProvider()).map(model => model.label), ["First", "Second"]);
    assert.equal(new URL(h.requests[1].url).searchParams.get("after_id"), "first");
  });

  test("Gemini catalog pagination filters non-generative models and removes models/ prefixes", async t => {
    const h = create(t);
    h.selectProvider("gemini");
    h.respond = request => new URL(request.url).searchParams.has("pageToken")
      ? jsonResponse({ models: [{ name: "models/generate", displayName: "Generate", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1000, outputTokenLimit: 200 }] })
      : jsonResponse({ models: [{ name: "models/embed", supportedGenerationMethods: ["embedContent"] }], nextPageToken: "next" });
    const models = await h.service.getModelsForCurrentProvider();
    assert.deepEqual(models.map(model => model.id), ["generate"]);
    assert.equal(models[0].maxTokens, 200);
    assert.equal(new URL(h.requests[1].url).searchParams.get("pageToken"), "next");
  });
});
