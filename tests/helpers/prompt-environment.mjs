import { loadTypeScript } from "./load-typescript.mjs";

const { AtlasPromptAssemblyService } = (await loadTypeScript("src/prompt/AtlasPromptAssemblyService.ts"))({});
const { AtlasPromptModeResolver } = (await loadTypeScript("src/prompt/AtlasPromptModeResolver.ts"))({});
const { AtlasSystemPromptPolicyService } = (await loadTypeScript("src/prompt/AtlasSystemPromptPolicyService.ts"))({});
const { AtlasPromptCustomizationService } = (await loadTypeScript("src/prompt/AtlasPromptCustomizationService.ts"))({});
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});

export const customProfile = (changes = {}) => ({
  mode: "custom", historyWindowSize: 8, includeArchitecturalMemory: true,
  includeRagContext: true, includeEditorContext: true, maxEditorContextCharacters: 20000,
  includeStaticAnalysis: false, ragTopK: 4, ragMaxContextCharacters: 10000,
  ...changes,
});

export function createPromptEnvironment(t, mode = "developer-assistant") {
  t.mock.method(console, "log", () => {});
  const h = { mode, customization: null, calls: [] };
  const policy = { buildBaseSystemMessage(selectedMode) { h.calls.push(["policy", selectedMode]); return `Base policy: ${selectedMode}`; } };
  const customization = { buildCustomizationBlock() { h.calls.push(["customization"]); return h.customization; } };
  const resolver = { resolve(input) { h.calls.push(["resolve", structuredClone(input)]); return h.mode; } };
  return Object.assign(h, { policy, customizationService: customization, resolver, service: new AtlasPromptAssemblyService(policy, customization, resolver) });
}

export function createRealPromptEnvironment(t) {
  t.mock.method(console, "log", () => {});
  const h = { config: new AtlasConfigDefaults().createDefaultConfig(), repositoryReads: 0 };
  const repository = { load() { h.repositoryReads++; return structuredClone(h.config); } };
  h.service = new AtlasPromptAssemblyService(new AtlasSystemPromptPolicyService(repository), new AtlasPromptCustomizationService(repository), new AtlasPromptModeResolver());
  return h;
}
