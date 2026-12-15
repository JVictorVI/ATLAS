# Processos de Contexto, Janela Local e RAG

Atualizado em 6 de setembro de 2026.

Este documento descreve três fluxos operacionais do ATLAS:

- ajuste automático da janela de contexto local;
- indexação de arquivos e projetos no RAG;
- funcionamento dos embeddings locais usados na indexação e na busca.

## 1. Conceitos

### Contexto enviado

O contexto enviado ao modelo é o conteúdo montado antes da inferência. Ele pode incluir:

- prompt de sistema e política de resposta;
- mensagem atual do usuário;
- histórico recente e resumo arquitetural da sessão;
- contexto do editor aberto;
- contexto estrutural do VS Code, quando habilitado;
- trechos recuperados pelo RAG.

Esse contexto é controlado pelos perfis de contexto, pelas telas de RAG e pelas regras de montagem do prompt.

### Janela de contexto local

A janela de contexto local é a capacidade usada pelo `llama-server`, enviada como `--ctx-size`. No ATLAS ela vem de:

```text
model.parameters.contextWindow
```

Ela define quantos tokens a engine local consegue acomodar entre entrada e saída.

### Tokens gerados

O limite de tokens gerados é enviado para a API local como:

```json
{
  "max_tokens": model.parameters.maxTokens
}
```

Esse valor reserva espaço para a resposta. Se o contexto enviado for grande e `max_tokens` também for grande, a soma pode exceder a janela disponível.

## 2. Ajuste automático da janela

### Onde é configurado

Na tela **Configurações Gerais**, a seção **Contexto local** controla:

```text
custom.localEngine.dynamicContextWindow
```

O modo **Automático** é o padrão. Nele, o ATLAS pode ajustar e salvar o `contextWindow` do modelo local até o máximo de 1.000.000 de tokens. O `maxTokens` não é alterado por esse fluxo. Quando está como **Fixo**, o ATLAS apenas informa o erro e orienta o usuário a aumentar o contexto na Biblioteca ou ativar o ajuste automático.

### Fluxo normal

1. `ChatResponseController` monta as mensagens da pergunta.
2. `AtlasInferenceService` escolhe o modo local.
3. `LocalApiService.sendChat` obtém o modelo local ativo pelo `AtlasConfigManager`.
4. `AtlasLocalEngineService.ensureEngine` inicia ou reutiliza o `llama-server`.
5. `LocalApiService` envia `POST /v1/chat/completions` com `messages`, `temperature`, `top_p`, `max_tokens` e `stream`.

### Detecção de overflow

Se a engine local responde com erro, `LocalApiService.getContextOverflow` tenta reconhecer estouro de contexto em mensagens contendo termos como:

```text
exceeds the available context size
context size
context window
context length
```

Também são extraídos, quando disponíveis:

- tokens solicitados;
- tamanho de contexto disponível;
- tokens das mensagens;
- tokens da conclusão.

O ATLAS não faz uma pré-tokenização própria perfeita antes da chamada. O ajuste automático reage à resposta de overflow da engine, porque a tokenização efetiva depende do modelo e do backend local.

### Cálculo da nova janela

O ajuste é feito em `LocalApiService.adjustDynamicContextWindow`.

Constantes atuais:

```text
ATLAS_LOCAL_CONTEXT_MAX_TOKENS = 1000000
LOCAL_CONTEXT_GROWTH_PADDING = 512
```

Valores de entrada:

```text
currentContext = model.parameters.contextWindow ou contexto reportado pela engine
```

O contexto mínimo necessário considera:

```text
requestedTokens + padding
currentContext + 1
```

O próximo contexto é a próxima potência de 2, limitado pelo teto local:

```text
nextContext = min(1000000, nextPowerOfTwo(minimumContext))
```

O limite de `maxTokens` permanece o valor configurado no modelo ou nos defaults globais.

### Persistência dos novos valores

O novo contexto é salvo no modelo local ativo por:

```text
AtlasConfigManager.updateModel(model.id, {
  parameters: {
    contextWindow: nextContext
  }
})
```

Ou seja, o ajuste não vale apenas para a requisição atual. Ele fica registrado na configuração do modelo e aparece depois na Biblioteca.

### Reinício da engine

Depois de salvar o contexto, o ATLAS precisa reiniciar a engine para aplicar o novo `--ctx-size`.

