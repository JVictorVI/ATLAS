import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasContextProfileService: Profiles } = (await loadTypeScript("src/services/AtlasContextProfileService.ts"))({});
const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});
const custom = (changes = {}) => ({
  mode: "custom", historyWindowSize: 17, includeArchitecturalMemory: true,
  includeRagContext: true, includeEditorContext: false, maxEditorContextCharacters: 12345,
  includeStaticAnalysis: true, ragTopK: 11, ragMaxContextCharacters: 23456,
  ...changes,
});
const config = (changes = {}) => ({ llms: { selection: { mode: "local" } }, ...changes });
const presets = [
  ["light", 5, false, false, false, 10000, 2, 4000],
  ["balanced", 8, true, true, false, 20000, 4, 10000],
  ["advanced", 12, true, true, true, 40000, 6, 20000],
];

describe("AtlasContextProfileService", () => {
  for (const [mode, historyWindowSize, memory, rag, analysis, editorLimit, topK, ragLimit] of presets) {
    test(`${mode} defines its documented context budget and permissions`, () => {
      assert.deepEqual(Profiles.getPreset(mode), {
        mode, historyWindowSize, includeArchitecturalMemory: memory, includeRagContext: rag,
        includeEditorContext: true, maxEditorContextCharacters: editorLimit,
        includeStaticAnalysis: analysis, ragTopK: topK, ragMaxContextCharacters: ragLimit,
      });
    });

    test(`${mode} preset effects coordinate retrieval, static analysis and local context growth`, () => {
      const effects = Profiles.getPresetEffects(mode);
      assert.equal(effects.contextProfile.mode, mode);
      assert.deepEqual(effects.rag, { topK, maxContextCharacters: ragLimit });
      assert.deepEqual(effects.staticAnalysis, { enabled: analysis, useInQuickAnalysis: analysis, useInArchitecturalAnalysis: analysis, useInRefactoring: analysis, includeDiagnostics: analysis, includeSymbolRelations: analysis });
      assert.deepEqual(effects.localEngine, { dynamicContextWindow: true });
    });

    test(`${mode} normalization applies the full preset instead of mixing custom overrides`, () => {
      assert.deepEqual(Profiles.normalize(custom({ mode, historyWindowSize: 29, ragTopK: 29, includeEditorContext: false })), Profiles.getPreset(mode));
    });
  }

  test("the default profile is balanced and all preset results are independent copies", () => {
    const first = Profiles.getDefaultProfile();
    assert.equal(first.mode, "balanced");
    first.ragTopK = 30;
    assert.equal(Profiles.getDefaultProfile().ragTopK, 4);
    const light = Profiles.getPreset("light");
    light.includeRagContext = true;
    assert.equal(Profiles.getPreset("light").includeRagContext, false);
  });

  test("custom preset starts with a balanced budget and has no forced preset effects", () => {
    assert.deepEqual(Profiles.getPreset("custom"), { ...Profiles.getDefaultProfile(), mode: "custom" });
    assert.equal(Profiles.getPresetEffects("custom"), null);
    assert.equal(Profiles.getPresetEffects("unknown"), null);
  });

  test("mutating nested preset effects cannot change future profiles or other effects", () => {
    const effects = Profiles.getPresetEffects("advanced");
    effects.contextProfile.historyWindowSize = 0;
    effects.rag.topK = 30;
    effects.staticAnalysis.enabled = false;
    effects.localEngine.dynamicContextWindow = false;
    const next = Profiles.getPresetEffects("advanced");
    assert.equal(next.contextProfile.historyWindowSize, 12);
    assert.equal(next.rag.topK, 6);
    assert.equal(next.staticAnalysis.enabled, true);
    assert.equal(next.localEngine.dynamicContextWindow, true);
  });

  test("valid mode names are preserved and invalid mode names use the specified fallback", () => {
    for (const mode of ["light", "balanced", "advanced", "custom"]) { assert.equal(Profiles.normalizeMode(mode), mode); }
    for (const mode of [undefined, null, "", "LIGHT", "unknown", 1, {}, []]) {
      assert.equal(Profiles.normalizeMode(mode), "balanced");
      assert.equal(Profiles.normalizeMode(mode, "light"), "light");
    }
  });

  test("non-profile values return a fresh copy of the fallback", () => {
    const fallback = Object.freeze(custom());
    for (const value of [undefined, null, true, 10, "advanced", []]) {
      const normalized = Profiles.normalize(value, fallback);
      assert.deepEqual(normalized, fallback);
      assert.notEqual(normalized, fallback);
    }
  });

  test("a complete custom profile preserves valid values and explicit permissions", () => {
    const value = Object.freeze(custom());
    const result = Profiles.normalize(value);
    assert.deepEqual(result, value);
    assert.notEqual(result, value);
  });

  test("partial custom profiles inherit missing fields without re-enabling disabled editor context", () => {
    const fallback = custom();
    assert.deepEqual(Profiles.normalize({ mode: "custom", ragTopK: 7 }, fallback), { ...fallback, ragTopK: 7 });
    assert.deepEqual(Profiles.normalize({ historyWindowSize: 4 }, fallback), { ...fallback, historyWindowSize: 4 });
  });

  test("explicit false switches override an enabled fallback without affecting unrelated values", () => {
    const fallback = custom({ includeEditorContext: true });
    const patch = { mode: "custom", includeArchitecturalMemory: false, includeRagContext: false, includeEditorContext: false, includeStaticAnalysis: false };
    assert.deepEqual(Profiles.normalize(patch, fallback), { ...fallback, ...patch });
  });

  test("malformed switches cannot enable sources disabled in the fallback", () => {
    const fallback = custom({ includeArchitecturalMemory: false, includeRagContext: false, includeStaticAnalysis: false });
    for (const invalid of [null, 0, 1, "true", "false", {}, []]) {
      const result = Profiles.normalize({ mode: "custom", includeArchitecturalMemory: invalid, includeRagContext: invalid, includeEditorContext: invalid, includeStaticAnalysis: invalid }, fallback);
      assert.equal(result.includeArchitecturalMemory, false);
      assert.equal(result.includeRagContext, false);
      assert.equal(result.includeEditorContext, false);
      assert.equal(result.includeStaticAnalysis, false);
    }
  });

  const numericFields = [
    ["historyWindowSize", 0, 30, 17],
    ["maxEditorContextCharacters", 1000, 100000, 12345],
    ["ragTopK", 1, 30, 11],
    ["ragMaxContextCharacters", 1000, 100000, 23456],
  ];
  for (const [field, minimum, maximum, configured] of numericFields) {
    test(`${field} accepts integer values and numeric strings and clamps them to its budget`, () => {
      const fallback = custom();
      for (const [input, expected] of [[minimum - 50, minimum], [maximum + 50, maximum], [minimum, minimum], [maximum, maximum], [configured, configured], [` ${configured} `, configured]]) {
        assert.equal(Profiles.normalize({ mode: "custom", [field]: input }, fallback)[field], expected);
      }
    });

    test(`${field} rejects malformed values instead of truncating them into valid limits`, () => {
      const fallback = custom();
      for (const input of [undefined, null, true, false, NaN, Infinity, -Infinity, 4.5, "4.5", "12tokens", "", "  ", {}, []]) {
        assert.equal(Profiles.normalize({ mode: "custom", [field]: input }, fallback)[field], configured, `Unexpected ${field} from ${JSON.stringify(input)}`);
      }
    });
  }

  test("normalization is idempotent and does not mutate the input or fallback", () => {
    const fallback = custom();
    const input = { mode: "custom", historyWindowSize: 999, ragTopK: -10, includeEditorContext: false };
    const original = structuredClone({ input, fallback });
    const normalized = Profiles.normalize(input, fallback);
    assert.deepEqual(Profiles.normalize(normalized), normalized);
    assert.deepEqual({ input, fallback }, original);
  });

  test("missing custom settings use the balanced default", () => {
    assert.deepEqual(Profiles.resolve(config()), Profiles.getDefaultProfile());
    assert.deepEqual(Profiles.resolve(config({ custom: {} }), "cloud"), Profiles.getDefaultProfile());
  });

  test("local and cloud profiles stay independent and implicit resolution follows the current mode", () => {
    const value = config({ custom: { contextProfiles: { local: { mode: "light" }, cloud: { mode: "advanced" } } } });
    assert.equal(Profiles.resolve(value).mode, "light");
    assert.equal(Profiles.resolve(value, "cloud").mode, "advanced");
    value.llms.selection.mode = "cloud";
    assert.equal(Profiles.resolve(value).mode, "advanced");
    assert.equal(Profiles.resolve(value, "local").mode, "light");
  });

  test("legacy profiles remain usable for both modes when modern profiles are absent", () => {
    const legacy = custom({ includeArchitecturalMemory: false });
    const value = config({ custom: { contextProfile: legacy } });
    assert.deepEqual(Profiles.resolve(value, "local"), legacy);
    assert.deepEqual(Profiles.resolve(value, "cloud"), legacy);
  });

  test("real configuration migration preserves legacy permissions in partial modern profiles", () => {
    const legacy = custom({ includeRagContext: false, includeEditorContext: false });
    const migrated = new AtlasConfigDefaults().mergeWithDefaults({
      custom: { contextProfile: legacy, contextProfileRagVersion: 1, contextProfiles: { local: { mode: "custom", ragTopK: 7 } } },
    });
    assert.deepEqual(Profiles.resolve(migrated, "local"), { ...legacy, ragTopK: 7 });
    assert.deepEqual(Profiles.resolve(migrated, "cloud"), legacy);
  });

  test("modern per-mode profiles take precedence while missing or null entries use legacy settings", () => {
    const value = config({ custom: { contextProfile: { mode: "light" }, contextProfiles: { local: { mode: "advanced" }, cloud: null } } });
    assert.equal(Profiles.resolve(value, "local").mode, "advanced");
    assert.equal(Profiles.resolve(value, "cloud").mode, "light");
    delete value.custom.contextProfiles.cloud;
    assert.equal(Profiles.resolve(value, "cloud").mode, "light");
  });

  test("one mode never inherits the other mode's private settings", () => {
    const value = config({ custom: { contextProfiles: { local: custom({ ragTopK: 22, includeEditorContext: false }) } } });
    assert.deepEqual(Profiles.resolve(value, "cloud"), Profiles.getDefaultProfile());
    const local = Profiles.resolve(value, "local");
    local.ragTopK = 1;
    assert.equal(Profiles.resolve(value, "local").ragTopK, 22);
  });

  test("RAG resolution returns the budget of the selected profile independently of global RAG values", () => {
    const value = config({ rag: { topK: 30, maxContextCharacters: 99999 }, custom: { contextProfiles: { local: { mode: "light" }, cloud: { mode: "advanced" } } } });
    assert.deepEqual(Profiles.resolveRag(value), { topK: 2, maxContextCharacters: 4000 });
    assert.deepEqual(Profiles.resolveRag(value, "cloud"), { topK: 6, maxContextCharacters: 20000 });
    value.llms.selection.mode = "cloud";
    assert.deepEqual(Profiles.resolveRag(value), { topK: 6, maxContextCharacters: 20000 });
  });

  test("custom RAG budgets are normalized and returned as fresh values", () => {
    const value = config({ custom: { contextProfiles: { local: custom({ ragTopK: 100, ragMaxContextCharacters: 1 }) } } });
    const result = Profiles.resolveRag(value);
    assert.deepEqual(result, { topK: 30, maxContextCharacters: 1000 });
    result.topK = 0;
    assert.equal(Profiles.resolveRag(value).topK, 30);
    assert.equal(value.custom.contextProfiles.local.ragTopK, 100);
  });
});
