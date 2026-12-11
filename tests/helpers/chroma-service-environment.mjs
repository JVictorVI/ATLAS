import childProcess from "node:child_process";
import net from "node:net";
import { EventEmitter } from "node:events";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasChromaService.ts", { mockImports: ["chromadb"] });

export function createChromaServiceEnvironment(t) {
  const h = createStorageEnvironment(t);
  Object.assign(h, {
    launches: [], clients: [], heartbeats: [], servers: [], resolutions: [],
    address: { address: "127.0.0.1", port: 32123, family: "IPv4" },
    heartbeat: async () => 1,
  });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1700000000000 });
  t.mock.method(net, "createServer", () => {
    const server = new EventEmitter();
    server.unrefs = 0;
    server.closed = 0;
    server.unref = () => { server.unrefs++; };
    server.address = () => h.address;
    server.listen = (port, host, ready) => {
      server.binding = { port, host };
      server.ready = () => h.listenError ? server.emit("error", h.listenError) : ready();
      if (!h.deferPort) { queueMicrotask(server.ready); }
      return server;
    };
    server.close = callback => { server.closed++; if (callback) { queueMicrotask(() => callback(h.closeError)); } };
    h.servers.push(server);
    return server;
  });
  t.mock.method(childProcess, "spawn", (command, args, options) => {
    if (h.spawnError) { throw h.spawnError; }
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.kills = [];
    child.kill = signal => { child.kills.push(signal); return true; };
    h.launches.push({ command, args, options, child });
    return child;
  });
  for (const level of ["log", "warn"]) { t.mock.method(console, level, () => {}); }
  // Guard against unexpected network calls if a runtime boundary is missed.
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected network request in Chroma unit test"); });
  const ChromaClient = class {
    constructor(options) {
      if (h.clientError) { throw h.clientError; }
      this.options = options;
      h.clients.push(this);
    }
    heartbeat() { h.heartbeats.push(this); return h.heartbeat(this); }
  };
  const { AtlasChromaService } = load({}, {
    imports: { chromadb: { ChromaClient } },
    resolve(id) {
      h.resolutions.push(id);
      if (h.packageBinding) { return h.packageBinding; }
      throw new Error(`Test native package unavailable: ${id}`);
    },
  });
  h.binding = h.write(`extension/resources/chroma/${process.platform}-${process.arch}/chromadb-binding.node`, "Native fixture");
  h.runner = h.write("extension/resources/chroma/chroma-runner.cjs", "Runner fixture");
  h.write("extension/resources/linux-runtime/launch.cjs", "exports.getNativeLaunch = (command, args) => ({command, args});");
  h.service = new AtlasChromaService(h.context);
  return h;
}