Fluxo:

1. `LocalApiService` chama `AtlasLocalEngineService.restartEngine(model, { reason: "parameter-update" })`.
2. A engine antiga é parada.
3. O `llama-server` é iniciado novamente com o novo `--ctx-size`.
4. A Webview mostra mensagens específicas de aplicação de parâmetros.
5. A requisição original é reenviada.

Mensagens exibidas no fluxo de ajuste:

```text
Reiniciando a engine local para aplicar os novos parâmetros de <modelo>.
Aplicando novos parâmetros na engine CPU/CUDA/VULKAN.
Engine local pronta: <modelo>.
```

### Logs do processo

O fluxo registra logs com estes prefixos:

```text
[ATLAS local] Contexto insuficiente (...)
[ATLAS local] Contexto dinâmico salvo no modelo.
[ATLAS local] Reiniciando engine local para aplicar contexto dinâmico.
[ATLAS local engine] Reinício solicitado para aplicar novos parâmetros.
[ATLAS local engine] Novos parâmetros aplicados; engine local pronta.
```

Os logs incluem modelo, contexto anterior, novo contexto, tokens solicitados e tipo de engine.

### Limitações do ajuste automático

- O teto atual é `1000000` tokens, tanto no ajuste automático quanto na configuração manual do modelo.
- O ajuste depende do erro retornado pela engine local; se a engine não retornar uma mensagem reconhecível, o ATLAS trata como erro local comum.
- O modo automático não escolhe quais trechos de contexto entram no prompt. Essa seleção é feita antes, pelos perfis de contexto, RAG, histórico e contexto do editor.
- Em modo fixo, o ATLAS não altera nem salva `contextWindow`.

## 3. Indexação de projetos e arquivos no RAG

### Componentes envolvidos

```text
ChatMessageRouter
  -> AtlasRagService
       -> AtlasEmbeddingService
       -> AtlasEmbeddingModelDiscoveryService
       -> AtlasChromaService
       -> AtlasRagRepository
            -> ChromaDB local
            -> index-manifest.json
```

### Identidade de projeto

Um projeto RAG é definido por uma pasta raiz. O identificador é derivado do caminho absoluto:

```text
projectId = sha256(rootPath normalizado).slice(0, 24)
collectionName = atlas_<projectId>
```

No Windows, o caminho é normalizado para minúsculas antes do hash.

O manifesto fica em:

```text
context.globalStorageUri/rag/index-manifest.json
```

Os dados vetoriais ficam em:

```text
context.globalStorageUri/rag/chroma/
```

### Formas de indexar

O ATLAS tem três entradas principais:

- `indexCurrentWorkspace`: indexa a pasta do arquivo ativo ou a primeira pasta do workspace.
- `indexSelectedFolder`: indexa uma pasta escolhida pelo usuário.
- `indexProject`: reindexa um projeto já registrado pelo `projectId`.

Também existe `registerSelectedFolder`, que registra uma pasta como projeto `not-indexed` sem necessariamente construir o índice naquele momento.

As ações da tela **Indexar workspace atual** e **Selecionar pasta** não iniciam mais o scanner imediatamente. Primeiro, o `ChatMessageRouter` abre um Quick Pick múltiplo com:

- a opção de indexar a pasta-base inteira;
- cada subpasta imediata elegível como projeto independente;
- caminho absoluto e status do índice existente, quando houver.

Pastas que o scanner ignora diretamente, como `.git`, `node_modules`, `dist`, `build`, `out`, `coverage`, `.next`, `.nuxt`, `vendor`, `bin` e `obj`, não aparecem como alvos. Nenhuma subpasta é pré-selecionada. A raiz inteira é pré-selecionada somente quando não existem subpastas elegíveis.

A pasta inteira e suas subpastas não podem ser confirmadas juntas, pois isso duplicaria o escopo. O usuário pode selecionar uma ou várias subpastas; nesse caso, cada pasta vira um projeto RAG separado e as indexações são executadas sequencialmente. A ação **Reindexar** de um projeto já registrado continua operando diretamente sobre aquele projeto, sem reabrir o seletor de escopo.

Quando o usuário escolhe a pasta-base inteira e existem ao menos duas subpastas elegíveis, o roteador executa uma estimativa preventiva antes de iniciar o scanner completo. O escopo é considerado grande quando alcança qualquer um destes limites:

