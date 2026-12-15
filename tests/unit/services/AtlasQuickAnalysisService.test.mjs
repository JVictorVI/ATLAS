import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deferred, until } from "../../helpers/async.mjs";
import { createQuickAnalysisServiceEnvironment as create, quickIssue } from "../../helpers/quick-analysis-environment.mjs";
import { createRealPromptEnvironment } from "../../helpers/prompt-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasQuickAnalysisService } = (await loadTypeScript("src/services/AtlasQuickAnalysisService.ts"))({});
const severities = { low: ["low", "baixo", "baixa", "leve", "azul", "blue", "info", "informational"], medium: ["medium", "médio", "média", "moderado", "moderada", "amarelo", "yellow", "warning"], high: ["high", "alto", "alta", "grave", "severo", "severa", "vermelho", "red", "error", "critical"] };
const categories = {
  coupling: ["coupling", "acoplamento", "tight coupling", "temporal-coupling", "acoplamento temporal"],
  cohesion: ["cohesion", "coesão", "low-cohesion", "baixa coesão"],
  responsibility: ["responsibility", "responsibilities", "responsabilidade", "responsabilidades", "SRP", "single responsibility"],
  abstraction: ["abstraction", "abstração", "abstract", "interface", "contract", "contrato"],
  dependency: ["dependency", "dependencies", "dependência", "dependências", "concrete_dependency", "DIP", "dependency inversion"],
  layering: ["layering", "layer", "layers", "camada", "camadas", "layer violation", "quebra de camada"],
  solid: ["SOLID", "OCP", "LSP", "ISP"],
  grasp: ["GRASP", "controller", "creator", "information expert"],
  maintainability: ["maintainability", "manutenibilidade", "manutenção", "complexity", "complexidade", "duplication", "duplicação"],
};

