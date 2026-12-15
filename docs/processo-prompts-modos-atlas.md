# Processo de Prompts e Resolução de Modos

Atualizado em 4 de agosto de 2026.

Este documento descreve como o ATLAS decide o modo de resposta e monta a lista final de mensagens enviada ao modelo.

## Componentes

```text
AtlasPromptAssemblyService
  -> AtlasPromptModeResolver
  -> AtlasSystemPromptPolicyService
  -> AtlasPromptCustomizationService
  -> AtlasContextProfileService
```

## Modos suportados

```text
developer-assistant
architectural-analysis
quick-analysis
```

## Camada de ação aplicada

A refatoração aplicada não é tratada como um modo principal de prompt. Ela funciona como uma capacidade de ação sobre os modos existentes:

```text
answer-only
apply-edit
architecture-guided-edit
```

No `developer-assistant`, pedidos operacionais claros como ajustar, criar, corrigir, alterar, implementar, renomear, extrair ou refatorar podem ser desviados para edição aplicada do arquivo atual quando `custom.refactoring.enabled !== false`. Por padrão, o modelo ativo classifica a intenção antes da resposta normal; quando `custom.refactoring.useModelIntentDetection === false`, a decisão usa a heurística local. Perguntas exploratórias e pedidos explícitos de não edição permanecem como resposta textual.

No `architectural-analysis`, a resposta continua sendo a análise formal. Quando o RAG participa, a busca usa trechos do código selecionado ou do arquivo aberto como consultas, não a frase genérica do pedido de análise. Quando a resposta for elegível, a Webview pode exibir a ação `Refatorar com base nesta análise`, usando a análise recém-gerada como critério para a mudança.

O modo `quick-analysis` permanece parseável e não aplica edições automaticamente.

A montagem do plano de edição usa um prompt próprio, externo ao `AtlasPromptAssemblyService`, e exige um objeto JSON com resumo, justificativa, risco, validações e intervalos de linhas. O processo detalhado está em [Processo de refatoração e edição aplicada](processo-refatoracao-edicao-aplicada-atlas.md).

## Entrada da montagem

`AtlasPromptAssemblyService.buildMessages` recebe:

```text
userQuestion
history
analysisContext
ragContext
hasCodeContext
forcedMode
architecturalSummary
contextProfile
```

Antes de resolver o modo, o perfil de contexto é normalizado. Se não houver perfil explícito, é usado o perfil padrão `balanced`.

## Resolução de modo

`AtlasPromptModeResolver.resolve` segue esta ordem:

1. Se `forcedMode` existir, ele vence.
2. Se a pergunta contiver intenção de análise rápida, retorna `quick-analysis`.
3. Se contiver frase arquitetural explícita, retorna `architectural-analysis`.
4. Se não houver contexto de código, retorna `developer-assistant`.
5. Se houver contexto de código, calcula pontuações arquiteturais e de desenvolvimento.

A busca respeita limites de palavras e identificadores: `ISP` dentro de `isPending`
ou `API` dentro de `capítulos` não são sinais técnicos. A comparação ignora caixa,
acentos e espaços repetidos, reconhece plurais simples terminados em `s` e conta
cada termo normalizado equivalente uma única vez por grupo de pontuação.

### Sinais de análise rápida

Exemplos:

```text
análise rápida
quick analysis
identificar linhas
destacar linhas
problemas por linha
destacar problemas no editor
```

### Sinais arquiteturais explícitos

Exemplos:

```text
análise arquitetural
avaliação arquitetural
decisão de design
risco arquitetural
bom design de software
diagnóstico qualitativo
```

### Pontuação arquitetural

O resolver soma:

- termos arquiteturais fortes com peso 3;
- termos contextuais arquiteturais com peso 2;
- termos de intenção de análise com peso 1.

Exemplos de termos fortes:

```text
arquitetura
acoplamento
coesão
SOLID
GRASP
modularização
manutenibilidade
qualidade de design
```

### Pontuação de desenvolvimento

O resolver soma:

