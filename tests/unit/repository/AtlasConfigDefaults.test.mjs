import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
const create = () => new AtlasConfigDefaults();
const customProfile = (changes = {}) => ({ mode: "custom", historyWindowSize: 13, includeArchitecturalMemory: true, includeRagContext: false, includeEditorContext: false, maxEditorContextCharacters: 16000, includeStaticAnalysis: false, ragTopK: 3, ragMaxContextCharacters: 8000, ...changes });
const provider = (id = "custom") => ({ id, label: "Custom provider", baseUrl: "https://provider.example.test/v1", apiKeyPlaceholder: "test-token", kind: "openai-compatible" });

describe("AtlasConfigDefaults", () => {
  test("fresh configuration uses local execution with no selected model or cloud provider", () => {
    const config = create().createDefaultConfig();
    assert.equal(config.version, "1.0.0");
    assert.deepEqual(config.llms.selection, { mode: "local", local: { activeModelId: null }, cloud: { providerId: null, activeModelId: null } });
    assert.deepEqual(config.llms.localModels, {});
    assert.deepEqual(config.general, { theme: "system", autoSave: true, logLevel: "info" });
    assert.equal(config.ui.defaultView, "chat");
    assert.equal(config.ui.sideBarLocation, "left");
  });

  test("cloud defaults provide bounded requests and optional-parameter compatibility controls", () => {
    assert.deepEqual(create().createDefaultConfig().cloudConfigs, { limitPayload: true, dynamicMaxTokens: false, sendOnlyRequiredParameters: false, maxTokens: 8192, timeout: 30, temperature: 0.4, topP: 0.95, stream: true });
  });

  test("RAG defaults permit local context while keeping cloud context opt-in and embeddings offline", () => {
    const rag = create().createDefaultConfig().rag;
    assert.equal(rag.enabled, true);
    assert.equal(rag.allowLocalContext, true);
    assert.equal(rag.allowCloudContext, false);
    assert.equal(rag.offlineOnly, true);
    assert.equal(rag.embeddingModel, "atlas-embedding");
    assert.ok(rag.chunkSize > rag.chunkOverlap && rag.chunkOverlap >= 0);
    assert.ok(rag.maxFileSizeBytes > 0 && rag.externalDocumentMaxFileSizeBytes > 0);
    assert.equal(rag.excludeActiveFile, true);
    assert.equal(rag.useInCodeEditing, false);
    assert.equal(rag.indexOnStartup, false);
    assert.equal(rag.indexingMode, "incremental");
    assert.deepEqual(rag.ignoredPaths, ["node_modules", "dist", ".git"]);
    assert.ok(rag.allowedExtensions.includes(".ts") && rag.allowedExtensions.includes(".py"));
    assert.equal(new Set(rag.allowedExtensions).size, rag.allowedExtensions.length);
  });

  test("default custom settings include independent profiles, refactoring and local engine preferences", () => {
    const config = create().createDefaultConfig();
    assert.equal(config.custom.contextProfileRagVersion, 1);
    assert.equal(config.custom.contextProfiles.local.mode, "balanced");
    assert.equal(config.custom.contextProfiles.cloud.mode, "balanced");
    assert.notEqual(config.custom.contextProfiles.local, config.custom.contextProfiles.cloud);
    assert.deepEqual(config.custom.refactoring, { enabled: true, useModelIntentDetection: true });
    assert.equal(config.custom.localEngine.dynamicContextWindow, true);
    assert.equal(config.custom.localEngine.timeout, 30);
    assert.equal(config.custom.staticAnalysis.includeDiagnostics, false);
    assert.equal(config.custom.saveInterruptedResponses, true);
  });

  test("built-in provider entries have unique identities, HTTPS endpoints and the right protocols", () => {
    const providers = create().createDefaultConfig().providers;
    assert.equal(new Set(providers.map(item => item.id)).size, providers.length);
    assert.ok(providers.every(item => item.id && item.label && item.apiKeyPlaceholder && new URL(item.baseUrl).protocol === "https:"));
    assert.equal(providers.find(item => item.id === "Claude").kind, "claude");
    assert.equal(providers.find(item => item.id === "Gemini").kind, "gemini");
    assert.equal(providers.find(item => item.id === "OpenAI").kind, "openai-compatible");
  });

  test("default timestamps are regenerated for each configuration", t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
    const defaults = create();
    assert.equal(defaults.createDefaultConfig().updatedAt, "2023-11-14T22:13:20.000Z");
    t.mock.timers.tick(1000);
    assert.equal(defaults.createDefaultConfig().updatedAt, "2023-11-14T22:13:21.000Z");
  });

  test("mutating nested defaults cannot affect another configuration or execution profile", () => {
    const defaults = create();
    const config = defaults.createDefaultConfig();
    config.rag.ignoredPaths.push("private");
    config.rag.allowedExtensions.length = 0;
    config.providers[0].label = "Changed";
    config.custom.contextProfiles.local.historyWindowSize = 30;
    config.custom.localEngine.timeout = 0;
    const next = defaults.createDefaultConfig();
    assert.equal(next.rag.ignoredPaths.includes("private"), false);
    assert.ok(next.rag.allowedExtensions.length > 0);
    assert.notEqual(next.providers[0].label, "Changed");
    assert.equal(config.custom.contextProfiles.cloud.historyWindowSize, 8);
    assert.equal(next.custom.contextProfiles.local.historyWindowSize, 8);
    assert.equal(next.custom.localEngine.timeout, 30);
  });

  test("merging an empty config fills all sections with defaults", t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
    const defaults = create();
    assert.deepEqual(defaults.mergeWithDefaults({}), defaults.createDefaultConfig());
  });

  test("partial preferences retain explicit false and zero values while gaining new defaults", () => {
    const config = create().mergeWithDefaults({ general: { autoSave: false }, cloudConfigs: { limitPayload: false, temperature: 0, topP: 0, stream: false }, rag: { enabled: false, allowLocalContext: false, allowCloudContext: false, ignoredPaths: [] }, ui: { showTips: false }, custom: { localEngine: { timeout: 0, dynamicContextWindow: false }, refactoring: { enabled: false, useModelIntentDetection: false } } });
    assert.equal(config.general.autoSave, false);
    assert.equal(config.general.theme, "system");
    assert.equal(config.cloudConfigs.temperature, 0);
    assert.equal(config.cloudConfigs.topP, 0);
    assert.equal(config.cloudConfigs.limitPayload, false);
    assert.equal(config.cloudConfigs.stream, false);
    assert.equal(config.rag.enabled, false);
    assert.deepEqual(config.rag.ignoredPaths, []);
    assert.equal(config.custom.localEngine.timeout, 0);
    assert.equal(config.custom.localEngine.dynamicContextWindow, false);
    assert.equal(config.custom.refactoring.enabled, false);
    assert.equal(config.ui.showTips, false);
  });

  test("legacy cloudSecurity and LLM request defaults migrate with modern cloudConfigs taking priority", () => {
    const config = create().mergeWithDefaults({ cloudSecurity: { timeout: 77, maxTokens: 200, limitPayload: false, temperature: 0.1 }, llms: { defaults: { temperature: 0.2, maxTokens: 400, topP: 0.7, stream: false } }, cloudConfigs: { maxTokens: 600, temperature: 0.3 } });
    assert.equal(config.cloudConfigs.timeout, 77);
    assert.equal(config.cloudConfigs.limitPayload, false);
    assert.equal(config.cloudConfigs.maxTokens, 600);
    assert.equal(config.cloudConfigs.temperature, 0.3);
    assert.equal(config.cloudConfigs.topP, 0.7);
    assert.equal(config.cloudConfigs.stream, false);
    assert.equal("cloudSecurity" in config, false);
  });

  test("legacy LLM migration ignores incorrectly typed or non-finite request values", () => {
    for (const invalid of [NaN, Infinity, -Infinity, "0.5", null]) {
      const config = create().mergeWithDefaults({ llms: { defaults: { temperature: invalid, maxTokens: invalid, topP: invalid, stream: "false" } } });
      assert.equal(config.cloudConfigs.temperature, 0.4);
      assert.equal(config.cloudConfigs.maxTokens, 8192);
      assert.equal(config.cloudConfigs.topP, 0.95);
      assert.equal(config.cloudConfigs.stream, true);
    }
    const zero = create().mergeWithDefaults({ llms: { defaults: { temperature: 0, topP: 0, stream: false } } });
    assert.equal(zero.cloudConfigs.temperature, 0);
    assert.equal(zero.cloudConfigs.topP, 0);
    assert.equal(zero.cloudConfigs.stream, false);
  });

  test("modern cloud settings remain independent of subsequent local LLM defaults", () => {
    const defaults = create();
    const original = defaults.createDefaultConfig();
    original.cloudConfigs.temperature = 0.9;
    original.llms.defaults.temperature = 0.1;
    assert.equal(defaults.mergeWithDefaults(original).cloudConfigs.temperature, 0.9);
  });

  for (const includeSupportFiles of [true, false]) {
    test(`legacy support-file inclusion migrates both Markdown and config flags (${includeSupportFiles})`, () => {
      const result = create().mergeWithDefaults({ rag: { includeSupportFiles } });
      assert.equal(result.rag.includeMarkdownFiles, includeSupportFiles);
      assert.equal(result.rag.includeConfigFiles, includeSupportFiles);
      assert.equal("includeSupportFiles" in result.rag, false);
    });
  }

  test("modern support-file flags override legacy values independently", () => {
    const rag = create().mergeWithDefaults({ rag: { includeSupportFiles: true, includeMarkdownFiles: false } }).rag;
    assert.equal(rag.includeMarkdownFiles, false);
    assert.equal(rag.includeConfigFiles, true);
  });

  test("UI location accepts right and falls back to left for unsupported values", () => {
    const defaults = create();
    assert.equal(defaults.mergeWithDefaults({ ui: { sideBarLocation: "right" } }).ui.sideBarLocation, "right");
    for (const location of [undefined, null, "bottom", "RIGHT", 1]) { assert.equal(defaults.mergeWithDefaults({ ui: { sideBarLocation: location } }).ui.sideBarLocation, "left"); }
  });

  test("partial LLM selections preserve identities and fill missing nested branches", () => {
    const config = create().mergeWithDefaults({ llms: { selection: { mode: "cloud", cloud: { providerId: "custom" } }, localModels: { local: { id: "local", enabled: false, parameters: { contextWindow: 4096 }, custom: { systemPrompt: "model behavior" } } } } });
    assert.deepEqual(config.llms.selection, { mode: "cloud", local: { activeModelId: null }, cloud: { providerId: "custom", activeModelId: null } });
    assert.equal(config.llms.localModels.local.enabled, false);
    assert.equal(config.llms.localModels.local.custom.systemPrompt, "model behavior");
  });

  test("custom extension fields and engine paths survive default merging", () => {
    const result = create().mergeWithDefaults({ custom: { feature: { marker: "preserve" }, localEngine: { enginesDir: "/custom/engines", llamaServerPath: "/custom/llama", engineType: "cuda" }, staticAnalysis: { enabled: false, includeDiagnostics: true } } });
    assert.deepEqual(result.custom.feature, { marker: "preserve" });
    assert.equal(result.custom.localEngine.engineType, "cuda");
    assert.equal(result.custom.localEngine.enginesDir, "/custom/engines");
    assert.equal(result.custom.localEngine.llamaServerPath, "/custom/llama");
    assert.equal(result.custom.localEngine.prepareOnAtlasOpen, true);
    assert.equal(result.custom.staticAnalysis.enabled, false);
    assert.equal(result.custom.staticAnalysis.includeDiagnostics, true);
    assert.equal(result.custom.staticAnalysis.useInRefactoring, true);
  });

  test("legacy custom profiles inherit old global RAG budgets once", () => {
    const defaults = create();
    const migrated = defaults.mergeWithDefaults({ rag: { topK: 9, maxContextCharacters: 18000 }, custom: { contextProfile: customProfile() } });
    for (const mode of ["local", "cloud"]) {
      assert.equal(migrated.custom.contextProfiles[mode].ragTopK, 9);
      assert.equal(migrated.custom.contextProfiles[mode].ragMaxContextCharacters, 18000);
      assert.equal(migrated.custom.contextProfiles[mode].includeEditorContext, false);
    }
    assert.equal(migrated.custom.contextProfileRagVersion, 1);
    migrated.rag.topK = 20;
    assert.equal(defaults.mergeWithDefaults(migrated).custom.contextProfiles.local.ragTopK, 9);
  });

  test("profile migration affects only custom modes and retains preset budgets", () => {
    const config = create().mergeWithDefaults({ rag: { topK: 9, maxContextCharacters: 18000 }, custom: { contextProfiles: { local: customProfile(), cloud: { mode: "advanced" } } } });
    assert.equal(config.custom.contextProfiles.local.ragTopK, 9);
    assert.equal(config.custom.contextProfiles.cloud.ragTopK, 6);
    assert.equal(config.custom.contextProfiles.cloud.ragMaxContextCharacters, 20000);
  });

  test("already migrated profiles preserve separate local and cloud budgets", () => {
    const config = create().mergeWithDefaults({ rag: { topK: 29 }, custom: { contextProfileRagVersion: 1, contextProfiles: { local: customProfile({ ragTopK: 5 }), cloud: customProfile({ ragTopK: 7 }) } } });
    assert.equal(config.custom.contextProfiles.local.ragTopK, 5);
    assert.equal(config.custom.contextProfiles.cloud.ragTopK, 7);
  });

  test("partial modern profiles inherit legacy context restrictions without crossing execution modes", () => {
    const config = create().mergeWithDefaults({ custom: { contextProfileRagVersion: 1, contextProfile: customProfile(), contextProfiles: { local: { mode: "custom", historyWindowSize: 2 }, cloud: { mode: "light" } } } });
    assert.equal(config.custom.contextProfiles.local.includeEditorContext, false);
    assert.equal(config.custom.contextProfiles.local.historyWindowSize, 2);
    assert.equal(config.custom.contextProfiles.cloud.mode, "light");
    assert.equal(config.custom.contextProfiles.cloud.historyWindowSize, 5);
  });

  test("provider overrides retain built-in defaults and deduplicate IDs with the last value winning", () => {
    const defaults = create();
    const config = defaults.mergeWithDefaults({ providers: [{ id: "OpenAI", label: "Renamed" }, provider(), { ...provider(), label: "Last label" }] });
    assert.equal(config.providers.filter(item => item.id === "OpenAI").length, 1);
    assert.equal(config.providers.find(item => item.id === "OpenAI").label, "Renamed");
    assert.equal(config.providers.find(item => item.id === "OpenAI").kind, "openai-compatible");
    assert.equal(config.providers.find(item => item.id === "custom").label, "Last label");
    assert.deepEqual(defaults.mergeWithDefaults({ providers: [] }).providers, defaults.createDefaultConfig().providers);
  });

  for (const providers of [null, {}, "broken", 42]) {
    test(`a malformed provider catalog cannot discard unrelated preferences (${JSON.stringify(providers)})`, () => {
      const config = create().mergeWithDefaults({ providers, general: { theme: "dark" }, ui: { sideBarLocation: "right" } });
      assert.equal(config.general.theme, "dark");
      assert.equal(config.ui.sideBarLocation, "right");
      assert.ok(config.providers.some(item => item.id === "OpenAI"));
      assert.ok(config.providers.every(item => typeof item.id === "string" && item.id));
    });
  }

  test("malformed provider entries are isolated from valid provider records", () => {
    const result = create().mergeWithDefaults({ providers: [null, false, 10, "bad", {}, { id: "" }, { id: 123 }, provider()] });
    assert.equal(result.providers.filter(item => item.id === "custom").length, 1);
    assert.ok(result.providers.every(item => typeof item.id === "string" && item.id.trim()));
    assert.ok(result.providers.some(item => item.id === "Claude"));
  });

  test("merging does not mutate legacy input and becomes stable after migration", () => {
    const defaults = create();
    const source = { version: "custom-version", updatedAt: "2025-01-01T00:00:00.000Z", cloudSecurity: { timeout: 42 }, rag: { includeSupportFiles: false, topK: 8 }, custom: { contextProfile: customProfile() }, providers: [provider()] };
    const before = structuredClone(source);
    const first = defaults.mergeWithDefaults(source);
    assert.deepEqual(source, before);
    assert.equal(first.version, "custom-version");
    assert.equal(first.updatedAt, source.updatedAt);
    assert.deepEqual(defaults.mergeWithDefaults(first), first);
  });
});
