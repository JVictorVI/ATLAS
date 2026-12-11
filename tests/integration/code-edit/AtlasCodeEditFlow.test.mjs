import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createCodeEditEnvironment } from "../../helpers/code-edit-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { until } from "../../helpers/async.mjs";

const loadService = await loadTypeScript("src/services/AtlasCodeEditService.ts");
const loadController = await loadTypeScript("src/providers/AtlasCodeEditController.ts");
function create(t) {
  const h = createCodeEditEnvironment();
  const service = new (loadService(h.vscode).AtlasCodeEditService)(h.deps.inferenceService);
  const editor = { getChatEditorContext: () => h.getEditorContext() };
  const controller = new (loadController(h.vscode).AtlasCodeEditController)(service, editor, {}, h.deps.configManager);
  t.after(() => service.dispose());
  return Object.assign(h, { service, controller });
}
const options = { userRequest: "Corrija o arquivo aberto", sessionId: "session", generationId: "edit" };
const waiting = h => h.controller.serializeActiveGenerations().some(item => item.pendingCodeEditConfirmation);

describe("AtlasCodeEditFlow", () => {
  test("a chat confirmation applies exactly the previewed change through the real controller and service", async t => {
    const h = create(t);
    const running = h.controller.executeDirectEdit(h.webview, options);
    await until(() => waiting(h));
    assert.equal(h.document.getText(), "first\nsecond\nthird");
    assert.equal(h.controller.resolvePendingConfirmation(options, true), true);
    assert.equal((await running).appliedEdits, 1);
    assert.equal(h.document.getText(), "first\nchanged\nthird");
    assert.deepEqual(h.controller.serializeActiveGenerations(), []);
  });

  test("a document changed while chat confirmation is pending cannot be overwritten", async t => {
    const h = create(t);
    const running = h.controller.executeDirectEdit(h.webview, options);
    await until(() => waiting(h));
    h.document.setText("User changes after preview");
    h.controller.resolvePendingConfirmation(options, true);
    await assert.rejects(running, /arquivo foi alterado/);
    assert.equal(h.document.getText(), "User changes after preview");
    assert.equal(h.applied.length, 0);
  });

  test("canceling chat confirmation prevents the service from writing the file", async t => {
    const h = create(t);
    const running = h.controller.executeDirectEdit(h.webview, options);
    await until(() => waiting(h));
    h.controller.cancelActiveEdit(options);
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(h.applied.length, 0);
    assert.equal(h.document.getText(), "first\nsecond\nthird");
  });
});
