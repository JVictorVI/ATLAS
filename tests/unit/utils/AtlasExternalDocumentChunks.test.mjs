import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { chunkExternalDocument } = (await loadTypeScript("src/utils/AtlasExternalDocumentChunks.ts"))({});
const chunks = (text, size = 300, overlap = 0, firstLine = 1) => [...chunkExternalDocument(text, size, overlap, firstLine)];

describe("AtlasExternalDocumentChunks", () => {
  test("empty and whitespace-only sections produce no embedding chunks", () => {
    for (const content of ["", " \t\n\n "]) { assert.deepEqual(chunks(content), []); }
  });

  test("small sections retain text, interior whitespace and a one-based line interval after trimming", () => {
    assert.deepEqual(chunks(" \n\n  First\n  Second  \n", 300, 0, 40), [{ content: "First\n  Second", startLine: 42, endLine: 43 }]);
  });

  test("configured sizes below the minimum use 300 characters and long lines are fully covered", () => {
    const content = "x".repeat(701);
    for (const size of [-10, 0, 20, 300]) {
      const result = chunks(content, size);
      assert.deepEqual(result.map(chunk => chunk.content.length), [300, 300, 101]);
      assert.equal(result.map(chunk => chunk.content).join(""), content);
      assert.ok(result.every(chunk => chunk.startLine === 1 && chunk.endLine === 1));
    }
  });

  test("fractional settings are floored and negative overlap is clamped to zero", () => {
    assert.deepEqual(chunks("x".repeat(900), 350.9, -5.5), chunks("x".repeat(900), 350, 0));
    assert.deepEqual(chunks("x".repeat(900), 350, 20.9), chunks("x".repeat(900), 350, 20));
  });

  test("oversized overlap is capped at half the chunk and every iteration advances", () => {
    const content = "x".repeat(750);
    const result = chunks(content, 300, 10000);
    assert.deepEqual(result, chunks(content, 300, 150));
    assert.equal(result.length, 4);
    assert.deepEqual(result.map(chunk => chunk.content.length), [300, 300, 300, 300]);
  });

  test("complete line boundaries are preferred within a chunk budget", () => {
    const first = "a".repeat(180); const second = "b".repeat(180);
    assert.deepEqual(chunks(`${first}\n${second}`, 300), [{ content: first, startLine: 1, endLine: 1 }, { content: second, startLine: 2, endLine: 2 }]);
  });

  test("overlapping pieces can start inside a long line without incrementing its original line number", () => {
    const result = chunks("long ".repeat(180), 300, 100, 15);
    assert.ok(result.length > 2);
    assert.ok(result.every(chunk => chunk.startLine === 15 && chunk.endLine === 15));
  });

  test("line ranges remain correct when overlap spans line breaks", () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line_${index + 1}_${"x".repeat(45)}`);
    const text = lines.join("\n");
    const result = chunks(text, 300, 90, 20);
    let previousStart = -1;
    for (const chunk of result) {
      const start = text.indexOf(chunk.content, previousStart + 1);
      assert.ok(start >= 0);
      assert.equal(chunk.startLine, 20 + text.slice(0, start).split("\n").length - 1);
      assert.equal(chunk.endLine, chunk.startLine + chunk.content.split("\n").length - 1);
      assert.ok(chunk.content.length <= 300);
      previousStart = start;
    }
  });

  test("non-finite and non-number settings are rejected instead of silently dropping content", () => {
    for (const value of [NaN, Infinity, -Infinity, "300", null, undefined]) {
      assert.throws(() => [...chunkExternalDocument("content", value, 0, 1)], /tamanho|número|inválid/);
      assert.throws(() => [...chunkExternalDocument("content", 300, value, 1)], /sobreposição|número|inválid/);
    }
  });

  test("invalid section line offsets cannot produce invalid chunk references", () => {
    for (const line of [0, -1, 1.5, NaN, Infinity, "1", null, Number.MAX_VALUE]) { assert.throws(() => chunks("content", 300, 0, line), /linha|inteiro|inválid/); }
  });

  test("chunk ends and overlapping starts preserve Unicode surrogate pairs", () => {
    const text = `${"a".repeat(299)}🔧${"ação🔧".repeat(140)}`;
    for (const overlap of [0, 1, 99, 150]) {
      const result = chunks(text, 300, overlap);
      assert.ok(result.every(chunk => chunk.content.isWellFormed() && chunk.content.length <= 300));
      assert.ok(result.length > 1);
    }
  });

  test("CRLF and CR sections keep their original text and accurate line counts", () => {
    for (const eol of ["\r\n", "\r"]) {
      const result = chunks(`  ${eol}First${eol}Second${eol}`, 300, 0, 9);
      assert.deepEqual(result, [{ content: `First${eol}Second`, startLine: 10, endLine: 11 }]);
    }
  });

  test("lazy iteration allows the caller to stop before consuming the rest of a document", () => {
    const iterator = chunkExternalDocument("x".repeat(5000), 300, 0, 1);
    assert.equal(iterator.next().value.content.length, 300);
    assert.deepEqual(iterator.return(), { value: undefined, done: true });
    assert.equal(iterator.next().done, true);
  });

  test("different budgets, overlaps and EOLs preserve every meaningful character and its source-line interval", () => {
    const lines = Array.from({ length: 25 }, (_, line) => Array.from({ length: 24 }, (_, index) => String.fromCharCode(0x400 + line * 24 + index)).join("") + "🔧");
    for (const eol of ["\n", "\r\n", "\r"]) {
      const text = `${lines.join(eol)}END_UNIQUE`;
      for (const size of [300, 301, 350, 600]) {
        for (const overlap of [0, 1, 149, 150, 999]) {
          const coverage = new Set();
          let previousStart = -1;
          for (const chunk of chunks(text, size, overlap, 50)) {
            const start = text.indexOf(chunk.content, previousStart + 1);
            assert.ok(start >= 0);
            assert.ok(chunk.content.length <= size);
            assert.equal(chunk.content.isWellFormed(), true);
            assert.equal(chunk.startLine, 50 + text.slice(0, start).split(/\r\n|\r|\n/).length - 1);
            assert.equal(chunk.endLine, chunk.startLine + chunk.content.split(/\r\n|\r|\n/).length - 1);
            for (let index = start; index < start + chunk.content.length; index++) { coverage.add(index); }
            previousStart = start;
          }
          for (let index = 0; index < text.length; index++) { if (!/\s/.test(text[index])) { assert.equal(coverage.has(index), true, `uncovered character ${index}`); } }
        }
      }
    }
  });
});
