import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { formatRagCodeContent } = (await loadTypeScript("src/utils/AtlasRagCodeContext.ts"))({});
const result = (changes = {}) => ({ sourceType: "code", content: "const a = 1;\n  use(a);", startLine: 9, endLine: 10, ...changes });
const header = (first = 9, last = 10) => `Arquivo: src/ação.ts\nLinguagem: typescript\nLinhas: ${first}-${last}\n\n`;

describe("AtlasRagCodeContext", () => {
  test("non-code sources pass through unchanged without requiring line metadata", () => {
    const content = " \r\nMaterial complementar: guide.pdf\n  Texto 🔧  ";
    for (const sourceType of ["document", undefined, "other"]) { assert.equal(formatRagCodeContent({ content, sourceType }), content); }
  });

  test("code is numbered at its original offset with indentation and aligned line widths", () => {
    assert.equal(formatRagCodeContent(result()), "Código numerado:\n 9 | const a = 1;\n10 |   use(a);");
  });

  test("invalid, missing and unsafe line ranges return null rather than fabricating references or throwing", () => {
    for (const [startLine, endLine] of [[undefined, 1], [1, undefined], ["1", 1], [1, "2"], [0, 1], [-1, 1], [2, 1], [1.5, 2], [1, 2.5], [NaN, 1], [1, Infinity], [true, 1], [1, null], [Number.MAX_VALUE, Number.MAX_VALUE]]) {
      assert.equal(formatRagCodeContent(result({ content: "line", startLine, endLine })), null);
    }
  });

  test("metadata headers remain outside the numbered source text", () => {
    const input = result({ content: header() + "first\nsecond" });
    assert.equal(formatRagCodeContent(input), "Arquivo: src/ação.ts\nLinguagem: typescript\nLinhas: 9-10\nCódigo numerado:\n 9 | first\n10 | second");
  });

  test("legacy metadata headers using CRLF or CR are recognized before line validation", () => {
    const text = header() + "first\nsecond";
    const expected = formatRagCodeContent(result({ content: text }));
    for (const eol of ["\r\n", "\r"]) { assert.equal(formatRagCodeContent(result({ content: text.replaceAll("\n", eol) })), expected); }
  });

  test("headers whose stated range conflicts with the indexed metadata are rejected", () => {
    assert.equal(formatRagCodeContent(result({ content: header(1, 2) + "first\nsecond" })), null);
  });

  test("incomplete header-like lines are treated as literal source", () => {
    assert.equal(formatRagCodeContent(result({ content: "Arquivo: literal\nactual source" })), "Código numerado:\n 9 | Arquivo: literal\n10 | actual source");
  });

  test("source restoration recovers blank edge lines and indentation only for a matching original range", () => {
    const source = "outside\n\n  const value = 1;\n\nend";
    const input = result({ content: "const value = 1;", startLine: 2, endLine: 4 });
    assert.equal(formatRagCodeContent(input, source), "Código numerado:\n2 | \n3 |   const value = 1;\n4 | ");
    assert.equal(formatRagCodeContent(input), null);
  });

  test("changed source text is not substituted for an older indexed chunk", () => {
    const input = result({ content: "old value", startLine: 2, endLine: 2 });
    assert.equal(formatRagCodeContent(input, "outside\nnew value"), "Código numerado:\n2 | old value");
  });

  test("out-of-bounds source ranges do not restore a misleading partial match", () => {
    const input = result({ content: "value", startLine: 2, endLine: 3 });
    assert.equal(formatRagCodeContent(input, "first\nvalue"), null);
  });

  test("the exact number of lines is required, including empty trailing source lines", () => {
    assert.equal(formatRagCodeContent(result({ content: "one", startLine: 1, endLine: 2 })), null);
    assert.equal(formatRagCodeContent(result({ content: "one\n", startLine: 1, endLine: 2 })), "Código numerado:\n1 | one\n2 | ");
    assert.equal(formatRagCodeContent(result({ content: "", startLine: 1, endLine: 1 })), "Código numerado:\n1 | ");
  });

  test("restored Windows source and indexed text are compared using normalized EOLs without mutating input", () => {
    const input = Object.freeze(result({ content: header(2, 3) + "first\nsecond", startLine: 2, endLine: 3 }));
    assert.equal(formatRagCodeContent(input, "outside\r\n  first\r\nsecond  \r\nend"), "Arquivo: src/ação.ts\nLinguagem: typescript\nLinhas: 2-3\nCódigo numerado:\n2 |   first\n3 | second  ");
    assert.equal(input.content, header(2, 3) + "first\nsecond");
  });
});
