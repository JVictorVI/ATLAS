import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatHardwareController");

describe("ChatHardwareController", () => {
  test("hardware includes the diagnostic values for the model selector", async () => {
    const h = create();
    await h.controller.handleSendHardwareInfo(h.webview);
    assert.deepEqual(h.last("informarLLMsCarregados").value.hardware, {
      ram: "16GB", cpu: "CPU", gpu: "GPU", storage: "SSD", ramBytes: 16,
      cpuCores: 8, gpuVramBytes: 4, storageFreeBytes: 10, storageType: "SSD",
    });
  });

  test("unknown disk capacity is not displayed as available storage", async () => {
    const h = create();
    const original = await h.deps.hardwareDiagnosticService.getHardwareInfo();
    h.deps.hardwareDiagnosticService.getHardwareInfo = async () => ({ ...original, storageFreeBytes: 0 });
    await h.controller.handleSendRepositoryHardwareInfo(h.webview);
    assert.equal(h.last("hardwareRepositorioCarregado").value.storage, "");
    assert.equal(h.last("hardwareRepositorioCarregado").value.storageFreeBytes, 0);
  });

  test("selector and repository failures retain different error channels", async () => {
    const h = create();
    h.deps.hardwareDiagnosticService.getHardwareInfo = async () => { throw new Error("Unavailable"); };
    await h.controller.handleSendHardwareInfo(h.webview);
    assert.equal(h.last("erro").value, "Unavailable");
    h.messages.length = 0;
    await h.controller.handleSendRepositoryHardwareInfo(h.webview);
    assert.equal(h.last("hardwareRepositorioErro").value, "Unavailable");
    assert.equal(h.last("erro"), undefined);
  });
});