describe("AtlasQuickAnalysisService", () => {
  test("forces quick mode, excludes ambient contexts and forwards the assembled messages and abort signal", async t => {
    const h = create(t);
    const controller = new AbortController();
    assert.deepEqual(await h.analyze(controller.signal), [quickIssue()]);
    const input = h.calls.find(([name]) => name === "assemble")[1];
    assert.deepEqual({ ...input, userQuestion: "prompt" }, { forcedMode: "quick-analysis", userQuestion: "prompt", history: [], analysisContext: [], ragContext: [], hasCodeContext: true });
    assert.match(input.userQuestion, /Arquivo: target\.ts/);
    assert.match(input.userQuestion, /Linguagem: typescript/);
    assert.match(input.userQuestion, /Total de linhas recebidas: 3/);
    assert.ok(input.userQuestion.includes("1 | first\n2 | second\n3 | third"));
    assert.match(input.userQuestion, /Coleta estática desativada/);
    assert.deepEqual(h.calls.find(([name]) => name === "infer"), ["infer", h.promptMessages, undefined, { signal: controller.signal }]);
    assert.equal(h.calls.some(([name]) => name === "collect"), false);
  });

  test("numbered prompts preserve indentation, Unicode, blank lines and CRLF line counts with optional metadata absent", async t => {
    const h = create(t);
    await h.service.analyzeCode(h.document, "  ação 🔧\r\n\tvalue\r\n");
    const prompt = h.calls.find(([name]) => name === "assemble")[1].userQuestion;
    assert.ok(prompt.includes("1 |   ação 🔧\n2 | \tvalue\n3 | "));
    assert.match(prompt, /Total de linhas recebidas: 3/);
    assert.equal(prompt.includes("Arquivo:"), false);
    assert.equal(prompt.includes("Linguagem:"), false);
    assert.equal(prompt.includes("undefined"), false);
  });

  for (const [diagnostics, relations] of [[false, false], [true, false], [false, true], [true, true]]) {
    test(`static context includes only enabled diagnostics=${diagnostics}, relations=${relations}`, async t => {
      const h = create(t);
      h.staticEnabled = true; h.staticConfig = { includeDiagnostics: diagnostics, includeSymbolRelations: relations };
      await h.analyze();
      const prompt = h.calls.find(([name]) => name === "assemble")[1].userQuestion;
      assert.match(prompt, /Structure summary/);
      assert.equal(prompt.includes("Diagnostics summary"), diagnostics);
      assert.equal(prompt.includes("Relations summary"), relations);
      assert.deepEqual(h.calls.find(([name]) => name === "collect"), ["collect", h.document]);
      assert.deepEqual(h.calls[0], ["staticEnabled", "quick-analysis"]);
    });
  }

  for (const [severity, aliases] of Object.entries(severities)) {
    test(`normalizes every supported ${severity} severity alias`, async t => {
      const h = create(t);
      h.response = JSON.stringify(aliases.map(value => quickIssue({ severity: `  ${value.toUpperCase()}  ` })));
      assert.deepEqual((await h.analyze()).map(issue => issue.severity), aliases.map(() => severity));
    });
  }

  for (const [category, aliases] of Object.entries(categories)) {
    test(`normalizes every supported ${category} category alias`, async t => {
      const h = create(t);
      h.response = JSON.stringify(aliases.map(value => quickIssue({ category: ` ${value.toUpperCase()} ` })));
      assert.deepEqual((await h.analyze()).map(issue => issue.category), aliases.map(() => category));
    });
  }

  test("accepts raw, fenced and prose-wrapped arrays, including brackets and quotes inside diagnostic text", async t => {
    const h = create(t);
    const issue = quickIssue({ message: 'Map[key] and "quoted text"' });
    for (const content of [JSON.stringify([issue]), `\n\`\`\`json\n${JSON.stringify([issue])}\n\`\`\`\n`, `Resultado:\n${JSON.stringify([issue])}\nFim.`]) {
      h.response = content;
      assert.deepEqual(await h.analyze(), [issue]);
    }
    h.response = "[]";
    assert.deepEqual(await h.analyze(), []);
  });

  test("malformed responses fail explicitly instead of reporting no findings", async t => {
    const h = create(t);
    for (const content of ["", "No JSON here", "{}", "[broken]", '[{"startLine":1,}]', "[1"] ) {
      h.response = content;
      await assert.rejects(h.analyze(), /JSON|array|Unexpected|position|property|Expected/i);
    }
  });

  test("invalid records are dropped individually while valid findings keep their original order", async t => {
    const h = create(t);
    const first = quickIssue({ message: "First" });
    const second = quickIssue({ message: "Second" });
    h.response = JSON.stringify([null, false, 42, "text", [], {}, first, quickIssue({ startLine: 0 }), quickIssue({ endLine: 0 }), quickIssue({ message: "  " }), quickIssue({ severity: "unknown" }), second]);
    assert.deepEqual(await h.analyze(), [first, second]);
  });

  test("line numbers accept integers and decimal integer strings without coercing booleans, arrays or other numeric notation", async t => {
    const h = create(t);
    h.response = JSON.stringify([quickIssue({ startLine: " 1 ", endLine: "2" }), ...[true, [1], "0x1", "1e0", 1.5, null, {}].map(startLine => quickIssue({ startLine })), quickIssue({ startLine: 1, endLine: true }), quickIssue({ startLine: 1, endLine: [2] })]);
    assert.deepEqual(await h.analyze(), [quickIssue()]);
  });

  test("classifier fields require known string aliases and reject inherited object names", async t => {
    const h = create(t);
    h.response = JSON.stringify([quickIssue(), ...["constructor", ["high"], {}, true].map(severity => quickIssue({ severity })), ...["constructor", ["coupling"], {}, 42].map(category => quickIssue({ category }))]);
    assert.deepEqual(await h.analyze(), [quickIssue()]);
  });

  test("diagnostic text is trimmed, optional details default to empty strings and structured values are not stringified", async t => {
    const h = create(t);
    h.response = JSON.stringify([
      { startLine: 1, endLine: 2, severity: "medium", category: "coupling", message: "  Valid  ", impact: {}, suggestion: ["text"] },
      quickIssue({ message: {} }), quickIssue({ message: 42 }), quickIssue({ message: false }),
    ]);
    assert.deepEqual(await h.analyze(), [quickIssue({ message: "Valid", impact: "", suggestion: "" })]);
  });

  test("legacy impact and suggestion aliases retain nullish precedence and explicit empty details", async t => {
    const h = create(t);
    h.response = JSON.stringify([
      quickIssue({ impact: undefined, suggestion: undefined, problem: " Problem ", recommendation: " Recommendation " }),
      quickIssue({ impact: null, suggestion: null, consequence: " Consequence ", fix: " Fix " }),
      quickIssue({ impact: "", suggestion: "", problem: "Unused", fix: "Unused" }),
    ]);
    assert.deepEqual(await h.analyze(), [quickIssue({ impact: "Problem", suggestion: "Recommendation" }), quickIssue({ impact: "Consequence", suggestion: "Fix" }), quickIssue({ impact: "", suggestion: "" })]);
  });

  test("pre-canceled requests skip structure collection, prompt assembly and inference", async t => {
    const h = create(t);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(h.analyze(controller.signal), { name: "AbortError" });
    assert.deepEqual(h.calls, []);
  });

  test("cancellation while collecting symbols prevents subsequent static work and inference", async t => {
    const h = create(t);
    h.staticEnabled = true;
    const gate = deferred();
    const controller = new AbortController();
    let collecting = false;
    h.structure.collect = () => { collecting = true; return gate.promise; };
    const pending = h.analyze(controller.signal);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await until(() => collecting);
    controller.abort(); gate.resolve({ symbols: [] });
    await rejected;
    assert.equal(h.calls.some(([name]) => ["summary", "diagnostics", "relations", "assemble", "infer"].includes(name)), false);
  });

  test("cancellation during prompt assembly prevents inference dispatch", async t => {
    const h = create(t);
    const controller = new AbortController();
    h.assembly.buildMessages = () => { controller.abort(); return { messages: h.promptMessages }; };
    await assert.rejects(h.analyze(controller.signal), { name: "AbortError" });
    assert.equal(h.calls.some(([name]) => name === "infer"), false);
  });

  test("cancellation while symbol relations are pending prevents prompt assembly and inference", async t => {
    const h = create(t);
    h.staticEnabled = true;
    const gate = deferred(); const controller = new AbortController();
    let entered = false;
    h.structure.buildSymbolRelationsSummary = () => { entered = true; return gate.promise; };
    const pending = h.analyze(controller.signal);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await until(() => entered);
    controller.abort(); gate.resolve("Canceled relations");
    await rejected;
    assert.equal(h.calls.some(([name]) => ["assemble", "infer"].includes(name)), false);
  });

  test("an inference result arriving after cancellation is rejected before JSON parsing", async t => {
    const h = create(t);
    const gate = deferred();
    const controller = new AbortController();
    h.infer = () => gate.promise;
    const pending = h.analyze(controller.signal);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await until(() => h.calls.some(([name]) => name === "infer"));
    controller.abort(); gate.resolve({ content: "Malformed output must not be parsed" });
    await rejected;
  });

  for (const stage of ["structure", "assembly", "inference"]) {
    test(`${stage} failures propagate their original error without producing findings`, async t => {
      const h = create(t);
      const error = new Error("Dependency unavailable");
      if (stage === "structure") { h.staticEnabled = true; h.structure.collect = async () => { throw error; }; }
      if (stage === "assembly") { h.assembly.buildMessages = () => { throw error; }; }
      if (stage === "inference") { h.infer = async () => { throw error; }; }
      await assert.rejects(h.analyze(), thrown => thrown === error);
      if (stage !== "inference") { assert.equal(h.calls.some(([name]) => name === "infer"), false); }
    });
  }

  test("real prompt assembly uses the quick policy without reading customization or carrying conversation context", async t => {
    const real = createRealPromptEnvironment(t);
    let sent;
    const service = new AtlasQuickAnalysisService(real.service, { sendChat: async messages => { sent = messages; return { content: "[]" }; } }, {}, { isStaticAnalysisEnabledFor: () => false });
    assert.deepEqual(await service.analyzeCode({}, "function example() {}", "typescript", "example.ts"), []);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].role, "system");
    assert.match(sent[0].content, /retornar exclusivamente uma lista JSON/);
    assert.match(sent[1].content, /1 \| function example\(\) \{\}/);
    assert.equal(real.repositoryReads, 0);
  });
});
