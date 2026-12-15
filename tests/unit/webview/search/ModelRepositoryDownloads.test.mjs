import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createModelRepositoryWebviewEnvironment as create, activeDownload, repositoryModel } from "../../../helpers/model-repository-webview-environment.mjs";

describe("Model repository download controls", () => {
  test("progress does not close or recreate an open variant menu", t => {
    const h = create(t); h.progress([activeDownload()]); h.click("#gguf-variant-trigger");
    const trigger = h.$("#gguf-variant-trigger"); const menu = h.$(".variant-options"); menu.scrollTop = 84; trigger.focus();
    for (let percent = 10; percent <= 50; percent += 10) { h.progress([activeDownload({ percent })]); }
    assert.equal(h.$("#gguf-variant-trigger"), trigger); assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(h.$(".variant-options"), menu); assert.equal(menu.scrollTop, 84); assert.equal(h.document.activeElement, trigger);
  });

  test("progress preserves the search draft, caret and input focus", t => {
    const h = create(t); const input = h.$("#model-search"); input.value = "unsent model query"; input.focus(); input.setSelectionRange(3, 8);
    h.progress([activeDownload()]); assert.equal(h.$("#model-search"), input); assert.equal(input.value, "unsent model query");
    assert.equal(h.document.activeElement, input); assert.equal(input.selectionStart, 3); assert.equal(input.selectionEnd, 8);
  });

  test("the native variant select remains connected, focused and enabled during progress", t => {
    const h = create(t); h.progress([activeDownload()]); const select = h.$("#gguf-variant-select"); select.focus();
    h.progress([activeDownload({ percent: 30 })]); assert.equal(h.$("#gguf-variant-select"), select);
    assert.equal(h.document.activeElement, select); assert.equal(select.disabled, false);
  });

  test("another variation remains selectable and can start its own download", t => {
    const h = create(t); h.progress([activeDownload()]); h.click("#gguf-variant-trigger"); h.progress([activeDownload({ percent: 25 })]);
    h.click('[data-file-name="weights-Q8.gguf"]'); assert.equal(h.$("#download-model").disabled, false); assert.equal(h.$("#cancel-download-model").hidden, true);
    h.progress([activeDownload({ percent: 30 })]); h.click("#download-model");
    assert.equal(h.last("baixarModeloHuggingFace").fileName, "weights-Q8.gguf");
    assert.equal(h.sent.filter(message => message.type === "baixarModeloHuggingFace").length, 1);
  });

  test("selected-file download and cancellation controls update without being replaced", t => {
    const h = create(t); const button = h.$("#download-model"); const cancel = h.$("#cancel-download-model"); const label = h.$("#download-model-label");
    assert.equal(button.disabled, false); assert.equal(cancel.hidden, true);
    h.progress([activeDownload()]); assert.equal(h.$("#download-model"), button); assert.equal(h.$("#cancel-download-model"), cancel);
    assert.equal(button.disabled, true); assert.equal(cancel.hidden, false); assert.equal(label.textContent, "Baixando...");
    h.finish(); assert.equal(button.disabled, false); assert.equal(cancel.hidden, true); assert.match(label.textContent, /Baixar/);
  });

  for (const completion of [{}, { canceled: true }, { error: "Download failed" }]) {
    test(`completion ${JSON.stringify(completion)} preserves an open variant menu`, t => {
      const h = create(t); h.progress([activeDownload()]); h.click("#gguf-variant-trigger"); const menu = h.$(".variant-options");
      h.finish(completion); assert.equal(h.$(".variant-options"), menu); assert.equal(h.$("#gguf-variant-trigger").getAttribute("aria-expanded"), "true");
      assert.equal(h.$("#download-model").disabled, false);
    });
  }

  test("Escape and outside clicks still close the variant menu after background updates", t => {
    const h = create(t); h.progress([activeDownload()]); h.click("#gguf-variant-trigger"); h.progress([activeDownload({ percent: 15 })]);
    h.window.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" })); assert.equal(h.$(".variant-options"), null);
    h.click("#gguf-variant-trigger"); h.progress([activeDownload({ percent: 20 })]); h.click(".detail-author"); assert.equal(h.$(".variant-options"), null);
  });

  test("search submits the preserved draft once after many status updates", t => {
    const h = create(t); const input = h.$("#model-search"); input.value = "  typed query  ";
    for (let percent = 1; percent <= 20; percent++) { h.progress([activeDownload({ percent })]); }
    const count = h.sent.filter(message => message.type === "buscarModelosHuggingFace").length;
    h.click(".search-submit"); assert.equal(h.last("buscarModelosHuggingFace").query, "typed query");
    assert.equal(h.sent.filter(message => message.type === "buscarModelosHuggingFace").length, count + 1);
  });

  for (const selector of ['[data-model-filter="embedding"]', '[data-pagination-action="next"]', "#open-huggingface-file"]) {
    test(`progress preserves and does not duplicate the action of ${selector}`, t => {
      const h = create(t); const control = h.$(selector); control.focus();
      for (let percent = 1; percent <= 10; percent++) { h.progress([activeDownload({ percent })]); }
      assert.equal(h.$(selector), control); assert.equal(h.document.activeElement, control);
      const before = h.sent.length; control.click();
      if (selector.includes("embedding")) { assert.equal(h.last("buscarModelosHuggingFace").modelFilter, "embedding"); }
      if (selector.includes("next")) { assert.equal(h.last("buscarModelosHuggingFace").offset, 25); }
      if (selector.includes("huggingface")) { assert.equal(h.last("abrirArquivoHuggingFace").url, "https://huggingface.co/org/model"); }
      assert.equal(h.sent.length, before + 1);
    });
  }

  test("detail-only panels preserve the selector even without sidebar/downloads widgets", t => {
    const h = create(t, { detailOnly: true }); assert.equal(h.$("#downloads-toggle"), null);
    h.progress([activeDownload()]); h.click("#gguf-variant-trigger"); const menu = h.$(".variant-options"); h.progress([activeDownload({ percent: 35 })]);
    assert.equal(h.$(".variant-options"), menu);
  });

  test("ONNX variations also stay usable while a selected file downloads", t => {
    const model = repositoryModel({ format: "ONNX" }); const h = create(t, { models: [model] });
    const download = activeDownload({ format: "ONNX", fileName: "onnx/model.onnx" }); h.progress([download]); h.click("#gguf-variant-trigger");
    h.progress([{ ...download, percent: 35 }]); h.click('[data-file-name="onnx/model_quantized.onnx"]');
    assert.equal(h.$("#gguf-variant-select").value, "onnx/model_quantized.onnx");
  });

  for (const view of ["search", "chat"]) {
    test(`${view} progress preserves the downloads panel and its buttons`, t => {
      const h = create(t, { view }); h.progress([activeDownload()]); h.click("#downloads-toggle");
      const panel = h.$("#downloads-panel"); const back = h.$("#downloads-back"); const cancel = h.$("[data-download-cancel]"); const list = h.$(".downloads-list");
      list.scrollTop = 77; cancel.focus(); h.progress([activeDownload({ percent: 45 })]);
      assert.equal(h.$("#downloads-panel"), panel); assert.equal(h.$("#downloads-back"), back); assert.equal(h.$("[data-download-cancel]"), cancel);
      assert.equal(h.$(".downloads-list"), list); assert.equal(list.scrollTop, 77); assert.equal(h.document.activeElement, cancel);
      assert.match(h.$(".download-card-percent").textContent, /45%/);
    });

    test(`${view} progress preserves the Downloads toggle and cancellation still sends exactly one request`, t => {
      const h = create(t, { view }); const toggle = h.$("#downloads-toggle"); toggle.focus(); h.progress([activeDownload()]);
      assert.equal(h.$("#downloads-toggle"), toggle); assert.equal(h.document.activeElement, toggle); assert.equal(toggle.querySelector(".downloads-badge").textContent.trim(), "1");
      toggle.click(); const cancel = h.$("[data-download-cancel]");
      for (let percent = 10; percent <= 20; percent++) { h.progress([activeDownload({ percent })]); }
      assert.equal(cancel.isConnected, true); cancel.click();
      assert.deepEqual(h.sent.filter(message => message.type === "cancelarDownloadModeloHuggingFace"), [{ type: "cancelarDownloadModeloHuggingFace", modelId: "org/model", fileName: "weights-Q4.gguf" }]);
    });

    test(`${view} multi-file progress updates retain the cancel button as new metadata appears`, t => {
      const h = create(t, { view }); h.progress([activeDownload()]); h.click("#downloads-toggle"); const cancel = h.$("[data-download-cancel]"); cancel.focus();
      h.progress([activeDownload({ totalFiles: 5, fileIndex: 3, currentFileName: "tokenizer.json", totalBytes: 0, percent: 36 })]);
      assert.equal(h.$("[data-download-cancel]"), cancel); assert.equal(h.document.activeElement, cancel);
      assert.match(h.$(".downloads-list").textContent, /3\/5.*tokenizer\.json/);
    });

    test(`${view} completion of another download preserves focused controls and card positions`, t => {
      const h = create(t, { view }); const other = activeDownload({ modelId: "org/other", modelName: "Other", fileName: "other.gguf" });
      h.progress([activeDownload(), other]); h.click("#downloads-toggle");
      const cards = [...h.document.querySelectorAll(".download-card")]; const cancel = cards[1].querySelector("[data-download-cancel]"); cancel.focus();
      h.finish(); h.progress([{ ...other, percent: 62 }]);
      assert.equal(h.document.querySelectorAll(".download-card")[1], cards[1]); assert.equal(cancel.isConnected, true); assert.equal(h.document.activeElement, cancel);
      assert.match(cards[0].textContent, /Concluído/); assert.match(cards[1].textContent, /62%/);
    });

    test(`${view} completed history survives progress snapshots and can be cleared without removing active downloads`, t => {
      const h = create(t, { view }); const other = activeDownload({ modelId: "org/other", fileName: "other.gguf" });
      h.progress([activeDownload(), other]); h.click("#downloads-toggle"); const clear = h.$("#clear-finished-downloads");
      h.finish(); h.progress([other]); assert.equal(h.$("#clear-finished-downloads"), clear); assert.equal(clear.disabled, false);
      clear.click(); assert.equal(h.document.querySelectorAll(".download-card").length, 1); assert.match(h.$(".downloads-list").textContent, /other\.gguf/);
    });

    test(`${view} canceling status removes only the matching cancel action and returning to models still works`, t => {
      const h = create(t, { view }); h.progress([activeDownload()]); h.click("#downloads-toggle"); const back = h.$("#downloads-back"); back.focus();
      h.progress([activeDownload({ state: "cancelando" })]); assert.equal(h.$("[data-download-cancel]"), null);
      assert.equal(h.$("#downloads-back"), back); assert.equal(h.document.activeElement, back); back.click(); assert.equal(h.$("#downloads-panel"), null);
    });
  }

  test("chat model cards remain connected and keep focus when indicators start and finish", t => {
    const h = create(t, { view: "chat", models: [repositoryModel(), repositoryModel({ id: "org/second", name: "Second" })] });
    const card = h.$('[data-id="org/second"]'); const list = h.$("#model-list"); list.scrollTop = 55; card.focus();
    h.progress([activeDownload()]); assert.equal(h.$('[data-id="org/second"]'), card); assert.equal(h.document.activeElement, card);
    h.finish(); assert.equal(h.$("#model-list"), list); assert.equal(list.scrollTop, 55); assert.equal(h.document.activeElement, card);
    const before = h.sent.filter(message => message.type === "abrirDetalhesModelo").length; card.click();
    assert.equal(h.last("abrirDetalhesModelo").modelId, "org/second"); assert.equal(h.sent.filter(message => message.type === "abrirDetalhesModelo").length, before + 1);
  });
});
