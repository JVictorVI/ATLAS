import fs from "node:fs";
import os from "node:os";
import childProcess from "node:child_process";
import * as path from "node:path";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasEngineDownloadService.ts");
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
export const engineExecutable = process.platform === "win32" ? "llama-server.exe" : "llama-server";
export function engineAssetName(type, tag = "b2") {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  if (process.platform === "win32") { return `llama-${tag}-bin-win-${type === "cpu" ? `cpu-${arch}` : type === "cuda" ? "cuda-13.1-x64" : "vulkan-x64"}.zip`; }
  if (process.platform === "darwin") { return `llama-${tag}-bin-macos-${arch}.tar.gz`; }
  return `llama-${tag}-bin-ubuntu-${type === "cpu" ? arch : type === "cuda" ? "cuda-13.1-x64" : `vulkan-${arch}`}.tar.gz`;
}

export function createEngineDownloadEnvironment(t) {
  const h = createStorageEnvironment(t);
  Object.assign(h, {
    config: new AtlasConfigDefaults().createDefaultConfig(),
    hardware: { gpuVendor: "nvidia", gpuVramBytes: 4 * 1024 ** 3 },
    requests: [], extractions: [], saves: [], statuses: [], hardwareReads: 0,
    archives: new Map(), extractError: undefined,
  });
  const temporary = path.join(h.root, "temporary");
  fs.mkdirSync(temporary);
  h.checked = target => {
    const resolved = path.resolve(target);
    if (!resolved.startsWith(h.root + path.sep)) { throw new Error("File operation outside the test directory"); }
    return resolved;
  };
  h.put = (target, content) => {
    target = h.checked(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  };
  t.mock.method(os, "tmpdir", () => temporary);
  t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    h.extractions.push({ command, args, options });
    if (h.extractError) { throw h.extractError; }
    let archive;
    let destination;
    if (command === "powershell.exe") {
      const match = args.at(-1).match(/^Expand-Archive -LiteralPath '((?:''|[^'])*)' -DestinationPath '((?:''|[^'])*)' -Force$/);
      if (!match) { throw new Error("Unexpected extraction command"); }
      archive = match[1].replaceAll("''", "'");
      destination = match[2].replaceAll("''", "'");
    } else if (command === "tar" || command === "unzip") { archive = args[1]; destination = args[3]; }
    else { throw new Error(`Unexpected process: ${command}`); }
    const contents = JSON.parse(fs.readFileSync(h.checked(archive), "utf8"));
    for (const [name, content] of Object.entries(contents)) {
      const target = path.resolve(destination, name);
      if (!target.startsWith(path.resolve(destination) + path.sep)) { throw new Error("Unsafe archive fixture"); }
      h.put(target, content);
    }
    h.afterExtract?.();
    return Buffer.alloc(0);
  });
  h.asset = (type, tag = "b2", contents) => {
    const name = engineAssetName(type, tag);
    const url = `https://downloads.example.test/${name}`;
    h.archives.set(url, contents ?? {
      [`package/bin/${engineExecutable}`]: `engine ${tag}`,
      "package/bin/lib/companion.dat": "dependency",
      ...(type === "cuda" ? { "package/bin/cudart64_13.dll": "CUDA runtime" } : {}),
    });
    return { name, browser_download_url: url };
  };
  h.releases = [{ tag_name: "b2", assets: [h.asset("cpu"), h.asset("cuda"), h.asset("vulkan")] }];
  h.respond = request => {
    if (request.url.startsWith("https://api.github.com/")) { return new Response(JSON.stringify(h.releases)); }
    if (h.archives.has(request.url)) { return new Response(JSON.stringify(h.archives.get(request.url))); }
    throw new Error(`Unexpected HTTP request: ${request.url}`);
  };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const request = { url: String(url), signal: options.signal, headers: new Headers(options.headers) };
    h.requests.push(request);
    if (request.signal?.aborted) { throw Object.assign(new Error("Canceled"), { name: "AbortError" }); }
    return h.respond(request);
  });
  const { AtlasEngineDownloadService } = load({});
  h.service = new AtlasEngineDownloadService(h.context, {
    getConfig: () => structuredClone(h.config),
    saveConfig: value => { h.config = structuredClone(value); h.saves.push(value); },
  }, { getHardwareInfo: async () => { h.hardwareReads++; return h.hardware; } });
  h.settings = changes => { Object.assign(h.config.custom.localEngine, changes); };
  h.folder = type => path.join(h.service.getEnginesDir(), h.service.getEngineFolder(type));
  h.install = (type = "cpu", tag = "b1") => {
    h.put(path.join(h.folder(type), engineExecutable), `engine ${tag}`);
    if (type === "cuda") { h.put(path.join(h.folder(type), "cudart64_13.dll"), "CUDA runtime"); }
    h.put(path.join(h.folder(type), "atlas-engine-install.json"), JSON.stringify({ schemaVersion: 1, engineType: type, releaseTag: tag, assetName: engineAssetName(type, tag), installedAt: "2025-01-01T00:00:00.000Z" }));
    return h.folder(type);
  };
  h.pending = () => [
    ...fs.readdirSync(temporary),
    ...(fs.existsSync(h.service.getEnginesDir()) ? fs.readdirSync(h.service.getEnginesDir()).filter(name => name.startsWith(".atlas-engine-")) : []),
  ];
  h.status = message => { h.statuses.push(message); };
  return h;
}