- 400 arquivos com extensões textuais habilitadas;
- aproximadamente 20 MB de arquivos textuais elegíveis;
- 8 subpastas imediatas.

Para limitar o custo dessa verificação, a busca para ao alcançar o limite de arquivos e consulta metadados em lotes de 25. Os padrões configurados em `rag.ignoredPaths` e os diretórios ignorados nativamente são excluídos da estimativa.

Quando um limite é atingido, um aviso modal oferece **Indexar por subpastas (recomendado)** ou **Indexar como pasta única**. A primeira opção converte todas as subpastas exibidas no Quick Pick em alvos independentes e reutiliza a fila sequencial já existente; a segunda mantém a raiz como um único projeto, assumindo o risco de maior uso de memória e tempo de processamento. Fechar o aviso cancela a operação. Como o modo dividido indexa somente as subpastas imediatas, arquivos localizados diretamente na pasta-base não entram nesse lote, e isso é informado no próprio aviso.

Cada alvo é isolado dentro do lote. Se uma pasta falhar — por exemplo, com `Nenhum arquivo textual elegível foi encontrado para indexação.` — o serviço preserva seu status e sua mensagem de erro, o roteador registra a falha e inicia a próxima pasta. Ao final, a interface informa quantos projetos foram concluídos e resume os alvos que falharam. Apenas um cancelamento explícito ou um `AbortError` interrompe imediatamente o restante do lote.

O cancelamento também cobre a etapa de seleção. Enquanto o Quick Pick de raiz ou subpastas estiver aberto, confirmar **Cancelar indexação** cancela o seletor, fecha o popup e interrompe o fluxo antes que qualquer nova pasta seja enviada ao serviço.

Na lista de projetos, **Remover todos** solicita confirmação modal e chama `deleteAllProjectIndexes`. Os projetos são removidos sequencialmente; para cada um, somente a coleção de código, suas fontes no manifesto e o watcher são descartados. As coleções e fontes dos materiais complementares são preservadas, pois têm ciclo de vida independente do índice de projeto, ainda que usem o identificador do workspace como escopo. A tabela de projetos e a lista de materiais complementares são atualizadas ao final. O botão fica indisponível quando não existem projetos, durante indexações ou enquanto outra remoção está em andamento.

O modo de indexação é controlado por `rag.indexingMode`:

- `full`: cria uma coleção temporária e substitui a coleção ativa ao final.
- `incremental`: compara os hashes do manifesto e gera embeddings apenas para arquivos novos ou alterados, além de remover chunks de arquivos apagados.

Se o projeto ainda não possui metadados compatíveis, se a coleção ativa não existe ou se a configuração que define a forma do índice mudou, a execução incremental cai automaticamente para `full`.

O default atual é:

```text
rag.indexingMode = incremental
```

### Inicialização do runtime vetorial

Antes de indexar, `AtlasRagService.indexFolder` chama `initialize`.

O runtime:

1. normaliza índices interrompidos;
2. inicia o ChromaDB local pelo `AtlasChromaService`;
3. escolhe uma porta local;
4. prepara watchers dos projetos registrados;
5. garante um `ChromaClient` pronto para leitura e escrita.

### Scanner de arquivos

O scanner usa `vscode.workspace.findFiles` com padrão:

```text
**/*
```

São aplicadas exclusões de:

- `rag.ignoredPaths`;
- `.git`, `.svn`, `.hg`;
- `node_modules`, `dist`, `build`, `out`, `coverage`;
- `.next`, `.nuxt`, `vendor`, `bin`, `obj`;
- entradas do `.gitignore`, se `rag.respectGitIgnore` estiver ativo.

Entradas negadas no `.gitignore`, começando com `!`, são ignoradas pelo parser atual.

### Arquivos elegíveis

Um arquivo só entra na indexação se:

- não estiver nos caminhos ignorados;
- tiver extensão permitida;
- não for arquivo gerado/dependência conhecido;
- não estiver vazio;
- não exceder `rag.maxFileSizeBytes`;
- não parecer binário, usando presença de byte zero como sinal;
- possuir conteúdo textual após `trim`.

Extensões de código vêm de:

```text
rag.allowedExtensions
```

Markdown depende de:

```text
rag.includeMarkdownFiles
```

Arquivos de configuração/texto dependem de:

```text
rag.includeConfigFiles
```

Arquivos sempre ignorados como dependência gerada:

