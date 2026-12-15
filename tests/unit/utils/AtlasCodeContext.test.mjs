import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { addCodeLineNumbers, truncateCodeContext, omittedCodeMarker } = (await loadTypeScript("src/utils/AtlasCodeContext.ts"))({});
const separator = `\n\n${omittedCodeMarker}\n\n`;

describe("AtlasCodeContext", () => {
  test("line numbers start at one and preserve indentation, Unicode and empty lines", () => {
    assert.equal(addCodeLineNumbers("  const ação = '🔧';\n\treturn ação;\n\n"), "1 |   const ação = '🔧';\n2 | \treturn ação;\n3 | \n4 | ");
    assert.equal(addCodeLineNumbers(""), "1 | ");
  });

  test("numbering normalizes LF, CRLF and CR consistently, including mixed endings", () => {
    for (const code of ["one\ntwo\nthree", "one\r\ntwo\r\nthree", "one\rtwo\rthree", "one\r\ntwo\rthree"]) {
      assert.equal(addCodeLineNumbers(code), "1 | one\n2 | two\n3 | three");
    }
  });

  test("custom offsets retain original line numbers and align their digit width", () => {
    assert.equal(addCodeLineNumbers("one\ntwo\n", 9), " 9 | one\n10 | two\n11 | ");
    assert.equal(addCodeLineNumbers("single", 120), "120 | single");
  });

  test("source strings resembling prefixes or omission markers remain literal code", () => {
    assert.equal(addCodeLineNumbers(`42 | original\n${omittedCodeMarker}`, 5), `5 | 42 | original\n6 | ${omittedCodeMarker}`);
  });

  test("both APIs reject invalid original-line offsets instead of producing invalid references", () => {
    for (const firstLine of [0, -1, 1.5, NaN, Infinity, "1", null, Number.MAX_VALUE]) {
      assert.throws(() => addCodeLineNumbers("code", firstLine), /linha|inteiro|inválid/);
      assert.throws(() => truncateCodeContext("code", 10, firstLine), /linha|inteiro|inválid/);
    }
  });

  test("truncation preserves exact source and a single segment when it fits, including the exact budget", () => {
    const code = "  line\r\nnext 🔧\r\n";
    for (const budget of [code.length, code.length + 20]) {
      assert.deepEqual(truncateCodeContext(code, budget, 40), { code, segments: [{ code, startLine: 40 }] });
    }
    assert.deepEqual(truncateCodeContext("", 0), { code: "", segments: [{ code: "", startLine: 1 }] });
  });

  test("zero budgets send no source text and tiny budgets use a prefix without an oversized marker", () => {
    assert.deepEqual(truncateCodeContext("abcdef", 0, 7), { code: "", segments: [{ code: "", startLine: 7 }] });
    assert.deepEqual(truncateCodeContext("abcdef", 3), { code: "abc", segments: [{ code: "abc", startLine: 1 }] });
    const result = truncateCodeContext("x".repeat(200), separator.length);
    assert.equal(result.code.length, separator.length);
    assert.equal(result.segments.length, 1);
    assert.equal(result.code.includes(omittedCodeMarker), false);
  });

  test("invalid budgets are rejected rather than silently sending most or all of the source", () => {
    for (const budget of [-1, -20, 1.5, NaN, Infinity, "20", null, Number.MAX_VALUE]) {
      assert.throws(() => truncateCodeContext("source content", budget), /limite|inteiro|inválid/);
    }
  });

  test("long inputs retain head and tail with one unnumbered omission marker within the character budget", () => {
    const code = `HEAD\n${"middle\n".repeat(100)}TAIL`;
    const result = truncateCodeContext(code, 140, 10);
    assert.equal(result.segments.length, 2);
    assert.ok(result.code.startsWith("HEAD\n"));
    assert.ok(result.code.endsWith("TAIL"));
    assert.equal(result.code.split(omittedCodeMarker).length - 1, 1);
    assert.equal(result.code, result.segments.map(segment => segment.code).join(separator));
    assert.ok(result.code.length <= 140);
    assert.equal(result.segments[0].startLine, 10);
    const tailStart = code.length - result.segments[1].code.length;
    assert.equal(result.segments[1].startLine, 10 + code.slice(0, tailStart).split(/\r\n|\r|\n/).length - 1);
  });

  test("tail excerpts that begin inside a source line still refer to that original line", () => {
    const code = `first\n${"x".repeat(300)}TAIL`;
    const result = truncateCodeContext(code, separator.length + 20, 50);
    assert.equal(result.segments[1].startLine, 51);
    assert.ok(result.segments[1].code.endsWith("TAIL"));
    assert.ok(addCodeLineNumbers(result.segments[1].code, result.segments[1].startLine).startsWith("51 | "));
  });

  test("tiny prefix truncation cannot split a CRLF pair", () => {
    assert.deepEqual(truncateCodeContext("a\r\nbcdef", 2), { code: "a", segments: [{ code: "a", startLine: 1 }] });
  });

  test("tiny prefix truncation cannot split a Unicode surrogate pair", () => {
    const result = truncateCodeContext("a🔧bcdef", 2);
    assert.equal(result.code, "a");
    assert.equal(result.code.isWellFormed(), true);
  });

  for (const [name, code] of [["CRLF", "row\r\n".repeat(80)], ["Unicode", "ação🔧\n".repeat(80)], ["mixed endings", "alpha\r\nbeta\rgamma\n".repeat(35)]]) {
    test(`every budget preserves segment boundaries and original line offsets for ${name}`, () => {
      for (let budget = 0; budget <= code.length + 1; budget++) {
        const result = truncateCodeContext(code, budget, 41);
        assert.ok(result.code.length <= budget, `budget ${budget}`);
        assert.equal(result.code.isWellFormed(), true, `Unicode boundary at budget ${budget}`);
        assert.equal(result.code, result.segments.map(segment => segment.code).join(separator));
        assert.ok(code.startsWith(result.segments[0].code));
        assert.equal(result.segments[0].startLine, 41);
        for (const [index, segment] of result.segments.entries()) {
          assert.equal(segment.code.isWellFormed(), true);
          const start = index === 0 ? 0 : code.length - segment.code.length;
          const end = start + segment.code.length;
          assert.equal(segment.startLine, 41 + code.slice(0, start).split(/\r\n|\r|\n/).length - 1);
          if (end < code.length) { assert.equal(segment.code.endsWith("\r") && code[end] === "\n", false); }
          if (start > 0) { assert.equal(code[start - 1] === "\r" && segment.code.startsWith("\n"), false); }
        }
        if (result.segments.length === 2) { assert.ok(code.endsWith(result.segments[1].code)); }
      }
    });
  }

  test("returned segment objects are independent across calls", () => {
    const code = "source\n".repeat(100);
    const first = truncateCodeContext(code, 100);
    first.segments[0].code = "changed";
    first.segments[0].startLine = 999;
    const second = truncateCodeContext(code, 100);
    assert.equal(second.segments[0].startLine, 1);
    assert.ok(code.startsWith(second.segments[0].code));
    assert.notEqual(second.segments[0].code, "changed");
  });
});
