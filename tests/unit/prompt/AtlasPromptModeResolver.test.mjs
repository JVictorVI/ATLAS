import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasPromptModeResolver } = (await loadTypeScript("src/prompt/AtlasPromptModeResolver.ts"))({});
const resolve = input => new AtlasPromptModeResolver().resolve(input);

describe("AtlasPromptModeResolver", () => {
  for (const forcedMode of ["developer-assistant", "architectural-analysis", "quick-analysis"]) {
    test(`forced mode ${forcedMode} wins over conflicting question signals`, () => {
      assert.equal(resolve({ userQuestion: "Faça análise rápida e análise arquitetural para corrigir um bug", hasCodeContext: true, forcedMode }), forcedMode);
    });
  }

  for (const userQuestion of ["Faça uma análise rápida", "QUICK ANALYSIS", "Identificar linhas problemáticas", "Destacar linhas", "Marcar linhas", "Problemas por linha", "Detectar linhas problemáticas", "Destacar problemas no editor"]) {
    test(`quick-analysis intent is recognized without requiring editor context: ${userQuestion}`, () => {
      assert.equal(resolve({ userQuestion }), "quick-analysis");
    });
  }

  test("quick-analysis intent takes precedence over an explicit architectural request", () => {
    assert.equal(resolve({ userQuestion: "Faça análise arquitetural e destaque problemas por linha", hasCodeContext: true }), "quick-analysis");
  });

  for (const userQuestion of ["Faça uma análise arquitetural", "Peço uma análise da arquitetura", "Uma revisão arquitetural", "Avalie esta decisão de design", "Quais são os problemas arquiteturais?", "Discuta o risco arquitetural", "Isso é bom design de software?", "Faça um diagnóstico qualitativo"]) {
    test(`explicit architecture intent does not depend on editor context: ${userQuestion}`, () => {
      assert.equal(resolve({ userQuestion }), "architectural-analysis");
    });
  }

  test("case, accents, Unicode decomposition and whitespace do not change the selected mode", () => {
    for (const userQuestion of ["  ANÁLISE\n\tARQUITETURAL  ", "Ana\u0301lise arquitetural", "analise arquitetural"]) {
      assert.equal(resolve({ userQuestion }), "architectural-analysis");
    }
    assert.equal(resolve({ userQuestion: "  ANA\u0301LISE\nRA\u0301PIDA " }), "quick-analysis");
  });

  for (const context of [{}, { hasRagContext: true }]) {
    test(`implicit architectural terms need code or structural context (${JSON.stringify(context)})`, () => {
      assert.equal(resolve({ userQuestion: "Analise o acoplamento e a coesão", ...context }), "developer-assistant");
    });
  }

  for (const context of [{ hasCodeContext: true }, { hasAnalysisContext: true }]) {
    test(`code and structural analysis both allow an architectural reading (${JSON.stringify(context)})`, () => {
      assert.equal(resolve({ userQuestion: "Analise acoplamento e coesão", ...context }), "architectural-analysis");
    });
  }

  for (const userQuestion of ["acoplamento", "coesão", "SOLID", "GRASP"]) {
    test(`a strong architectural topic with code and no development intent selects analysis: ${userQuestion}`, () => {
      assert.equal(resolve({ userQuestion, hasCodeContext: true }), "architectural-analysis");
    });
  }

  for (const userQuestion of ["Inspecione a estrutura", "Veja o custo de mudança", "Analise os trade-offs"]) {
    test(`structural analysis intent can be sufficient without a named principle: ${userQuestion}`, () => {
      assert.equal(resolve({ userQuestion, hasCodeContext: true }), "architectural-analysis");
    });
  }

  for (const userQuestion of ["Como corrigir este bug?", "Explique este método em TypeScript", "Crie um teste unitário", "Renomeie esta função", "Como funciona uma API?", "Explique acoplamento"]) {
    test(`ordinary development assistance stays operational with code present: ${userQuestion}`, () => {
      assert.equal(resolve({ userQuestion, hasCodeContext: true }), "developer-assistant");
    });
  }

  test("an explicit architecture request wins over debugging and implementation terms", () => {
    assert.equal(resolve({ userQuestion: "Faça análise arquitetural do erro nesta API TypeScript e nos testes", hasCodeContext: true }), "architectural-analysis");
  });

  test("a dominant debugging request is not overridden by one architectural concern", () => {
    assert.equal(resolve({ userQuestion: "Corrigir bug de acoplamento nesta API TypeScript com teste", hasCodeContext: true }), "developer-assistant");
  });

  test("an equal balance of distinct structural and development signals can select architecture", () => {
    assert.equal(resolve({ userQuestion: "Avaliar acoplamento TypeScript API", hasCodeContext: true }), "architectural-analysis");
  });

  for (const userQuestion of ["", "   \n\t", "Olá, tudo bem?", "Pode continuar?"]) {
    test(`empty and neutral questions use the development assistant: ${JSON.stringify(userQuestion)}`, () => {
      assert.equal(resolve({ userQuestion, hasCodeContext: true, hasAnalysisContext: true, hasRagContext: true }), "developer-assistant");
    });
  }

  test("Go inside código is not a stack signal that suppresses structural analysis", () => {
    assert.equal(resolve({ userQuestion: "Analise a estrutura deste código", hasCodeContext: true }), "architectural-analysis");
  });

  test("API inside capítulos is not a stack signal", () => {
    assert.equal(resolve({ userQuestion: "Inspecione a estrutura dos capítulos", hasCodeContext: true }), "architectural-analysis");
  });

  for (const userQuestion of ["Liste os registros consolidados", "Veja o estado isPending da tarefa"]) {
    test(`architectural acronyms inside ordinary words and identifiers are not intent: ${userQuestion}`, () => {
      assert.equal(resolve({ userQuestion, hasCodeContext: true }), "developer-assistant");
    });
  }

  test("actual programming-language and API terms still contribute to development intent", () => {
    assert.equal(resolve({ userQuestion: "Analise a estrutura da API em Go", hasCodeContext: true }), "developer-assistant");
    assert.equal(resolve({ userQuestion: "Analise a estrutura em C#", hasCodeContext: true }), "developer-assistant");
  });

  test("accented spellings of the same term do not count as multiple independent signals", () => {
    assert.equal(resolve({ userQuestion: "Explique modularização", hasCodeContext: true }), "developer-assistant");
    assert.equal(resolve({ userQuestion: "Explique manutencao", hasCodeContext: true }), "developer-assistant");
  });

  test("repeating a term does not inflate an explanatory request into formal analysis", () => {
    assert.equal(resolve({ userQuestion: "Explique acoplamento, acoplamento, acoplamento", hasCodeContext: true }), "developer-assistant");
  });

  test("plural terms remain recognized without counting singular variants twice", () => {
    assert.equal(resolve({ userQuestion: "Analise as estruturas e os trade-offs", hasCodeContext: true }), "architectural-analysis");
    assert.equal(resolve({ userQuestion: "Analise a estrutura das APIs", hasCodeContext: true }), "developer-assistant");
    assert.equal(resolve({ userQuestion: "Explique responsabilidades", hasCodeContext: true }), "developer-assistant");
  });

  test("punctuation around architectural abbreviations still allows matching", () => {
    assert.equal(resolve({ userQuestion: "Avaliar (SOLID), [GRASP] e DIP.", hasCodeContext: true }), "architectural-analysis");
  });

  test("requests are independent and the resolver does not mutate its input", () => {
    const resolver = new AtlasPromptModeResolver();
    const input = Object.freeze({ userQuestion: "Análise arquitetural", hasCodeContext: false });
    assert.equal(resolver.resolve(input), "architectural-analysis");
    assert.equal(resolver.resolve({ userQuestion: "Explique uma função" }), "developer-assistant");
    assert.equal(resolver.resolve(input), "architectural-analysis");
  });
});
