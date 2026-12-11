import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createCodeEditEnvironment, editPlan } from "../../helpers/code-edit-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasCodeEditService.ts");
function create(t, content) {
  const h = createCodeEditEnvironment(content);
  h.service = new (load(h.vscode).AtlasCodeEditService)(h.deps.inferenceService);
  t.after(() => h.service.dispose());
  return h;
}

describe("AtlasCodeEditService", () => {
  test("the exact preview is confirmed before applying edits and an undo snapshot is created", async t => {
    const h = create(t);
    const result = await h.service.applyEdit(h.request({ confirm: async confirmation => {
      assert.equal(h.document.getText(), "first\nsecond\nthird");
      assert.equal(h.applied.length, 0);
      assert.equal(confirmation.editCount, 1);
      const diff = h.calls.find(([name, command]) => name === "command" && command === "vscode.diff");
      assert.equal(h.previewProviders.get("atlas-code-edit-preview").provideTextDocumentContent(diff[3]), "first\nchanged\nthird");
      return true;
    } }));
    assert.equal(h.document.getText(), "first\nchanged\nthird");
    assert.equal(result.appliedEdits, 1);
    assert.ok(result.undoToken);
  });

  test("declining confirmation leaves the document untouched and does not create an undo token", async t => {
    const h = create(t);
    const result = await h.service.applyEdit(h.request({ confirm: async () => false }));
    assert.equal(h.document.getText(), "first\nsecond\nthird");
    assert.equal(result.approved, false);
    assert.equal(result.appliedEdits, 0);
    assert.equal(result.undoToken, undefined);
    assert.equal(h.service.formatResultMessage(result), "");
  });

  test("overlapping edits are rejected before displaying a preview", async t => {
    const h = create(t);
    h.response = JSON.stringify(editPlan([{ startLine: 1, endLine: 2, replacement: "one" }, { startLine: 2, endLine: 3, replacement: "two" }]));
    await assert.rejects(h.service.applyEdit(h.request()), /sobrepostos/);
    assert.equal(h.calls.some(([name]) => name === "command"), false);
    assert.equal(h.applied.length, 0);
  });

  test("out-of-document and reversed ranges never reach the editor", async t => {
    const h = create(t);
    for (const edit of [{ startLine: 0, endLine: 1 }, { startLine: 1, endLine: 4 }, { startLine: 3, endLine: 2 }, { startLine: 1.5, endLine: 2 }]) {
      h.response = JSON.stringify(editPlan([{ ...edit, replacement: "bad" }]));
      await assert.rejects(h.service.applyEdit(h.request()), /Edição inválida/);
    }
    assert.equal(h.applied.length, 0);
  });

  test("invalid model output and missing plan rationale cannot change the file", async t => {
    const h = create(t);
    h.response = "This is not an edit plan";
    await assert.rejects(h.service.applyEdit(h.request()), /JSON válido/);
    h.response = JSON.stringify({ ...editPlan(), rationale: "" });
    await assert.rejects(h.service.applyEdit(h.request()), /rationale/);
    assert.equal(h.applied.length, 0);
  });

  test("model JSON enclosed in Markdown still yields a validated edit plan", async t => {
    const h = create(t);
    h.response = "```json\n" + JSON.stringify(editPlan()) + "\n```";
    assert.equal((await h.service.applyEdit(h.request())).appliedEdits, 1);
  });

  test("multiple original line ranges are applied in the correct order", async t => {
    const h = create(t);
    h.response = JSON.stringify(editPlan([{ startLine: 3, endLine: 3, replacement: "last" }, { startLine: 1, endLine: 1, replacement: "new\nfirst" }]));
    await h.service.applyEdit(h.request());
    assert.equal(h.document.getText(), "new\nfirst\nsecond\nlast");
  });

  test("replacement line endings follow a CRLF document and deletion removes complete lines", async t => {
    const h = create(t, "first\r\nsecond\r\nthird");
    h.response = JSON.stringify(editPlan([{ startLine: 2, endLine: 2, replacement: "a\nb" }]));
    await h.service.applyEdit(h.request());
    assert.equal(h.document.getText(), "first\r\na\r\nb\r\nthird");
    h.response = JSON.stringify(editPlan([{ startLine: 2, endLine: 3, replacement: "" }]));
    await h.service.applyEdit(h.request());
    assert.equal(h.document.getText(), "first\r\nthird");
  });

  test("a user edit while the model is responding invalidates the pending plan", async t => {
    const h = create(t);
    h.deps.inferenceService.sendChat = async () => { h.document.setText("User replacement"); return { content: h.response }; };
    await assert.rejects(h.service.applyEdit(h.request()), /arquivo foi alterado/);
    assert.equal(h.document.getText(), "User replacement");
    assert.equal(h.applied.length, 0);
  });

  test("a user edit during confirmation cannot be overwritten by the accepted plan", async t => {
    const h = create(t);
    await assert.rejects(h.service.applyEdit(h.request({ confirm: async () => { h.document.setText("User changes"); return true; } })), /arquivo foi alterado/);
    assert.equal(h.document.getText(), "User changes");
  });

  test("cancellation during confirmation prevents accepted edits from being applied", async t => {
    const h = create(t);
    const controller = new AbortController();
    await assert.rejects(h.service.applyEdit(h.request({ signal: controller.signal, confirm: async () => { controller.abort(); return true; } })), { name: "AbortError" });
    assert.equal(h.applied.length, 0);
  });

  test("editor refusal is reported and the file is not marked as successfully edited", async t => {
    const h = create(t);
    h.acceptEdits = false;
    await assert.rejects(h.service.applyEdit(h.request()), /recusou a aplicação/);
    assert.equal(h.document.getText(), "first\nsecond\nthird");
  });

  test("undo restores the original file once and consumes the snapshot", async t => {
    const h = create(t);
    const result = await h.service.applyEdit(h.request());
    await h.service.undoAppliedEdit(result.undoToken);
    assert.equal(h.document.getText(), "first\nsecond\nthird");
    await assert.rejects(h.service.undoAppliedEdit(result.undoToken), /não está mais disponível/);
  });

  test("undo refuses to overwrite subsequent user changes", async t => {
    const h = create(t);
    const result = await h.service.applyEdit(h.request());
    h.document.setText("Later user changes");
    await assert.rejects(h.service.undoAppliedEdit(result.undoToken), /preservar as mudanças posteriores/);
    assert.equal(h.document.getText(), "Later user changes");
  });

  test("a no-op edit does not create misleading application counts or undo snapshots", async t => {
    const h = create(t);
    h.response = JSON.stringify(editPlan([{ startLine: 2, endLine: 2, replacement: "second" }]));
    const result = await h.service.applyEdit(h.request());
    assert.equal(result.appliedEdits, 0);
    assert.equal(result.undoToken, undefined);
    assert.equal(h.applied.length, 0);
  });
});
