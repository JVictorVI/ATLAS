import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createDocumentStructureEnvironment as create } from "../../helpers/document-structure-environment.mjs";
import { deferred, until } from "../../helpers/async.mjs";

describe("AtlasDocumentStructureService", () => {
  test("missing or empty language symbols return textual context with document metadata and an explicit limitation", async t => {
    const h = create(t);
    for (const provided of [undefined, null, []]) {
      h.symbols = provided;
      const structure = await h.service.collect(h.document);
      assert.equal(structure.fileName, "main.ts");
      assert.equal(structure.languageId, "typescript");
      assert.equal(structure.lineCount, 100);
      assert.equal(structure.extractionLevel, "text");
      assert.deepEqual(structure.symbols, []);
      assert.equal(structure.totalSymbols, 0);
      assert.match(structure.limitations[0], /não disponibilizou símbolos/);
    }
    assert.deepEqual(h.calls[0], ["vscode.executeDocumentSymbolProvider", h.document.uri]);
    assert.deepEqual(h.warnings, []);
  });

  test("symbol provider failures preserve usable textual metadata and report the collection limitation", async t => {
    const h = create(t);
    const error = new Error("Language server unavailable");
    h.provideSymbols = async () => { throw error; };
    const result = await h.service.collect(h.document);
    assert.equal(result.extractionLevel, "text");
    assert.equal(result.fileName, "main.ts");
    assert.match(result.limitations[0], /conteúdo textual/);
    assert.equal(h.warnings[0][1], error);
  });

  test("hierarchical symbols retain children, normalized details and one-based ranges without mutating provider objects", async t => {
    const h = create(t);
    const kinds = h.vscode.SymbolKind;
    const child = h.symbol("method", kinds.Method, { start: 2, end: 3 });
    const ignored = h.symbol("literal", kinds.String);
    const parent = h.symbol("Service", kinds.Class, { start: 0, end: 8, detail: "  implements Contract  ", children: [child, ignored] });
    h.symbols = [parent];
    const before = JSON.stringify(parent);
    const result = await h.service.collect(h.document);
    assert.equal(result.extractionLevel, "symbols");
    assert.equal(result.totalSymbols, 2);
    assert.deepEqual(result.limitations, []);
    assert.deepEqual(result.symbols, [{ name: "Service", kind: "Classe", detail: "implements Contract", startLine: 1, endLine: 9, children: [{ name: "method", kind: "Método", detail: undefined, startLine: 3, endLine: 4, children: [] }] }]);
    assert.equal(JSON.stringify(parent), before);
    result.symbols[0].children[0].name = "changed";
    assert.equal(child.name, "method");
  });

  test("relevant symbol kinds have stable labels while literal-value kinds are omitted", async t => {
    const h = create(t);
    const labels = { File: "Arquivo", Module: "Módulo", Namespace: "Namespace", Package: "Pacote", Class: "Classe", Method: "Método", Property: "Propriedade", Field: "Campo", Constructor: "Construtor", Enum: "Enum", Interface: "Interface", Function: "Função", Variable: "Variável", Constant: "Constante", EnumMember: "Membro de enum", Struct: "Struct", Event: "Evento", Operator: "Operador", TypeParameter: "Parâmetro de tipo" };
    h.symbols = Object.entries(h.vscode.SymbolKind).map(([name, kind]) => h.symbol(name, kind));
    const result = await h.service.collect(h.document);
    assert.deepEqual(result.symbols.map(symbol => [symbol.name, symbol.kind]), Object.entries(labels));
    assert.equal(result.totalSymbols, Object.keys(labels).length);
  });

  test("legacy SymbolInformation records retain container names and ignore locations in other documents", async t => {
    const h = create(t);
    h.symbols = [h.legacy("Helper", h.vscode.SymbolKind.Function, { start: 6, end: 7, containerName: "  Module  " }), h.legacy("Foreign", h.vscode.SymbolKind.Class, { file: "other.ts" })];
    const result = await h.service.collect(h.document);
    assert.deepEqual(result.symbols, [{ name: "Helper", kind: "Função", containerName: "Module", startLine: 7, endLine: 8, children: [] }]);
    assert.equal(result.totalSymbols, 1);
  });

  test("symbol ranges ending at the next line's column zero exclude that unselected line", async t => {
    const h = create(t);
    const symbol = h.symbol("Service");
    symbol.range = h.range(1, 4, 0, 0);
    h.symbols = [symbol];
    const result = await h.service.collect(h.document);
    assert.equal(result.symbols[0].startLine, 2);
    assert.equal(result.symbols[0].endLine, 4);
  });

  test("subsequent collections observe the latest provider result without retaining returned objects", async t => {
    const h = create(t);
    h.symbols = [h.symbol("First")];
    const first = await h.service.collect(h.document);
    h.symbols = [h.symbol("Second")];
    assert.equal((await h.service.collect(h.document)).symbols[0].name, "Second");
    assert.equal(first.symbols[0].name, "First");
  });

  test("structure summaries preserve nesting, details, containers and original line references", async t => {
    const h = create(t);
    h.symbols = [h.symbol("Service", h.vscode.SymbolKind.Class, { start: 0, end: 8, detail: "Contract", children: [h.symbol("run", h.vscode.SymbolKind.Method, { start: 3, end: 3 })] }), h.legacy("helper", h.vscode.SymbolKind.Function, { start: 10, containerName: "Module" })];
    const structure = await h.service.collect(h.document);
    const before = JSON.stringify(structure);
    const summary = h.service.buildSummary(structure);
    assert.match(summary, /^Arquivo: main\.ts\nLinguagem identificada pelo VS Code: typescript\nTotal de linhas: 100/);
    assert.match(summary, /Total de símbolos identificados: 3/);
    assert.ok(summary.includes("- Classe: Service (linhas 1-9) — Contract\n  - Método: run (linha 4)"));
    assert.ok(summary.includes("- Função: helper (linha 11) — contido em Module"));
    assert.equal(JSON.stringify(structure), before);
  });

  test("text-only summaries state the missing symbol evidence and collection limitations", async t => {
    const h = create(t);
    const summary = h.service.buildSummary(await h.service.collect(h.document));
    assert.match(summary, /Nível da coleta estrutural: text/);
    assert.match(summary, /Nenhum símbolo estrutural/);
    assert.match(summary, /Limitações da coleta:/);
    assert.equal(summary.includes("undefined"), false);
  });

  test("missing diagnostics produce a concise empty-diagnostics summary for the requested document", t => {
    const h = create(t);
    assert.match(h.service.buildDiagnosticsSummary(h.document), /Nenhum diagnóstico/);
    assert.deepEqual(h.calls, [["diagnostics", h.document.uri]]);
  });

  test("diagnostics count every severity, normalize message whitespace and preserve source and code metadata", t => {
    const h = create(t);
    h.diagnostics = [
      { severity: 0, range: h.range(0), message: "  error\n message  ", source: "ts", code: 0 },
      { severity: 1, range: h.range(2, 4), message: "warning", code: "W1" },
      { severity: 2, range: h.range(6), message: "info", code: { value: "I2", target: h.uri("docs") } },
      { severity: 3, range: h.range(7), message: "hint" },
    ];
    const before = JSON.stringify(h.diagnostics);
    const summary = h.service.buildDiagnosticsSummary(h.document);
    for (const label of ["Total: 4", "Erros: 1", "Avisos: 1", "Informações: 1", "Sugestões: 1"]) { assert.ok(summary.includes(label)); }
    assert.ok(summary.includes("Erro em linha 1; origem: ts; código: 0: error message"));
    assert.ok(summary.includes("Aviso em linhas 3-5; código: W1: warning"));
    assert.ok(summary.includes("Informação em linha 7; código: I2: info"));
    assert.equal(JSON.stringify(h.diagnostics), before);
  });

  test("diagnostic ranges ending at column zero do not cite an additional unaffected line", t => {
    const h = create(t);
    h.diagnostics = [{ severity: 0, range: h.range(1, 2, 0, 0), message: "Only line two" }];
    const summary = h.service.buildDiagnosticsSummary(h.document);
    assert.ok(summary.includes("Erro em linha 2: Only line two"));
    assert.equal(summary.includes("linhas 2-3"), false);
  });

  test("unknown diagnostic severities fall back to hints and diagnostics API errors propagate", t => {
    const h = create(t);
    h.diagnostics = [{ severity: 999, range: h.range(0), message: "unknown", code: {} }];
    assert.match(h.service.buildDiagnosticsSummary(h.document), /Sugestões: 1/);
    const error = new Error("Diagnostics unavailable");
    h.getDiagnostics = () => { throw error; };
    assert.throws(() => h.service.buildDiagnosticsSummary(h.document), thrown => thrown === error);
  });

  test("relations skip methods/properties while retaining nested classes, interfaces and functions", async t => {
    const h = create(t); const kinds = h.vscode.SymbolKind;
    h.symbols = [h.symbol("method", kinds.Method, { children: [h.symbol("inner", kinds.Function, { start: 4 })] }), h.symbol("property", kinds.Property), h.symbol("Contract", kinds.Interface, { start: 10 })];
    const summary = await h.service.buildSymbolRelationsSummary(h.document);
    assert.deepEqual(h.referenceCalls().map(call => call[2].line), [4, 10]);
    assert.match(summary, /Nenhuma referência externa/);
  });

  test("relations without eligible symbols do not call the reference provider", async t => {
    const h = create(t);
    h.symbols = [h.symbol("value", h.vscode.SymbolKind.Property)];
    assert.match(await h.service.buildSymbolRelationsSummary(h.document), /Nenhuma classe, interface, função/);
    assert.deepEqual(h.referenceCalls(), []);
  });

  test("relation queries use declaration selection positions and deduplicate references and external file names", async t => {
    const h = create(t);
    const symbol = h.symbol("Service", h.vscode.SymbolKind.Class, { start: 2, end: 20 });
    h.symbols = [symbol];
    h.references.set("2:2", [
      { uri: h.document.uri, range: symbol.selectionRange }, h.location("src/main.ts", 50),
      h.location("lib/z.ts", 1), h.location("lib/z.ts", 1), h.location("lib/z.ts", 5), h.location("lib/a.ts", 3),
    ]);
    const summary = await h.service.buildSymbolRelationsSummary(h.document);
    assert.deepEqual(h.referenceCalls()[0], ["vscode.executeReferenceProvider", h.document.uri, symbol.selectionRange.start]);
    assert.match(summary, /Classe: Service/);
    assert.match(summary, /definido em: src\/main\.ts/);
    assert.match(summary, /referências externas: 3/);
    assert.ok(summary.includes("    - lib/a.ts\n    - lib/z.ts"));
    assert.equal(summary.split("    - lib/z.ts").length - 1, 1);
  });

  test("legacy relation candidates are limited to the current document", async t => {
    const h = create(t);
    h.symbols = [h.legacy("Local", h.vscode.SymbolKind.Class, { start: 3 }), h.legacy("Foreign", h.vscode.SymbolKind.Class, { file: "foreign.ts" })];
    await h.service.buildSymbolRelationsSummary(h.document);
    assert.equal(h.referenceCalls().length, 1);
    assert.deepEqual(h.referenceCalls()[0][2], h.symbols[0].location.range.start);
  });

  for (const count of [29, 30, 31]) {
    test(`relation queries cap work at thirty candidates and report truncation only when needed (${count})`, async t => {
      const h = create(t);
      h.symbols = Array.from({ length: count }, (_, index) => h.symbol(`fn${index}`, h.vscode.SymbolKind.Function, { start: index }));
      const summary = await h.service.buildSymbolRelationsSummary(h.document);
      assert.equal(h.referenceCalls().length, Math.min(count, 30));
      assert.equal(summary.includes("limitada aos primeiros 30"), count > 30);
    });
  }

  test("a failed reference query preserves successful evidence from other symbols and reports the partial limitation", async t => {
    const h = create(t);
    h.symbols = [h.symbol("Broken", h.vscode.SymbolKind.Class), h.symbol("Good", h.vscode.SymbolKind.Function, { start: 5 })];
    const error = new Error("Reference provider failed");
    h.provideReferences = async position => { if (position.line === 0) { throw error; } return [h.location("consumer.ts", 2)]; };
    const summary = await h.service.buildSymbolRelationsSummary(h.document);
    assert.match(summary, /Função: Good/);
    assert.match(summary, /consumer\.ts/);
    assert.match(summary, /Não foi possível consultar referências de 1 símbolo/);
    assert.ok(h.warnings.some(([, value]) => value === error));
  });

  test("failure of the symbol provider itself returns the relation-unavailable fallback", async t => {
    const h = create(t);
    const error = new Error("Symbols unavailable");
    h.provideSymbols = async () => { throw error; };
    assert.match(await h.service.buildSymbolRelationsSummary(h.document), /não disponibilizou referências/);
    assert.deepEqual(h.referenceCalls(), []);
    assert.equal(h.warnings[0][1], error);
  });

  test("when every reference query fails the summary states unavailable evidence instead of claiming no references exist", async t => {
    const h = create(t);
    h.symbols = [h.symbol("Unavailable")];
    h.provideReferences = async () => { throw new Error("Unavailable"); };
    const summary = await h.service.buildSymbolRelationsSummary(h.document);
    assert.match(summary, /Não foi possível confirmar referências externas/);
    assert.match(summary, /Não foi possível consultar referências de 1 símbolo/);
    assert.equal(summary.includes("Nenhuma referência externa foi encontrada"), false);
  });

  test("reference queries are sequential and later calls observe current provider data", async t => {
    const h = create(t); const gate = deferred();
    h.symbols = [h.symbol("First"), h.symbol("Second", h.vscode.SymbolKind.Class, { start: 5 })];
    h.provideReferences = position => position.line === 0 ? gate.promise : Promise.resolve([h.location("next.ts")]);
    const pending = h.service.buildSymbolRelationsSummary(h.document);
    await until(() => h.referenceCalls().length === 1);
    const started = h.referenceCalls().length;
    gate.resolve([]);
    assert.match(await pending, /next\.ts/);
    assert.equal(started, 1);
    assert.equal(h.referenceCalls().length, 2);
    h.symbols = [];
    assert.match(await h.service.buildSymbolRelationsSummary(h.document), /Nenhuma classe, interface, função/);
  });
});
