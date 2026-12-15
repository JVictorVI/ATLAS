import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/extension.ts", { mockImports: ["./providers/ChatViewProvider"] });

// The bootstrap and runtime log are real; the provider and VS Code lifecycle are simulated.
export function createExtensionEnvironment(t) {
  const h = { context: { subscriptions: [] }, providers: [], commands: new Map(), listeners: new Set(), timeline: [], errors: [], failures: Object.create(null) };
  t.mock.method(console, "error", (...args) => h.errors.push(args));
  const disposable = (name, cleanup) => ({ name, disposed: false, dispose() { this.disposed = true; cleanup?.(); } });
  const ChatViewProvider = class {
    static viewType = "atlas-chat.view";
    constructor(context) {
      if (h.failures.constructor) { throw h.failures.constructor; }
      this.context = context; this.syncs = 0; this.downloads = 0; this.disposals = 0;
      h.providers.push(this); h.timeline.push("provider");
    }
    async synchronizeSideBarLocation() { this.syncs++; await h.synchronize?.(this); }
    async downloadEngineAI() { this.downloads++; await h.download?.(this); }
    dispose() { this.disposals++; }
  };
  h.vscode = {
    window: {
      createOutputChannel(name) {
        h.timeline.push("output"); h.output = Object.assign(disposable("output"), { channelName: name, lines: [], showCalls: [], appendLine(line) { this.lines.push(line); }, show(value) { this.showCalls.push(value); } });
        return h.output;
      },
      registerWebviewViewProvider(id, provider, options) {
        if (h.failures.view) { throw h.failures.view; }
        h.timeline.push("view"); h.view = { id, provider, options, disposable: disposable("view") }; return h.view.disposable;
      },
    },
    commands: { registerCommand(id, callback) {
      if (id === "atlas.baixarEngineAi" && h.failures.command) { throw h.failures.command; }
      h.timeline.push(`command:${id}`);
      const registration = { callback, disposable: disposable(id, () => h.commands.delete(id)) }; h.commands.set(id, registration);
      return registration.disposable;
    } },
    workspace: { onDidChangeConfiguration(callback) {
      if (h.failures.configuration) { throw h.failures.configuration; }
      h.listeners.add(callback); h.configurationRegistration = disposable("configuration", () => h.listeners.delete(callback));
      return h.configurationRegistration;
    } },
  };
  h.activate = () => load(h.vscode, { imports: { "./providers/ChatViewProvider": { ChatViewProvider } } }).activate(h.context);
  h.changeConfiguration = affects => {
    const queries = [];
    for (const callback of h.listeners) { callback({ affectsConfiguration(key) { queries.push(key); return typeof affects === "function" ? affects(key) : affects; } }); }
    return queries;
  };
  h.invoke = id => {
    const registration = h.commands.get(id); if (!registration) { throw new Error(`Command not registered: ${id}`); }
    return registration.callback();
  };
  h.dispose = () => {
    if (h.disposed) { return; }
    h.disposed = true;
    for (const subscription of h.context.subscriptions) { subscription.dispose(); }
  };
  t.after(h.dispose);
  return h;
}