- termos fortes de dev/debug com peso 3;
- termos de stack/framework com peso 2;
- termos gerais de assistência com peso 2.

Exemplos:

```text
erro
bug
debug
teste
compilar
typescript
python
api
implemente
explique
```

### Regras de decisão arquitetural

Com código disponível, vira `architectural-analysis` quando:

- `architecturalScore >= 4` e é maior ou igual ao score dev;
- há intenção de análise, score arquitetural >= 3 e score dev <= 1;
- há sinal arquitetural forte, score arquitetural >= 3 e score dev igual a 0.

Caso contrário, permanece `developer-assistant`.

## Ordem das mensagens montadas

`AtlasPromptAssemblyService` monta mensagens nesta ordem:

1. Prompt de sistema base do modo.
2. Memória arquitetural da sessão, se habilitada e não for quick analysis.
3. Diretivas customizadas do usuário, se existirem e não for quick analysis.
4. Contexto do editor/análise estrutural, se o perfil permitir.
5. Contexto RAG, se o perfil permitir e não for quick analysis.
6. Janela recente do histórico, se não for quick analysis.
7. Pergunta atual do usuário.

Essa ordem preserva a política do ATLAS como instrução mais alta e deixa a pergunta do usuário por último.

## Prompt base por modo

`AtlasSystemPromptPolicyService.buildBaseSystemMessage` seleciona:

| Modo | Prompt |
| --- | --- |
| `developer-assistant` | Assistente técnico geral de desenvolvimento. |
| `architectural-analysis` | Análise formal em até oito tópicos, conforme a complexidade e a evidência do código. |
| `quick-analysis` | Saída exclusivamente JSON com achados por linha. |

## Análise arquitetural

O modo arquitetural primeiro avalia o código principal quanto a tamanho, responsabilidades, regras, dependências e alcance, usando o contexto adicional para confirmar relações. A triagem não aparece na resposta. Código de complexidade moderada ou maior, escopo relevante ou tamanho significativo recebe a análise completa nos oito tópicos. Código simples e de alcance limitado recebe apenas os tópicos com conclusões sustentadas; o tamanho, isoladamente, não determina a escolha.

A resposta abre com `### Visão geral`, que lista somente os nomes curtos dos problemas detectados, um por item em negrito, sem complementos. Os tópicos usados mantêm seus títulos e ordem; `### Síntese e prioridade de atenção` encerra a análise em ambos os casos. Na análise completa, um tópico sem achado relevante registra isso em uma frase. Na análise simples, esse tópico é omitido. Se faltar contexto em um tópico apresentado, a limitação é declarada. Não se criam cenários hipotéticos para preencher o formato.

Quando houver trechos RAG, a mensagem de contexto orienta a usar os que tenham relação concreta com o código analisado como evidência complementar ao longo dos tópicos pertinentes. A análise indica a fonte e as linhas disponíveis e explica a relação observável; não força relações com resultados irrelevantes nem acrescenta explicações à Visão geral.

1. Decisões de projeto observadas.
2. Benefícios e custos das decisões.
3. Responsabilidades e fronteiras entre componentes.
4. Riscos na evolução do sistema.
5. Cenários que justificam reavaliação.
6. Impacto arquitetural e custo de mudança.
7. Efeitos sobre testes e verificabilidade.
8. Síntese e prioridade de atenção.

A subseção **Sugestões de refatoração** explica brevemente o que poderia ser alterado, como fazer isso em linhas gerais, por que seguir esse caminho e quais impactos e ganhos esperar. A linguagem deve ser acessível, e a resposta não inclui código nem uma implementação final. Se a análise não justificar uma mudança, o ATLAS informa que não recomenda refatorar naquele momento.

Cada sugestão liga a evidência do problema a um resultado verificável, sem atribuir a uma melhoria ganhos que ela não entrega. A técnica é escolhida conforme a linguagem, o paradigma, as convenções, os consumidores e as restrições demonstradas, sem impor uma arquitetura, decomposição ou padrão a cenários diferentes. A análise diferencia mudanças possíveis no próprio arquivo de alterações externas, só apresenta símbolos externos como existentes quando o contexto demonstra suas declarações ou usos compatíveis e separa refatorações de alterações funcionais ou de garantias.

