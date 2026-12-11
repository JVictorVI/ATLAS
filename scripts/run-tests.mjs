import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const options = new Set(["--unit", "--integration", "--chat", "--rag", "--module", "--list"]);
const moduleIndex = args.indexOf("--module");
const moduleName = moduleIndex >= 0 ? args[moduleIndex + 1] : undefined;
for (let index = 0; index < args.length; index++) {
  if (index === moduleIndex + 1 && moduleIndex >= 0) { continue; }
  if (!options.has(args[index])) { throw new Error(`Opção desconhecida: ${args[index]}`); }
}
if (moduleIndex >= 0 && (!moduleName || moduleName.startsWith("--"))) {
  throw new Error("Informe o módulo: npm run test:module -- ChatEngineDownloadController");
}
if (args.includes("--unit") && args.includes("--integration")) {
  throw new Error("Selecione --unit ou --integration; sem essas opções, ambas são executadas.");
}
if (args.includes("--chat") && args.includes("--rag")) {
  throw new Error("Selecione --chat ou --rag; sem essas opções, ambas são executadas.");
}

async function discover(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? discover(target) : entry.name.endsWith(".test.mjs") ? [target] : [];
  }));
  return files.flat();
}

let files = await discover(path.join(root, "tests"));
files = files.filter(file => {
  const relative = path.relative(root, file).replaceAll("\\", "/");
  if (args.includes("--unit") && !relative.startsWith("tests/unit/")) { return false; }
  if (args.includes("--integration") && !relative.startsWith("tests/integration/")) { return false; }
  if (args.includes("--chat") && !relative.includes("/chat/")) { return false; }
  if (args.includes("--rag") && !relative.includes("/rag/")) { return false; }
  return !moduleName || path.basename(file) === `${moduleName}.test.mjs`;
}).sort();
if (files.length === 0) { throw new Error(`Nenhum teste encontrado${moduleName ? ` para ${moduleName}` : ""}.`); }
if (args.includes("--list")) {
  for (const file of files) { console.log(path.relative(root, file)); }
} else {
  // Limit workers so adding modules does not start an esbuild process per CPU at once.
  const child = spawn(process.execPath, ["--test", "--test-concurrency=4", "--test-timeout=15000", ...files], {
    cwd: root,
    stdio: "inherit",
  });
  child.on("error", error => { console.error(error); process.exitCode = 1; });
  child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
}
