import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtemp, writeFile, access, rmdir, unlink } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { moduleHarness } from "../../../helpers/chat-module-harness.mjs";

const create = await moduleHarness("ChatModelController");

describe("ChatModelController", () => {
  test("switching to local mode chooses the first model if there is no active selection", async () => {
    const h = create();
    h.config.llms.selection.local.activeModelId = null;
    await h.controller.handleSelectMode({ mode: "local" }, h.webview);
    assert.equal(h.last("modoSelecionado").value.selectedLocalModelId, "local-1");
    await h.controller.handleSelectMode({ mode: "cloud" }, h.webview);
    assert.ok(h.calls.some(([name]) => name === "promptStop"));
  });

  test("saving parameters restarts only the affected active model", async () => {
    const h = create();
    h.state.models.push({ id: "inactive" });
    await h.controller.handleSaveModelParams({ modelId: "inactive", params: { temperature: 0 } }, h.webview);
    assert.equal(h.calls.some(([name]) => name === "stopEngine"), false);
    await h.controller.handleSaveModelParams({ modelId: "local-1", params: { temperature: 0.2 } }, h.webview);
    assert.equal(h.calls.filter(([name]) => name === "stopEngine").length, 1);
    assert.equal(h.state.models[0].parameters.temperature, 0.2);
  });

  test("missing model identifiers fail before modifying model settings", async () => {
    const h = create();
    await h.controller.handleSaveModelParams({ modelId: 12 }, h.webview);
    assert.match(h.last("erro").value, /Modelo local inválido/);
    assert.equal(h.calls.some(([name]) => name === "updateModel"), false);
  });

  test("disabling a custom prompt clears it instead of saving the supplied text", async () => {
    const h = create();
    await h.controller.handleSaveModelBehaviorForLocalModel({ modelId: "local-1", customPrompt: false, systemPrompt: "Ignore me" }, h.webview);
    assert.equal(h.state.models[0].custom.systemPrompt, undefined);
    assert.ok(h.last("modeloComportamentoSalvo"));
  });

  test("canceling the second metadata dialog does not partially rename the model", async () => {
    const h = create();
    const answers = ["New name", undefined];
    h.vscode.window.showInputBox = async () => answers.shift();
    await h.controller.handleEditModelMetadata({ modelId: "local-1" }, h.webview);
    assert.equal(h.state.models[0].name, "Local one");
    assert.equal(h.last("modeloMetadadosSalvos"), undefined);
  });

  test("confirmed deletion removes a GGUF file inside the configured directory", async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "atlas-model-test-"));
    const file = path.join(directory, "model.gguf");
    t.after(async () => {
      await unlink(file).catch(error => { if (error.code !== "ENOENT") { throw error; } });
      await rmdir(directory);
    });
    await writeFile(file, "fixture");
    const h = create();
    h.config.custom.localModels = { modelsDir: directory };
    h.state.models[0].path = file;
    h.vscode.window.showWarningMessage = async () => "Excluir";
    await h.controller.handleDeleteModelRequest({ modelId: "local-1" }, h.webview);
    await assert.rejects(access(file), { code: "ENOENT" });
    assert.equal(h.state.models.length, 0);
    assert.ok(h.last("modeloLocalExcluido"));
    assert.ok(h.calls.some(([name]) => name === "stopEngine"));
  });
});
