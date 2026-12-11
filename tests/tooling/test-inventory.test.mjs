import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { collectTestInventory } from "../../scripts/test-inventory.mjs";
import { createStorageEnvironment } from "../helpers/storage-environment.mjs";

describe("test-inventory", () => {
  test("unit, integration-only and missing suites are counted separately", async t => {
    const h = createStorageEnvironment(t);
    h.write("src/services/Unit.ts", "export class Unit {}");
    h.write("src/services/Integrated.ts", "export function run() { return 1; }");
    h.write("src/services/Missing.ts", "export const value = 1;");
    h.write("tests/unit/services/Unit.test.mjs", "// Dedicated suite");
    h.write("tests/integration/feature/Integrated.test.mjs", "// Integration suite");
    const inventory = await collectTestInventory(h.root);
    assert.deepEqual(inventory.summary, { total: 3, unit: 1, integrationOnly: 1, withoutOwnSuite: 1 });
    assert.equal(inventory.modules.find(module => module.name === "Missing").status, "missing");
  });

  test("illustrative examples, sample tests and type-only contracts do not inflate runtime-module counts", async t => {
    const h = createStorageEnvironment(t);
    h.write("src/services/Actual.ts", "export class Actual {}");
    h.write("src/interfaces/Contract.ts", "export interface Contract { value: string; }");
    h.write("src/services/Alias.ts", "export type Alias = string;");
    h.write("src/code-examples/Example.ts", "export class Example {}");
    h.write("src/test/extension.test.ts", "export const sample = true;");
    h.write("tests/helpers/setup.mjs", "// Fixture");
    const inventory = await collectTestInventory(h.root);
    assert.deepEqual(inventory.modules.map(module => module.name), ["Actual"]);
  });

  test("helper imports do not claim direct coverage and a unit suite takes precedence over integration", async t => {
    const h = createStorageEnvironment(t);
    h.write("src/services/Actual.ts", "export class Actual {}");
    h.write("src/services/Indirect.ts", "export class Indirect {}");
    h.write("tests/helpers/setup.mjs", 'import "../../src/services/Indirect.ts";');
    h.write("tests/unit/services/Actual.test.mjs", "// Unit suite");
    h.write("tests/integration/feature/Actual.test.mjs", "// Integration suite");
    const inventory = await collectTestInventory(h.root);
    assert.equal(inventory.modules.find(module => module.name === "Actual").status, "unit");
    assert.equal(inventory.modules.find(module => module.name === "Indirect").status, "missing");
    assert.equal(inventory.summary.integrationOnly, 0);
  });
});
