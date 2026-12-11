import * as path from "node:path";
import { createChatEnvironment } from "./chat-environment.mjs";

export function editPlan(edits = [{ startLine: 2, endLine: 2, replacement: "changed" }]) {
  return { summary: "Apply requested change", rationale: "Preserve surrounding code", risk: "low", verification: ["Review the change"], edits };
}

export function createCodeEditEnvironment(content = "first\nsecond\nthird") {
  const h = createChatEnvironment();
  const documents = new Map();
  const previewProviders = new Map();
  const applied = [];
  let text = content;
  let version = 1;
  class Position {
    constructor(line, character) { this.line = line; this.character = character; }
  }
  class Range {
    constructor(start, end) { this.start = start; this.end = end; }
  }
  function uri(value) {
    const fsPath = path.resolve(value);
    return { fsPath, path: fsPath.replaceAll("\\", "/"), scheme: "file", toString: () => `file://${fsPath.replaceAll("\\", "/")}` };
  }
  function lineStarts() {
    return [0, ...[...text.matchAll(/\r\n|\r|\n/g)].map(match => match.index + match[0].length)];
  }
  const document = {
    uri: uri("test-workspace/target.ts"), fileName: path.resolve("test-workspace/target.ts"), languageId: "typescript",
    get version() { return version; },
    get lineCount() { return lineStarts().length; },
    get eol() { return text.includes("\r\n") ? 2 : 1; },
    getText(range) { return range ? text.slice(document.offsetAt(range.start), document.offsetAt(range.end)) : text; },
    lineAt(line) {
      const value = text.split(/\r\n|\r|\n/)[line];
      if (value === undefined) { throw new Error(`Invalid line ${line}`); }
      return { text: value, range: new Range(new Position(line, 0), new Position(line, value.length)) };
    },
    offsetAt(position) {
      const starts = lineStarts();
      if (position.line >= starts.length) { return text.length; }
      return starts[position.line] + Math.min(position.character, document.lineAt(position.line).text.length);
    },
    positionAt(offset) {
      const bounded = Math.max(0, Math.min(text.length, offset));
      const starts = lineStarts();
      const line = starts.findLastIndex(start => start <= bounded);
      return new Position(line, Math.min(bounded - starts[line], document.lineAt(line).text.length));
    },
    setText(value) { text = value; version++; },
  };
  documents.set(document.uri.toString(), document);
  Object.assign(h.vscode, {
    Position, Range, EndOfLine: { LF: 1, CRLF: 2 },
    EventEmitter: class {
      listeners = new Set();
      event = callback => { this.listeners.add(callback); return { dispose: () => this.listeners.delete(callback) }; };
      fire(value) { for (const callback of this.listeners) { callback(value); } }
      dispose() { this.listeners.clear(); }
    },
    WorkspaceEdit: class {
      entries = [];
      replace(target, range, replacement) { this.entries.push({ uri: target, range, replacement }); }
    },
  });
  h.vscode.Uri.file = uri;
  h.vscode.Uri.from = value => ({ ...value, toString: () => `${value.scheme}://${value.authority}${value.path}?${value.query}` });
  h.vscode.workspace.registerTextDocumentContentProvider = (scheme, provider) => {
    previewProviders.set(scheme, provider);
    return { dispose: () => previewProviders.delete(scheme) };
  };
  h.vscode.workspace.openTextDocument = async target => {
    const found = documents.get(target.toString());
    if (!found) { throw new Error("Unknown document"); }
    return found;
  };
  h.vscode.workspace.applyEdit = async edit => {
    if (!h.acceptEdits) { return false; }
    const byDocument = new Map();
    for (const entry of edit.entries) {
      const target = documents.get(entry.uri.toString());
      if (!target) { throw new Error("Unknown document"); }
      const entries = byDocument.get(target) ?? [];
      entries.push({ start: target.offsetAt(entry.range.start), end: target.offsetAt(entry.range.end), replacement: entry.replacement });
      byDocument.set(target, entries);
    }
    for (const [target, entries] of byDocument) {
      let next = target.getText();
      for (const entry of entries.sort((a, b) => b.start - a.start)) {
        next = next.slice(0, entry.start) + entry.replacement + next.slice(entry.end);
      }
      target.setText(next);
    }
    applied.push(edit);
    return true;
  };
  h.acceptEdits = true;
  h.response = JSON.stringify(editPlan());
  h.deps.inferenceService.sendChat = async (...args) => { h.calls.push(["infer", ...args]); return { content: h.response }; };
  h.deps.configManager.useModelIntentDetectionForCodeEditing = () => false;
  return Object.assign(h, {
    document, applied, previewProviders,
    getEditorContext: () => ({ document, code: document.getText(), fileName: document.fileName, languageId: document.languageId, lineCount: document.lineCount, source: "document" }),
    request(overrides = {}) { return { editorContext: this.getEditorContext(), userRequest: "Atualize este arquivo", source: "developer-assistant", confirm: async () => true, ...overrides }; },
  });
}
