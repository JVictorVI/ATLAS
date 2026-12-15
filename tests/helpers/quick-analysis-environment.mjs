import * as path from "node:path";
import { createCodeEditEnvironment } from "./code-edit-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const { AtlasQuickAnalysisService } = (await loadTypeScript("src/services/AtlasQuickAnalysisService.ts"))({});
const loadController = await loadTypeScript("src/providers/AtlasQuickAnalysisController.ts");
const loadEditorContext = await loadTypeScript("src/providers/AtlasEditorContextService.ts");

export const quickIssue = (changes = {}) => ({ startLine: 1, endLine: 2, severity: "medium", category: "coupling", message: "Observed coupling", impact: "Harder to test", suggestion: "Isolate the dependency", ...changes });

export function createQuickAnalysisServiceEnvironment(t) {
  const h = createCodeEditEnvironment();
  h.calls.length = 0;
  h.staticEnabled = false;
  h.staticConfig = { includeDiagnostics: true, includeSymbolRelations: true };
  h.response = JSON.stringify([quickIssue()]);
  h.promptMessages = [{ role: "system", content: "Quick policy" }, { role: "user", content: "Numbered code" }];
  t.mock.method(console, "log", () => {});
  h.assembly = { buildMessages(input) { h.calls.push(["assemble", structuredClone(input)]); return { mode: "quick-analysis", messages: h.promptMessages }; } };
  h.infer = async () => ({ content: h.response });
  h.inference = { sendChat(...args) { h.calls.push(["infer", ...args]); return h.infer(...args); } };
  h.structure = {
    collect: async document => { h.calls.push(["collect", document]); return { symbols: ["symbol"] }; },
    buildSummary: value => { h.calls.push(["summary", value]); return "Structure summary"; },
    buildDiagnosticsSummary: document => { h.calls.push(["diagnostics", document]); return "Diagnostics summary"; },
    buildSymbolRelationsSummary: async document => { h.calls.push(["relations", document]); return "Relations summary"; },
  };
  h.configManager = {
    isStaticAnalysisEnabledFor(mode) { h.calls.push(["staticEnabled", mode]); return h.staticEnabled; },
    getStaticAnalysisConfig: () => h.staticConfig,
  };
  h.service = new AtlasQuickAnalysisService(h.assembly, h.inference, h.structure, h.configManager);
  h.analyze = signal => h.service.analyzeCode(h.document, h.document.getText(), h.document.languageId, "target.ts", signal);
  return h;
}

export function createQuickAnalysisControllerEnvironment(t, { withAvailability = true } = {}) {
  const h = createCodeEditEnvironment();
  h.decorations = [];
  h.availability = [];
  h.requests = [];
  h.events = {};
  h.document.isClosed = false;
  const subscribe = name => {
    const listeners = new Set();
    h.events[name] = { emit: value => { for (const listener of [...listeners]) { listener(value); } }, size: () => listeners.size };
    return callback => { listeners.add(callback); return { dispose: () => listeners.delete(callback) }; };
  };
  Object.assign(h.vscode.window, {
    createTextEditorDecorationType(options) {
      const decoration = { options, disposed: 0, dispose() { this.disposed++; } };
      h.decorations.push(decoration);
      return decoration;
    },
    onDidChangeActiveTextEditor: subscribe("active"),
    onDidChangeVisibleTextEditors: subscribe("visible"),
  });
  Object.assign(h.vscode.workspace, { onDidChangeTextDocument: subscribe("change"), onDidCloseTextDocument: subscribe("close") });
  Object.assign(h.vscode, {
    OverviewRulerLane: { Right: 4 },
    MarkdownString: class { constructor(value) { this.value = value; this.isTrusted = false; this.supportHtml = false; } },
  });
  h.makeEditor = (document = h.document) => {
    const editor = { document, selection: { isEmpty: true }, updates: [], decorations: new Map(), setDecorations(type, ranges) {
      if (type.disposed) { throw new Error("Decoration already disposed"); }
      this.updates.push([type, ranges]); this.decorations.set(type, ranges);
    } };
    return editor;
  };
  h.makeDocument = (fileName, code = "other\nfile\ncontent") => {
    const document = createCodeEditEnvironment(code).document;
    document.fileName = path.resolve(fileName);
    document.uri = h.vscode.Uri.file(document.fileName);
    document.isClosed = false;
    return document;
  };
  h.editor = h.makeEditor();
  h.vscode.window.activeTextEditor = h.editor;
  h.vscode.window.visibleTextEditors = [h.editor];
  h.editorContext = new (loadEditorContext(h.vscode).AtlasEditorContextService)();
  h.analyze = async () => [quickIssue()];
  h.analysisService = { analyzeCode(...args) { h.requests.push(args); return h.analyze(...args); } };
  const { AtlasQuickAnalysisController } = loadController(h.vscode);
  h.controller = new AtlasQuickAnalysisController(h.analysisService, h.editorContext, withAvailability ? (...args) => h.availability.push(args) : undefined);
  h.activate = editor => { h.vscode.window.activeTextEditor = editor; h.events.active.emit(editor); };
  h.show = editors => { h.vscode.window.visibleTextEditors = editors; h.events.visible.emit(editors); };
  h.change = (document, code) => { document.setText(code); h.events.change.emit({ document }); };
  h.close = document => { document.isClosed = true; h.events.close.emit(document); };
  h.ranges = (editor = h.editor) => h.decorations.flatMap(type => editor.decorations.get(type) ?? []);
  h.execute = (options = {}) => h.controller.execute(h.webview, options);
  t.after(() => h.controller.dispose());
  return h;
}
