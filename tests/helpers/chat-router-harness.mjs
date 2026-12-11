import { loadTypeScript } from "./load-typescript.mjs";
import { createChatEnvironment } from "./chat-environment.mjs";

const loadRouter = await loadTypeScript("src/providers/ChatMessageRouter.ts");
export { deferred, until } from "./async.mjs";

export function createHarness() {
  const h = createChatEnvironment();
  const { ChatMessageRouter } = loadRouter(h.vscode);
  const router = new ChatMessageRouter(h.deps);
  return Object.assign(h, {
    router,
    send: (type, data = {}) => router.handle({ type, ...data }, h.webview),
  });
}
