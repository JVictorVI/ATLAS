import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as path from "node:path";
import { createLocalEngineEnvironment, executableName } from "../../helpers/local-engine-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

const arg = (launch, name) => launch.args[launch.args.indexOf(name) + 1];
async function advance(t, ms) {
  t.mock.timers.tick(ms);
  await new Promise(resolve => setImmediate(resolve));
}

describe("AtlasLocalEngineService", () => {
  test("initial state is stopped and engine storage follows the configured directory", t => {
    const h = createLocalEngineEnvironment(t);
    assert.equal(h.service.isRunning(), false);
    assert.equal(h.service.getEnginesDir(), path.join(h.storage, "engine"));
    h.settings({ enginesDir: ` ${path.join(h.root, "custom engines")} ` });
    assert.equal(h.service.getEnginesDir(), path.join(h.root, "custom engines"));
    h.config.custom.localEngine = null;
    assert.equal(h.service.getEnginesDir(), path.join(h.storage, "engine"));
  });

  test("missing model paths are rejected before starting processes or probing HTTP", async t => {
    const h = createLocalEngineEnvironment(t);
    for (const modelPath of [undefined, path.join(h.root, "missing.gguf")]) {
      await assert.rejects(h.service.ensureEngine({ ...h.model, path: modelPath }), /Arquivo GGUF não encontrado/);
    }
    assert.equal(h.launches.length, 0);
    assert.equal(h.requests.length, 0);
  });

  for (const type of ["cpu", "cuda", "vulkan"]) {
    test(`${type} launches the installed engine with safe process options and fixed local binding`, async t => {
      const h = createLocalEngineEnvironment(t);
      h.settings({ engineType: type });
      const executable = h.install(type);
      await h.service.ensureEngine(h.model);
      const launch = h.launches[0];
      assert.equal(launch.command, executable);
      assert.deepEqual(launch.options, { cwd: path.dirname(executable), windowsHide: true });
      assert.equal(arg(launch, "--model"), h.model.path);
      assert.equal(arg(launch, "--host"), "127.0.0.1");
      assert.equal(arg(launch, "--port"), "8080");
      assert.equal(arg(launch, "--ctx-size"), "4096");
      assert.equal(h.service.isRunning(), true);
      assert.ok(h.statuses.some(message => message.includes(type.toUpperCase())));
      assert.match(h.statuses.at(-1), /Engine local pronta/);
    });
  }

  test("model executable overrides the global executable and global overrides installed engines", async t => {
    const h = createLocalEngineEnvironment(t);
    h.install();
    const globalExecutable = h.write(`global engine/${executableName}`, "fixture");
    const modelExecutable = h.write(`model engine/${executableName}`, "fixture");
    h.settings({ llamaServerPath: ` ${globalExecutable} ` });
    h.model.custom.llamaServerPath = modelExecutable;
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches[0].command, modelExecutable);
    h.service.stopEngine();
    delete h.model.custom.llamaServerPath;
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches[1].command, globalExecutable);
  });

  test("invalid configured executables fall back to the selected installed engine", async t => {
    const h = createLocalEngineEnvironment(t);
    const installed = h.install();
    h.model.custom.llamaServerPath = path.join(h.root, "missing engine.exe");
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches[0].command, installed);
  });

  test("CPU can fall back to the legacy bin directory and then the system PATH", async t => {
    const h = createLocalEngineEnvironment(t);
    const legacy = h.write(`storage/engine/bin/${executableName}`, "fixture");
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches[0].command, legacy);
    h.service.stopEngine();
    h.settings({ enginesDir: path.join(h.root, "empty engines"), engineType: "unknown" });
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches[1].command, executableName);
  });

  for (const type of ["cuda", "vulkan"]) {
    test(`missing ${type} engines fail without silently launching CPU`, async t => {
      const h = createLocalEngineEnvironment(t);
      h.install("cpu");
      h.settings({ engineType: type });
      await assert.rejects(h.service.ensureEngine(h.model), error => error.message.includes(type.toUpperCase()) && error.message.includes("não foram encontrados"));
      assert.equal(h.launches.length, 0);
    });
  }

  test("generation settings produce the corresponding llama-server arguments", async t => {
    const h = createLocalEngineEnvironment(t);
    Object.assign(h.model.parameters, { gpuLayers: 25, threads: 8, batchSize: 512, microBatchSize: 128, flashAttention: "on", kvCacheType: "q8_0", loadMode: "mmap+mlock" });
    await h.service.ensureEngine(h.model);
    const launch = h.launches[0];
    for (const [name, value] of [["--n-gpu-layers", "25"], ["--threads", "8"], ["--batch-size", "512"], ["--ubatch-size", "128"], ["--flash-attn", "on"], ["--cache-type-k", "q8_0"], ["--cache-type-v", "q8_0"], ["--load-mode", "mmap+mlock"]]) {
      assert.equal(arg(launch, name), value);
    }
  });

  for (const [flashAttention, kvCacheType, loadMode] of [["off", "f16", "none"], ["on", "q4_0", "mmap"], ["off", "q8_0", "mlock"]]) {
    test(`engine tuning accepts ${flashAttention}/${kvCacheType}/${loadMode}`, async t => {
      const h = createLocalEngineEnvironment(t);
      Object.assign(h.model.parameters, { flashAttention, kvCacheType, loadMode });
      await h.service.ensureEngine(h.model);
      assert.equal(arg(h.launches[0], "--flash-attn"), flashAttention);
      assert.equal(arg(h.launches[0], "--cache-type-k"), kvCacheType);
      assert.equal(arg(h.launches[0], "--cache-type-v"), kvCacheType);
      assert.equal(arg(h.launches[0], "--load-mode"), loadMode);
    });
  }

  test("absent context uses the default and invalid optional tuning values are omitted", async t => {
    const h = createLocalEngineEnvironment(t);
    h.model.parameters = { gpuLayers: -2, threads: 1.5, batchSize: 0, microBatchSize: "invalid", flashAttention: "auto", kvCacheType: "auto", loadMode: "auto" };
    await h.service.ensureEngine(h.model);
    assert.equal(arg(h.launches[0], "--ctx-size"), "8192");
    assert.deepEqual(h.launches[0].args, ["--host", "127.0.0.1", "--port", "8080", "--model", h.model.path, "--ctx-size", "8192"]);
  });

  test("invalid context windows fail validation before process launch", async t => {
    const h = createLocalEngineEnvironment(t);
    for (const contextWindow of [0, -1, 1.5, 1000001, "4096"]) {
      await assert.rejects(h.service.ensureEngine({ ...h.model, parameters: { contextWindow } }), /inteiro entre/);
    }
    assert.equal(h.launches.length, 0);
  });

  test("a ready engine is reused for the same model, engine type and executable", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    const probes = h.requests.length;
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches.length, 1);
    assert.equal(h.requests.length, probes);
    assert.equal(h.launches[0].child.kills.length, 0);
  });

  test("concurrent ensure calls start one process and both await readiness", async t => {
    const h = createLocalEngineEnvironment(t);
    const first = h.service.ensureEngine(h.model);
    const second = h.service.ensureEngine(h.model);
    const settled = Promise.allSettled([first, second]);
    await until(() => h.statuses.some(message => message.includes("Engine local pronta")));
    await advance(t, 500);
    const results = await settled;
    assert.deepEqual(results.map(result => result.status), ["fulfilled", "fulfilled"]);
    assert.equal(h.launches.length, 1);
  });

  test("an ensure call during startup waits for the existing process to become healthy", async t => {
    const h = createLocalEngineEnvironment(t);
    const health = deferred();
    h.respond = () => health.promise;
    const first = h.service.ensureEngine(h.model);
    await until(() => h.requests.length === 1);
    let settled = false;
    const second = h.service.ensureEngine(h.model).then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    const returnedBeforeReady = settled;
    health.resolve(new Response("{}"));
    await Promise.all([first, second]);
    assert.equal(returnedBeforeReady, false);
    assert.equal(h.launches.length, 1);
  });

  test("concurrent startup failures reach all callers and a fresh request can retry", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = () => new Response("{}", { status: 503 });
    const results = Promise.allSettled([h.service.ensureEngine(h.model), h.service.ensureEngine(h.model)]);
    await until(() => h.requests.length >= 2);
    h.launches[0].child.emit("error", new Error("ENOENT: failed to launch"));
    await advance(t, 500);
    const settled = await results;
    assert.deepEqual(settled.map(result => result.status), ["rejected", "rejected"]);
    assert.ok(settled.every(result => /ENOENT/.test(result.reason.message)));
    assert.equal(h.launches.length, 1);
    assert.equal(h.service.isRunning(), false);
    h.respond = () => new Response("{}");
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches.length, 2);
  });

  test("a different model requested during startup waits before replacing the first engine", async t => {
    const h = createLocalEngineEnvironment(t);
    const health = deferred();
    h.respond = () => health.promise;
    const first = h.service.ensureEngine(h.model);
    await until(() => h.requests.length === 1);
    const second = h.service.ensureEngine({ ...h.model, id: "next", name: "Next" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.launches.length, 1);
    assert.equal(h.launches[0].child.kills.length, 0);
    health.resolve(new Response("{}"));
    await first;
    await until(() => h.launches[0].child.kills.length === 1);
    h.respond = () => new Response("{}");
    await advance(t, 700);
    await second;
    assert.equal(h.launches.length, 2);
    assert.equal(h.service.isRunning(), true);
    assert.match(h.statuses.at(-1), /pronta: Next/);
  });

  test("switching models unloads the old process before starting another", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    const next = { ...h.model, id: "next", name: "Next" };
    const running = h.service.ensureEngine(next);
    await until(() => h.launches[0].child.kills.length === 1);
    assert.equal(h.launches.length, 1);
    await advance(t, 700);
    await running;
    assert.equal(h.launches.length, 2);
    assert.ok(h.statuses.some(message => message.includes("Trocando a engine")));
  });

  test("changing engine type restarts even when the model id stays the same", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    h.settings({ engineType: "cuda" });
    const cuda = h.install("cuda");
    const running = h.service.ensureEngine(h.model);
    await until(() => h.launches[0].child.kills.length > 0);
    await advance(t, 700);
    await running;
    assert.equal(h.launches[1].command, cuda);
  });

  test("changing the configured executable reloads the same model with the new binary", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    const executable = h.write(`replacement/${executableName}`, "fixture");
    h.model.custom.llamaServerPath = executable;
    const running = h.service.ensureEngine(h.model);
    await until(() => h.launches[0].child.kills.length > 0);
    await advance(t, 700);
    await running;
    assert.equal(h.launches[1].command, executable);
  });

  test("explicit restart applies updated parameters and emits progress for parameter changes", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    h.model.parameters.contextWindow = 16384;
    const restarted = h.service.restartEngine(h.model, { reason: "parameter-update" });
    assert.equal(h.service.isRunning(), false);
    await advance(t, 700);
    await restarted;
    assert.equal(h.launches.length, 2);
    assert.equal(arg(h.launches[1], "--ctx-size"), "16384");
    assert.ok(h.statuses.some(message => message.includes("Aplicando novos parâmetros")));
  });

  test("readiness falls back to /v1/models when /health is unavailable", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = request => new Response("{}", { status: request.url.endsWith("/health") ? 404 : 200 });
    await h.service.ensureEngine(h.model);
    assert.deepEqual(h.requests.map(request => request.url), ["http://127.0.0.1:8080/health", "http://127.0.0.1:8080/v1/models"]);
    assert.ok(h.requests.every(request => request.signal instanceof AbortSignal));
  });

  test("probe connection errors are retried until the engine becomes ready", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = () => { throw new TypeError("Connection refused"); };
    const running = h.service.ensureEngine(h.model);
    await until(() => h.requests.length === 2);
    h.respond = () => new Response("{}");
    await advance(t, 500);
    await running;
    assert.equal(h.launches.length, 1);
    assert.equal(h.service.isRunning(), true);
  });

  test("startup timeout rejects and stops the process, allowing a later retry", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = () => new Response("{}", { status: 503 });
    const running = h.service.ensureEngine(h.model);
    const rejected = assert.rejects(running, /não ficou pronta a tempo/);
    await until(() => h.requests.length === 2);
    await advance(t, 30000);
    await rejected;
    assert.equal(h.service.isRunning(), false);
    assert.deepEqual(h.launches[0].child.kills, [undefined]);
    h.respond = () => new Response("{}");
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches.length, 2);
  });

  test("process startup errors retain actionable details and reset running state", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = () => new Response("{}", { status: 503 });
    const running = h.service.ensureEngine(h.model);
    const rejected = assert.rejects(running, /Não foi possível iniciar.*EACCES.*permissões/);
    await until(() => h.requests.length === 2);
    h.launches[0].child.emit("error", new Error("EACCES: permission denied"));
    await advance(t, 500);
    await rejected;
    assert.equal(h.service.isRunning(), false);
  });

  test("process closure retains stderr diagnostics after streams have drained", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = () => new Response("{}", { status: 503 });
    const running = h.service.ensureEngine(h.model);
    const rejected = assert.rejects(running, /código 1.*fatal: model not found/);
    await until(() => h.requests.length === 2);
    const child = h.launches[0].child;
    child.stdout.emit("data", Buffer.from("Loading model\n"));
    child.stderr.emit("data", Buffer.from("\u001b[31mfatal: model not found\u001b[0m\n"));
    child.exitCode = 1;
    child.emit("close", 1, null);
    await advance(t, 500);
    await rejected;
    assert.equal(h.service.isRunning(), false);
  });

  test("a process that exits during a successful probe is not reported as ready", async t => {
    const h = createLocalEngineEnvironment(t);
    const health = deferred();
    h.respond = () => health.promise;
    const running = h.service.ensureEngine(h.model);
    const rejected = assert.rejects(running, /encerrou.*SIGTERM/);
    await until(() => h.requests.length === 1);
    const child = h.launches[0].child;
    child.signalCode = "SIGTERM";
    child.emit("close", null, "SIGTERM");
    health.resolve(new Response("{}"));
    await new Promise(resolve => setImmediate(resolve));
    await advance(t, 500);
    await rejected;
    assert.equal(h.statuses.some(message => message.includes("Engine local pronta")), false);
  });

  test("stopping during startup rejects the pending ensure without leaving a running process", async t => {
    const h = createLocalEngineEnvironment(t);
    h.respond = () => new Response("{}", { status: 503 });
    const running = h.service.ensureEngine(h.model);
    const rejected = assert.rejects(running, /encerrou antes de ficar pronta/);
    await until(() => h.requests.length === 2);
    h.service.stopEngine();
    await advance(t, 500);
    await rejected;
    assert.equal(h.service.isRunning(), false);
    assert.equal(h.launches.length, 1);
  });

  test("late events from a stopped process cannot clear a replacement engine", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    const old = h.launches[0].child;
    h.service.stopEngine();
    await h.service.ensureEngine({ ...h.model, id: "next" });
    old.emit("error", new Error("Old process failed"));
    old.emit("close", 1, null);
    assert.equal(h.service.isRunning(), true);
    assert.equal(h.launches[1].child.kills.length, 0);
  });

  test("stop is idempotent and normal stopping sends one default termination signal", async t => {
    const h = createLocalEngineEnvironment(t);
    h.service.stopEngine();
    await h.service.ensureEngine(h.model);
    h.service.stopEngine();
    h.service.stopEngine();
    assert.equal(h.service.isRunning(), false);
    assert.deepEqual(h.launches[0].child.kills, [undefined]);
    assert.equal(h.terminations.length, 0);
  });

  test("forced stopping terminates the process tree on Windows and uses SIGKILL elsewhere", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    const child = h.launches[0].child;
    h.service.stopEngine({ force: true });
    assert.equal(h.service.isRunning(), false);
    if (process.platform === "win32") {
      assert.deepEqual(h.terminations, [{ command: "taskkill", args: ["/PID", String(child.pid), "/T", "/F"], options: { windowsHide: true } }]);
      assert.deepEqual(child.kills, []);
    } else {
      assert.deepEqual(child.kills, ["SIGKILL"]);
    }
  });

  test("failed process-tree termination falls back to killing the child", async t => {
    const h = createLocalEngineEnvironment(t);
    h.killResult = { status: 1, stderr: Buffer.from("Access denied") };
    await h.service.ensureEngine(h.model);
    h.service.stopEngine({ force: true });
    assert.deepEqual(h.launches[0].child.kills, ["SIGKILL"]);
    assert.equal(h.service.isRunning(), false);
  });

  test("a process-tree termination command error also falls back to SIGKILL", async t => {
    const h = createLocalEngineEnvironment(t);
    h.killResult = { error: new Error("taskkill unavailable"), status: null };
    await h.service.ensureEngine(h.model);
    h.service.stopEngine({ force: true });
    assert.deepEqual(h.launches[0].child.kills, ["SIGKILL"]);
    assert.equal(h.service.isRunning(), false);
  });

  test("forced stop without a pid still sends SIGKILL", async t => {
    const h = createLocalEngineEnvironment(t);
    await h.service.ensureEngine(h.model);
    h.launches[0].child.pid = undefined;
    h.service.stopEngine({ force: true });
    assert.deepEqual(h.launches[0].child.kills, ["SIGKILL"]);
    assert.equal(h.terminations.length, 0);
  });

  test("synchronous process-launch failure leaves state stopped and can be retried", async t => {
    const h = createLocalEngineEnvironment(t);
    h.spawnError = new Error("Spawn failed");
    await assert.rejects(h.service.ensureEngine(h.model), /Spawn failed/);
    assert.equal(h.service.isRunning(), false);
    h.spawnError = undefined;
    await h.service.ensureEngine(h.model);
    assert.equal(h.launches.length, 1);
  });

  test("status callbacks are awaited before launch", async t => {
    const h = createLocalEngineEnvironment(t);
    const status = deferred();
    h.service.onStatus(() => status.promise);
    const running = h.service.ensureEngine(h.model);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.launches.length, 0);
    status.resolve();
    await running;
    assert.equal(h.launches.length, 1);
  });
});
