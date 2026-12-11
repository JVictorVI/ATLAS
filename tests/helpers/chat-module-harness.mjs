import { createChatEnvironment } from "./chat-environment.mjs";
import { loadTypeScript } from "./load-typescript.mjs";

const collaborators = {
  engineState: "ChatEngineState",
  presenter: "ChatSettingsPresenter",
  ragState: "ChatRagStateService",
  indexingState: "ChatRagIndexingState",
  targetSelector: "ChatRagIndexTargetSelector",
};
const argumentsByModule = {
  ChatRagIndexingState: [],
  ChatSettingsPresenter: ["deps", "engineState"],
  ChatSettingsController: ["deps", "presenter", "engineState", "ragState"],
  ChatEngineController: ["deps", "engineState"],
  ChatEngineDownloadController: ["deps", "engineState", "presenter"],
  ChatRagSettingsController: ["deps", "ragState"],
  ChatRagEmbeddingController: ["deps", "ragState"],
  ChatRagDocumentsController: ["deps", "indexingState"],
  ChatRagProjectsController: ["deps", "indexingState", "targetSelector"],
};

// This builds controllers directly, without routing messages through ChatMessageRouter.
export async function moduleHarness(name) {
  const loaders = new Map();
  async function prepare(moduleName) {
    if (loaders.has(moduleName)) { return; }
    loaders.set(moduleName, await loadTypeScript(`src/providers/chat/${moduleName}.ts`));
    for (const argument of argumentsByModule[moduleName] ?? ["deps"]) {
      if (collaborators[argument]) { await prepare(collaborators[argument]); }
    }
  }
  await prepare(name);
  return () => {
    const h = createChatEnvironment();
    const instances = new Map();
    function instance(moduleName) {
      if (!instances.has(moduleName)) {
        const exports = loaders.get(moduleName)(h.vscode);
        const args = (argumentsByModule[moduleName] ?? ["deps"]).map(argument =>
          argument === "deps" ? h.deps : instance(collaborators[argument]),
        );
        instances.set(moduleName, new exports[moduleName](...args));
      }
      return instances.get(moduleName);
    }
    h.controller = instance(name);
    for (const [field, moduleName] of Object.entries(collaborators)) {
      if (instances.has(moduleName)) { h[field] = instances.get(moduleName); }
    }
    return h;
  };
}
