import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { buildArchitectureRagQueries } = (await loadTypeScript("src/utils/AtlasArchitectureRagQueries.ts"))({});

describe("AtlasArchitectureRagQueries", () => {
  test("empty and whitespace-only code produces no query", () => {
    for (const code of ["", "  \t\r\n\r "]) { assert.deepEqual(buildArchitectureRagQueries(code), []); }
  });

  test("short code becomes one trimmed query with normalized line endings and literal Unicode", () => {
    assert.deepEqual(buildArchitectureRagQueries(" \r\nconst ação = '🔧';\rnext();\r\n "), ["const ação = '🔧';\nnext();"]);
  });

  test("the exact query-size boundary is retained and longer single lines are split without losing text", () => {
    assert.deepEqual(buildArchitectureRagQueries("x".repeat(1200)), ["x".repeat(1200)]);
    const code = "x".repeat(3001);
    const queries = buildArchitectureRagQueries(code);
    assert.deepEqual(queries.map(query => query.length), [1200, 1200, 601]);
    assert.equal(queries.join(""), code);
  });

  test("normal splitting prefers the last complete line in the budget", () => {
    const lines = ["a".repeat(700), "b".repeat(300), "c".repeat(500)];
    assert.deepEqual(buildArchitectureRagQueries(lines.join("\n")), [lines.slice(0, 2).join("\n"), lines[2]]);
  });

  test("symbol boundaries take precedence over later line boundaries when the preferred minimum is met", () => {
    const lines = ["a".repeat(700), "b".repeat(300), "c".repeat(500)];
    assert.deepEqual(buildArchitectureRagQueries(lines.join("\n"), [2]), [lines[0], lines.slice(1).join("\n")]);
  });

  test("the latest eligible symbol boundary is used and symbols before the minimum do not force tiny queries", () => {
    const lines = ["a".repeat(100), "b".repeat(600), "c".repeat(300), "d".repeat(500)];
    const code = lines.join("\n");
    assert.deepEqual(buildArchitectureRagQueries(code, [2, 3]), [lines.slice(0, 2).join("\n"), lines.slice(2).join("\n")]);
    assert.deepEqual(buildArchitectureRagQueries(code, [2]), buildArchitectureRagQueries(code));
  });

  test("symbol line inputs are deduplicated, sorted and filtered without mutating the supplied list", () => {
    const code = ["a".repeat(700), "b".repeat(300), "c".repeat(500)].join("\n");
    const symbols = Object.freeze([3, 2, 3, 1, 0, -1, 1.5, NaN, Infinity, 999, "2"]);
    assert.deepEqual(buildArchitectureRagQueries(code, symbols), buildArchitectureRagQueries(code, [2, 3]));
    assert.equal(symbols[0], 3);
  });

  test("whitespace-only slices are omitted without hiding later nonempty code", () => {
    assert.deepEqual(buildArchitectureRagQueries(`${" ".repeat(1300)}tail`), ["tail"]);
  });

  test("a query boundary cannot divide a Unicode surrogate pair", () => {
    const code = `${"a".repeat(1199)}🔧tail`;
    const queries = buildArchitectureRagQueries(code);
    assert.ok(queries.every(query => query.isWellFormed()));
    assert.ok(queries.every(query => query.length <= 1200));
    assert.equal(queries.join(""), code);
  });

  test("all meaningful characters remain covered across mixed line lengths, EOLs and symbol hints", () => {
    const lines = Array.from({ length: 80 }, (_, index) => `symbol_${index} ${"ação🔧 ".repeat(index % 17 + 1)}`);
    const code = lines.join("\r\n");
    const queries = buildArchitectureRagQueries(code, [1, 12, 28, 45, 70, 200]);
    assert.ok(queries.length > 1);
    assert.ok(queries.every(query => query.length > 0 && query.length <= 1200 && query.isWellFormed()));
    assert.equal(queries.join("").replace(/\s/g, ""), code.replace(/\s/g, ""));
  });
});
