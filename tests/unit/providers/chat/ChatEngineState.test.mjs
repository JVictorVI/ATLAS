import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatEngineState");

describe("ChatEngineState", () => {
  test("engine selection reflects current configuration and falls back for malformed custom settings", () => {
    const h = create();
    h.config.custom.localEngine = { engineType: "cuda" };
    assert.equal(h.controller.getConfiguredLocalEngineType(), "cuda");
    h.config.custom.localEngine = { engineType: "vulkan" };
    assert.equal(h.controller.getConfiguredLocalEngineType(), "vulkan");
    for (const value of [null, "cuda", { engineType: "gpu" }]) {
      h.config.custom.localEngine = value;
      assert.equal(h.controller.getConfiguredLocalEngineType(), "cpu");
    }
  });

  test("equivalent directories retain status and changed directories invalidate only the display status", () => {
    const h = create();
    const directory = h.deps.getLocalEnginesDir();
    const status = { loading: true, enginesDir: directory };
    const operation = Promise.resolve();
    h.controller.configuredEngineDownloadStatus = status;
    h.controller.configuredEngineDownloadPromise = operation;
    h.controller.clearConfiguredEngineDownloadStatusForDirectoryChange(path.join(directory, "sub", ".."));
    assert.equal(h.controller.configuredEngineDownloadStatus, status);
    h.config.custom.localEngine.enginesDir = path.join(directory, "new");
    h.controller.clearConfiguredEngineDownloadStatusForDirectoryChange(directory);
    assert.equal(h.controller.configuredEngineDownloadStatus, null);
    assert.equal(h.controller.configuredEngineDownloadPromise, operation);
  });

  test("directory case follows the operating system's path convention", () => {
    const h = create();
    const directory = h.deps.getLocalEnginesDir();
    const status = { loading: false };
    h.controller.configuredEngineDownloadStatus = status;
    h.controller.clearConfiguredEngineDownloadStatusForDirectoryChange(directory.toUpperCase());
    assert.equal(h.controller.configuredEngineDownloadStatus, process.platform === "win32" ? status : null);
  });
});