```text
package-lock.json
npm-shrinkwrap.json
yarn.lock
pnpm-lock.yaml
composer.lock
poetry.lock
cargo.lock
```

### Preparação de cada fonte

Para cada arquivo elegível, `prepareSource` gera:

- `sourceId`: hash de `projectId + relativePath`;
- `contentHash`: hash do conteúdo;
- linguagem detectada pela extensão;
- tipo `code` ou `document`;
- chunks com conteúdo, linhas inicial/final e metadados.

O conteúdo indexado em cada chunk recebe cabeçalho textual:

```text
Arquivo: <relativePath>
Linguagem: <language>
Linhas: <start>-<end>

<conteúdo do chunk>
```

Esse cabeçalho também participa do embedding, para dar contexto semântico ao trecho.

### Chunking

O chunking é textual e orientado a linhas.

Configurações:

```text
rag.chunkSize
rag.chunkOverlap
```

Regras:

- `chunkSize` mínimo efetivo: `300` caracteres;
- `chunkOverlap` é limitado entre `0` e metade do `chunkSize`;
- o algoritmo acumula linhas até atingir o tamanho configurado;
- o overlap volta linhas anteriores até atingir o orçamento de sobreposição;
- cada chunk guarda `startLine` e `endLine`.

O chunking ainda não é orientado a símbolos. Essa evolução permanece pendente.

### Escrita segura com coleção temporária

Na reconstrução completa (`full`), o ATLAS não substitui imediatamente a coleção ativa.

Fluxo:

1. cria uma coleção temporária:

```text
atlas_<projectId>_build_<timestamp>
```

2. gera e grava todos os chunks nessa coleção temporária;
3. ao final, chama `replaceCollection(staging, target)`;
4. apaga a coleção ativa antiga;
5. renomeia a temporária para:

```text
atlas_<projectId>
```

Isso evita deixar um índice pronto parcialmente substituído se a indexação falhar no meio.

O modo incremental atualiza a coleção existente com os trechos dos arquivos novos ou alterados e remove os trechos obsoletos. A importação de materiais complementares usa o fluxo por lotes descrito na seção seguinte, sem criar essa coleção temporária de projeto.

### Progresso e estados

O progresso reporta fases:

```text
scanning
chunking
embedding
saving
completed
```

Em um lote com várias pastas, o progresso também inclui `currentProject`, `projectIndex` e `totalProjects`. A Webview mostra a posição do projeto no lote, por exemplo `2/4 • backend`, enquanto mantém as fases, arquivos e chunks específicos da pasta atual.

Estados do projeto:

```text
not-indexed
indexing
ready
outdated
error
```

Se a indexação é cancelada, o projeto volta ao estado anterior, quando existia. Se falha e havia índice pronto anterior, o status vira `outdated`; caso contrário, vira `error`.

Projetos com status `outdated` continuam pesquisáveis. O ATLAS usa a última coleção indexada disponível como melhor esforço até que uma nova indexação conclua.

### Atualização automática

Depois que um projeto é registrado, `AtlasRagService` cria um `FileSystemWatcher` para a pasta.

Quando um arquivo muda:

1. o ATLAS verifica se o arquivo é rastreável e elegível;
2. se o projeto estava pronto, marca como `outdated`;
3. se `rag.autoIndex` estiver ativo, agenda reindexação após `rag.autoIndexDebounceMs`;
4. se `rag.promptIndexOnChange` estiver ativo, agenda uma pergunta de confirmação pelo VS Code;
5. quando a reindexação é confirmada ou automática, usa `rag.indexingMode`, podendo reconstruir tudo ou aplicar apenas arquivos novos/alterados.

## 4. Materiais complementares no RAG

Materiais complementares são fontes associadas ao workspace/projeto, mas armazenadas em coleção separada por projeto e modelo de embeddings.

Coleção:

```text
atlas_<projectId>_external_<hashDoModelo>
```

Formatos suportados:

```text
.pdf
.docx
.pptx
.xlsx
.txt
.md
.markdown
.rst
.adoc
.csv
.tsv
.json
.jsonc
.yaml
.yml
.xml
.html
.htm
.log
```

O limite de tamanho usa `rag.externalDocumentMaxFileSizeBytes`, com padrão de `25 * 1024 * 1024` bytes (25 MiB). Arquivos vazios, maiores que o limite ou com extensão não suportada são rejeitados antes da leitura.

