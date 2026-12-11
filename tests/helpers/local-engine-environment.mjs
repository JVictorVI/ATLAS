import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasLocalEngineService.ts");
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
export const executableName = process.platform === "win32" ? "llama-server.exe" : "llama-server";

function fakeChild(pid) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.kills = [];
  child.kill = signal => { child.kills.push(signal); return true; };
  return child;
}

// Files are real temporary fixtures; process launch, termination and HTTP are simulated.
export function createLocalEngineEnvironment(t) {
  const h = createStorageEnvironment(t);
  h.config = new AtlasConfigDefaults().createDefaultConfig();
  h.model = {
    id: "test-model", name: "Test model", enabled: true,
    path: h.write("models/test model.gguf", "GGUF fixture"),
    parameters: { contextWindow: 4096 }, custom: {},
  };
  h.launches = [];
  h.requests = [];
  h.terminations = [];
  h.statuses = [];
  h.respond = () => new Response("{}");
  h.spawnError = undefined;
  h.killResult = { status: 0, stderr: Buffer.alloc(0) };
  h.configManager = { getConfig: () => h.config };
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1700000000000 });
  t.mock.method(childProcess, "spawn", (command, args, options) => {
    if (h.spawnError) { throw h.spawnError; }
    const child = fakeChild(10000 + h.launches.length);
    h.launches.push({ command, args: [...args], options, child });
    return child;
  });
  t.mock.method(childProcess, "spawnSync", (command, args, options) => {
    h.terminations.push({ command, args, options });
    return h.killResult;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const request = { url: String(url), signal: options?.signal };
    h.requests.push(request);
    return h.respond(request);
  });
  for (const level of ["log", "info", "warn"]) { t.mock.method(console, level, () => {}); }
  // A Linux host still tests the service without needing the packaged native runtime.
  h.write("extension/resources/linux-runtime/launch.cjs", "exports.getNativeLaunch = (command, args) => ({command, args});");
  const { AtlasLocalEngineService } = load({});
  h.service = new AtlasLocalEngineService(h.context, h.configManager);
  h.service.onStatus(message => { h.statuses.push(message); });
  h.install = (type = "cpu") => h.write(path.join("storage", "engine", type === "cpu" ? "llama.cpp" : `llama.cpp-${type}`, executableName), "Engine fixture");
  h.settings = changes => { Object.assign(h.config.custom.localEngine, changes); };
  return h;
}
