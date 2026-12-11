import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";
import { createChatEnvironment } from "../../../helpers/chat-environment.mjs";

const load = await loadTypeScript("src/providers/chat/ChatRouterUtils.ts");
const utils = load({});

describe("ChatRouterUtils", () => {
  test("numeric settings accept bounds and fall back for invalid or out-of-range values", () => {
    for (const value of [undefined, null, "invalid", NaN, Infinity, -1, 11, 1.5]) {
      assert.equal(utils.normalizeInteger(value, 0, 10, 4), 4);
    }
    assert.equal(utils.normalizeInteger("0", 0, 10, 4), 0);
    assert.equal(utils.normalizeInteger(10, 0, 10, 4), 10);
    assert.equal(utils.normalizeNumber("0.75", 0, 1, 0.5), 0.75);
    for (const value of [NaN, Infinity, "invalid", -0.1, 1.1]) {
      assert.equal(utils.normalizeNumber(value, 0, 1, 0.5), 0.5);
    }
  });

  test("ignored paths reject traversal and absolute paths, normalize separators and limit entries", () => {
    assert.deepEqual(utils.normalizeIgnoredPaths([
      " src\\generated ", "src/generated", "../private", "src/../private", path.resolve("private"), "", 12,
    ], []), ["src/generated"]);
    assert.equal(utils.normalizeIgnoredPaths(Array.from({ length: 105 }, (_, i) => `folder-${i}`), []).length, 100);
    assert.deepEqual(utils.normalizeIgnoredPaths(null, ["fallback"]), ["fallback"]);
  });

  test("extension and language filters normalize values and retain defaults for invalid input", () => {
    assert.deepEqual(utils.normalizeExtensions([" TS ", ".tsx", "ts", "bad extension", 1], []), [".ts", ".tsx"]);
    assert.deepEqual(utils.normalizeExtensions(["!"], [".js"]), [".js"]);
    assert.deepEqual(utils.normalizeSimpleList([" TypeScript ", "typescript", "", null], []), ["typescript"]);
  });

  test("embedding model identifiers cannot contain paths or traversal", () => {
    for (const value of ["../model", "org/model", "folder\\model", "a..b", "x".repeat(121), null]) {
      assert.equal(utils.normalizeEmbeddingModelId(value, "default"), "default");
    }
    assert.equal(utils.normalizeEmbeddingModelId(" local-model ", ""), "local-model");
  });

  test("invalid engine and sidebar selections are rejected or normalized as appropriate", () => {
    assert.equal(utils.parseLocalEngineType("gpu"), null);
    assert.equal(utils.normalizeLocalEngineType("gpu"), "cpu");
    assert.equal(utils.parseLocalEngineType("vulkan"), "vulkan");
    assert.equal(utils.parseAtlasSideBarLocation("center"), null);
    assert.equal(utils.parseAtlasSideBarLocation("right"), "right");
    assert.equal(utils.normalizeFolderPath(123), "");
  });

  test("errors keep generation IDs and use the fallback for non-Error failures", async () => {
    const h = createChatEnvironment();
    const { postError } = load(h.vscode);
    await postError(h.webview, "opaque failure", "Try again", { sessionId: "s", generationId: "g" });
    assert.deepEqual(h.last("erro"), { type: "erro", value: "Try again", sessionId: "s", generationId: "g" });
    assert.deepEqual(h.notifications[0], ["error", "ATLAS: Try again"]);
  });

  test("an aborted index raises an AbortError while a live signal may continue", () => {
    const controller = new AbortController();
    assert.doesNotThrow(() => utils.throwIfRagIndexingAborted(controller.signal));
    controller.abort();
    assert.throws(() => utils.throwIfRagIndexingAborted(controller.signal), { name: "AbortError" });
  });
});
