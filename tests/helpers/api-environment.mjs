import { createChatEnvironment } from "./chat-environment.mjs";

export const question = [{ role: "system", content: "Base policy" }, { role: "user", content: "Question" }];
export const openAiReply = (content = " Ready ") => ({
  choices: [{ message: { content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
});
export const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" },
});
export const abortError = () => Object.assign(new Error("Canceled"), { name: "AbortError" });
export function waitForAbort(signal) {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

export function sseResponse(parts) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const part of parts) { controller.enqueue(typeof part === "string" ? encoder.encode(part) : part); }
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

export function controlledSse() {
  let controller;
  const state = { canceled: 0, pulls: 0 };
  const body = new ReadableStream({
    start(value) { controller = value; },
    pull() { state.pulls++; },
    cancel() { state.canceled++; },
  });
  return {
    response: new Response(body, { headers: { "content-type": "text/event-stream" } }), state,
    push(text) { controller.enqueue(new TextEncoder().encode(text)); },
    close() { if (!state.canceled) { controller.close(); } },
  };
}

export const dataEvent = (value, spacing = " ") => `data:${spacing}${typeof value === "string" ? value : JSON.stringify(value)}\n\n`;
export const delta = (content, finishReason) => ({ choices: [{ delta: { content }, finish_reason: finishReason }] });

// HTTP is the substituted boundary. The service under test builds and parses real requests/responses.
export function createApiEnvironment(t) {
  const h = createChatEnvironment();
  const requests = [];
  h.provider = { id: "OpenAI", label: "Test provider", kind: "openai-compatible", baseUrl: "https://provider.example.test/v1/" };
  h.remoteModelId = "remote-model";
  h.apiKey = "test-secret-key";
  h.cloudSelection = true;
  h.localSelection = true;
  h.secretReads = [];
  h.model = {
    id: "local-model", name: "Test local model", enabled: true, apiModelName: "engine-model",
    baseUrl: "http://127.0.0.1:18080/v1/", custom: {},
    parameters: { temperature: 0.2, topP: 0.8, maxTokens: 256, contextWindow: 1024 },
  };
  h.config.llms.selection.mode = "cloud";
  h.config.llms.selection.cloud = { providerId: h.provider.id, activeModelId: h.remoteModelId };
  h.config.llms.localModels[h.model.id] = h.model;
  h.config.cloudConfigs.limitPayload = false;
  h.config.cloudConfigs.dynamicMaxTokens = false;
  h.deps.configManager.getResolvedCloudSelection = () => h.cloudSelection ? { mode: "cloud", provider: h.provider, modelId: h.remoteModelId } : null;
  h.deps.configManager.getResolvedLocalSelection = () => h.localSelection ? { mode: "local", model: h.model } : null;
  h.deps.configManager.getProvider = id => id === h.provider.id ? h.provider : undefined;
  h.deps.configManager.updateModel = (id, changes) => {
    h.calls.push(["updateModel", id, structuredClone(changes)]);
    const previous = h.config.llms.localModels[id];
    const updated = { ...previous, ...changes, parameters: { ...previous.parameters, ...changes.parameters } };
    h.config.llms.localModels[id] = updated;
    h.model = updated;
    return h.config;
  };
  h.keys = { getRawKey: async id => { h.secretReads.push(id); return h.apiKey; } };
  h.engine = {
    ensureEngine: async model => { h.calls.push(["ensureEngine", model]); },
    restartEngine: async (model, options) => { h.calls.push(["restartEngine", model, options]); },
  };
  h.respond = request => {
    if (request.method === "GET" && new URL(request.url).pathname.endsWith("/health")) { return jsonResponse({ status: "ok" }); }
    if (request.method === "GET" && new URL(request.url).pathname.endsWith("/models")) { return jsonResponse({ data: [{ id: h.remoteModelId, max_completion_tokens: 4096 }] }); }
    if (request.method === "POST" && new URL(request.url).pathname.endsWith("/chat/completions")) { return jsonResponse(openAiReply()); }
    throw new Error(`Unexpected HTTP request: ${request.method} ${request.url}`);
  };
  t.mock.method(globalThis, "fetch", async (resource, options = {}) => {
    const request = {
      url: String(resource), method: options.method ?? "GET", headers: new Headers(options.headers),
      body: options.body ? JSON.parse(options.body) : undefined, signal: options.signal,
    };
    requests.push(request);
    if (request.signal?.aborted) { throw abortError(); }
    return h.respond(request);
  });
  for (const level of ["info", "warn"]) { t.mock.method(console, level, () => {}); }
  return Object.assign(h, {
    requests,
    posts: () => requests.filter(request => request.method === "POST"),
    selectProvider(kind, id = kind === "claude" ? "Claude" : kind === "gemini" ? "Gemini" : "OpenAI") {
      h.provider = { ...h.provider, id, kind };
      h.config.llms.selection.cloud.providerId = id;
    },
  });
}
