import { createChatEnvironment } from "./chat-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const modules = [
  "ChatResponseController", "ChatSessionController", "chat/ChatSettingsController", "chat/ChatCloudController", "chat/ChatModelController",
  "chat/ChatHardwareController", "chat/ChatCodeActionController", "chat/ChatHuggingFaceController", "chat/ChatEngineDownloadController",
  "chat/ChatEngineController", "chat/ChatRagSettingsController", "chat/ChatRagEmbeddingController", "chat/ChatRagDocumentsController",
  "chat/ChatRagProjectsController", "chat/ChatEngineState", "chat/ChatSettingsPresenter", "chat/ChatRagStateService",
  "chat/ChatRagIndexingState", "chat/ChatRagIndexTargetSelector",
];
const load = await loadTypeScript("src/providers/ChatMessageRouter.ts", { mockImports: modules.map(name => `./${name}`) });

// Only collaborators are replaced; dispatch, constructor callbacks and generation merging are real.
export function createRouterUnitEnvironment() {
  const h = createChatEnvironment();
  Object.assign(h, { constructed: {}, children: {}, routed: [], apiCalls: [], handlers: {}, responses: [], visible: true });
  const imports = {};
  for (const module of modules) {
    const name = module.split("/").at(-1);
    imports[`./${module}`] = { [name]: class {
      constructor(...args) {
        h.constructed[name] = args;
        const child = new Proxy(this, { get(target, key) {
          if (typeof key !== "string" || key === "then") { return undefined; }
          if (Object.hasOwn(target, key)) { return target[key]; }
          return (...values) => {
            h.routed.push({ module: name, method: key, args: values });
            const handler = h.handlers[`${name}.${key}`];
            if (handler) { return handler(...values); }
            if (key === "serializeActiveGenerations") { return h.responses; }
            if (key === "normalizeRagIndexingMode") { return "incremental"; }
          };
        } });
        h.children[name] = child; return child;
      }
    } };
  }
  h.deps.apiKeyManager.handleMessage = async (data, webview) => {
    h.apiCalls.push({ data, webview }); return h.handleApiKey ? h.handleApiKey(data, webview) : false;
  };
  h.deps.isChatViewVisible = () => h.visible;
  const { ChatMessageRouter } = load(h.vscode, { imports });
  h.router = new ChatMessageRouter(h.deps);
  h.handle = data => h.router.handle(data, h.webview);
  h.send = (type, data = {}) => h.handle({ type, ...data });
  h.isViewing = h.constructed.ChatResponseController[1];
  h.activeGenerations = h.constructed.ChatSessionController[1];
  return h;
}