A prioridade considera problemas atuais demonstrados, ganhos e custos concretos; não depende de crescimento ou requisitos futuros quando o benefício já está sustentado. Adiamentos e soluções parciais precisam de um trade-off específico e devem indicar o que permanece pendente. Antes de declarar uma mudança dependente de outros arquivos, a análise avalia uma implementação local completa com os recursos disponíveis. Diagnóstico, síntese e recomendações devem ser coerentes, sem exigir uma refatoração ampla por padrão.

## Análise rápida

O prompt de quick analysis exige:

- JSON válido;
- array de achados;
- `startLine` e `endLine`;
- severidade `low`, `medium` ou `high`;
- categoria controlada;
- `message`, `impact` e `suggestion`.

Esse modo ignora histórico, customização e RAG para reduzir ruído e manter saída parseável.

## Customização do usuário

`AtlasPromptCustomizationService.buildCustomizationBlock` adiciona diretivas complementares quando configuradas.

As preferências globais são persistidas em `custom.systemPrompt`. Atualizações parciais
preservam os campos não informados e exigem um objeto; patches nulos, escalares ou arrays
são rejeitados antes da gravação. O bloco só é montado quando `mode` é `custom`, `enabled`
é `true` e resta texto após a filtragem dos padrões existentes. Essa filtragem e a
normalização dos espaços não alteram as instruções armazenadas.

No modo local, `AtlasInferenceService` remove mensagens de sistema iniciadas por:

```text
Diretivas complementares do usuário:
```

Isso evita conflito entre customização global e comportamento local específico do modelo. O comportamento customizado do modelo local é aplicado por `LocalApiService.applyModelBehavior`.

## Perfil de contexto

`AtlasEditorContextService` preserva o texto coletado do documento ou da seleção e
formata as referências com as linhas originais do arquivo. Quando uma seleção termina
na coluna zero de outra linha, aquela linha não faz parte do trecho: ela é excluída
do intervalo informado e da numeração, inclusive se o conteúdo tiver sido truncado.
Linhas vazias dentro do intervalo continuam preservadas.

`AtlasCodeContext` exige linha inicial inteira positiva e limite de caracteres inteiro
não negativo. Quando o código precisa ser truncado, preserva pares CRLF e caracteres
Unicode representados por pares UTF-16, inclusive em limites pequenos. Os segmentos
mantêm suas linhas originais e o texto enviado respeita o limite configurado.

O perfil influencia diretamente a montagem:

- inclui ou remove contexto do editor;
- inclui ou remove memória arquitetural;
- inclui ou remove RAG;
- define tamanho da janela histórica;
- define limites do contexto do editor.

Perfis não customizados também aplicam efeitos colaterais na tela de configurações, como RAG, análise estática e contexto local dinâmico.

Na normalização de perfis customizados, campos ausentes herdam os valores do perfil
de fallback. Isso preserva permissões já configuradas durante a migração de perfis
incompletos, inclusive o contexto do editor desativado. Limites aceitam números
inteiros e strings numéricas inteiras; valores fracionários ou malformados usam o
fallback, e valores inteiros fora da faixa são limitados ao intervalo permitido.

## Janela histórica

O histórico é filtrado para mensagens não-system e limitado por:

```text
contextProfile.historyWindowSize
```

O assembly registra log:

```text
[ATLAS] Context window: total=<n>, sending=<m>/<limite> messages
```

## Relações com outros processos

- Geração: [Processo de geração de resposta](processo-geracao-resposta-atlas.md).
- Refatoração: [Processo de refatoração e edição aplicada](processo-refatoracao-edicao-aplicada-atlas.md).
- Sessões e memória: [Processo de sessões, histórico e resumo](processo-sessoes-historico-resumo-atlas.md).
- Análise rápida: [Processo de análise rápida](processo-analise-rapida-atlas.md).
- Configuração: [Processo de configuração](processo-configuracao-atlas.md).
