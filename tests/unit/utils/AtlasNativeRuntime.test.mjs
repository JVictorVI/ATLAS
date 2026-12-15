import assert from "node:assert/strict";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createNativeRuntimeEnvironment as create } from "../../helpers/native-runtime-environment.mjs";

describe("AtlasNativeRuntime", () => {
  for (const platform of ["win32", "darwin", "freebsd", "aix"]) {
    test(`launches directly on ${platform} without loading a Linux resource`, t => {
      const h = create(t, platform); h.write(path.relative(h.root, h.launcherPath), "throw new Error('Linux launcher must not load');");
      const args = ["--model", "file with spaces 🧠.gguf", "", "--prompt", "$HOME; $(literal) & quoted"];
      const before = [...args]; const command = "custom engine path";
      assert.deepEqual(h.launch(command, args), { command, args: before }); assert.deepEqual(args, before);
    });
  }

  test("loads the launcher from the given extension and forwards executable and literal arguments", t => {
    const h = create(t); const launcher = h.install(`
exports.calls = [];
exports.getNativeLaunch = (executable, args) => {
  exports.calls.push({ executable, args });
  return { command: "fixture-loader", args: [executable, ...args] };
};`);
    const args = ["--model", "模型 with spaces.gguf", "\"quote\"; $()", ""];
    assert.deepEqual(h.launch("/engines/llama server", args), { command: "fixture-loader", args: ["/engines/llama server", ...args] });
    assert.deepEqual(launcher.calls, [{ executable: "/engines/llama server", args }]);
    assert.deepEqual(args, ["--model", "模型 with spaces.gguf", "\"quote\"; $()", ""]);
  });

  test("each call delegates again with its own executable and arguments", t => {
    const h = create(t); const launcher = h.install("exports.calls = 0; exports.getNativeLaunch = (command, args) => { exports.calls++; return {command, args}; };");
    assert.deepEqual(h.launch("first", ["--one"]), { command: "first", args: ["--one"] });
    assert.deepEqual(h.launch("second", ["--two"]), { command: "second", args: ["--two"] }); assert.equal(launcher.calls, 2);
  });

  test("a missing packaged Linux launcher produces a module-not-found error", t => {
    const h = create(t); assert.throws(() => h.launch("llama-server"), error => error.code === "MODULE_NOT_FOUND" && error.message.includes("launch.cjs"));
  });

  test("propagates the launcher's original failure without replacing its diagnostic", t => {
    const h = create(t); const launcher = h.install("exports.failure = new Error('Runtime absent'); exports.getNativeLaunch = () => { throw exports.failure; };");
    assert.throws(() => h.launch("llama-server"), error => error === launcher.failure);
  });

  test("a malformed launcher export fails instead of falling back to an unwrapped Linux executable", t => {
    const h = create(t); h.install("module.exports = {};"); assert.throws(() => h.launch("llama-server"), TypeError);
  });

  for (const arch of ["x64", "arm64"]) {
    test(`the packaged launcher selects the private loader for Linux ${arch}`, t => {
      const h = create(t); const f = h.installPackagedLauncher({ arch });
      const args = ["--model", "/models/a model.gguf", "--prompt", "literal;$() 🧠"];
      const launch = h.launch("/engines/llama-server", args);
      assert.equal(launch.command, f.loader);
      assert.deepEqual([...launch.args], ["--library-path", `${f.runtime}:/engines`, "/engines/llama-server", ...args]);
      assert.deepEqual(args, ["--model", "/models/a model.gguf", "--prompt", "literal;$() 🧠"]);
      assert.ok(!f.calls.some(call => call[0] === "chmod"));
    });
  }

  test("the packaged launcher resolves a bare executable using its simulated Linux PATH", t => {
    const h = create(t); const f = h.installPackagedLauncher(); const launch = h.launch("llama-server", ["--version"]);
    assert.equal(launch.args[2], "/opt/bin/llama-server"); assert.equal(launch.args[1], `${f.runtime}:/opt/bin`);
  });

  test("PATH resolution skips directories and nonexecutable files before using a valid file", t => {
    const h = create(t); const f = h.installPackagedLauncher(); f.process.env.PATH = "/directories:/blocked:/opt/bin";
    f.files["/directories/llama-server"] = { isFile: false, mode: 0o755 };
    f.files["/blocked/llama-server"] = { isFile: true, mode: 0o644 };
    assert.equal(h.launch("llama-server").args[2], "/opt/bin/llama-server");
    assert.ok(!f.calls.some(call => call[0] === "chmod"));
  });

  test("relative executable paths are resolved without searching PATH", t => {
    const h = create(t); const f = h.installPackagedLauncher();
    assert.equal(h.launch("./engines/server").args[2], "/workspace/engines/server");
    assert.ok(!f.calls.some(call => call[0] === "access" && call[1].endsWith("server")));
  });

  for (const missing of ["manifest", "loader", "architecture"]) {
    test(`a missing Linux ${missing} produces a reinstall/development diagnostic`, t => {
      const h = create(t); const f = h.installPackagedLauncher({ arch: missing === "architecture" ? "riscv64" : "x64" });
      if (missing === "manifest") { delete f.files[path.posix.join(f.runtime, "manifest.json")]; }
      if (missing === "loader") { delete f.files[f.loader]; }
      assert.throws(() => h.launch("/engines/server"), error => /Runtime Linux do ATLAS ausente/.test(error.message) && error.message.includes(f.process.arch) && /prepare-linux-runtime/.test(error.message));
    });
  }

  test("the launcher restores the owner's executable permission without changing other permission bits", t => {
    const h = create(t); const f = h.installPackagedLauncher(); f.files[f.loader].mode = 0o100640;
    assert.equal(h.launch("/engines/server").command, f.loader);
    assert.equal(f.files[f.loader].mode, 0o100740); assert.deepEqual(f.calls.filter(call => call[0] === "chmod"), [["chmod", f.loader, 0o100740]]);
  });

  test("a permission restoration failure is propagated unchanged", t => {
    const h = create(t); const f = h.installPackagedLauncher(); f.files[f.loader].mode = 0o644; f.chmodError = new Error("Permission denied");
    assert.throws(() => h.launch("/engines/server"), error => error === f.chmodError);
  });

  for (const value of [undefined, ""]) {
    test(`a missing or empty PATH does not resolve an executable from the working directory (${JSON.stringify(value)})`, t => {
      const h = create(t); const f = h.installPackagedLauncher(); f.process.env.PATH = value;
      assert.throws(() => h.launch("missing-server"), /Executável não encontrado no PATH: missing-server/);
    });
  }

  test("existing LD_LIBRARY_PATH entries are passed to the child loader without changing environments", t => {
    const h = create(t); const f = h.installPackagedLauncher({ libraryPath: "/user/lib:/another/lib" });
    const environment = { ...process.env }; const fixtureEnvironment = { ...f.process.env };
    assert.equal(h.launch("/engines/server").args[1], `${f.runtime}:/engines:/user/lib:/another/lib`);
    assert.deepEqual(Object.keys(process.env).sort(), Object.keys(environment).sort());
    for (const key of Object.keys(environment)) { assert.equal(process.env[key] === environment[key], true, `Environment entry changed: ${key}`); }
    assert.deepEqual(f.process.env, fixtureEnvironment);
  });

  for (const separator of [":", ";"]) {
    test(`rejects ${separator} in runtime or engine directories before constructing a library search path`, t => {
      const h = create(t); h.installPackagedLauncher();
      assert.throws(() => h.launch(`/engines${separator}unsafe/server`), /não pode conter ':' ou ';'/);
      // A distinct extension path avoids reusing Node's cached launcher module.
      h.extension = path.join(h.root, "other-extension"); h.launcherPath = path.join(h.extension, "resources/linux-runtime/launch.cjs");
      h.installPackagedLauncher({ directory: `/atlas${separator}unsafe/resources/linux-runtime` });
      assert.throws(() => h.launch("/engines/server"), /não pode conter ':' ou ';'/);
    });
  }
});