### Extração e gravação por lotes

1. usuário seleciona documentos na tela RAG;
2. `ChatMessageRouter` chama `AtlasRagService.addExternalDocuments`;
3. o serviço verifica o workspace, o tamanho e o formato de cada arquivo;
4. `AtlasExternalDocumentParser.parseSections` entrega o texto normalizado; para PDF, usa o PDF.js incluído em `pdf-parse` e extrai uma página por vez;
5. `iterateExternalDocumentChunks` consome essas seções e gera trechos sob demanda com `chunkExternalDocument`;
6. cada lote de até 16 trechos passa pelo `AtlasEmbeddingService` e é gravado pelo `AtlasRagRepository` na coleção externa antes de continuar a consumir os trechos;
7. ao terminar o documento, o serviço salva a fonte no manifesto e remove os trechos antigos que deixaram de fazer parte dela.

Os arquivos de uma seleção são processados sequencialmente. Na importação de PDF, a extração da página seguinte aguarda o consumo dos trechos da página atual, incluindo a gravação dos lotes que forem preenchidos. Os recursos de cada página são liberados após a extração, e o documento PDF é encerrado também em caso de erro ou cancelamento.

O cancelamento interrompe a espera por carregamento, página ou texto do PDF e remove
a inscrição do sinal ao encerrar o parser. Nos formatos Office, ele é conferido entre
as etapas de leitura e extração de cada entrada ZIP. DOCX/PPTX preservam as fronteiras
dos parágrafos e runs; XLSX preserva posições de colunas vazias e esparsas, sem executar
fórmulas. Entidades XML são decodificadas uma vez; referências numéricas inválidas são
mantidas como texto. Arquivos textuais com BOM UTF-16LE ou UTF-16BE são reconhecidos.

O chunking dos materiais complementares respeita o tamanho efetivo de `rag.chunkSize`, com mínimo de 300 caracteres, antes de acrescentar o cabeçalho de metadados. Linhas longas são divididas mesmo sem quebras de linha. A sobreposição usa `rag.chunkOverlap`, limitada à metade do tamanho do trecho; em PDFs ela ocorre dentro de cada página, sem atravessar a fronteira entre páginas. Os intervalos de linhas se referem ao texto extraído e normalizado, não à numeração de páginas do livro.

`AtlasExternalDocumentChunks` rejeita tamanhos/sobreposições não numéricos ou não
finitos e exige uma linha inicial inteira positiva. As fronteiras dos trechos e da
sobreposição preservam caracteres Unicode e pares CRLF. Os intervalos também são
calculados corretamente quando o texto recebido usa apenas CR como quebra de linha.

O hash do documento é calculado conforme as seções são consumidas. O serviço mantém os IDs e metadados dos trechos, sem acumular todos os textos e vetores do PDF antes da gravação.

### Memória e limites

O processamento por página se aplica à extração de PDFs usados na importação. Os bytes do arquivo ainda são lidos integralmente com `vscode.workspace.fs.readFile`. Os formatos Office e textuais continuam produzindo o texto completo antes de gerar trechos, embora seus embeddings e gravações também usem lotes.

O limite de tamanho do arquivo não é um teto de RAM: o modelo de embeddings, as estruturas do parser, o texto descompactado, os IDs dos trechos e o ChromaDB também ocupam memória. PDFs sem texto extraível são rejeitados; não há OCR para páginas compostas apenas por imagens.

### Progresso, cancelamento e reimportação

O callback de progresso informa `processedFiles`, `totalFiles`, `currentFile` e, após cada lote salvo, `processedChunks`. A notificação do VS Code mostra quantos trechos já foram indexados, mesmo enquanto um livro ainda está sendo processado.

O cancelamento é cooperativo: há verificações entre páginas e lotes e antes/depois da inferência. Uma inferência em andamento não é interrompida imediatamente. Ao cancelar ou falhar, o serviço tenta excluir em lotes os IDs novos da tentativa, inclusive os de uma gravação que possa ter sido parcialmente concluída, e preserva o registro anterior no manifesto. Se a limpeza falhar, o erro é registrado no log.

Na reimportação, os trechos existentes não são apagados antecipadamente. O manifesto só recebe a nova fonte após todos os lotes terminarem. Em seguida, os IDs obsoletos são removidos; se o modelo mudou, a fonte anterior é removida da coleção do modelo anterior. As gravações ocorrem diretamente na coleção externa e não constituem uma troca atômica de coleção.

