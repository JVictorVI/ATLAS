import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, test } from "node:test";
import { createExternalDocumentParserEnvironment as create, documentUri, zipDocument, collectSections, minimalPdf } from "../../helpers/external-document-parser-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const textFormats = [
  ["txt", "Texto", "text"], ["md", "Markdown", "markdown"], ["markdown", "Markdown", "markdown"],
  ["rst", "reStructuredText", "rst"], ["adoc", "AsciiDoc", "asciidoc"], ["csv", "CSV", "csv"], ["tsv", "TSV", "tsv"],
  ["json", "JSON", "json"], ["jsonc", "JSONC", "jsonc"], ["yaml", "YAML", "yaml"], ["yml", "YAML", "yaml"],
  ["xml", "XML", "xml"], ["html", "HTML", "html"], ["htm", "HTML", "html"], ["log", "Log", "log"],
];
const word = text => `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
const slide = text => `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
const sheet = cells => `<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>`;

describe("AtlasExternalDocumentParser", () => {
  test("supported extensions are sorted, case-insensitive and returned as independent arrays", () => {
    const h = create();
    const expected = [...textFormats.map(([extension]) => `.${extension}`), ".pdf", ".docx", ".pptx", ".xlsx"].sort();
    assert.deepEqual(h.Parser.getSupportedExtensions(), expected);
    const list = h.Parser.getSupportedExtensions(); list.length = 0;
    assert.deepEqual(h.Parser.getSupportedExtensions(), expected);
    for (const extension of expected) { assert.equal(h.parser.canParse(documentUri(`report${extension.toUpperCase()}`)), true); }
    for (const name of ["file", "file.exe", "file.doc", "file.zip", "report.pdf.bak"]) { assert.equal(h.parser.canParse(documentUri(name)), false); }
  });

  test("every text format reports its display name, type and language without loading ZIP or PDF runtimes", async () => {
    const h = create();
    for (const [extension, fileType, language] of textFormats) {
      const name = `Relatório.${extension.toUpperCase()}`;
      assert.deepEqual(await h.parse(name, "Plain content"), { displayName: name, fileType, language, content: "Plain content" });
    }
    assert.equal(h.zipCalls, 0); assert.equal(h.pdfCalls.length, 0);
  });

  test("UTF-8 BOM, null bytes, trailing spaces and excessive blank lines are normalized while interior indentation remains", async () => {
    const h = create();
    const result = await h.parse("report.txt", "\uFEFFFirst \t\r\n  indented\u0000 \t\r\r\rLast  ");
    assert.equal(result.content, "First\n  indented\n\nLast");
  });

  test("UTF-16 little-endian text is decoded with a BOM or the existing zero-byte heuristic", async () => {
    const h = create();
    const text = "Atlas ação 🔧";
    for (const bytes of [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]), Buffer.from(text, "utf16le")]) {
      assert.equal((await h.parse("unicode.txt", bytes)).content, text);
    }
  });

  test("UTF-16 big-endian BOM is decoded without modifying caller-owned bytes", async () => {
    const h = create();
    const bytes = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("Atlas ação 🔧", "utf16le").swap16()]);
    const original = Buffer.from(bytes);
    assert.equal((await h.parse("unicode.txt", bytes)).content, "Atlas ação 🔧");
    assert.deepEqual(bytes, original);
  });

  test("Uint8Array byte offsets and lengths exclude bytes outside the supplied view", async () => {
    const h = create();
    const bytes = Buffer.from("PRIVATEVisible contentHIDDEN");
    const view = new Uint8Array(bytes.buffer, bytes.byteOffset + 7, Buffer.byteLength("Visible content"));
    assert.equal((await h.parse("view.txt", view)).content, "Visible content");
  });

  test("valid JSON is pretty-printed and invalid JSON/JSONC remain literal text", async () => {
    const h = create();
    assert.equal((await h.parse("data.json", '{"x":[1,2]}')).content, JSON.stringify({ x: [1, 2] }, null, 2));
    assert.equal((await h.parse("data.json", '{"broken":')).content, '{"broken":');
    assert.equal((await h.parse("data.jsonc", "// comment\n{\"x\": 1}")).content, "// comment\n{\"x\": 1}");
  });

  test("HTML removes scripts, styles and tags while retaining block breaks and decoded text", async () => {
    const h = create();
    const result = await h.parse("page.html", '<style>PRIVATE_STYLE</style><script>PRIVATE_SCRIPT()</script><h1>Title</h1><p>A &amp; B<br/>Next &#x1F527;</p><div>&lt;literal&gt;</div>');
    assert.match(result.content, /Title\n/);
    assert.match(result.content, /A & B\nNext 🔧/);
    assert.ok(result.content.includes("<literal>"));
    assert.equal(/PRIVATE|<h1>|<p>/.test(result.content), false);
  });

  test("empty text, HTML with no visible text and unsupported file types fail explicitly", async () => {
    const h = create();
    for (const [name, value] of [["empty.txt", " \r\n\u0000"], ["empty.html", "<script>code</script><style>style</style>"]]) { await assert.rejects(h.parse(name, value), /Nenhum texto/); }
    for (const name of ["file.exe", "extensionless"]) { await assert.rejects(h.parse(name, "content"), /nao suportado/); }
  });

  test("DOCX extracts paragraphs and ordered auxiliary sections while ignoring styles and embedded binary files", async () => {
    const h = create();
    const bytes = await zipDocument({ "word/header10.xml": word("Header ten"), "word/document.xml": word("Body &amp; content"), "word/header2.xml": word("Header two"), "word/styles.xml": word("PRIVATE_STYLE"), "word/media/file.bin": "PRIVATE_BINARY" });
    assert.deepEqual(await h.parse("word.DOCX", bytes), { displayName: "word.DOCX", fileType: "DOCX", language: "docx", content: "Body & content\n\nHeader two\n\nHeader ten" });
  });

  test("DOCX text runs, tabs and explicit line breaks preserve their textual boundaries", async () => {
    const h = create();
    const xml = '<w:document><w:p><w:r><w:t>Hello</w:t><w:t xml:space="preserve"> world</w:t><w:tab/><w:t>Column</w:t><w:br/><w:t>Next</w:t><w:cr/><w:t>Last</w:t></w:r></w:p><w:p><w:r><w:t>Paragraph</w:t></w:r></w:p></w:document>';
    assert.equal((await h.parse("runs.docx", await zipDocument({ "word/document.xml": xml }))).content, "Hello world\tColumn\nNext\nLast\nParagraph");
  });

  test("XML entities decode once and retain unknown entity text", async () => {
    const h = create();
    const bytes = await zipDocument({ "word/document.xml": word('&amp;#65; &lt;tag&gt; &quot;quote&quot; &apos;apostrophe&apos; &#65; &#x1F527; &unknown;') });
    assert.equal((await h.parse("entities.docx", bytes)).content, '&#65; <tag> "quote" \'apostrophe\' A 🔧 &unknown;');
  });

  test("out-of-range and surrogate numeric entities cannot crash extraction or create malformed Unicode", async () => {
    const h = create();
    const text = "Text &#1114112; &#x110000; &#xD800; &#999999999999999999999999;";
    const result = await h.parse("entities.docx", await zipDocument({ "word/document.xml": word(text) }));
    assert.equal(result.content, text);
    assert.equal(result.content.isWellFormed(), true);
  });

  test("PPTX slides are extracted in numeric file order and unrelated XML is ignored", async () => {
    const h = create();
    const bytes = await zipDocument({ "ppt/slides/slide10.xml": slide("Ten"), "ppt/slides/slide2.xml": slide("Two"), "ppt/slides/slide1.xml": slide("One"), "ppt/notesSlides/notesSlide1.xml": slide("PRIVATE_NOTE") });
    assert.equal((await h.parse("slides.pptx", bytes)).content, "Slide 1\nOne\n\nSlide 2\nTwo\n\nSlide 3\nTen");
  });

  test("PPTX rich-text runs join within paragraphs and empty slides do not become text sections", async () => {
    const h = create();
    const xml = '<p:sld><a:p><a:r><a:t>Hello</a:t></a:r><a:r><a:t> world</a:t></a:r></a:p><a:p><a:r><a:t>Next paragraph</a:t></a:r></a:p></p:sld>';
    const bytes = await zipDocument({ "ppt/slides/slide1.xml": "<p:sld/>", "ppt/slides/slide2.xml": xml });
    assert.equal((await h.parse("slides.pptx", bytes)).content, "Slide 2\nHello world\nNext paragraph");
  });

  test("XLSX extracts shared strings, inline rich text and cached values without evaluating formulas", async () => {
    const h = create();
    const bytes = await zipDocument({
      "xl/sharedStrings.xml": '<sst><si><t>Shared &amp; string</t></si><si><r><t>Rich</t></r><r><t> text</t></r></si></sst>',
      "xl/worksheets/sheet1.xml": sheet('<c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><r><t>Inline</t></r><r><t> text</t></r></is></c><c r="C1"><f>1+2</f><v>3</v></c><c r="D1" t="b"><v>0</v></c><c r="E1" t="s"><v>1</v></c>'),
    });
    assert.equal((await h.parse("book.xlsx", bytes)).content, "Planilha 1\nShared & string\tInline text\t3\t0\tRich text");
  });

  test("XLSX worksheet files are ordered numerically and work without shared strings", async () => {
    const h = create();
    const bytes = await zipDocument({ "xl/worksheets/sheet10.xml": sheet("<c><v>10</v></c>"), "xl/worksheets/sheet2.xml": sheet("<c><v>2</v></c>"), "xl/styles.xml": "PRIVATE_STYLE" });
    assert.equal((await h.parse("book.xlsx", bytes)).content, "Planilha 1\n2\n\nPlanilha 2\n10");
  });

  test("XLSX empty and missing cells keep column alignment, including leading gaps and columns after Z", async () => {
    const h = create();
    const bytes = await zipDocument({ "xl/worksheets/sheet1.xml": '<worksheet><row><c r="A1"><v>Left</v></c><c r="C1"><v>Right</v></c></row><row><c r="C2"><v>Only C</v></c></row><row><c r="Z3"><v>Z</v></c><c r="AA3"><v>AA</v></c></row></worksheet>' });
    assert.equal((await h.parse("sparse.xlsx", bytes)).content, `Planilha 1\nLeft\t\tRight\n\t\tOnly C\n${"\t".repeat(25)}Z\tAA`);
  });

  test("XLSX attributes accept both quote styles and malformed shared-string indices do not alias valid entries", async () => {
    const h = create();
    const bytes = await zipDocument({ "xl/sharedStrings.xml": "<sst><si><t>Zero</t></si><si><t>One</t></si></sst>", "xl/worksheets/sheet1.xml": sheet("<c r='A1' t='s'><v>0</v></c><c r='B1' t='s'><v>1bad</v></c><c r='C1' t='s'><v>1.5</v></c><c r='D1'><v>Last</v></c>") });
    assert.equal((await h.parse("attributes.xlsx", bytes)).content, "Planilha 1\nZero\t\t\tLast");
  });

  test("self-closing XLSX cells do not absorb the text or coordinates of subsequent cells", async () => {
    const h = create();
    const bytes = await zipDocument({ "xl/worksheets/sheet1.xml": sheet('<c r="A1"><v>Left</v></c><c r="B1"/><c r="C1"><v>Right</v></c>') });
    assert.equal((await h.parse("empty-cell.xlsx", bytes)).content, "Planilha 1\nLeft\t\tRight");
  });

  test("extreme XLSX column references are ignored without expanding the extracted row", async () => {
    const h = create();
    const bytes = await zipDocument({ "xl/worksheets/sheet1.xml": sheet('<c r="A1"><v>Valid</v></c><c r="ZZZZZZ999"><v>Outside</v></c>') });
    assert.equal((await h.parse("bounded.xlsx", bytes)).content, "Planilha 1\nValid");
  });

  test("corrupt and empty Office archives fail without reporting a successful empty document", async () => {
    const h = create();
    for (const name of ["file.docx", "file.pptx", "file.xlsx"]) {
      await assert.rejects(h.parse(name, new Uint8Array([1, 2, 3])));
      await assert.rejects(h.parse(name, await zipDocument({ "unrelated.xml": "No supported section" })), /Nenhum texto/);
    }
  });

  test("non-PDF sections yield one complete normalized document", async () => {
    const h = create();
    assert.deepEqual(await collectSections(h.sections("readme.md", Buffer.from("  Heading\r\nText  "))), [{ displayName: "readme.md", fileType: "Markdown", language: "markdown", content: "Heading\nText" }]);
  });

  test("direct parsing and section iteration honor already aborted signals before loading any runtime", async () => {
    const h = create();
    const controller = new AbortController(); controller.abort();
    for (const name of ["file.txt", "file.pdf", "file.docx"]) {
      await assert.rejects(h.parse(name, "Content", controller.signal), { name: "AbortError" });
      await assert.rejects(collectSections(h.sections(name, Buffer.from("Content"), controller.signal)), { name: "AbortError" });
    }
    assert.equal(h.pdfCalls.length, 0); assert.equal(h.zipCalls, 0);
  });

  for (const [extension, entries, xml] of [
    ["docx", ["word/document.xml", "word/header1.xml"], word("Text")],
    ["pptx", ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"], slide("Text")],
    ["xlsx", ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"], sheet("<c><v>Text</v></c>")],
  ]) {
    test(`${extension} cancellation during entry extraction prevents reading subsequent entries`, async () => {
      const h = create(); const gate = deferred(); const controller = new AbortController();
      const reads = [];
      h.loadZip = async () => ({ files: Object.fromEntries(entries.map(entry => [entry, {}])), file: entry => entries.includes(entry) ? { async: () => { reads.push(entry); return reads.length === 1 ? gate.promise : Promise.resolve(xml); } } : null });
      const pending = collectSections(h.sections(`file.${extension}`, new Uint8Array([1]), controller.signal));
      const rejected = assert.rejects(pending, { name: "AbortError" });
      await until(() => reads.length === 1);
      controller.abort(); gate.resolve(xml); await rejected;
      assert.deepEqual(reads, [entries[0]]);
    });
  }

  test("PDF sections retain text-item order, line breaks and page order while cleaning pages and the loading task", async () => {
    const h = create();
    h.pages = [h.makePage([["Hello ", 700], ["world", 700], ["Next", 680]]), h.makePage([]), h.makePage([["Last page"]])];
    const sections = await collectSections(h.sections("report.PDF"));
    assert.deepEqual(sections, [{ displayName: "report.PDF", fileType: "PDF", language: "pdf", content: "Hello world\nNext" }, { displayName: "report.PDF", fileType: "PDF", language: "pdf", content: "Last page" }]);
    assert.equal(h.pdf.disableWorker, true);
    assert.deepEqual(h.pageRequests, [1, 2, 3]);
    assert.ok(h.pages.every(page => page.cleanups === 1));
    assert.deepEqual(h.pages[0].textCalls, [{ normalizeWhitespace: false, disableCombineTextItems: false }]);
    assert.equal(h.destroyed, 1);
  });

  test("parse combines nonempty PDF pages into one document", async () => {
    const h = create();
    h.pages = [h.makePage([["First"]]), h.makePage([["Second"]])];
    assert.deepEqual(await h.parse("report.pdf", new Uint8Array([1, 2])), { displayName: "report.pdf", fileType: "PDF", language: "pdf", content: "First\n\nSecond" });
    assert.equal(h.destroyed, 1);
  });

  test("PDFs without extractable text reject and still release every page and loading task", async () => {
    const h = create(); h.pages = [h.makePage([]), h.makePage([[" \t"]])];
    await assert.rejects(collectSections(h.sections("blank.pdf")), /Nenhum texto/);
    assert.deepEqual(h.pages.map(page => page.cleanups), [1, 1]);
    assert.equal(h.destroyed, 1);
  });

  for (const stage of ["loading", "page", "text"]) {
    test(`PDF ${stage} failures propagate their original error and release acquired resources`, async () => {
      const h = create(); const error = new Error("PDF failed"); const controller = new AbortController();
      if (stage === "loading") { h.loadPdf = async () => { throw error; }; }
      if (stage === "page") { h.getPage = async () => { throw error; }; }
      if (stage === "text") { h.readText = async () => { throw error; }; }
      await assert.rejects(collectSections(h.sections("error.pdf", new Uint8Array([1]), controller.signal)), thrown => thrown === error);
      assert.equal(h.destroyed, 1);
      assert.equal(h.pages[0].cleanups, stage === "text" ? 1 : 0);
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    });
  }

  test("ending PDF iteration early destroys the task without requesting additional pages", async () => {
    const h = create(); h.pages.push(h.makePage([["Unused page"]]));
    const iterator = h.sections("early.pdf");
    assert.equal((await iterator.next()).value.content, "Atlas PDF");
    await iterator.return();
    assert.deepEqual(h.pageRequests, [1]);
    assert.equal(h.destroyed, 1);
  });

  for (const stage of ["loading", "page", "text"]) {
    test(`cancellation during pending PDF ${stage} releases resources before the delayed operation returns`, async () => {
      const h = create(); const gate = deferred(); const controller = new AbortController();
      let entered = false;
      const delayed = () => { entered = true; return gate.promise; };
      if (stage === "loading") { h.loadPdf = delayed; }
      if (stage === "page") { h.getPage = delayed; }
      if (stage === "text") { h.readText = delayed; }
      const pending = collectSections(h.sections("cancel.pdf", new Uint8Array([1]), controller.signal));
      const rejected = assert.rejects(pending, { name: "AbortError" });
      await until(() => entered);
      controller.abort(); await new Promise(resolve => setImmediate(resolve));
      const destroyedBeforeRelease = h.destroyed;
      gate.resolve(stage === "loading" ? h.pdfDocument : stage === "page" ? h.pages[0] : { items: h.pages[0].items });
      await rejected;
      assert.equal(destroyedBeforeRelease, 1);
      assert.equal(h.destroyed, 1);
      if (stage === "text") { assert.equal(h.pages[0].cleanups, 1); }
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    });
  }

  test("cancellation between PDF pages prevents later pages and releases the signal subscription", async () => {
    const h = create(); const controller = new AbortController();
    h.pages.push(h.makePage([["Unused page"]]));
    const iterator = h.sections("cancel.pdf", new Uint8Array([1]), controller.signal);
    await iterator.next(); controller.abort();
    await assert.rejects(iterator.next(), { name: "AbortError" });
    assert.deepEqual(h.pageRequests, [1]);
    assert.equal(h.destroyed, 1);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  test("a pending PDF operation rejecting after cancellation does not produce an unhandled failure", async () => {
    const h = create(); const gate = deferred(); const controller = new AbortController();
    let reading = false;
    h.readText = () => { reading = true; return gate.promise; };
    const pending = collectSections(h.sections("late-error.pdf", new Uint8Array([1]), controller.signal));
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await until(() => reading);
    controller.abort(); await rejected;
    gate.reject(new Error("PDF task destroyed"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.destroyed, 1);
    assert.equal(h.pages[0].cleanups, 1);
  });

  test("PDF signal subscriptions are released after successful completion and consumer return", async () => {
    const h = create(); const controller = new AbortController();
    await collectSections(h.sections("success.pdf", new Uint8Array([1]), controller.signal));
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    const iterator = h.sections("early.pdf", new Uint8Array([1]), controller.signal);
    await iterator.next(); await iterator.return();
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    assert.equal(h.destroyed, 2);
  });

  test("the installed PDF runtime extracts a minimal real PDF without mocked package boundaries", async () => {
    const { AtlasExternalDocumentParser } = (await loadTypeScript("src/services/AtlasExternalDocumentParser.ts"))({});
    const parsed = await new AtlasExternalDocumentParser().parse(documentUri("real.pdf"), minimalPdf());
    assert.equal(parsed.fileType, "PDF");
    assert.equal(parsed.content, "Atlas parser fixture");
  });
});
