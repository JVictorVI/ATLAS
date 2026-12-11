import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasSystemPromptPolicyService } = (await loadTypeScript("src/prompt/AtlasSystemPromptPolicyService.ts"))({});
const build = mode => new AtlasSystemPromptPolicyService().buildBaseSystemMessage(mode);
const categories = ["coupling", "cohesion", "responsibility", "abstraction", "dependency", "layering", "solid", "grasp", "maintainability"];
const severities = ["low", "medium", "high"];

describe("AtlasSystemPromptPolicyService", () => {
  for (const [mode, identity] of [["developer-assistant", /assistente técnico voltado a desenvolvimento/], ["architectural-analysis", /arquiteto de software experiente/], ["quick-analysis", /modo de análise rápida arquitetural/]]) {
    test(`${mode} returns its own nonempty base policy`, () => {
      const prompt = build(mode);
      assert.equal(typeof prompt, "string");
      assert.match(prompt.split("\n")[0], identity);
      assert.ok(prompt.includes("\n\n"));
      assert.equal(prompt.includes("undefined"), false);
    });
  }

  test("developer assistance supports operational changes by default without requiring a repository", () => {
    const prompt = build("developer-assistant");
    assert.match(prompt, /trate a ação como operacional/);
    assert.match(prompt, /aplique a menor mudança completa e segura/);
    assert.match(prompt, /preserve comportamento quando for refatoração/);
    assert.match(prompt, /explique depois o que foi alterado/);
  });

  for (const enabled of [true, false, undefined]) {
    test(`developer policy respects the persisted refactoring flag (${enabled})`, () => {
      const policy = new AtlasSystemPromptPolicyService({ load: () => ({ custom: { refactoring: { enabled } } }) });
      const prompt = policy.buildBaseSystemMessage("developer-assistant");
      assert.equal(prompt.includes("trate a ação como operacional"), enabled !== false);
      assert.equal(prompt.includes("não afirme que aplicou mudanças"), enabled === false);
      if (enabled === false) {
        assert.match(prompt, /explique o plano/);
        assert.match(prompt, /forneça a alteração sugerida em texto/);
      }
    });
  }

  test("missing optional configuration sections retain the default developer policy", () => {
    for (const config of [{}, { custom: null }, { custom: {} }, { custom: { refactoring: null } }]) {
      const service = new AtlasSystemPromptPolicyService({ load: () => config });
      assert.match(service.buildBaseSystemMessage("developer-assistant"), /trate a ação como operacional/);
    }
  });

  test("configuration changes apply on the next call rather than remaining cached", () => {
    const config = { custom: { refactoring: { enabled: true } } };
    const service = new AtlasSystemPromptPolicyService({ load: () => config });
    assert.match(service.buildBaseSystemMessage("developer-assistant"), /trate a ação como operacional/);
    config.custom.refactoring.enabled = false;
    assert.match(service.buildBaseSystemMessage("developer-assistant"), /não afirme que aplicou mudanças/);
    config.custom.refactoring.enabled = true;
    assert.match(service.buildBaseSystemMessage("developer-assistant"), /trate a ação como operacional/);
  });

  test("policy generation neither mutates configuration nor injects unrelated user preferences", () => {
    const config = Object.freeze({ custom: Object.freeze({ refactoring: Object.freeze({ enabled: false }), systemPrompt: Object.freeze({ customInstructions: "PRIVATE_USER_CUSTOMIZATION" }) }) });
    const service = new AtlasSystemPromptPolicyService({ load: () => config });
    const prompt = service.buildBaseSystemMessage("developer-assistant");
    assert.equal(config.custom.refactoring.enabled, false);
    assert.equal(prompt.includes("PRIVATE_USER_CUSTOMIZATION"), false);
  });

  test("repository errors propagate when developer behavior depends on its settings", () => {
    const service = new AtlasSystemPromptPolicyService({ load() { throw new Error("Configuration unavailable"); } });
    assert.throws(() => service.buildBaseSystemMessage("developer-assistant"), /Configuration unavailable/);
  });

  for (const mode of ["architectural-analysis", "quick-analysis"]) {
    test(`${mode} does not read operational-editing settings or require repository availability`, () => {
      const service = new AtlasSystemPromptPolicyService({ load() { throw new Error("Must not read unrelated settings"); } });
      assert.equal(service.buildBaseSystemMessage(mode), build(mode));
    });
  }

  test("unknown runtime modes fall back to developer assistance", () => {
    for (const mode of [undefined, null, "unknown"]) { assert.equal(build(mode), build("developer-assistant")); }
  });

  test("developer assistance keeps ordinary replies practical and requests scope clarification for ambiguous edits", () => {
    const prompt = build("developer-assistant");
    assert.match(prompt, /não use a estrutura em 8 tópicos/);
    assert.match(prompt, /explique o comportamento observável/);
    assert.match(prompt, /ambíguo, amplo ou arriscado, delimite o escopo/);
    assert.match(prompt, /Não invente detalhes/);
  });

  for (const mode of ["developer-assistant", "architectural-analysis"]) {
    test(`${mode} preserves mandatory ATLAS rules over complementary customization`, () => {
      const prompt = build(mode);
      assert.match(prompt, /regras obrigatórias do ATLAS têm prioridade máxima/);
      assert.match(prompt, /diretivas do usuário complementam.*não substituem/);
      assert.match(prompt, /Se houver conflito, preserve as regras do ATLAS/);
      assert.match(prompt, /não substituem revisão humana/);
    });
  }

  test("architectural analysis retains the eight ordered topics and a nested refactoring section", () => {
    const prompt = build("architectural-analysis");
    const headings = [...prompt.matchAll(/^### (.+)$/gm)].map(match => match[1]);
    assert.deepEqual(headings, ["Decisões de projeto observadas", "Benefícios e custos das decisões", "Responsabilidades e fronteiras entre componentes", "Riscos na evolução do sistema", "Cenários que justificam reavaliação", "Impacto arquitetural e custo de mudança", "Efeitos sobre testes e verificabilidade", "Síntese e prioridade de atenção"]);
    assert.match(prompt, /^#### Sugestões de refatoração$/m);
  });

  test("architectural overview requires only problem names and retains the empty-findings alternative", () => {
    const prompt = build("architectural-analysis");
    assert.ok(prompt.includes("'### Visão geral'"));
    assert.ok(prompt.includes("'- **Nome do problema**'"));
    assert.match(prompt, /Não acrescente arquivo, classe/);
    assert.match(prompt, /Nenhum problema arquitetural relevante identificado/);
    assert.match(prompt, /Preserve obrigatoriamente a Visão geral e a Síntese/);
  });

  test("architectural depth follows observed complexity and evidence rather than line count alone", () => {
    const prompt = build("architectural-analysis");
    assert.match(prompt, /simples e de alcance limitado/);
    assert.match(prompt, /não preencha todos por obrigação/);
    assert.match(prompt, /Não decida apenas pela quantidade de linhas/);
    assert.match(prompt, /não houver achado relevante para um tópico/);
    assert.match(prompt, /Se faltar contexto.*explicite a limitação/);
  });

  test("architectural recommendations require concrete evidence, trade-offs and proportionate changes", () => {
    const prompt = build("architectural-analysis");
    assert.match(prompt, /trade-offs arquiteturais/);
    assert.match(prompt, /não como checklist mecânico/);
    assert.match(prompt, /nomes de classes ou métodos, isoladamente, não comprovam/);
    assert.match(prompt, /Não presuma que modularização é sempre melhor/);
    assert.match(prompt, /resultado verificável/);
    assert.match(prompt, /novo contrato/);
    assert.match(prompt, /Não escreva código, diff, pseudocódigo detalhado/);
    assert.match(prompt, /Não afirme que realizou alterações/);
  });

  test("quick analysis requires a JSON array and defines every required diagnostic field", () => {
    const prompt = build("quick-analysis");
    const schema = prompt.split("Formato de saída obrigatório:\n")[1].split("\nTaxonomia obrigatória")[0];
    assert.ok(schema.trim().startsWith("["));
    assert.ok(schema.trim().endsWith("]"));
    const keys = [...schema.matchAll(/"([A-Za-z]+)":/g)].map(match => match[1]);
    assert.deepEqual(keys, ["startLine", "endLine", "severity", "category", "message", "impact", "suggestion"]);
    assert.match(prompt, /retorne apenas JSON válido/);
    assert.match(prompt, /não use markdown/);
    assert.match(prompt, /não escreva explicações fora do array/);
    assert.match(prompt, /se não houver evidência suficiente, retorne \[\]/);
  });

  test("quick-analysis category definitions match the supported architectural taxonomy", () => {
    const prompt = build("quick-analysis");
    const taxonomy = prompt.split("Taxonomia obrigatória de category:\n")[1].split("\nComo escrever o campo message:")[0];
    assert.deepEqual([...taxonomy.matchAll(/^- "([a-z]+)":/gm)].map(match => match[1]), categories);
  });

  test("quick-analysis severity definitions retain their editor colors and conservative fallback", () => {
    const prompt = build("quick-analysis");
    for (const [severity, color] of [["low", "azul"], ["medium", "amarelo"], ["high", "vermelho"]]) { assert.ok(prompt.includes(`"${severity}" será exibido em ${color}`)); }
    assert.match(prompt, /se houver dúvida entre dois níveis, escolha o menor/);
    assert.match(prompt, /não use high apenas porque o código parece grande/);
  });

  test("the quick-analysis example is valid JSON with supported fields, ranges and categories", () => {
    const prompt = build("quick-analysis");
    const example = JSON.parse(prompt.split("Exemplo de item esperado:\n")[1].split("\nRegras obrigatórias:")[0].trim());
    assert.deepEqual(Object.keys(example), ["startLine", "endLine", "severity", "category", "message", "impact", "suggestion"]);
    assert.ok(Number.isInteger(example.startLine) && example.startLine >= 1);
    assert.ok(Number.isInteger(example.endLine) && example.endLine >= example.startLine);
    assert.ok(severities.includes(example.severity));
    assert.ok(categories.includes(example.category));
    for (const field of ["message", "impact", "suggestion"]) { assert.ok(typeof example[field] === "string" && example[field].trim()); }
  });

  test("quick analysis preserves source line references and requires localized complete findings", () => {
    const prompt = build("quick-analysis");
    assert.ok(prompt.includes("'<linha> | conteúdo'"));
    assert.match(prompt, /use esses números exatamente como referência/);
    assert.match(prompt, /nunca conte linhas manualmente se houver prefixos/);
    assert.match(prompt, /não invente linhas inexistentes/);
    assert.match(prompt, /menor intervalo contínuo/);
    assert.match(prompt, /regiões distantes, retorne entradas separadas/);
    assert.match(prompt, /varrer todo o código recebido/);
    assert.match(prompt, /português do Brasil/);
  });
});
