import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { deferred, until } from "../../helpers/async.mjs";

const { SecretStorageService } = (await loadTypeScript("src/services/SecretStorageService.ts"))({});
function create() {
  const values = new Map();
  const calls = [];
  const backend = {
    async store(key, value) { calls.push(["store", key, value]); values.set(key, value); },
    async get(key) { calls.push(["get", key]); return values.get(key); },
    async delete(key) { calls.push(["delete", key]); values.delete(key); },
  };
  return { service: new SecretStorageService({ secrets: backend }), backend, values, calls };
}

describe("SecretStorageService", () => {
  test("construction does not read, write or delete any secrets", () => {
    const h = create();
    assert.deepEqual(h.calls, []);
  });

  test("stores and retrieves exact key/value strings without trimming, encoding or adding prefixes", async () => {
    const h = create();
    const key = "  atlas.apiKey.プロバイダー 🔑  ";
    const value = "  secret\nwith\tunicode ç 🔒  ";
    assert.equal(await h.service.store(key, value), undefined);
    assert.equal(await h.service.get(key), value);
    assert.deepEqual(h.calls, [["store", key, value], ["get", key]]);
  });

  test("distinguishes an empty stored secret from a missing secret", async () => {
    const h = create();
    assert.equal(await h.service.get("missing"), undefined);
    await h.service.store("empty", "");
    assert.equal(await h.service.get("empty"), "");
    assert.equal(h.values.has("empty"), true);
  });

  test("replacing a secret preserves other providers and metadata records", async () => {
    const h = create();
    await h.service.store("atlas.apiKey.OpenAI", "old");
    await h.service.store("atlas.apiKey.Claude", "other");
    await h.service.store("atlas.apiKeyMetadata.OpenAI", "{}");
    await h.service.store("atlas.apiKey.OpenAI", "new");
    assert.deepEqual([...h.values], [["atlas.apiKey.OpenAI", "new"], ["atlas.apiKey.Claude", "other"], ["atlas.apiKeyMetadata.OpenAI", "{}"]]);
  });

  test("deletion affects only its exact key and deleting a missing key remains harmless", async () => {
    const h = create();
    h.values.set("atlas.apiKey.OpenAI", "secret");
    h.values.set("atlas.apiKeyMetadata.OpenAI", "{}");
    assert.equal(await h.service.delete("atlas.apiKey.OpenAI"), undefined);
    await h.service.delete("missing");
    assert.deepEqual([...h.values], [["atlas.apiKeyMetadata.OpenAI", "{}"]]);
    assert.deepEqual(h.calls, [["delete", "atlas.apiKey.OpenAI"], ["delete", "missing"]]);
  });

  test("reads current backend data instead of caching secrets between calls", async () => {
    const h = create();
    h.values.set("key", "first");
    assert.equal(await h.service.get("key"), "first");
    h.values.set("key", "external-update");
    assert.equal(await h.service.get("key"), "external-update");
    h.values.delete("key");
    assert.equal(await h.service.get("key"), undefined);
  });

  test("instances share only the backend supplied by their extension context", async () => {
    const h = create();
    const shared = new SecretStorageService({ secrets: h.backend });
    const isolated = create();
    await h.service.store("key", "value");
    assert.equal(await shared.get("key"), "value");
    assert.equal(await isolated.service.get("key"), undefined);
  });

  for (const method of ["store", "get", "delete"]) {
    test(`${method} waits for backend completion and preserves the backend receiver`, async () => {
      const h = create();
      const gate = deferred();
      let entered = false;
      let settled = false;
      h.backend[method] = function(...args) { assert.equal(this, h.backend); assert.deepEqual(args, method === "store" ? ["key", "value"] : ["key"]); entered = true; return gate.promise; };
      const pending = h.service[method]("key", "value");
      pending.then(() => { settled = true; });
      await until(() => entered);
      assert.equal(settled, false);
      gate.resolve(method === "get" ? "result" : undefined);
      assert.equal(await pending, method === "get" ? "result" : undefined);
    });

    test(`${method} propagates asynchronous rejections and synchronous exceptions unchanged`, async () => {
      const h = create();
      const before = [...h.values];
      const error = new Error("Secret backend unavailable");
      h.backend[method] = async () => { throw error; };
      await assert.rejects(h.service[method]("key", "value"), thrown => thrown === error);
      h.backend[method] = () => { throw error; };
      await assert.rejects(h.service[method]("key", "value"), thrown => thrown === error);
      assert.deepEqual([...h.values], before);
      assert.deepEqual(h.calls, []);
    });
  }
});