O `AtlasRagService` impede iniciar uma indexação de projeto enquanto há importação de materiais complementares ativa, e vice-versa. A operação recusada informa que é necessário aguardar; ela não é enfileirada automaticamente. Essa guarda é distinta da fila compartilhada de inferência descrita abaixo.

### Recuperação

Na recuperação, materiais complementares só entram se:

```text
rag.includeExternalDocuments === true
```

O default atual é `true`, mas o usuário pode desligar essa inclusão nas configurações de recuperação.

## 5. Funcionamento dos embeddings

### Descoberta do modelo

`AtlasEmbeddingModelDiscoveryService` procura modelos em:

```text
rag.embeddingModelsDir
```

Quando essa pasta está configurada, ela é a única raiz de descoberta. Modelos empacotados e a pasta padrão do usuário não são misturados à lista nesse modo.

Se essa pasta não estiver configurada, usa a pasta gravável padrão:

```text
context.globalStorageUri/rag/embedding-models/
```

E também verifica modelos empacotados em:

```text
resources/embeddings/
```

Um diretório é considerado modelo válido se tiver:

- `config.json`;
- `tokenizer.json` ou `tokenizer_config.json`;
- pelo menos um arquivo `.onnx` em `onnx/`.

### Modelo padrão

O modelo lógico padrão é:

```text
atlas-embedding
```

O download padrão usa:

```text
Xenova/paraphrase-multilingual-MiniLM-L12-v2
```

Metadados atuais:

```text
task: feature-extraction
dimensions: 384
quantization: int8
```

Arquivos baixados:

```text
config.json
special_tokens_map.json
tokenizer.json
tokenizer_config.json
unigram.json
onnx/model_quantized.onnx
```

### Carregamento

`AtlasEmbeddingService` usa `@huggingface/transformers` localmente:

```text
pipeline("feature-extraction", modelId, {
  local_files_only: true,
  dtype
})
```

O ATLAS desativa modelos remotos no runtime:

```text
allowRemoteModels = false
allowLocalModels = true
```

O `dtype` é escolhido pelo arquivo ONNX disponível:

- `model_quantized.onnx` -> `q8`;
- `model.onnx` -> `fp32`.

### Geração dos vetores

Para documentos e perguntas, o serviço chama o pipeline com:

```text
pooling: "mean"
normalize: true
```

Isso produz vetores normalizados. O mesmo serviço gera embeddings para:

- chunks de arquivos do projeto;
- chunks de materiais complementares;
- pergunta do usuário na recuperação semântica.

O limite de cada chamada ao pipeline é de 16 textos, definido em `AtlasEmbeddingService.batchSize`. O próprio `embedDocuments` divide listas maiores em lotes; a indexação de projetos e a gravação dos materiais complementares também trabalham em lotes de até 16 trechos.

Uma fila compartilhada no serviço serializa as inferências de documentos e perguntas. Cada lote aguarda o anterior, verifica o cancelamento, executa o modelo e converte a saída em vetores. O tensor de saída é liberado com `dispose()` e a fila é liberada em blocos `finally`, inclusive em caso de erro ou cancelamento.

O contrato de `embedDocuments` retorna os vetores de todos os textos recebidos. Por isso, o fluxo de materiais complementares entrega e persiste um lote por vez, em vez de chamar esse método com todos os trechos do documento.

### Persistência no ChromaDB

O ATLAS calcula os embeddings. O ChromaDB não recebe uma função automática de embedding.

Ao criar/obter coleção, o repositório usa:

```text
embeddingFunction: null
metadata:
  hnsw:space = cosine
  atlasManaged = true
```

Cada chunk salvo inclui:

- `chunkId`;
- vetor de embedding;
- documento textual;
- `projectId`;
- `sourceId`;
- caminho relativo;
- tipo `code` ou `document`;
- sinal de material complementar;
- linguagem;
- linhas inicial/final;
- índice do chunk;
- hash do conteúdo.

## 6. Recuperação semântica

Na análise arquitetural, `AtlasArchitectureRagQueries` divide o código em consultas de
até 1.200 caracteres, dando preferência a inícios de símbolos e quebras de linha.
O conteúdo significativo é coberto sem dividir pares UTF-16 de caracteres Unicode.

