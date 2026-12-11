import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const configFile = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
const parsed = configFile.error
  ? { fileNames: [], options: {}, errors: [configFile.error] }
  : ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
// Educational examples can deliberately contain invalid imports and are not extension code.
const files = parsed.fileNames.filter(file => !file.replaceAll("\\", "/").includes("/src/code-examples/"));
const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: file => file,
    getCurrentDirectory: () => root,
    getNewLine: () => "\n",
  }));
  process.exitCode = 1;
} else {
  console.log("TypeScript da extensão validado (code-examples excluído).");
}
