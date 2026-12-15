import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { ATLAS_LOCAL_CONTEXT_MAX_TOKENS, ATLAS_LOCAL_MODEL_DEFAULTS: defaults, validateLocalContextWindow } = (await loadTypeScript("src/services/AtlasLocalModelDefaults.ts"))({});
const errorMessage = "O tamanho do contexto local deve ser um inteiro entre 1 e 1.000.000 tokens.";

describe("AtlasLocalModelDefaults", () => {
  test("provides the documented generation and context defaults", () => {
    assert.deepEqual({ temperature: defaults.temperature, maxTokens: defaults.maxTokens, topP: defaults.topP, contextWindow: defaults.contextWindow }, {
      temperature: 0.4, maxTokens: 8192, topP: 0.95, contextWindow: 8192,
    });
    assert.equal(ATLAS_LOCAL_CONTEXT_MAX_TOKENS, 1_000_000);
    assert.equal(validateLocalContextWindow(defaults.contextWindow), defaults.contextWindow);
  });

  test("keeps hardware and advanced engine parameters automatic by default", () => {
    assert.deepEqual({ gpuLayers: defaults.gpuLayers, threads: defaults.threads, batchSize: defaults.batchSize, microBatchSize: defaults.microBatchSize }, {
      gpuLayers: 0, threads: 0, batchSize: 0, microBatchSize: 0,
    });
    assert.deepEqual({ flashAttention: defaults.flashAttention, kvCacheType: defaults.kvCacheType, loadMode: defaults.loadMode }, {
      flashAttention: "auto", kvCacheType: "auto", loadMode: "auto",
    });
  });

  test("accepts inclusive context limits and returns the original integer without clamping", () => {
    for (const value of [1, 2, 4096, 8192, 65536, 999_999, 1_000_000]) {
      assert.equal(validateLocalContextWindow(value), value);
    }
  });

  test("rejects zero, negative, fractional, nonfinite and out-of-range context sizes", () => {
    for (const value of [0, -0, -1, -8192, 0.5, 1.5, 8192.1, 999_999.5, 1_000_001, Number.MAX_SAFE_INTEGER, NaN, Infinity, -Infinity]) {
      assert.throws(() => validateLocalContextWindow(value), { name: "Error", message: errorMessage }, String(value));
    }
  });

  test("rejects other types instead of coercing them into a context size", () => {
    for (const value of [undefined, null, "8192", "1e6", "", true, false, 8192n, [], [8192], {}, new Number(8192), Symbol("8192"), () => 8192]) {
      assert.throws(() => validateLocalContextWindow(value), { name: "Error", message: errorMessage });
    }
  });

  test("does not execute coercion hooks on untrusted input", () => {
    let conversions = 0;
    const value = { [Symbol.toPrimitive]() { conversions++; throw new Error("Coercion must not run"); } };
    assert.throws(() => validateLocalContextWindow(value), { name: "Error", message: errorMessage });
    assert.equal(conversions, 0);
  });
});
