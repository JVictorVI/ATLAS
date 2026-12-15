import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";

const { getAtlasStoragePath } = (await loadTypeScript("src/utils/AtlasStoragePaths.ts"))({});
const loadPortable = await loadTypeScript("src/utils/AtlasStoragePaths.ts", { mockImports: ["path"] });

describe("AtlasStoragePaths", () => {
  test("uses extension global storage rather than installation or workspace storage", t => {
    const h = createStorageEnvironment(t);
    h.context.storageUri = { fsPath: path.join(h.root, "workspace-storage") };
    assert.equal(getAtlasStoragePath(h.context), h.storage);
    assert.equal(getAtlasStoragePath(h.context, "models"), path.join(h.storage, "models"));
    assert.notEqual(getAtlasStoragePath(h.context, "models"), path.join(h.extension, "models"));
  });

  test("builds independent config, history, model and engine paths below the same root", t => {
    const h = createStorageEnvironment(t);
    const cases = [["config", "atlas-config.json"], ["config", "history.json"], ["models", "local.gguf"], ["engine", "llama.cpp-cuda", "llama-server.exe"]];
    for (const segments of cases) {
      const result = getAtlasStoragePath(h.context, ...segments);
      assert.ok(result.startsWith(h.storage + path.sep)); assert.equal(path.relative(h.storage, result), segments.join(path.sep));
    }
  });

  test("only computes paths and does not create storage directories or files", t => {
    const h = createStorageEnvironment(t);
    getAtlasStoragePath(h.context, "config", "atlas-config.json"); getAtlasStoragePath(h.context, "engine");
    assert.equal(fs.existsSync(h.storage), false); assert.equal(fs.existsSync(h.extension), false);
  });

  test("preserves spaces, Unicode and literal punctuation in path components", t => {
    const h = createStorageEnvironment(t); const name = "modelo 🧠 ç [$literal].gguf";
    const result = getAtlasStoragePath(h.context, "my models", name);
    assert.equal(path.basename(result), name); assert.equal(path.basename(path.dirname(result)), "my models");
  });

  test("normalizes empty/current-directory segments and parent references within a subdirectory", t => {
    const h = createStorageEnvironment(t);
    assert.equal(getAtlasStoragePath(h.context, "", ".", "models", "draft", "..", "selected.gguf"), path.join(h.storage, "models", "selected.gguf"));
  });

  test("reads the current context root on each call without altering the context or segments", t => {
    const h = createStorageEnvironment(t); const segments = Object.freeze(["config", "atlas-config.json"]);
    const root = Object.freeze({ fsPath: h.storage }); const context = Object.freeze({ globalStorageUri: root });
    assert.equal(getAtlasStoragePath(context, ...segments), path.join(h.storage, "config", "atlas-config.json"));
    const other = { globalStorageUri: { fsPath: path.join(h.root, "other-storage") } };
    assert.equal(getAtlasStoragePath(other, ...segments), path.join(h.root, "other-storage", "config", "atlas-config.json"));
    assert.equal(context.globalStorageUri, root); assert.deepEqual(segments, ["config", "atlas-config.json"]);
  });

  for (const [flavor, root, segments, expected] of [
    ["win32", "C:\\Users\\Fixture\\ATLAS", ["engine", "cuda", "llama-server.exe"], "C:\\Users\\Fixture\\ATLAS\\engine\\cuda\\llama-server.exe"],
    ["win32", "\\\\server\\share\\ATLAS", ["config", "history.json"], "\\\\server\\share\\ATLAS\\config\\history.json"],
    ["posix", "/home/fixture/.vscode-server/globalStorage/atlas", ["models", "modelo 🧠.gguf"], "/home/fixture/.vscode-server/globalStorage/atlas/models/modelo 🧠.gguf"],
  ]) {
    test(`builds paths using ${flavor} filesystem semantics for ${root}`, () => {
      const portable = loadPortable({}, { imports: { path: path[flavor] } });
      assert.equal(portable.getAtlasStoragePath({ globalStorageUri: { fsPath: root } }, ...segments), expected);
    });
  }

  test("a missing global storage URI fails instead of silently using an installation directory", () => {
    assert.throws(() => getAtlasStoragePath({ extensionPath: "/installation" }, "config"), TypeError);
  });
});
