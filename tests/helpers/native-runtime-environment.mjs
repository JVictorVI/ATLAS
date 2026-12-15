import fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript, projectRoot } from "./load-typescript.mjs";

const load = await loadTypeScript("src/utils/AtlasNativeRuntime.ts");
const require = createRequire(import.meta.url);
const packagedLauncher = fs.readFileSync(path.join(projectRoot, "resources/linux-runtime/launch.cjs"), "utf8");

export function createNativeRuntimeEnvironment(t, platform = "linux") {
  const h = createStorageEnvironment(t);
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...descriptor, value: platform });
  t.after(() => Object.defineProperty(process, "platform", descriptor));
  t.after(() => {
    for (const file of Object.keys(require.cache)) {
      if (file.startsWith(h.root + path.sep)) { delete require.cache[file]; }
    }
  });
  h.native = load({}).getAtlasNativeLaunch;
  h.launcherPath = path.join(h.extension, "resources/linux-runtime/launch.cjs");
  h.install = source => { h.write(path.relative(h.root, h.launcherPath), source); return require(h.launcherPath); };
  h.launch = (executable, args = []) => h.native(h.extension, executable, args);
  h.installPackagedLauncher = ({ arch = "x64", directory = "/atlas extension/resources/linux-runtime", libraryPath } = {}) => {
    const runtime = path.posix.join(directory, `linux-${arch}`);
    const loaderName = { x64: "ld-linux-x86-64.so.2", arm64: "ld-linux-aarch64.so.1" }[arch];
    const loader = path.posix.join(runtime, loaderName ?? "unsupported-loader");
    const fixture = {
      directory, runtime, loader,
      process: { platform: "linux", arch, env: { PATH: "/usr/bin:/opt/bin", ...(libraryPath ? { LD_LIBRARY_PATH: libraryPath } : {}) } },
      files: {
        [path.posix.join(runtime, "manifest.json")]: { isFile: true, mode: 0o644 },
        [loader]: { isFile: true, mode: 0o755 },
        "/opt/bin/llama-server": { isFile: true, mode: 0o755 },
      },
    };
    // Execute the distributed CJS source through the real TS bridge. Only the
    // launcher filesystem, process and POSIX path resolution are replaced in a VM.
    const module = h.install(`
const vm = require("node:vm");
const posix = require("node:path").posix;
const fixture = ${JSON.stringify(fixture)};
fixture.calls = [];
const filesystem = {
  constants: { X_OK: 1 },
  existsSync(file) { fixture.calls.push(["exists", file]); return Object.hasOwn(fixture.files, file); },
  accessSync(file, mode) {
    fixture.calls.push(["access", file, mode]);
    const entry = fixture.files[file];
    if (!entry || !(entry.mode & 0o100)) { throw new Error("Not executable: " + file); }
  },
  statSync(file) {
    fixture.calls.push(["stat", file]);
    const entry = fixture.files[file];
    if (!entry) { throw new Error("Missing file: " + file); }
    return { mode: entry.mode, isFile: () => entry.isFile };
  },
  chmodSync(file, mode) {
    fixture.calls.push(["chmod", file, mode]);
    if (file !== fixture.loader) { throw new Error("Unexpected permission change"); }
    if (fixture.chmodError) { throw fixture.chmodError; }
    fixture.files[file].mode = mode;
  },
};
const target = { exports: {} };
vm.runInNewContext(${JSON.stringify(packagedLauncher)}, {
  module: target, __dirname: fixture.directory, process: fixture.process,
  require(id) {
    if (id === "node:fs") { return filesystem; }
    if (id === "node:path") { return { ...posix, resolve: (...parts) => posix.resolve("/workspace", ...parts) }; }
    throw new Error("Unexpected launcher dependency: " + id);
  },
});
module.exports = { ...target.exports, fixture };
`);
    h.fixture = module.fixture;
    return h.fixture;
  };
  return h;
}
