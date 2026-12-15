import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createChatPanelEnvironment as create } from "../../helpers/chat-panel-environment.mjs";

const routes = [
  [undefined, "chat", "chat", "Chat"], ["chat", "chat", "chat", "Chat"],
  ["config", "api-keys", "config", "Configurações"], ["api-keys", "api-keys", "config", "Configurações"],
  ["rag", "rag", "config", "Configurações"], ["atlas", "atlas", "config", "Configurações"],
  ["library", "library", "library", "Biblioteca"], ["search", "search", "search", "Repositório de Modelos"],
  ["../outside", "chat", "chat", "Chat"], ["", "chat", "chat", "Chat"], ["CHAT", "chat", "chat", "Chat"],
];
const scriptPaths = html => [...html.matchAll(/<script src="([^"]+)"/g)].map(match => new URL(match[1]).pathname);
const initialModel = html => JSON.parse(html.match(/window\.__ATLAS_INITIAL_SEARCH_MODEL_ID__ = (.*);/)[1]);

describe("ChatPanelManager", () => {
  for (const [input, normalized, group, title] of routes) {
    test(`maps route ${JSON.stringify(input)} to ${normalized}, group ${group} and title ${title}`, t => {
      const h = create(t);
      assert.equal(h.manager.normalizeSelectedView(input), normalized);
      assert.equal(h.manager.getPanelGroup(input), group);
      assert.equal(h.manager.getPanelTitle(input), title);
    });
  }

  test("limits local resources to the extension's webviews and assets", t => {
    const h = create(t);
    assert.deepEqual(h.manager.getLocalResourceRoots().map(uri => path.relative(h.context.extensionUri.fsPath, uri.fsPath).split(path.sep).join("/")), [
      "src/webview/chat", "src/webview/api-keys", "src/webview/rag", "assets", "src/webview/vendor", "src/webview/search", "src/webview/library", "src/webview/atlas", "src/webview/shared",
    ]);
  });

  for (const view of ["chat", "api-keys", "rag", "atlas", "search", "library"]) {
    test(`renders the real ${view} template with CSP, versioned resources and scripts in dependency order`, t => {
      const h = create(t); const html = h.manager.setInitialHtml(h.webview(), view);
      assert.match(html, /<!doctype html>/i); assert.match(html, /default-src 'none'/);
      assert.match(html, /script-src https:\/\/webview\.test/);
      assert.doesNotMatch(html, /{{(?:cspSource|styleUri|scriptUri|scriptTags|codiconsUri|huggingFaceIconUri|markedUri|initialSearchModelId)}}/);
      assert.ok(html.includes(`https://webview.test/src/webview/${view}/styles.css?v=`));
      assert.match(html, /https:\/\/webview\.test\/src\/webview\/vendor\/codicons\/codicon.css\?v=\d+/);
      const scripts = scriptPaths(html).filter(name => name.includes(`/${view}/scripts/`));
      assert.equal(scripts[0], `/src/webview/${view}/scripts/state.js`);
      assert.equal(new Set(scripts).size, scripts.length);
      assert.ok(scripts.length >= 6);
      if (view === "chat") {
        assert.equal(scripts.at(-1), "/src/webview/chat/scripts/shortcuts.js");
        assert.ok(scripts.indexOf("/src/webview/chat/scripts/state.js") < scripts.indexOf("/src/webview/chat/scripts/message-bus.js"));
      } else {
        assert.equal(scripts.at(-1), `/src/webview/${view}/scripts/script.js`);
      }
      for (const resource of h.resources.filter(item => html.includes(item.uri))) {
        assert.ok(fs.existsSync(resource.path), `Missing referenced resource ${resource.path}`);
        const version = Math.trunc(fs.statSync(resource.path).mtimeMs);
        assert.ok(html.includes(`${resource.uri}?v=${version}`));
      }
    });
  }

  test("unknown routes load the chat template without accessing paths outside the configured roots", t => {
    const h = create(t); const html = h.manager.getHtmlForWebview(h.webview(), "../../../../secret");
    assert.match(html, /src\/webview\/chat\/styles.css/);
    assert.ok(h.resources.every(item => item.path.startsWith(h.context.extensionUri.fsPath + path.sep)));
  });

  test("uses file modification time for cache busting and appends to an existing URI query", t => {
    const h = create(t); h.context.extensionUri = h.vscode.Uri.file(h.extension); h.uriQuery = "?session=fixture";
    h.write("extension/src/webview/chat/chat.html", "{{cspSource}}|{{styleUri}}|{{styleUri}}|{{scriptUri}}|{{huggingFaceIconUri}}|{{markedUri}}|{{initialSearchModelId}}");
    const style = h.write("extension/src/webview/chat/styles.css", "body {}"); fs.utimesSync(style, 1700000000, 1700000000);
    const webview = h.webview(); const html = h.manager.getHtmlForWebview(webview);
    assert.equal((html.match(/styles\.css\?session=fixture&v=1700000000000/g) ?? []).length, 2);
    assert.match(html, /script\.js\?session=fixture&v=0/);
    assert.match(html, /marked\.min\.js\?session=fixture&v=0/);
    assert.ok(html.endsWith("|null"));
    fs.utimesSync(style, 1700000001, 1700000001);
    assert.match(h.manager.getHtmlForWebview(webview), /styles\.css\?session=fixture&v=1700000001000/);
  });

  test("optional Markdown resource mapping failure leaves other resources intact", t => {
    const h = create(t); h.uriError = uri => uri.fsPath.endsWith("marked.min.js");
    const html = h.manager.getHtmlForWebview(h.webview(), "search");
    assert.match(html, /<script src=""><\/script>/); assert.match(html, /search\/scripts\/state.js/);
  });

  for (const id of ["org/model", '</script><script>alert("x")</script>', "org/$&-$`-$'-model", "模型/🧠\n\"quoted\"\\name"]) {
    test(`embeds search model ID as literal JSON safely (${JSON.stringify(id)})`, t => {
      const h = create(t); const html = h.manager.getHtmlForWebview(h.webview(), "search", { initialSearchModelId: id });
      assert.equal(initialModel(html), id);
      assert.doesNotMatch(html, /<script>alert/); assert.doesNotMatch(html, /{{initialSearchModelId}}/);
    });
  }

  test("search without a selected model uses null and IDs do not leak into other views", t => {
    const h = create(t);
    assert.equal(initialModel(h.manager.getHtmlForWebview(h.webview(), "search")), null);
    const html = h.manager.getHtmlForWebview(h.webview(), "chat", { initialSearchModelId: "private-id" });
    assert.ok(!html.includes("private-id"));
  });

  test("opening a panel enables scripts, retains hidden state, sets icon and sends credentials once", t => {
    const h = create(t); h.manager.openPanel(); const panel = h.panels[0];
    assert.equal(panel.viewType, "atlasEditorPanel.chat"); assert.equal(panel.title, "Chat"); assert.equal(panel.column, 1);
    assert.equal(panel.options.enableScripts, true); assert.equal(panel.options.retainContextWhenHidden, true);
    assert.deepEqual(panel.options.localResourceRoots.map(uri => uri.fsPath), h.manager.getLocalResourceRoots().map(uri => uri.fsPath));
    assert.equal(panel.iconPath.fsPath, path.join(h.context.extensionUri.fsPath, "assets", "atlas-logo.svg"));
    assert.match(panel.webview.html, /<title>ATLAS<\/title>/);
    assert.equal(panel.webview.listenerCount(), 1); assert.deepEqual(h.credentials, [panel.webview]);
  });

  test("config, API keys, RAG and Atlas settings reuse one panel and replace the displayed view", t => {
    const h = create(t);
    for (const route of ["config", "api-keys", "rag", "atlas"]) {
      h.manager.openPanel(route);
      const normalized = h.manager.normalizeSelectedView(route);
      assert.match(h.panels[0].webview.html, new RegExp(`src/webview/${normalized}/styles.css`));
    }
    assert.equal(h.panels.length, 1); assert.equal(h.panels[0].viewType, "atlasEditorPanel.config");
    assert.deepEqual(h.panels[0].reveals, [1, 1, 1]); assert.equal(h.credentials.length, 1);
    assert.equal(h.panels[0].webview.listenerCount(), 1);
  });

  test("chat, configuration, library and search panels coexist and are reused independently", t => {
    const h = create(t);
    for (const route of ["chat", "rag", "library", "search"]) { h.manager.openPanel(route); }
    assert.deepEqual(h.panels.map(panel => panel.viewType), ["atlasEditorPanel.chat", "atlasEditorPanel.config", "atlasEditorPanel.library", "atlasEditorPanel.search"]);
    for (const route of ["chat", "atlas", "library", "search"]) { h.manager.openPanel(route); }
    assert.equal(h.panels.length, 4); assert.equal(h.credentials.length, 4);
    assert.ok(h.panels.every(panel => panel.reveals.length === 1));
  });

  test("model details select the requested ID on both new and reused search panels", t => {
    const h = create(t); h.manager.openSearchModelDetails("org/first");
    assert.equal(initialModel(h.panels[0].webview.html), "org/first");
    h.manager.openSearchModelDetails("org/second");
    assert.equal(initialModel(h.panels[0].webview.html), "org/second");
    h.manager.openPanel("search"); assert.equal(initialModel(h.panels[0].webview.html), null);
    assert.equal(h.panels.length, 1);
  });

  test("messages use the current handler and the webview that originated them", async t => {
    const h = create(t); const received = []; h.manager.openPanel("chat"); h.manager.openPanel("library");
    assert.doesNotThrow(() => h.panels[0].webview.receive({ type: "before-handler" }));
    h.manager.setMessageHandler((data, view) => received.push([data, view]));
    h.panels[0].webview.receive({ type: "chat-message" });
    h.manager.setMessageHandler(async (data, view) => { received.push([data, view]); });
    h.panels[1].webview.receive({ type: "library-message" }); await Promise.resolve();
    assert.deepEqual(received, [[{ type: "chat-message" }, h.panels[0].webview], [{ type: "library-message" }, h.panels[1].webview]]);
  });

  for (const asynchronous of [true, false]) {
    test(`logs ${asynchronous ? "asynchronous" : "synchronous"} message-handler failures and accepts subsequent messages`, async t => {
      const h = create(t); const error = new Error("Handler failed"); h.manager.openPanel("chat");
      h.manager.setMessageHandler(() => { if (asynchronous) { return Promise.reject(error); } throw error; });
      assert.doesNotThrow(() => h.panels[0].webview.receive({ type: "fail" })); await Promise.resolve();
      assert.equal(h.logs.length, 1); assert.equal(h.logs[0].args[1], error);
      const received = []; h.manager.setMessageHandler(data => received.push(data));
      h.panels[0].webview.receive({ type: "recovered" }); assert.deepEqual(received, [{ type: "recovered" }]);
    });
  }

  test("broadcasts reach all open panels and safely handle no panels", t => {
    const h = create(t); assert.doesNotThrow(() => h.manager.postMessage({ type: "before-open" }));
    for (const route of ["chat", "config", "library", "search"]) { h.manager.openPanel(route); }
    h.manager.postMessage({ type: "update", value: { selected: "local" } });
    assert.ok(h.panels.every(panel => panel.webview.messages.length === 1));
    for (const panel of h.panels) { assert.deepEqual(panel.webview.messages, [{ type: "update", value: { selected: "local" } }]); }
  });

  for (const route of ["chat", "config", "library", "search"]) {
    test(`disposing ${route} removes its broadcast target and permits reopening without affecting other groups`, t => {
      const h = create(t); h.manager.openPanel(route); h.manager.openPanel(route === "chat" ? "library" : "chat");
      const [closed, other] = h.panels; closed.dispose(); closed.dispose();
      h.manager.postMessage({ type: "after-dispose" });
      assert.deepEqual(closed.webview.messages, []); assert.equal(other.webview.messages.length, 1);
      h.manager.openPanel(route); assert.equal(h.panels.length, 3);
      assert.equal(h.panels[2].viewType, closed.viewType); assert.equal(h.credentials.length, 3);
      h.manager.postMessage({ type: "after-reopen" });
      assert.equal(h.panels[2].webview.messages.length, 1); assert.equal(other.webview.messages.length, 2);
    });
  }

  for (const asynchronous of [true, false]) {
    test(`one ${asynchronous ? "rejected" : "throwing"} broadcast destination cannot prevent delivery to other panels`, async t => {
      const h = create(t); h.manager.openPanel("chat"); h.manager.openPanel("library"); const error = new Error("Post failed");
      h.post = webview => {
        if (webview !== h.panels[0].webview) { return Promise.resolve(true); }
        if (asynchronous) { return Promise.reject(error); } throw error;
      };
      assert.doesNotThrow(() => h.manager.postMessage({ type: "update" })); await Promise.resolve();
      assert.equal(h.panels[1].webview.messages.length, 1);
      assert.ok(h.logs.some(log => log.args.includes(error)));
    });
  }

  test("credential-delivery rejection is handled and does not orphan the newly opened panel", async t => {
    const h = create(t); const error = new Error("Credentials unavailable"); h.sendCredentials = () => Promise.reject(error);
    h.manager.openPanel("chat"); await Promise.resolve();
    assert.ok(h.logs.some(log => log.args.includes(error)));
    h.manager.openPanel("chat"); assert.equal(h.panels.length, 1);
    h.manager.postMessage({ type: "still-open" }); assert.equal(h.panels[0].webview.messages.length, 1);
  });
});