`AtlasRagCodeContext` separa os cabeçalhos do índice do código numerado e reconhece
LF/CRLF/CR. Intervalos inseguros ou contraditórios com o cabeçalho são descartados.
Espaços e linhas vazias perdidos por índices antigos só são restaurados quando o
trecho original ainda corresponde ao conteúdo indexado.

Quando o chat precisa de contexto RAG:

1. `ChatResponseController` solicita `AtlasRagService.retrieveContext`.
2. O serviço verifica se o RAG está ativo e se o modo cloud tem permissão para receber contexto.
3. Resolve o índice da pasta atual ou, quando ela não possui índice pesquisável próprio, os projetos indexados descendentes.
4. Gera embeddings das consultas: o pedido textual nos fluxos comuns ou trechos do código do editor na análise arquitetural.
5. Consulta as coleções dos projetos selecionados e, se habilitado, coleções externas.
6. Pede, em cada coleção selecionada, mais candidatos que o `topK` final. Na análise arquitetural, as consultas vetoriais são agrupadas em lotes de até 16:

```text
Consulta textual: candidateCount = max(perfil.topK * 5, perfil.topK)
Análise arquitetural: candidateCount = max(perfil.topK * 2, ceil(perfil.topK * 5 / quantidadeDeConsultas))
```

7. Reúne os candidatos das consultas, remove chunks duplicados e aplica filtros de relevância, arquivos gerados, material complementar, arquivo ativo, linguagem, diretório e limite por arquivo.
8. Aplica prioridade de fonte (`code`, `documentation` ou `balanced`).
9. Diversifica por arquivo quando `rag.diversifyFiles` está ativo.
10. Monta o contexto final respeitando o `ragMaxContextCharacters` do perfil ativo.

Se o orçamento de caracteres for atingido, a seleção para antes de adicionar o próximo chunk.

Cada fonte retornada ao chat inclui `projectId`, distância, relevância, tipo, caminho e linhas quando disponíveis.

O número final de trechos enviados ao modelo respeita o `topK` do perfil de contexto ativo: Equilibrado (4), Avançado (6) ou o valor salvo no perfil Personalizado (1 a 30). O perfil Leve não inclui RAG. O limite de caracteres do RAG também vem do perfil e pode reduzir ainda mais a quantidade enviada. Esses limites não reduzem a quantidade de blocos do código usados para consultar o índice.

Na análise arquitetural, a recuperação usa o código selecionado no editor ou, se não houver seleção, o arquivo aberto. O ATLAS cobre todo esse código com consultas de até 1.200 caracteres, sem limite fixo de quatro consultas. No arquivo completo, usa a linha inicial dos símbolos fornecidos pelo VS Code como fronteira preferencial de corte, incluindo métodos, classes e outras declarações. Se não houver um símbolo adequado, prefere cortar entre linhas. Na seleção do editor, usa a divisão por linhas. Uma linha isolada maior que o limite pode ser cortada por caracteres.

Cada consulta contém o texto do código, não apenas nomes de métodos ou classes. A divisão não cria obrigatoriamente uma consulta por símbolo: métodos curtos podem ficar juntos, enquanto um método longo pode ocupar várias consultas. Ao escolher uma fronteira de símbolo, o ATLAS prefere que o bloco tenha pelo menos 600 caracteres. Todas as consultas geradas são usadas na busca em lotes de até 16; o `topK` do perfil limita os trechos recuperados enviados ao modelo, não as consultas feitas a partir do código.

A frase fixa do botão não é usada como consulta RAG. O arquivo ativo é excluído dos resultados dessa busca, para priorizar relações em outros arquivos; o código do editor segue como base principal da análise, sujeito ao limite do perfil de contexto. A busca só ocorre quando o RAG, o perfil de contexto e o destino local/cloud permitem.

Na análise arquitetural, o terminal de execução da extensão registra a estratégia de divisão e a quantidade de consultas, cada trecho de código enviado ao modelo de embeddings, cada trecho único retornado pela busca vetorial antes dos filtros (com o número da consulta correspondente) e cada trecho incluído no contexto final enviado ao modelo de geração. As mensagens usam o prefixo `[ATLAS RAG]` e o identificador da busca; também informam quando não há índice ou resultado disponível.

### 6.1 Resolução de projetos pela pasta atual

