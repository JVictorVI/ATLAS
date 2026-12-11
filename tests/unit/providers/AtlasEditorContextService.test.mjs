import assert from "node:assert/strict";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createEditorContextEnvironment as create } from "../../helpers/editor-context-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { truncateCodeContext } = (await loadTypeScript("src/utils/AtlasCodeContext.ts"))({});
const omission = "/* ... conteúdo omitido pelo perfil de contexto ... */";

describe("AtlasEditorContextService", () => {
  test("both context readers return null without an active editor and do not read a document", () => {
    const h = create();
    h.vscode.window.activeTextEditor = undefined;
    assert.equal(h.service.getFullDocumentContext(), null);
    assert.equal(h.service.getChatEditorContext(), null);
    assert.deepEqual(h.reads, []);
  });

  test("empty and whitespace-only documents have no analyzable context", () => {
    const h = create();
    for (const text of ["", " \t\r\n\u00a0 "]) {
      h.document.setText(text);
      assert.equal(h.service.getFullDocumentContext(), null);
      assert.equal(h.service.getChatEditorContext(), null);
    }
  });

  test("full context preserves exact code, metadata and the document reference", () => {
    const code = "  const ação = '🔧';\r\n\tconsole.log(ação);\r\n";
    const h = create(code);
    const result = h.service.getFullDocumentContext();
    assert.deepEqual(result, { document: h.document, code, fileName: path.basename(h.document.fileName), languageId: "typescript", lineCount: 3, source: "document" });
    assert.equal(result.document, h.document);
    assert.equal(result.selection, undefined);
  });

  test("full context ignores the active selection instead of returning a fragment", () => {
    const h = create();
    h.setSelection(1, 0, 1, 6);
    assert.equal(h.service.getFullDocumentContext().code, "first\nsecond\nthird");
    assert.deepEqual(h.reads, [undefined]);
  });

  test("a collapsed selection uses the complete document without requesting selected text", () => {
    const h = create();
    h.setSelection(1, 2, 1, 2);
    const result = h.service.getChatEditorContext();
    assert.equal(result.source, "document");
    assert.equal(result.code, "first\nsecond\nthird");
    assert.deepEqual(h.reads, [undefined]);
  });

  test("a nonempty single-line selection preserves columns and reports one-based lines", () => {
    const h = create();
    h.setSelection(1, 1, 1, 5);
    const result = h.service.getChatEditorContext();
    assert.deepEqual(result, { document: h.document, code: "econ", fileName: "código.ts", languageId: "typescript", lineCount: 3, source: "selection", selection: { startLine: 2, endLine: 2 } });
    assert.deepEqual(h.reads, [h.editor.selection]);
  });

  test("backwards selections use their ordered range rather than anchor and active positions", () => {
    const h = create();
    h.setSelection(2, 3, 1, 1);
    const result = h.service.getChatEditorContext();
    assert.equal(result.code, "econd\nthi");
    assert.deepEqual(result.selection, { startLine: 2, endLine: 3 });
  });

  test("whitespace-only selections fall back to the full document", () => {
    const h = create("code\n \t \nmore");
    h.setSelection(1, 0, 1, 3);
    const result = h.service.getChatEditorContext();
    assert.equal(result.source, "document");
    assert.equal(result.code, "code\n \t \nmore");
    assert.equal(result.selection, undefined);
    assert.deepEqual(h.reads, [h.editor.selection, undefined]);
  });

  test("selection strings use UTF-16 editor columns without changing Unicode content", () => {
    const h = create("á🔧ação");
    h.setSelection(0, 1, 0, 5);
    assert.equal(h.service.getChatEditorContext().code, "🔧aç");
  });

  for (const [name, eol] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"]]) {
    test(`${name} selections ending at column zero exclude the unselected next line`, () => {
      const h = create(["first", "second", "third"].join(eol));
      h.setSelection(0, 0, 2, 0);
      const context = h.service.getChatEditorContext();
      assert.equal(context.code, `first${eol}second${eol}`);
      assert.deepEqual(context.selection, { startLine: 1, endLine: 2 });
      const formatted = h.service.buildEditorAnalysisContext(context);
      assert.ok(formatted.includes("Linhas selecionadas: 1 até 2"));
      assert.ok(formatted.includes("1 | first\n2 | second"));
      assert.equal(/^3 \|/m.test(formatted), false);
      assert.equal(formatted.includes("third"), false);
    });
  }

  test("a selection ending inside the next line includes that line", () => {
    const h = create();
    h.setSelection(0, 0, 1, 1);
    assert.deepEqual(h.service.getChatEditorContext().selection, { startLine: 1, endLine: 2 });
    assert.equal(h.service.getChatEditorContext().code, "first\ns");
  });

  test("a selected line ending before line ten is numbered without padding for the excluded line", () => {
    const h = create([...Array.from({ length: 8 }, () => "skip"), "ninth", "tenth"].join("\n"));
    h.setSelection(9, 0, 8, 0);
    const context = h.service.getChatEditorContext();
    assert.equal(context.code, "ninth\n");
    assert.deepEqual(context.selection, { startLine: 9, endLine: 9 });
    assert.ok(h.service.buildEditorAnalysisContext(context).includes("```\n9 | ninth\n```"));
  });

  test("actual blank lines inside a selection remain numbered when its final unselected line is excluded", () => {
    const h = create("first\n\nthird");
    h.setSelection(0, 0, 2, 0);
    const context = h.service.getChatEditorContext();
    assert.equal(context.code, "first\n\n");
    assert.deepEqual(context.selection, { startLine: 1, endLine: 2 });
    assert.ok(h.service.buildEditorAnalysisContext(context).includes("```\n1 | first\n2 | \n```"));
  });

  test("context reads observe active-editor and document changes without retaining stale code", () => {
    const h = create();
    const before = h.service.getFullDocumentContext();
    h.document.setText("new content");
    h.document.languageId = "plaintext";
    h.document.fileName = path.resolve("different/new.txt");
    const result = h.service.getChatEditorContext();
    assert.equal(result.code, "new content");
    assert.equal(result.fileName, "new.txt");
    assert.equal(result.languageId, "plaintext");
    assert.equal(result.lineCount, 1);
    assert.equal(before.code, "first\nsecond\nthird");
    h.vscode.window.activeTextEditor = undefined;
    assert.equal(h.service.getChatEditorContext(), null);
  });

  test("returned selection metadata does not mutate the editor selection or a later context", () => {
    const h = create();
    h.setSelection(1, 0, 1, 6);
    h.service.getChatEditorContext().selection.startLine = 99;
    assert.equal(h.editor.selection.start.line, 1);
    assert.deepEqual(h.service.getChatEditorContext().selection, { startLine: 2, endLine: 2 });
  });

  test("document read failures propagate rather than pretending the editor is empty", () => {
    const h = create();
    const error = new Error("Document unavailable");
    h.document.getText = () => { throw error; };
    assert.throws(() => h.service.getFullDocumentContext(), thrown => thrown === error);
    assert.throws(() => h.service.getChatEditorContext(), thrown => thrown === error);
    h.setSelection(0, 0, 0, 2);
    assert.throws(() => h.service.getChatEditorContext(), thrown => thrown === error);
  });

  test("document analysis identifies the file and language, numbers code and retains indentation and blank lines", () => {
    const h = create("  first\r\n\tsecond\r\n\r\nfourth");
    const formatted = h.service.buildEditorAnalysisContext(h.service.getFullDocumentContext());
    assert.match(formatted, /^Arquivo aberto no editor: código\.ts\nLinguagem: typescript\nContexto principal: arquivo completo\nTotal de linhas: 4/);
    assert.ok(formatted.includes("```\n1 |   first\n2 | \tsecond\n3 | \n4 | fourth\n```"));
    assert.match(formatted, /não fazem parte do código/);
    assert.match(formatted, /não renumere os trechos/);
    assert.equal(formatted.includes("Conteúdo limitado"), false);
  });

  test("selection analysis uses original line numbers across digit boundaries and states its limited scope", () => {
    const h = create([...Array.from({ length: 8 }, () => "skip"), "ninth", "tenth", "last"].join("\n"));
    h.setSelection(8, 1, 9, 4);
    const formatted = h.service.buildEditorAnalysisContext(h.service.getChatEditorContext());
    assert.match(formatted, /Contexto principal: trecho selecionado\nLinhas selecionadas: 9 até 10/);
    assert.match(formatted, /trecho isolado.*sem assumir visão completa/);
    assert.ok(formatted.includes("```\n 9 | inth\n10 | tent\n```"));
    assert.equal(formatted.includes("Total de linhas"), false);
    assert.equal(formatted.includes("skip"), false);
  });

  test("a real final blank line remains numbered when the complete document is analyzed", () => {
    const h = create("first\nsecond\n");
    const context = h.service.getFullDocumentContext();
    assert.equal(context.lineCount, 3);
    assert.ok(h.service.buildEditorAnalysisContext(context).includes("1 | first\n2 | second\n3 | \n```"));
  });

  test("formatting uses the supplied context snapshot without consulting the current editor or document", () => {
    const h = create();
    const context = h.service.getFullDocumentContext();
    h.vscode.window.activeTextEditor = undefined;
    h.document.getText = () => { throw new Error("Must use snapshot"); };
    const formatted = h.service.buildEditorAnalysisContext(context);
    assert.ok(formatted.includes("1 | first\n2 | second\n3 | third"));
  });

  test("a selection context without range metadata falls back to document formatting and line one", () => {
    const h = create();
    const context = { ...h.service.getFullDocumentContext(), source: "selection" };
    const formatted = h.service.buildEditorAnalysisContext(context);
    assert.match(formatted, /Contexto principal: arquivo completo/);
    assert.ok(formatted.includes("1 | first"));
  });

  test("truncated segments keep their original line numbers and omission marker instead of numbering the marker as code", () => {
    const h = create("unused");
    const context = Object.freeze({ ...h.service.getFullDocumentContext(), code: "abbreviated", truncation: Object.freeze({
      originalCharacters: 1200, maxCharacters: 200,
      segments: Object.freeze([Object.freeze({ code: "head\nnext", startLine: 1 }), Object.freeze({ code: "tail\nend", startLine: 40 })]),
    }) });
    const formatted = h.service.buildEditorAnalysisContext(context);
    assert.ok(formatted.includes(`1 | head\n2 | next\n\n${omission}\n\n40 | tail\n41 | end`));
    assert.ok(formatted.includes("Conteúdo limitado pelo perfil de contexto: 11 de 1200 caracteres enviados."));
    assert.ok(formatted.includes("Limite configurado: 200 caracteres."));
    assert.equal(formatted.includes("| abbreviated"), false);
    assert.equal(/\| \/\* \.\.\. conteúdo omitido/.test(formatted), false);
  });

  test("real context truncation retains distant source-line references and the selected range", () => {
    const h = create(Array.from({ length: 50 }, (_, index) => `line-${index + 1}: ${"x".repeat(20)}`).join("\r\n"));
    h.setSelection(9, 0, 49, 6);
    const original = h.service.getChatEditorContext();
    const truncated = truncateCodeContext(original.code, 180, original.selection.startLine);
    const context = { ...original, code: truncated.code, truncation: { originalCharacters: original.code.length, maxCharacters: 180, segments: truncated.segments } };
    const formatted = h.service.buildEditorAnalysisContext(context);
    assert.match(formatted, /Linhas selecionadas: 10 até 50/);
    assert.match(formatted, /10 \| line-10:/);
    assert.match(formatted, /50 \| line-5/);
    assert.equal(formatted.split(omission).length - 1, 1);
    assert.ok(context.code.length <= 180);
  });

  test("single-segment truncation reports its limits without inventing omitted segments", () => {
    const h = create();
    const context = { ...h.service.getFullDocumentContext(), code: "fi", truncation: { originalCharacters: 18, maxCharacters: 2, segments: [{ code: "fi", startLine: 1 }] } };
    const formatted = h.service.buildEditorAnalysisContext(context);
    assert.ok(formatted.includes("1 | fi"));
    assert.match(formatted, /2 de 18 caracteres/);
    assert.equal(formatted.includes(omission), false);
  });

  test("truncated selections also exclude a trailing line whose column zero is the exclusive endpoint", () => {
    const h = create(Array.from({ length: 31 }, (_, index) => `line-${index + 1}: ${"x".repeat(20)}`).join("\n"));
    h.setSelection(0, 0, 30, 0);
    const original = h.service.getChatEditorContext();
    const truncated = truncateCodeContext(original.code, 180, original.selection.startLine);
    const context = { ...original, code: truncated.code, truncation: { originalCharacters: original.code.length, maxCharacters: 180, segments: truncated.segments } };
    const formatted = h.service.buildEditorAnalysisContext(context);
    assert.match(formatted, /Linhas selecionadas: 1 até 30/);
    assert.match(formatted, /30 \| line-30:/);
    assert.equal(/^31 \|/m.test(formatted), false);
    assert.equal(formatted.split(omission).length - 1, 1);
  });

  test("formatting preserves frozen selection metadata and truncation segments", () => {
    const h = create();
    const context = Object.freeze({ ...h.service.getFullDocumentContext(), source: "selection", code: "selected", selection: Object.freeze({ startLine: 20, endLine: 22 }), truncation: Object.freeze({
      originalCharacters: 200, maxCharacters: 80, segments: Object.freeze([Object.freeze({ code: "selected", startLine: 20 })]),
    }) });
    assert.ok(h.service.buildEditorAnalysisContext(context).includes("20 | selected"));
    assert.deepEqual(context.selection, { startLine: 20, endLine: 22 });
    assert.deepEqual(context.truncation.segments, [{ code: "selected", startLine: 20 }]);
  });
});
