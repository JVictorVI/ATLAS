import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createHarness, deferred, until } from "../../helpers/chat-router-harness.mjs";

describe("ChatResponseController", () => {
  test("session lists merge active generations without losing partial content", async () => {
    const h = createHarness();
    h.state.quickGenerations = [{ sessionId: "session-1", generationId: "quick", userContent: "Question", partialContent: "Partial" }];
    h.state.editGenerations = [{ sessionId: "session-1", generationId: "edit", userContent: "", partialContent: "" }];
    await h.send("listarSessoes");
    assert.deepEqual(h.last("sessoesListadas").value.activeGenerations, [{ sessionId: "session-1", generationId: "edit", userContent: "Question", partialContent: "Partial" }]);
  });

  test("chat questions persist the response and return model metadata without streaming", async () => {
    const h = createHarness();
    h.config.rag.enabled = false;
    h.config.custom.localEngine.stream = false;
    await h.send("enviarPergunta", { value: "Hello?", sessionId: "session-1", generationId: "chat-1" });
    assert.equal(h.last("erro"), undefined);
    assert.equal(h.last("novaResposta").value, "Hello");
    assert.equal(h.last("novaResposta").metadata.modelId, "local-1");
    assert.equal(h.last("novaResposta").generationId, "chat-1");
    assert.deepEqual(h.state.sessions[0].messages.map(m => [m.role, m.content]), [["user", "Hello?"], ["assistant", "Hello"]]);
  });

  test("streaming chat forwards chunks and clears the active generation on completion", async () => {
    const h = createHarness();
    h.config.rag.enabled = false;
    h.deps.inferenceService.sendChat = async (_messages, onChunk) => {
      await onChunk("Hello ");
      await onChunk("world");
      return { content: "Hello world" };
    };
    await h.send("enviarPergunta", { value: "Hi", generationId: "stream-1" });
    assert.equal(h.last("erro"), undefined);
    assert.deepEqual(h.messages.filter(m => m.type === "respostaParcial").map(m => m.value), ["Hello ", "world"]);
    assert.equal(h.last("fimResposta").generationId, "stream-1");
    await h.send("listarSessoes");
    assert.deepEqual(h.last("sessoesListadas").value.activeGenerations, []);
  });

  test("view navigation controls chat completion notifications", async () => {
    const h = createHarness();
    h.config.rag.enabled = false;
    await h.send("atualizarViewAtual", { view: "library" });
    await h.send("enviarPergunta", { value: "Hi" });
    assert.ok(h.notifications.some(([level, message]) => level === "info" && message.includes("resposta concluída")));
    h.notifications.length = 0;
    await h.send("atualizarViewAtual", { view: null });
    await h.send("enviarPergunta", { value: "Hi again" });
    assert.equal(h.notifications.some(([level, message]) => level === "info" && message.includes("resposta concluída")), false);
  });

  test("canceling a streaming answer persists partial content once and clears its generation", async () => {
    const h = createHarness();
    h.config.rag.enabled = false;
    const pending = deferred();
    let signal;
    h.deps.inferenceService.sendChat = async (_messages, onChunk, options) => {
      signal = options.signal;
      await onChunk("Partial answer");
      return pending.promise;
    };
    const running = h.send("enviarPergunta", { value: "Question", generationId: "cancel-1" });
    await until(() => h.last("respostaParcial"));
    await h.send("listarSessoes");
    assert.equal(h.last("sessoesListadas").value.activeGenerations[0].partialContent, "Partial answer");
    await h.send("cancelarGeracao", { sessionId: "session-1", generationId: "cancel-1" });
    assert.equal(signal.aborted, true);
    pending.reject(new Error("Canceled"));
    await running;
    assert.equal(h.last("geracaoCancelada").generationId, "cancel-1");
    assert.equal(h.state.sessions[0].messages.filter(m => m.role === "assistant").length, 1);
    assert.equal(h.state.sessions[0].messages.at(-1).content, "Partial answer");
    await h.send("listarSessoes");
    assert.deepEqual(h.last("sessoesListadas").value.activeGenerations, []);
  });
});
