import * as path from "node:path";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasDocumentStructureService.ts");
const symbolKinds = ["File", "Module", "Namespace", "Package", "Class", "Method", "Property", "Field", "Constructor", "Enum", "Interface", "Function", "Variable", "Constant", "String", "Number", "Boolean", "Array", "Object", "Key", "Null", "EnumMember", "Struct", "Event", "Operator", "TypeParameter"];

export function createDocumentStructureEnvironment(t) {
  const h = { calls: [], warnings: [], symbols: [], diagnostics: [], references: new Map() };
  t.mock.method(console, "warn", (...args) => h.warnings.push(args));
  const root = path.resolve("structure-fixture");
  h.uri = name => {
    const fsPath = path.resolve(root, name);
    return { fsPath, toString: () => `file://${fsPath.replaceAll("\\", "/")}` };
  };
  class Position { constructor(line, character) { this.line = line; this.character = character; } }
  const compare = (left, right) => left.line - right.line || left.character - right.character;
  class Range {
    constructor(start, end) { this.start = start; this.end = end; }
    intersection(other) {
      const start = compare(this.start, other.start) >= 0 ? this.start : other.start;
      const end = compare(this.end, other.end) <= 0 ? this.end : other.end;
      return compare(start, end) <= 0 ? new Range(start, end) : undefined;
    }
  }
  h.range = (start, end = start, startCharacter = 0, endCharacter = 10) => new Range(new Position(start, startCharacter), new Position(end, endCharacter));
  h.provideSymbols = async () => h.symbols;
  h.provideReferences = async position => h.references.get(`${position.line}:${position.character}`);
  h.getDiagnostics = () => h.diagnostics;
  h.vscode = {
    Position, Range,
    SymbolKind: Object.fromEntries(symbolKinds.map((name, index) => [name, index])),
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    commands: { async executeCommand(command, ...args) {
      h.calls.push([command, ...args]);
      if (command === "vscode.executeDocumentSymbolProvider") { return h.provideSymbols(...args); }
      if (command === "vscode.executeReferenceProvider") { return h.provideReferences(args[1]); }
      throw new Error(`Unexpected command: ${command}`);
    } },
    workspace: { asRelativePath: uri => path.relative(root, uri.fsPath).replaceAll("\\", "/") },
    languages: { getDiagnostics: uri => { h.calls.push(["diagnostics", uri]); return h.getDiagnostics(uri); } },
  };
  h.document = { uri: h.uri("src/main.ts"), fileName: path.join(root, "src/main.ts"), languageId: "typescript", lineCount: 100 };
  h.symbol = (name, kind = h.vscode.SymbolKind.Class, { start = 0, end = start, children = [], detail = "" } = {}) => ({ name, kind, detail, range: h.range(start, end), selectionRange: h.range(start, start, 2, 2 + name.length), children });
  h.location = (name, start = 0, end = start) => ({ uri: h.uri(name), range: h.range(start, end) });
  h.legacy = (name, kind = h.vscode.SymbolKind.Class, { file = "src/main.ts", start = 0, end = start, containerName = "" } = {}) => ({ name, kind, containerName, location: h.location(file, start, end) });
  h.service = new (load(h.vscode).AtlasDocumentStructureService)();
  h.referenceCalls = () => h.calls.filter(([command]) => command === "vscode.executeReferenceProvider");
  return h;
}
