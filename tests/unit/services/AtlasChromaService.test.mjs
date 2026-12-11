import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { createChromaServiceEnvironment } from "../../helpers/chroma-service-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

async function advance(t, ms) {
  t.mock.timers.tick(ms);
  await new Promise(resolve => setImmediate(resolve));
}
const observe = promise => promise.then(value => ({ value }), error => ({ error }));

describe("AtlasChromaService", () => {
  test("status reports availability and global storage without starting the runtime", t => {
    const h = createChromaServiceEnvironment(t);
    assert.deepEqual(h.service.getStatus(), { available: true, running: false, host: "127.0.0.1", port: null, dataPath: path.join(h.storage, "rag", "chroma"), errorMessage: undefined });
    assert.equal(h.launches.length, 0);
    assert.equal(h.servers.length, 0);
  });

  test("a missing native binding fails before allocating a port or spawning a runner", async t => {
    const h = createChromaServiceEnvironment(t);
    fs.unlinkSync(h.binding);
    assert.equal(h.service.getStatus().available, false);
    await assert.rejects(h.service.ensureReady(), /Runtime ChromaDB não encontrado/);
    assert.equal(h.launches.length, 0);
    assert.equal(h.servers.length, 0);
    assert.match(h.service.getStatus().errorMessage, /Runtime ChromaDB/);
  });

  test("the native package is a fallback when the bundled binding is absent", async t => {
    const h = createChromaServiceEnvironment(t);
    fs.unlinkSync(h.binding);
    h.packageBinding = h.write("native-package/chromadb-binding.node", "Fixture");
    await h.service.ensureReady();
    assert.equal(h.launches[0].options.env.ATLAS_CHROMA_BINDING, h.packageBinding);
    assert.ok(h.resolutions.some(name => name.startsWith("chromadb-js-bindings-")));
  });

  test("a bundled binding takes precedence over the native package", async t => {
    const h = createChromaServiceEnvironment(t);
    h.packageBinding = "unused package path";
    await h.service.ensureReady();
    assert.equal(h.launches[0].options.env.ATLAS_CHROMA_BINDING, h.binding);
    assert.equal(h.resolutions.length, 0);
  });

  test("a missing launcher fails before allocating a port", async t => {
    const h = createChromaServiceEnvironment(t);
    fs.unlinkSync(h.runner);
    await assert.rejects(h.service.ensureReady(), /Launcher do ChromaDB não encontrado/);
    assert.equal(h.servers.length, 0);
    assert.equal(h.launches.length, 0);
  });

  test("startup reserves a local port and launches the runner with an isolated data path", async t => {
    const h = createChromaServiceEnvironment(t);
    const client = await h.service.ensureReady();
    const launch = h.launches[0];
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, [h.runner, "run", "--host", "127.0.0.1", "--port", "32123", "--path", path.join(h.storage, "rag", "chroma")]);
    assert.equal(launch.options.cwd, path.dirname(h.runner));
    assert.equal(launch.options.windowsHide, true);
    assert.equal(launch.options.env.ATLAS_CHROMA_BINDING, h.binding);
    assert.equal(launch.options.env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(launch.options.env.CHROMADB_VERSION, "bundled");
    const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === "path");
    assert.equal(launch.options.env[pathKey], process.env[pathKey]);
    assert.deepEqual(h.servers[0].binding, { port: 0, host: "127.0.0.1" });
    assert.equal(h.servers[0].unrefs, 1);
    assert.equal(h.servers[0].closed, 1);
    assert.deepEqual(client.options, { host: "127.0.0.1", port: 32123, ssl: false });
    assert.equal(fs.existsSync(path.join(h.storage, "rag", "chroma")), true);
    assert.equal(h.service.getStatus().running, true);
    assert.equal(h.service.getStatus().port, 32123);
  });

  test("ready runtimes reuse their client without probing or spawning again", async t => {
    const h = createChromaServiceEnvironment(t);
    const first = await h.service.ensureReady();
    const probes = h.heartbeats.length;
    assert.equal(await h.service.ensureReady(), first);
    assert.equal(h.heartbeats.length, probes);
    assert.equal(h.launches.length, 1);
  });

  test("concurrent callers share one process and cannot receive a client before readiness", async t => {
    const h = createChromaServiceEnvironment(t);
    const health = deferred();
    h.heartbeat = () => health.promise;
    let completed = 0;
    const calls = [h.service.ensureReady(), h.service.ensureReady(), h.service.ensureReady()].map(promise => promise.then(client => { completed++; return client; }));
    await until(() => h.heartbeats.length === 1);
    assert.equal(h.launches.length, 1);
    assert.equal(h.service.getStatus().running, false);
    assert.equal(completed, 0);
    health.resolve(1);
    const clients = await Promise.all(calls);
    assert.ok(clients.every(client => client === clients[0]));
    assert.equal(h.service.getStatus().running, true);
  });

  test("port binding errors propagate and allow a fresh startup attempt", async t => {
    const h = createChromaServiceEnvironment(t);
    h.listenError = new Error("EADDRINUSE");
    await assert.rejects(h.service.ensureReady(), /EADDRINUSE/);
    assert.equal(h.launches.length, 0);
    assert.equal(h.service.getStatus().port, null);
    h.listenError = undefined;
    await h.service.ensureReady();
    assert.equal(h.launches.length, 1);
  });

  for (const address of [null, "socket path"]) {
    test(`invalid reserved addresses fail and close the temporary listener (${address})`, async t => {
      const h = createChromaServiceEnvironment(t);
      h.address = address;
      await assert.rejects(h.service.ensureReady(), /Não foi possível reservar uma porta/);
      assert.equal(h.servers[0].closed, 1);
      assert.equal(h.launches.length, 0);
    });
  }

  test("a reservation close error prevents process startup", async t => {
    const h = createChromaServiceEnvironment(t);
    h.closeError = new Error("Failed to release reserved port");
    await assert.rejects(h.service.ensureReady(), /Failed to release/);
    assert.equal(h.launches.length, 0);
    assert.equal(h.service.getStatus().port, null);
  });

  test("a synchronous spawn failure clears the reserved runtime state", async t => {
    const h = createChromaServiceEnvironment(t);
    h.spawnError = new Error("Spawn failed");
    await assert.rejects(h.service.ensureReady(), /Spawn failed/);
    assert.equal(h.service.getStatus().running, false);
    assert.equal(h.service.getStatus().port, null);
    h.spawnError = undefined;
    await h.service.ensureReady();
    assert.equal(h.launches.length, 1);
  });

  test("client-construction failures terminate the already spawned process", async t => {
    const h = createChromaServiceEnvironment(t);
    h.clientError = new Error("Invalid client setup");
    await assert.rejects(h.service.ensureReady(), /Invalid client setup/);
    assert.deepEqual(h.launches[0].child.kills, [undefined]);
    assert.equal(h.service.getStatus().port, null);
    h.clientError = undefined;
    await h.service.ensureReady();
    assert.equal(h.launches.length, 2);
  });

  test("failed heartbeats are retried and a successful probe publishes the client", async t => {
    const h = createChromaServiceEnvironment(t);
    h.heartbeat = async () => { throw new Error("Not ready"); };
    const running = h.service.ensureReady();
    await until(() => h.heartbeats.length === 1);
    h.heartbeat = async () => 1;
    await advance(t, 400);
    assert.equal(await running, h.clients[0]);
    assert.equal(h.launches.length, 1);
  });

  test("readiness timeout kills the process, preserves the error and permits retry", async t => {
    const h = createChromaServiceEnvironment(t);
    h.heartbeat = async () => { throw new Error("Not ready"); };
    const running = h.service.ensureReady();
    const rejected = assert.rejects(running, /30 segundos/);
    await until(() => h.heartbeats.length === 1);
    await advance(t, 30000);
    await rejected;
    assert.equal(h.service.getStatus().running, false);
    assert.equal(h.service.getStatus().port, null);
    assert.match(h.service.getStatus().errorMessage, /30 segundos/);
    assert.deepEqual(h.launches[0].child.kills, [undefined]);
    h.heartbeat = async () => 1;
    await h.service.ensureReady();
    assert.equal(h.service.getStatus().errorMessage, undefined);
  });

  test("a blocked heartbeat cannot exceed the overall startup deadline", async t => {
    const h = createChromaServiceEnvironment(t);
    const health = deferred();
    h.heartbeat = () => health.promise;
    let outcome;
    const running = observe(h.service.ensureReady()).then(result => { outcome = result; });
    await until(() => h.heartbeats.length === 1);
    await advance(t, 30000);
    const deadlineError = outcome?.error;
    health.resolve(1);
    await running;
    assert.match(deadlineError?.message ?? "", /30 segundos/);
    assert.equal(h.service.getStatus().running, false);
  });

  test("spawn errors reach all concurrent callers with actionable diagnostics", async t => {
    const h = createChromaServiceEnvironment(t);
    h.heartbeat = async () => { throw new Error("Not ready"); };
    const running = Promise.allSettled([h.service.ensureReady(), h.service.ensureReady()]);
    await until(() => h.heartbeats.length === 1);
    h.launches[0].child.emit("error", new Error("EACCES: permission denied"));
    await advance(t, 400);
    const results = await running;
    assert.ok(results.every(result => result.status === "rejected" && /EACCES.*permissões/.test(result.reason.message)));
    assert.equal(h.launches.length, 1);
    assert.equal(h.service.getStatus().running, false);
    assert.equal(h.service.getStatus().port, null);
  });

  for (const event of ["error", "close"]) {
    test(`a process ${event} interrupts even a blocked heartbeat and preserves its diagnostics`, async t => {
      const h = createChromaServiceEnvironment(t);
      const health = deferred();
      h.heartbeat = () => health.promise;
      let outcome;
      const running = observe(h.service.ensureReady()).then(result => { outcome = result; });
      await until(() => h.heartbeats.length === 1);
      const child = h.launches[0].child;
      if (event === "error") { child.emit("error", new Error("EACCES: permission denied")); }
      else {
        child.stderr.emit("data", Buffer.from("fatal: runtime failed\n"));
        child.emit("close", 1, null);
      }
      await new Promise(resolve => setImmediate(resolve));
      const immediateError = outcome?.error;
      health.resolve(1);
      await running;
      assert.match(immediateError?.message ?? "", event === "error" ? /EACCES/ : /fatal: runtime failed/);
      assert.equal(h.service.getStatus().running, false);
      assert.equal(child.listenerCount("error"), 1);
      assert.equal(child.listenerCount("close"), 1);
    });
  }

  test("close diagnostics retain stderr output and remove terminal control characters", async t => {
    const h = createChromaServiceEnvironment(t);
    h.heartbeat = async () => { throw new Error("Not ready"); };
    const running = h.service.ensureReady();
    const rejected = assert.rejects(running, /código 1.*GLIBC_2\.39.*runtime próprio/s);
    await until(() => h.heartbeats.length === 1);
    const child = h.launches[0].child;
    child.stdout.emit("data", Buffer.from("Loading runtime\n"));
    child.stderr.emit("data", Buffer.from("\u001b[31mversion GLIBC_2.39 not found\u001b[0m\n"));
    child.exitCode = 1;
    child.emit("close", 1, null);
    await advance(t, 400);
    await rejected;
    assert.equal(h.service.getStatus().errorMessage.includes("\u001b"), false);
  });

  test("a process that closes during a successful heartbeat is never published as ready", async t => {
    const h = createChromaServiceEnvironment(t);
    const health = deferred();
    h.heartbeat = () => health.promise;
    const running = h.service.ensureReady();
    const rejected = assert.rejects(running, /sinal SIGTERM/);
    await until(() => h.heartbeats.length === 1);
    const child = h.launches[0].child;
    child.signalCode = "SIGTERM";
    child.emit("close", null, "SIGTERM");
    health.resolve(1);
    await rejected;
    assert.equal(h.service.getStatus().running, false);
  });

  test("normal stop is idempotent and clears the client, port and errors", async t => {
    const h = createChromaServiceEnvironment(t);
    h.service.stop();
    await h.service.ensureReady();
    h.service.stop();
    h.service.stop();
    assert.deepEqual(h.launches[0].child.kills, [undefined]);
    assert.equal(h.service.getStatus().running, false);
    assert.equal(h.service.getStatus().port, null);
    assert.equal(h.service.getStatus().errorMessage, undefined);
  });

  test("stopping while the port is being allocated cannot resurrect a runtime", async t => {
    const h = createChromaServiceEnvironment(t);
    h.deferPort = true;
    const running = observe(h.service.ensureReady());
    await until(() => h.servers.length === 1);
    h.service.stop();
    h.servers[0].ready();
    const result = await running;
    assert.ok(result.error, "A stopped startup must reject");
    assert.equal(h.launches.length, 0);
    assert.equal(h.service.getStatus().port, null);
  });

  test("stopping during a heartbeat rejects startup and allows another attempt", async t => {
    const h = createChromaServiceEnvironment(t);
    const health = deferred();
    h.heartbeat = () => health.promise;
    const running = h.service.ensureReady();
    const rejected = assert.rejects(running, /encerrou|cancelad/);
    await until(() => h.heartbeats.length === 1);
    h.service.stop();
    health.resolve(1);
    await rejected;
    h.heartbeat = async () => 1;
    await h.service.ensureReady();
    assert.equal(h.launches.length, 2);
  });

  test("a new startup after stop is independent of an older port reservation", async t => {
    const h = createChromaServiceEnvironment(t);
    h.deferPort = true;
    const old = observe(h.service.ensureReady());
    await until(() => h.servers.length === 1);
    h.service.stop();
    h.deferPort = false;
    const fresh = observe(h.service.ensureReady());
    await new Promise(resolve => setImmediate(resolve));
    h.servers[0].ready();
    const [previous, current] = await Promise.all([old, fresh]);
    assert.ok(previous.error, "The canceled startup must stay canceled");
    assert.ok(current.value, "The new startup must receive a ready client");
    assert.equal(h.launches.length, 1);
    assert.equal(h.service.getStatus().running, true);
    assert.equal(await h.service.ensureReady(), current.value);
  });

  test("old process events cannot clear a replacement client or its status", async t => {
    const h = createChromaServiceEnvironment(t);
    await h.service.ensureReady();
    const old = h.launches[0].child;
    h.service.stop();
    const replacement = await h.service.ensureReady();
    old.emit("error", new Error("Old process error"));
    old.emit("close", 1, null);
    assert.equal(h.service.getStatus().running, true);
    assert.equal(h.service.getStatus().errorMessage, undefined);
    assert.equal(await h.service.ensureReady(), replacement);
  });

  test("unexpected closure of a ready process invalidates the cached client", async t => {
    const h = createChromaServiceEnvironment(t);
    const first = await h.service.ensureReady();
    h.launches[0].child.emit("close", 1, null);
    assert.equal(h.service.getStatus().running, false);
    assert.match(h.service.getStatus().errorMessage, /código 1/);
    assert.notEqual(await h.service.ensureReady(), first);
    assert.equal(h.launches.length, 2);
  });
});