A recuperação mantém o comportamento mais específico possível:

1. se a raiz atual possui um índice com status `ready` ou `outdated`, somente esse índice é usado;
2. se a raiz atual não possui índice pesquisável próprio, o ATLAS seleciona todos os projetos `ready` ou `outdated` cuja raiz esteja contida nela;
3. índices de pastas irmãs, ancestrais ou externas à raiz atual não entram nessa seleção de coleções de projeto.

Isso permite abrir uma pasta-mãe com vários repositórios e consultar, por exemplo, somente o backend previamente indexado, sem precisar indexar a pasta-mãe inteira. Se mais de um projeto descendente estiver indexado, cada coleção fornece candidatos e o ATLAS os combina por distância antes de aplicar os filtros e o `topK` global.

Os limites e a diversificação por arquivo usam a combinação de `projectId` e caminho relativo, evitando colisões entre arquivos como `src/index.ts` presentes em projetos diferentes. A exclusão do arquivo ativo também calcula o caminho em relação à raiz do subprojeto correspondente. Nas fontes apresentadas ao usuário, o caminho recebe o prefixo relativo do subprojeto, por exemplo `rtc-caixapostal-14117-backend-api/src/index.ts`.

### RAG em edições aplicadas

O RAG também pode orientar edição direta e refatoração arquitetural. Esse uso exige simultaneamente:

- `rag.enabled === true`;
- `rag.useInCodeEditing === true`;
- perfil de contexto com RAG habilitado;
- permissão para o destino local ou cloud.

Na edição direta, a consulta usa o pedido do usuário. Na refatoração guiada, usa o conteúdo da análise arquitetural. Os trechos recuperados são evidência auxiliar: o arquivo atual e o pedido operacional têm prioridade. Se a recuperação falhar, a edição continua sem RAG.

## 7. Configurações principais

| Configuração | Uso |
| --- | --- |
| `custom.localEngine.dynamicContextWindow` | Permite ou bloqueia ajuste automático da janela local. |
| `model.parameters.contextWindow` | Define `--ctx-size` usado pelo `llama-server`. |
| `model.parameters.maxTokens` | Define `max_tokens` enviado à geração local. |
| `rag.enabled` | Liga ou desliga recuperação RAG. |
| `rag.embeddingModel` | Modelo de embeddings ativo. |
| `rag.embeddingModelsDir` | Pasta customizada de modelos de embeddings. |
| `rag.chunkSize` | Tamanho alvo dos chunks textuais. |
| `rag.chunkOverlap` | Sobreposição textual entre chunks. |
| `rag.maxContextCharacters` | Valor inicial para o perfil Personalizado; a recuperação usa o limite de caracteres do perfil ativo. |
| `rag.topK` | Valor inicial para o perfil Personalizado; a recuperação usa o `ragTopK` do perfil ativo. |
| `rag.maxChunksPerFile` | Limite de chunks por arquivo após filtros. |
| `rag.autoIndex` | Habilita reindexação automática por watcher. |
| `rag.promptIndexOnChange` | Pergunta se deve reindexar quando o watcher detecta alterações. |
| `rag.indexOnStartup` | Detecta e reindexa projetos prontos/desatualizados ao inicializar o ATLAS. |
| `rag.promptBeforeStartupIndex` | Pergunta antes de executar a reindexação de inicialização. |
| `rag.indexingMode` | Define indexação `full` ou `incremental`. |
| `rag.autoIndexDebounceMs` | Atraso em milissegundos antes da reindexação automática. |
| `rag.allowCloudContext` | Permite enviar contexto RAG para modelos cloud. |
| `rag.offlineOnly` | Bloqueia RAG no modo cloud quando ativo. |
| `rag.includeExternalDocuments` | Inclui materiais complementares na recuperação. |
| `rag.useInCodeEditing` | Permite usar RAG em edições aplicadas e refatorações. |
| `rag.showSources` | Persiste e mostra fontes RAG nos metadados da resposta. |

Defaults atuais de RAG:

```text
autoIndex: true
autoIndexDebounceMs: 5000
topK: 6
maxContextCharacters: 12000
relevanceMode: maxDistance
relevanceThreshold: 0.9
maxChunksPerFile: 3
diversifyFiles: true
excludeActiveFile: true
includeExternalDocuments: true
useInCodeEditing: false
sourcePriority: balanced
showSources: true
```
