import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { getContainedRelativePath } = (await loadTypeScript("src/utils/AtlasPathUtils.ts"))({});
const root = path.resolve("test-project");

describe("AtlasPathUtils", () => {
  test("equal and equivalent roots resolve to an empty relative path", () => {
    assert.equal(getContainedRelativePath(root, root), "");
    assert.equal(getContainedRelativePath(root, path.join(root, "child", "..")), "");
  });

  test("nested files return a relative path without escaping the project", () => {
    assert.equal(getContainedRelativePath(root, path.join(root, "src", "file.ts")), path.join("src", "file.ts"));
    assert.equal(getContainedRelativePath(root, path.join(root, "src", "..", "file.ts")), "file.ts");
  });

  test("parents, siblings and traversal outside the root are rejected", () => {
    for (const candidate of [path.dirname(root), path.join(root, "..", "other", "file.ts"), path.join(root, "..", "file.ts")]) {
      assert.equal(getContainedRelativePath(root, candidate), null);
    }
  });

  test("a matching textual prefix is not treated as a contained project", () => {
    assert.equal(getContainedRelativePath(root, `${root}-backup/file.ts`), null);
  });

  test("filenames beginning with two dots are allowed when they are actually contained", () => {
    assert.equal(getContainedRelativePath(root, path.join(root, "..notes.ts")), "..notes.ts");
  });

  test("path casing follows the platform's filesystem conventions", () => {
    const candidate = path.join(root.toUpperCase(), "file.ts");
    assert.equal(getContainedRelativePath(root, candidate), process.platform === "win32" ? "file.ts" : null);
  });
});
