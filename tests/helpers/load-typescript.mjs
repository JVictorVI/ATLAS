import { build } from "esbuild";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(path.join(projectRoot, "package.json"));
const bundles = new Map();

// Compile actual source in memory; optional runtime packages can be replaced at the boundary.
// Each invocation creates fresh module state, even when the compiled bundle is cached.
export function loadTypeScript(relativePath, { mockImports = [] } = {}) {
  const imports = [...new Set(mockImports)].sort();
  const key = JSON.stringify([relativePath, imports]);
  if (!bundles.has(key)) {
    bundles.set(key, compile(relativePath, imports));
  }
  return bundles.get(key);
}

async function compile(relativePath, mockImports) {
  const prefix = "atlas-test-boundary/";
  const result = await build({
    entryPoints: [path.join(projectRoot, relativePath)],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    logLevel: "silent",
    plugins: mockImports.length ? [{
      name: "test-runtime-boundaries",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => {
          if (args.path.startsWith(prefix)) { return { path: args.path, external: true }; }
          if (mockImports.includes(args.path)) { return { path: args.path, namespace: "test-boundary" }; }
          return undefined;
        });
        builder.onLoad({ filter: /.*/, namespace: "test-boundary" }, args => ({
          contents: `module.exports = require(${JSON.stringify(prefix + args.path)});`, loader: "js",
        }));
      },
    }] : [],
  });
  const execute = new Function("require", "module", "exports", result.outputFiles[0].text);
  return (vscode, { imports = {}, resolve = require.resolve } = {}) => {
    const module = { exports: {} };
    const requireModule = id => {
      if (id === "vscode") { return vscode; }
      if (id.startsWith(prefix)) {
        const name = id.slice(prefix.length);
        if (!Object.hasOwn(imports, name)) { throw new Error(`Missing test runtime: ${name}`); }
        return imports[name];
      }
      return require(id);
    };
    requireModule.resolve = resolve;
    execute(requireModule, module, module.exports);
    return module.exports;
  };
}
