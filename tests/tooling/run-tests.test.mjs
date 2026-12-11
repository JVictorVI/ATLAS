import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
function run(...args) {
  return spawnSync(process.execPath, ["scripts/run-tests.mjs", ...args, "--list"], { cwd: root, encoding: "utf8" });
}

describe("run-tests", () => {
  test("module selection discovers only the requested module", () => {
    const result = run("--module", "ChatEngineDownloadController");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().replaceAll("\\", "/").split("\n"), ["tests/unit/providers/chat/ChatEngineDownloadController.test.mjs"]);
  });

  test("an unknown module fails instead of passing with an empty test selection", () => {
    const result = run("--module", "UnknownController");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Nenhum teste encontrado/);
  });

  test("unit and integration filters discover separate files", () => {
    const unit = run("--unit");
    const integration = run("--integration");
    assert.equal(unit.status, 0, unit.stderr);
    assert.equal(integration.status, 0, integration.stderr);
    assert.ok(unit.stdout.trim().split(/\r?\n/).every(file => file.replaceAll("\\", "/").startsWith("tests/unit/")));
    assert.ok(integration.stdout.trim().split(/\r?\n/).every(file => file.replaceAll("\\", "/").startsWith("tests/integration/")));
  });

  test("missing module arguments and contradictory suite filters fail clearly", () => {
    assert.notEqual(run("--module").status, 0);
    assert.notEqual(run("--unit", "--integration").status, 0);
    assert.notEqual(run("--chat", "--rag").status, 0);
    assert.notEqual(run("--typo").status, 0);
  });

  test("RAG selection discovers service modules and public integration without selecting chat controllers", () => {
    const result = run("--rag");
    assert.equal(result.status, 0, result.stderr);
    const files = result.stdout.trim().replaceAll("\\", "/").split(/\r?\n/);
    assert.ok(files.every(file => file.includes("/rag/")));
    assert.ok(files.includes("tests/unit/services/rag/AtlasRagProjectIndexer.test.mjs"));
    assert.ok(files.includes("tests/integration/rag/AtlasRagService.test.mjs"));
    assert.equal(files.some(file => file.includes("/chat/")), false);
  });

  test("RAG unit filtering excludes the public integration suite", () => {
    const result = run("--rag", "--unit");
    assert.equal(result.status, 0, result.stderr);
    const files = result.stdout.trim().replaceAll("\\", "/").split(/\r?\n/);
    assert.ok(files.every(file => file.startsWith("tests/unit/services/rag/")));
  });
});
