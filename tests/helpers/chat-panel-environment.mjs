import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { createStorageEnvironment } from "./storage-environment.mjs";
import { loadTypeScript, projectRoot } from "./load-typescript.mjs";

const load = await loadTypeScript("src/providers/ChatPanelManager.ts");
const file = fsPath => ({ fsPath: path.resolve(fsPath), toString() { return pathToFileURL(this.fsPath).href; } });

export function createChatPanelEnvironment(t) {
  const h = createStorageEnvironment(t);
  Object.assign(h, { panels: [], credentials: [], resources: [], logs: [], uriQuery: "" });
  h.context.extensionUri = file(projectRoot);
  for (const level of ["error", "warn"]) { t.mock.method(console, level, (...args) => h.logs.push({ level, args })); }
  h.webview = () => {
    const listeners = new Set();
    return {
      html: "", messages: [], cspSource: "https://webview.test",
      asWebviewUri(uri) {
        if (h.uriError?.(uri)) { throw new Error("Cannot map resource URI"); }
        const relative = path.relative(h.context.extensionUri.fsPath, uri.fsPath).split(path.sep).map(encodeURIComponent).join("/");
        const value = `https://webview.test/${relative}${h.uriQuery}`;
        h.resources.push({ path: uri.fsPath, uri: value });
        return { toString: () => value };
      },
      postMessage(message) {
        this.messages.push(structuredClone(message));
        return h.post ? h.post(this, message) : Promise.resolve(true);
      },
      onDidReceiveMessage(callback) { listeners.add(callback); return { dispose: () => listeners.delete(callback) }; },
      receive(data) { for (const callback of listeners) { callback(data); } },
      clearListeners() { listeners.clear(); },
      listenerCount: () => listeners.size,
    };
  };
  h.vscode = { Uri: { file, joinPath: (uri, ...parts) => file(path.join(uri.fsPath, ...parts)) }, ViewColumn: { One: 1 }, window: {
    createWebviewPanel(viewType, title, column, options) {
      const disposals = new Set();
      const panel = {
        viewType, title, column, options, webview: h.webview(), reveals: [], disposed: false,
        reveal(value) { this.reveals.push(value); },
        onDidDispose(callback) { disposals.add(callback); return { dispose: () => disposals.delete(callback) }; },
        dispose() {
          if (this.disposed) { return; }
          this.disposed = true;
          for (const callback of disposals) { callback(); }
          disposals.clear(); this.webview.clearListeners();
        },
      };
      h.panels.push(panel); return panel;
    },
  } };
  const { ChatPanelManager } = load(h.vscode);
  h.manager = new ChatPanelManager(h.context, { sendCredentialsToWebview(webview) {
    h.credentials.push(webview);
    return h.sendCredentials ? h.sendCredentials(webview) : Promise.resolve();
  } });
  return h;
}
