import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasInferenceService } = (await loadTypeScript("src/services/AtlasInferenceService.ts"))({});
function create(local = true) {
  const calls = [];
  const config = { local };
  const cloud = { sendChat: async (...args) => { calls.push(["cloud", ...args]); return { content: "Cloud response" }; } };
  const engine = { sendChat: async (...args) => { calls.push(["local", ...args]); return { content: "Local response" }; } };
  return { config, calls, cloud, engine, service: new AtlasInferenceService({ isLocalMode: () => config.local }, cloud, engine) };
}

describe("AtlasInferenceService", () => {
  test("local inference excludes only the global customization system message", async () => {
    const h = create();
    const messages = [
      { role: "system", content: "Base policy" },
      { role: "system", content: "Diretivas complementares do usuário: customization" },
      { role: "user", content: "Diretivas complementares do usuário: this is my question" },
    ];
    const original = structuredClone(messages);
    assert.equal((await h.service.sendChat(messages)).content, "Local response");
    assert.deepEqual(h.calls[0][1], [messages[0], messages[2]]);
    assert.deepEqual(messages, original);
  });

  test("cloud inference preserves all messages including customization", async () => {
    const h = create(false);
    const messages = [{ role: "system", content: "Diretivas complementares do usuário: customization" }];
    assert.equal((await h.service.sendChat(messages)).content, "Cloud response");
    assert.equal(h.calls[0][1], messages);
  });

  test("streaming callbacks and cancellation signals reach the selected backend unchanged", async () => {
    const h = create();
    const signal = new AbortController().signal;
    const onChunk = () => {};
    await h.service.sendChat([], onChunk, { signal });
    assert.equal(h.calls[0][2], onChunk);
    assert.equal(h.calls[0][3].signal, signal);
  });

  test("a failed backend does not silently send the request to the other provider", async () => {
    const h = create();
    h.engine.sendChat = async () => { throw new Error("Local unavailable"); };
    await assert.rejects(h.service.sendChat([{ role: "user", content: "Private code" }]), /Local unavailable/);
    assert.equal(h.calls.some(([backend]) => backend === "cloud"), false);
  });

  test("switching execution mode changes the backend on the next request", async () => {
    const h = create();
    await h.service.sendChat([]);
    h.config.local = false;
    await h.service.sendChat([]);
    assert.deepEqual(h.calls.map(([backend]) => backend), ["local", "cloud"]);
  });
});
