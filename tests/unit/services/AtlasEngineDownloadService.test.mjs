import assert from "node:assert/strict";
import { describe, test } from "node:test";
import fs from "node:fs";
import * as path from "node:path";
import { createEngineDownloadEnvironment, engineExecutable, engineAssetName } from "../../helpers/engine-download-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

const installedContent = (h, type = "cpu") => fs.readFileSync(path.join(h.folder(type), engineExecutable), "utf8");

describe("AtlasEngineDownloadService", () => {
  test("directory, engine type and managed folder names follow configuration with safe defaults", t => {
    const h = createEngineDownloadEnvironment(t);
    assert.equal(h.service.getEnginesDir(), path.join(h.storage, "engine"));
    assert.equal(h.service.getEngineType(), "cpu");
    assert.deepEqual(["cpu", "cuda", "vulkan"].map(type => h.service.getEngineFolder(type)), ["llama.cpp", "llama.cpp-cuda", "llama.cpp-vulkan"]);
    h.settings({ enginesDir: ` ${path.join(h.root, "custom engines")} `, engineType: "vulkan" });
    assert.equal(h.service.getEnginesDir(), path.join(h.root, "custom engines"));
    assert.equal(h.service.getEngineType(), "vulkan");
    h.settings({ engineType: "unknown" });
    assert.equal(h.service.getEngineType(), "cpu");
  });

  test("custom executables are detected only for their configured engine type", t => {
    const h = createEngineDownloadEnvironment(t);
    const custom = h.write(`custom/${engineExecutable}`, "custom engine");
    h.settings({ engineType: "vulkan", llamaServerPath: ` ${custom} ` });
    assert.equal(h.service.isEngineDownloaded(), true);
    assert.equal(h.service.isEngineDownloaded("cpu"), false);
    assert.equal(h.service.isManagedEngineDownloaded("vulkan"), false);
    assert.equal(h.service.isAnyEngineDownloaded(), true);
  });

  test("managed runtime detection requires an executable and CUDA runtime on Windows", t => {
    const h = createEngineDownloadEnvironment(t);
    assert.equal(h.service.isAnyEngineDownloaded(), false);
    h.install("cpu");
    assert.equal(h.service.isManagedEngineDownloaded("cpu"), true);
    h.put(path.join(h.folder("cuda"), engineExecutable), "CUDA engine");
    assert.equal(h.service.isManagedEngineDownloaded("cuda"), process.platform !== "win32");
    h.put(path.join(h.folder("cuda"), "cublas64_13.dll"), "CUDA runtime");
    assert.equal(h.service.isManagedEngineDownloaded("cuda"), true);
  });

  test("legacy install manifests migrate to a single registry without losing versions", t => {
    const h = createEngineDownloadEnvironment(t);
    h.install("cpu");
    h.install("vulkan", "b0");
    const info = h.service.getEngineInstallInfo();
    assert.equal(info.cpu.releaseTag, "b1");
    assert.equal(info.vulkan.releaseTag, "b0");
    assert.deepEqual(info.cuda, { installed: false, releaseTag: null, assetName: null, installedAt: null });
    assert.equal(fs.existsSync(path.join(h.folder("cpu"), "atlas-engine-install.json")), false);
    const registry = JSON.parse(fs.readFileSync(path.join(h.service.getEnginesDir(), "atlas-engine-install.json"), "utf8"));
    assert.equal(registry.schemaVersion, 2);
    assert.deepEqual(registry.engines, info);
    assert.deepEqual(h.service.getEngineInstallInfo(), info);
  });

  test("invalid registries recover from actual files and missing engines lose stale metadata", t => {
    const h = createEngineDownloadEnvironment(t);
    h.install();
    const registry = path.join(h.service.getEnginesDir(), "atlas-engine-install.json");
    h.put(registry, "invalid JSON");
    assert.equal(h.service.getEngineInstallInfo().cpu.releaseTag, "b1");
    fs.unlinkSync(path.join(h.folder("cpu"), engineExecutable));
    assert.deepEqual(h.service.getEngineInstallInfo().cpu, { installed: false, releaseTag: null, assetName: null, installedAt: null });
  });

  test("deletion removes only a managed engine and preserves custom executables and other engines", t => {
    const h = createEngineDownloadEnvironment(t);
    h.install();
    h.install("vulkan");
    const custom = h.write(`custom/${engineExecutable}`, "custom");
    h.settings({ llamaServerPath: custom });
    assert.equal(h.service.deleteManagedEngine("cpu"), true);
    assert.equal(h.service.deleteManagedEngine("cpu"), false);
    assert.equal(fs.readFileSync(custom, "utf8"), "custom");
    assert.equal(h.service.isManagedEngineDownloaded("vulkan"), true);
    assert.equal(h.service.getEngineInstallInfo().cpu.installed, false);
  });

  for (const [vendor, vram, expected] of [["nvidia", 1, "cpu"], ["nvidia", 2, "cuda"], ["amd", 4, "vulkan"], ["intel", 4, "vulkan"], ["unknown", 4, "vulkan"]]) {
    test(`automatic detection chooses ${expected} for ${vendor} with ${vram} GiB and preserves settings`, async t => {
      const h = createEngineDownloadEnvironment(t);
      h.install(expected);
      h.hardware = { gpuVendor: vendor, gpuVramBytes: vram * 1024 ** 3 };
      h.settings({ timeout: 87, marker: "keep" });
      await h.service.ensureEngineDownloaded(h.status);
      assert.equal(h.service.getEngineType(), expected);
      assert.equal(h.config.custom.localEngine.timeout, 87);
      assert.equal(h.config.custom.localEngine.marker, "keep");
      assert.equal(h.hardwareReads, 1);
      assert.equal(h.requests.length, 0);
    });
  }

  test("ensuring a configured installed engine neither detects hardware nor performs HTTP", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install("vulkan");
    h.settings({ engineType: "vulkan" });
    await h.service.ensureConfiguredEngineDownloaded(h.status);
    assert.equal(h.hardwareReads, 0);
    assert.equal(h.requests.length, 0);
    assert.match(h.statuses.at(-1), /já está baixada/);
  });

  test("unmanaged and absent engines do not trigger update requests", async t => {
    const h = createEngineDownloadEnvironment(t);
    assert.equal((await h.service.checkConfiguredEngineUpdate()).managed, false);
    const custom = h.write(`custom/${engineExecutable}`, "custom");
    h.settings({ llamaServerPath: custom });
    assert.deepEqual(await h.service.checkConfiguredEngineUpdate(), { engineType: "cpu", installed: true, managed: false, currentVersion: null, latestVersion: null, updateAvailable: false });
    await assert.rejects(h.service.updateConfiguredEngine(), /personalizado/);
    assert.equal(h.requests.length, 0);
  });

  test("updating an absent managed engine fails before HTTP", async t => {
    const h = createEngineDownloadEnvironment(t);
    await assert.rejects(h.service.updateConfiguredEngine(), /não está instalada/);
    assert.equal(h.requests.length, 0);
  });

  test("update checks compare both release tag and asset name", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install("cpu", "b1");
    assert.deepEqual(await h.service.checkConfiguredEngineUpdate(), { engineType: "cpu", installed: true, managed: true, currentVersion: "b1", latestVersion: "b2", updateAvailable: true });
    h.install("cpu", "b2");
    // Existing registry takes precedence, so simulate a separate install registry for the same release.
    const info = h.service.getEngineInstallInfo();
    info.cpu.releaseTag = "b2";
    info.cpu.assetName = engineAssetName("cpu");
    h.put(path.join(h.service.getEnginesDir(), "atlas-engine-install.json"), JSON.stringify({ schemaVersion: 2, engines: info }));
    assert.equal((await h.service.checkConfiguredEngineUpdate()).updateAvailable, false);
    info.cpu.assetName = "different-package.zip";
    h.put(path.join(h.service.getEnginesDir(), "atlas-engine-install.json"), JSON.stringify({ schemaVersion: 2, engines: info }));
    assert.equal((await h.service.checkConfiguredEngineUpdate()).updateAvailable, true);
  });

  test("already current engines do not download or extract an archive", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install("cpu", "b2");
    await h.service.updateConfiguredEngine(h.status);
    assert.equal(h.requests.length, 1);
    assert.equal(h.extractions.length, 0);
    assert.match(h.statuses.at(-1), /versão mais recente/);
  });

  for (const type of ["cpu", "cuda", "vulkan"]) {
    test(`${type} downloads publish the full extracted runtime and version metadata`, async t => {
      const h = createEngineDownloadEnvironment(t);
      await h.service.downloadEngine(type, h.status);
      assert.equal(installedContent(h, type), "engine b2");
      assert.equal(fs.readFileSync(path.join(h.folder(type), "lib", "companion.dat"), "utf8"), "dependency");
      assert.equal(h.service.getEngineInstallInfo()[type].releaseTag, "b2");
      assert.equal(h.service.getEngineType(), type);
      assert.equal(h.requests[0].headers.get("accept"), "application/vnd.github+json");
      assert.equal(h.requests[1].headers.get("user-agent"), "atlas-vscode-extension");
      assert.deepEqual(h.pending(), []);
      assert.match(h.statuses.at(-1), /instalada com sucesso/);
    });
  }

  test("updates replace an old installation while preserving other engine types", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install("cpu", "b1");
    h.install("vulkan", "b0");
    await h.service.updateConfiguredEngine(h.status);
    assert.equal(installedContent(h), "engine b2");
    assert.equal(installedContent(h, "vulkan"), "engine b0");
    assert.equal(h.service.getEngineInstallInfo().cpu.releaseTag, "b2");
    assert.deepEqual(h.pending(), []);
  });

  test("selection searches older releases and rejects non-HTTPS assets", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.releases = [{ tag_name: "b3", assets: [{ name: engineAssetName("cpu", "b3"), browser_download_url: "http://insecure.example.test/file" }] }, { tag_name: "b2", assets: [h.asset("cpu")] }];
    await h.service.downloadEngine("cpu");
    assert.equal(h.service.getEngineInstallInfo().cpu.releaseTag, "b2");
    assert.equal(h.requests.some(request => request.url.startsWith("http:")), false);
  });

  if (process.platform !== "darwin") {
    test("missing CUDA packages can fall back to Vulkan for a new download", async t => {
      const h = createEngineDownloadEnvironment(t);
      h.releases = [{ tag_name: "b2", assets: [h.asset("vulkan")] }];
      await h.service.downloadEngine("cuda", h.status);
      assert.equal(h.service.getEngineType(), "vulkan");
      assert.match(h.statuses.join(" "), /usando Vulkan/);
      assert.equal(h.service.isManagedEngineDownloaded("vulkan"), true);
    });

    test("a CUDA update cannot silently replace the installed backend with Vulkan", async t => {
      const h = createEngineDownloadEnvironment(t);
      h.install("cuda");
      h.settings({ engineType: "cuda" });
      h.releases = [{ tag_name: "b2", assets: [h.asset("vulkan")] }];
      await assert.rejects(h.service.updateConfiguredEngine(), /Nenhum pacote/);
      assert.equal(installedContent(h, "cuda"), "engine b1");
      assert.equal(h.service.getEngineType(), "cuda");
    });
  }

  if (process.platform === "win32") {
    test("CUDA runtimes can be installed from the matching supplemental DLL archive", async t => {
      const h = createEngineDownloadEnvironment(t);
      const main = h.asset("cuda", "b2", { [`nested/${engineExecutable}`]: "engine b2" });
      const runtime = { name: "cudart-llama-bin-win-cuda-13.1-x64.zip", browser_download_url: "https://downloads.example.test/cudart.zip" };
      h.archives.set(runtime.browser_download_url, { "nested/deep/cudart64_13.dll": "CUDA dependency", "nested/readme.txt": "ignore" });
      h.releases = [{ tag_name: "b2", assets: [main, runtime] }];
      await h.service.downloadEngine("cuda", h.status);
      assert.equal(h.service.isManagedEngineDownloaded("cuda"), true);
      assert.equal(fs.readFileSync(path.join(h.folder("cuda"), "cudart64_13.dll"), "utf8"), "CUDA dependency");
      assert.equal(h.extractions.length, 2);
      assert.deepEqual(h.pending(), []);
    });
  }

  for (const body of [[], {}, [{ tag_name: "b2", assets: null }]]) {
    test(`invalid release catalogs fail before archive extraction (${JSON.stringify(body)})`, async t => {
      const h = createEngineDownloadEnvironment(t);
      h.respond = () => new Response(JSON.stringify(body));
      await assert.rejects(h.service.downloadEngine("cpu"), /Resposta inesperada/);
      assert.equal(h.extractions.length, 0);
    });
  }

  test("release HTTP errors and missing compatible assets produce explicit failures", async t => {
    const h = createEngineDownloadEnvironment(t);
    const respond = h.respond;
    h.respond = () => new Response("Unavailable", { status: 503 });
    await assert.rejects(h.service.downloadEngine("cpu"), /HTTP 503/);
    h.respond = respond;
    h.releases = [{ tag_name: "b2", assets: [] }];
    await assert.rejects(h.service.downloadEngine("cpu"), /Nenhum pacote/);
    assert.equal(h.extractions.length, 0);
  });

  test("failed archive downloads preserve an existing runtime and clean temporary files", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install();
    const respond = h.respond;
    h.respond = request => request.url.startsWith("https://api.github.com/") ? respond(request) : new Response("Unavailable", { status: 500 });
    await assert.rejects(h.service.updateConfiguredEngine(), /HTTP 500/);
    assert.equal(installedContent(h), "engine b1");
    assert.deepEqual(h.pending(), []);
  });

  for (const failure of ["extraction", "missing executable"]) {
    test(`${failure} prevents promotion and leaves the old installation intact`, async t => {
      const h = createEngineDownloadEnvironment(t);
      h.install();
      if (failure === "extraction") { h.extractError = new Error("Archive extraction failed"); }
      else { h.releases[0].assets = [h.asset("cpu", "b2", { "readme.txt": "No executable" })]; }
      await assert.rejects(h.service.updateConfiguredEngine(), /extraction failed|não contém/);
      assert.equal(installedContent(h), "engine b1");
      assert.deepEqual(h.pending(), []);
    });
  }

  test("a failed promotion restores the original engine directory", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install();
    const rename = fs.renameSync.bind(fs);
    t.mock.method(fs, "renameSync", (from, to) => {
      if (path.basename(from).startsWith(".atlas-engine-staging-")) { throw new Error("Promotion failed"); }
      return rename(from, to);
    });
    await assert.rejects(h.service.updateConfiguredEngine(), /Promotion failed/);
    assert.equal(installedContent(h), "engine b1");
    assert.equal(h.service.getEngineInstallInfo().cpu.releaseTag, "b1");
    assert.deepEqual(h.pending(), []);
  });

  test("pre-aborted operations do not inspect hardware or contact GitHub", async t => {
    const h = createEngineDownloadEnvironment(t);
    const controller = new AbortController();
    controller.abort();
    for (const operation of [() => h.service.downloadEngine("cpu", undefined, controller.signal), () => h.service.ensureEngineDownloaded(undefined, controller.signal), () => h.service.ensureConfiguredEngineDownloaded(undefined, controller.signal), () => h.service.checkConfiguredEngineUpdate(controller.signal), () => h.service.updateConfiguredEngine(undefined, controller.signal)]) {
      await assert.rejects(operation(), /cancelado/);
    }
    assert.equal(h.requests.length, 0);
    assert.equal(h.hardwareReads, 0);
  });

  test("cancellation during release lookup stops before archive download", async t => {
    const h = createEngineDownloadEnvironment(t);
    const response = deferred();
    const controller = new AbortController();
    h.respond = () => response.promise;
    const running = h.service.downloadEngine("cpu", undefined, controller.signal);
    await until(() => h.requests.length === 1);
    controller.abort();
    response.resolve(new Response(JSON.stringify(h.releases)));
    await assert.rejects(running, /cancelado/);
    assert.equal(h.requests[0].signal, controller.signal);
    assert.equal(h.requests.length, 1);
  });

  for (const operation of ["ensure", "download"]) {
    test(`cancellation during automatic hardware detection prevents settings changes (${operation})`, async t => {
      const h = createEngineDownloadEnvironment(t);
      const hardware = deferred();
      h.hardware = hardware.promise;
      const controller = new AbortController();
      const running = operation === "ensure" ? h.service.ensureEngineDownloaded(undefined, controller.signal) : h.service.downloadEngine(undefined, undefined, controller.signal);
      await until(() => h.hardwareReads === 1);
      controller.abort();
      hardware.resolve({ gpuVendor: "nvidia", gpuVramBytes: 4 * 1024 ** 3 });
      await assert.rejects(running, /cancelado/);
      assert.equal(h.saves.length, 0);
      assert.equal(h.requests.length, 0);
    });
  }

  test("cancellation after extraction preserves the old runtime and removes staging", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install();
    const controller = new AbortController();
    h.afterExtract = () => controller.abort();
    await assert.rejects(h.service.updateConfiguredEngine(undefined, controller.signal), /cancelado/);
    assert.equal(installedContent(h), "engine b1");
    assert.deepEqual(h.pending(), []);
  });

  test("cancellation from the final applying-status callback prevents installation", async t => {
    const h = createEngineDownloadEnvironment(t);
    h.install();
    const controller = new AbortController();
    await assert.rejects(h.service.updateConfiguredEngine(message => { if (message.includes("Aplicando a nova")) { controller.abort(); } }, controller.signal), /cancelado/);
    assert.equal(installedContent(h), "engine b1");
    assert.equal(h.service.getEngineInstallInfo().cpu.releaseTag, "b1");
    assert.deepEqual(h.pending(), []);
  });
});
