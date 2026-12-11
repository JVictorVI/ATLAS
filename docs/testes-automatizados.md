# Testes automatizados do ATLAS

Os módulos cobertos incluem os extraídos do `ChatMessageRouter`, em
`src/providers/chat/`, e do `AtlasRagService`, em `src/services/rag/`.
Também há suítes específicas para o núcleo de edição de código, credenciais,
persistência, configurações, sessões, seleção de modelos, inferência, APIs cloud e local,
ciclo de vida da engine, runtime Chroma, embeddings, downloads, prompts e contenção de caminhos.
A suíte usa o runner nativo do Node.js e o esbuild já
instalado no projeto. Não precisa abrir o VS Code, baixar modelos, iniciar engines
ou acessar serviços externos.

## Comandos

| Comando | Executa |
| --- | --- |
| `npm test` | Checagem de tipos da extensão e todos os testes locais |
| `npm run test:unit` | Testes diretos dos módulos |
| `npm run test:integration` | Fluxos públicos do chat e do RAG |
| `npm run test:chat` | Testes unitários e de integração da seção de chat |
| `npm run test:rag` | Testes unitários e de integração do serviço RAG refatorado |
| `npm run test:module -- ChatEngineDownloadController` | Apenas o módulo informado |
| `npm run test:module -- ChatMessageRouter` | Contratos de mensagens e encaminhamento |
| `npm run test:module -- AtlasRagService` | Fluxos de indexação, documentos, busca e monitoramento do RAG |
| `npm run test:module -- AtlasRagFileService` | Leitura, exclusões e divisão de arquivos em trechos |
| `npm run test:module -- AtlasCodeEditService` | Planos, prévia, confirmação e reversão de edições |
| `npm run test:module -- CloudApiService` | OpenAI-compatible, Claude e Gemini: payloads, catálogos, streaming e cancelamento |
| `npm run test:module -- LocalApiService` | Saúde da engine, contexto dinâmico, geração e streaming local |
| `npm run test:module -- AtlasLocalEngineService` | Inicialização, prontidão, concorrência, reinício e encerramento da engine |
| `npm run test:module -- AtlasConfigManager` | API pública de configuração, modelos, provedores e perfis de contexto |
| `npm run test:module -- AtlasChromaService` | Runtime vetorial, reserva de porta, prontidão, timeout, falhas e cancelamento |
| `npm run test:module -- AtlasEmbeddingService` | Pipeline local, lotes, fila de inferência, validação de vetores e cancelamento |
| `npm run test:module -- AtlasEngineDownloadService` | Seleção de pacotes, instalação, atualização, metadados e cancelamento de engines |
| `npm run test:module -- HuggingFaceModelService` | Busca, detalhes, downloads GGUF/ONNX, validação e recuperação após falhas |
| `npm run test:module -- AtlasPromptAssemblyService` | Ordem das mensagens, perfis, histórico, memória, contexto e isolamento da análise rápida |
| `npm run test:module -- AtlasPromptModeResolver` | Prioridade de modos, sinais da pergunta e normalização dos termos |
| `npm run test:module -- AtlasSystemPromptPolicyService` | Políticas por modo, regras de saída e configuração de edição aplicada |
| `npm run test:module -- AtlasContextProfileService` | Presets, permissões, limites, fallback e resolução local/cloud |
| `npm run test:module -- AtlasConfigDefaults` | Defaults, migrações, precedência de preferências e catálogos de provedores |
| `npm run test:module -- AtlasSettingsService` | Leitura, atualizações parciais, validação de patches, reset e persistência |
| `npm run test:module -- AtlasModelRegistryService` | Registro de modelos, mesclagem, identidade, contexto local, seleção e persistência |
| `npm run test:module -- AtlasProviderService` | Cadastro, atualização, troca do catálogo, validações e seleção de provedores |
| `npm run test:module -- ChatViewProvider` | Composição, sidebar/painéis, inicialização de engines/RAG e cancelamento de downloads |
| `npm run test:module -- SecretStorageService` | Operações no Secret Storage, isolamento, espera e propagação de erros |
| `npm run test:module -- AtlasPromptCustomizationService` | Preferências globais, atualizações parciais, filtragem de diretivas e persistência |
| `npm run test:module -- AtlasEditorContextService` | Arquivo/seleção, metadados, linhas originais e formatação de contexto truncado |
| `npm run test:inventory` | Inventário de módulos e lacunas por prioridade |
| `npm run test:inventory -- --write` | Atualização de `docs/cobertura-de-testes.md` |
| `npm run check-types:extension` | TypeScript da extensão, sem os exemplos didáticos |
| `npm run lint` | Verificação de estilo do código da extensão |
| `npm run lint:tests` | Verificação de estilo dos testes e dos scripts de execução |
| `npm run test-native-startup` | Diagnósticos com processos Node reais e falhas controladas, sem modelos de LLM |
| `npm run test:vscode` | Suíte existente que abre o Extension Host do VS Code |

`npm run test-chat-router` continua disponível como alias de `test:chat`.
Um nome de módulo inexistente causa falha, evitando uma execução vazia com sucesso.
`node scripts/run-tests.mjs --list` lista os arquivos que serão executados.

## Organização

```text
tests/
  helpers/                         # Carregamento de TypeScript, ambiente e operações assíncronas
  unit/providers/chat/             # Um arquivo por módulo de src/providers/chat/
  unit/services/rag/               # Um arquivo por módulo executável de src/services/rag/
  unit/services/                   # Edição, sessões, seleção, inferência e APIs cloud/local
  unit/prompt/                     # Montagem das mensagens, resolução de modo e políticas
  unit/repository/                 # Configurações, histórico e persistência vetorial
  unit/managers/                   # Credenciais, Secret Storage e fachada de configuração
  unit/utils/                      # Contenção de caminhos
  unit/providers/                  # Composição da webview, coordenação e confirmação de edições
  integration/chat/                # Contratos do router e fluxos por responsabilidade
  integration/rag/                 # API pública do AtlasRagService com os módulos reais
  integration/code-edit/           # Confirmação no chat e edição pelo serviço real
  tooling/                         # Seleção de módulos e descoberta de testes
```

Os testes unitários instanciam os módulos diretamente. Os testes de integração
do chat passam mensagens pelo `ChatMessageRouter` e verificam respostas da webview,
histórico, notificações e efeitos nos serviços simulados. Os de RAG usam a API
pública de `AtlasRagService` com seus colaboradores reais e infraestrutura simulada.

### Módulos iniciais

| Responsabilidade | Arquivos de teste em `tests/unit/providers/chat/` |
| --- | --- |
| Configurações e apresentação | `ChatSettingsController`, `ChatSettingsPresenter`, `ChatCloudController` |
| Modelos e hardware | `ChatModelController`, `ChatHardwareController` |
| Engines e downloads | `ChatEngineController`, `ChatEngineDownloadController`, `ChatEngineState`, `ChatHuggingFaceController` |
| Configurações e modelos RAG | `ChatRagSettingsController`, `ChatRagStateService`, `ChatRagEmbeddingController` |
| Documentos, projetos e seleção RAG | `ChatRagDocumentsController`, `ChatRagProjectsController`, `ChatRagIndexTargetSelector`, `ChatRagIndexingState` |
| Análise e edição de código | `ChatCodeActionController` |
| Validação compartilhada | `ChatRouterUtils` |

Todos os nomes acima têm o sufixo `.test.mjs`. Além de sucesso, os cenários incluem
falhas de serviços, validação de entradas, cancelamentos, repetição após erro,
downloads simultâneos e proteção contra remoção de índices durante importações.

O RAG também cobre indexação completa e incremental, preservação do índice
anterior após falha ou cancelamento, remoção de trechos obsoletos, importações
externas, filtros de recuperação, numeração das linhas e reindexação automática.
Os módulos reais são usados com arquivos, repositório vetorial, embeddings e API
do VS Code simulados em memória.

### Módulos do serviço RAG

| Responsabilidade | Arquivos de teste em `tests/unit/services/rag/` |
| --- | --- |
| Coordenação da indexação | `AtlasRagProjectIndexer`, `AtlasRagIncrementalIndexer`, `AtlasRagIndexingState`, `AtlasRagIndexPolicy` |
| Arquivos e armazenamento | `AtlasRagFileService`, `AtlasRagChunkStore`, `AtlasRagDocumentIndexer` |
| Recuperação de contexto | `AtlasRagRetrievalService`, `AtlasRagResultSelector` |
| Monitoramento de alterações | `AtlasRagProjectWatcher` |
| Funções compartilhadas | `AtlasRagUtils` |

São 11 módulos com testes diretos. `AtlasRagIndexingTypes.ts` contém apenas
contratos TypeScript e é validado pela checagem de tipos. O helper
`rag-module-harness` instancia os módulos diretamente, sem criar a fachada
`AtlasRagService`; `rag-harness` fica responsável pelos fluxos de integração.

Há cenários de cancelamento durante a geração de embeddings e antes da troca
da coleção de uma reconstrução completa. Eles verificam que o índice publicado
e seu manifesto permanecem preservados, e que uma nova tentativa pode prosseguir.

Para selecionar apenas os testes unitários do RAG, execute
`node scripts/run-tests.mjs --rag --unit`. O comando `test:rag` não inclui os
controladores RAG do chat, que continuam em `test:chat`.

### Núcleo crítico

| Responsabilidade | Suítes específicas |
| --- | --- |
| Edição e confirmação | `AtlasCodeEditService`, `AtlasCodeEditController` |
| Credenciais | `ApiKeyManager` (com `SecretStorageService` real e backend secreto simulado) |
| Armazenamento secreto | `SecretStorageService` |
| Composição e inicialização da UI | `ChatViewProvider` |
| Persistência | `AtlasConfigRepository`, `AtlasHistoryRepository`, `AtlasRagRepository` |
| Conversas e resumos | `AtlasSessionService` |
| Modelos e inferência | `AtlasSelectionService`, `AtlasInferenceService` |
| Transporte de inferência | `CloudApiService`, `LocalApiService` |
| Ciclo de vida da engine | `AtlasLocalEngineService` |
| Fachada de configuração | `AtlasConfigManager` |
| Defaults e atualização de preferências | `AtlasConfigDefaults`, `AtlasSettingsService` |
| Runtimes do RAG | `AtlasChromaService`, `AtlasEmbeddingService` |
| Downloads e instalação | `AtlasEngineDownloadService`, `HuggingFaceModelService` |
| Montagem e modo dos prompts | `AtlasPromptAssemblyService`, `AtlasPromptModeResolver` |
| Políticas e perfis de contexto | `AtlasSystemPromptPolicyService`, `AtlasContextProfileService` |
| Customização e contexto do editor | `AtlasPromptCustomizationService`, `AtlasEditorContextService` |
| Contenção de arquivos | `AtlasPathUtils` |

As suítes de repositório usam arquivos reais em diretórios temporários exclusivos.
Elas validam migração, recuperação de JSON inválido, persistência e remoção por escopo,
sem acessar os dados instalados do usuário. A API vetorial é simulada para testar
falhas na promoção de coleções e restauração do índice anterior.

Os testes de sessões incluem mensagens recebidas durante resumos em segundo plano,
sessões excluídas durante a inferência e resumos concluídos fora de ordem. A edição
cobre planos inválidos, ranges sobrepostos, modificações após a prévia, confirmação
por sessão/geração, cancelamento e proteção de mudanças posteriores ao desfazer.

As suítes de API ficam separadas em `tests/unit/services/CloudApiService.test.mjs`
e `tests/unit/services/LocalApiService.test.mjs`. O helper `api-environment.mjs`
simula o HTTP e os colaboradores de configuração, credenciais e engine. As respostas
usam `Response`, `ReadableStream`, `TextEncoder` e `AbortController` reais; nenhum
provedor é acessado e nenhuma engine é iniciada.

A nuvem cobre os três protocolos, paginação de catálogos, limites de tokens e cache,
repetição por incompatibilidade de parâmetros, erros de HTTP/rede, timeout e
cancelamento. O local cobre sondagens de saúde, normalização de histórico e parâmetros,
contexto fixo/dinâmico, persistência da janela, reinício e limite de uma repetição.
Os testes de streaming verificam UTF-8 fragmentado, último evento sem quebra de linha,
eventos inválidos, erro do consumidor, interrupção imediata após cancelamento e
liberação do leitor. Timers simulados verificam os timeouts sem esperas reais.

A suíte `AtlasLocalEngineService.test.mjs` usa arquivos temporários e o helper
`local-engine-environment.mjs`, que simula processos filhos e HTTP. Ela cobre seleção
de executáveis CPU/CUDA/Vulkan, argumentos do llama-server, prontidão pelos endpoints
de saúde/modelos, timeout, diagnósticos de stdout/stderr, reinício e encerramento normal
ou forçado. Os cenários concorrentes verificam uma única inicialização, espera pela
prontidão, propagação de falhas, recuperação e troca de modelos sem processos sobrepostos.
Nenhum executável de engine ou `taskkill` real é chamado por esses testes unitários.

`AtlasConfigManager.test.mjs` instancia a fachada com seus colaboradores reais e
armazenamento temporário exclusivo. Ela verifica persistência, reset, atualizações
parciais, CRUD de modelos/provedores, seleção local/cloud, validações, perfis separados
por modo e flags de refatoração/análise estática. A regressão de atualização parcial
do perfil garante que os switches não informados preservem suas preferências salvas.

`AtlasChromaService.test.mjs` instancia o serviço real com processos, reserva de porta
e cliente Chroma simulados. Ela cobre bindings e launcher ausentes, configuração do
processo, compartilhamento da inicialização, falhas de criação, diagnósticos, timeout
inclusive com heartbeat travado, cancelamento durante a reserva da porta e isolamento
entre inicializações antigas e novas. Os arquivos de runtime são fixtures temporárias;
nenhum servidor vetorial real é aberto pelos testes unitários.

`AtlasEmbeddingService.test.mjs` substitui apenas o pacote Transformers e a descoberta
do modelo nas fronteiras do serviço. Ela cobre seleção de ONNX q8/fp32, execução
exclusivamente local, cache por caminho, lotes de até 16 textos, fila de inferência,
cancelamento, recuperação após falhas e liberação dos resultados. Vetores vazios,
quantidades incorretas, coordenadas não finitas e dimensões inconsistentes são rejeitados.
As alterações temporárias em `NODE_PATH` são restauradas após cada teste.

`AtlasEngineDownloadService.test.mjs` verifica detecção de hardware, seleção de pacotes,
fallback CUDA/Vulkan, DLLs complementares no Windows, migração do registro de instalações,
atualização e remoção por engine, rollback e cancelamento antes da publicação. O helper
`engine-download-environment.mjs` simula GitHub, hardware e a execução do extrator;
cópia, renomeação e limpeza de arquivos são reais e restritas ao diretório temporário.
Os testes não iniciam PowerShell, tar ou unzip nem baixam executáveis reais.

`HuggingFaceModelService.test.mjs` usa Axios simulado com streams do Node e arquivos
reais em armazenamento temporário. Ela cobre filtros, paginação, metadados, autenticação,
erros de HTTP/rede, variantes GGUF incompatíveis, arquivos ONNX complementares, progresso,
tamanho dos arquivos, interrupção do stream e contenção dos destinos. A troca de arquivos
e diretórios preserva o modelo anterior se a publicação falhar ou for cancelada;
falhas de restauração mantêm o backup e informam seu caminho. Nenhuma chave real ou
conexão ao Hugging Face é usada. Os arquivos de teste permanecem separados por módulo.

`AtlasPromptAssemblyService.test.mjs` cobre a ordem de política, memória, customização,
editor, RAG, histórico e pergunta atual; permissões dos perfis; janela limitada sem
mensagens de sistema antigas ou metadados; preservação das referências de linhas e
imutabilidade das entradas. A análise rápida exclui histórico, memória, RAG e diretivas
personalizadas, sem consultar a configuração de customização. Além dos colaboradores
simulados, há cenários com resolver, política e customização reais em memória.

`AtlasPromptModeResolver.test.mjs` usa diretamente o resolver real e verifica os três
modos, prioridade do modo forçado, sinais explícitos e implícitos, presença de contexto,
acentos, caixa, espaços, pontuações e falsos sinais dentro de palavras ou identificadores.
Termos normalizados equivalentes contam uma vez; plurais simples continuam reconhecidos.
Esses testes validam a classificação e as mensagens montadas, sem acessar um modelo de IA.

`AtlasSystemPromptPolicyService.test.mjs` verifica os contratos dos três prompts-base:
edição operacional habilitada/desabilitada, hierarquia de instruções, tópicos da análise
arquitetural, profundidade proporcional à evidência e formato da análise rápida. A suíte
confere campos, categorias, severidades, cores e referências de linha; também interpreta
o exemplo JSON do prompt. Não há snapshot integral nem chamadas a um modelo de linguagem.

`AtlasContextProfileService.test.mjs` cobre os presets e seus efeitos sobre RAG,
análise estática e contexto local, normalização de limites e permissões, independência
entre local/cloud, perfis legados e imutabilidade dos resultados. Campos ausentes usam
o fallback, sem reativar o editor quando ele estava desativado; valores malformados
não são truncados para virar limites válidos. Um cenário com `AtlasConfigDefaults`
real verifica a preservação das permissões durante a migração de perfis incompletos.

`AtlasConfigDefaults.test.mjs` verifica defaults independentes, preservação de valores
`false`/`0`, preenchimento de seleções parciais, extensão de configurações customizadas,
precedência das configurações cloud e migração de `cloudSecurity`, defaults legados de
requisição, inclusão de arquivos de suporte e perfis RAG. Também cobre deduplicação de
provedores e isolamento de registros inválidos, sem descartar preferências válidas.

`AtlasSettingsService.test.mjs` exercita diretamente o serviço com um repositório em
memória para cenários de leitura, atualização, timestamps, reset e erros de armazenamento.
Patches malformados são rejeitados antes da gravação. Os testes com o repositório real
usam armazenamento temporário para verificar persistência entre instâncias e garantir
que um catálogo inválido não provoque reset geral. Os dados instalados do usuário não
são acessados.

`AtlasModelRegistryService.test.mjs` cobre consultas, cadastro e atualizações parciais,
mesclagem de parâmetros/metadados/customizações, timestamps, limites da janela de contexto,
preservação do ID e limpeza da seleção na remoção. Os testes verificam IDs que coincidem
com propriedades de objetos, falhas de leitura/gravação e novas tentativas. Com o
repositório real, verificam persistência entre instâncias e preservação do arquivo GGUF
ao remover apenas seu registro.

`AtlasProviderService.test.mjs` cobre consultas, CRUD, catálogo ausente, IDs únicos,
substituição em lote e preservação das seleções local/cloud. A retirada do provedor
selecionado, tanto individualmente quanto na troca do catálogo, limpa também o modelo
cloud associado. Entradas inválidas e duplicadas falham antes da gravação. Os cenários
com armazenamento temporário verificam persistência e a reposição dos provedores padrão
durante o carregamento. Ambas as suítes usam `config-store-environment.mjs` para simular
snapshots e falhas do repositório, sem acessar rede ou configurações instaladas.

`ChatViewProvider.test.mjs` instancia o provider real com colaboradores simulados nas
fronteiras de importação. A suíte verifica composição, mensagens da sidebar e painéis,
seleções, visibilidade, análise rápida, edição e contexto estático. Também cobre
preparação compartilhada da engine, instalação da engine selecionada, falhas e novas
tentativas; reindexação sequencial do RAG com confirmação e falhas por projeto; e
downloads GGUF/ONNX, preservação das preferências GPU e cancelamento antes e durante
o download. As inscrições de cancelamento são verificadas após sucesso ou falha.
Nenhum processo nativo, download real ou Extension Host é iniciado.

`SecretStorageService.test.mjs` usa o serviço real com o backend de segredos em memória.
Ela confere chaves e valores exatos, segredo vazio/ausente, substituição, exclusão,
isolamento entre contextos, leitura sem cache, espera pelo backend e propagação das
exceções/rejeições originais. Os testes usam apenas credenciais fictícias.

`AtlasPromptCustomizationService.test.mjs` verifica defaults, normalização de preferências,
atualizações parciais, preservação das demais configurações, timestamps e falhas de
armazenamento. Ela cobre os padrões de filtragem existentes, suas variantes de caixa,
acentuação e espaços, além da ativação do bloco complementar apenas em modo customizado.
A filtragem da mensagem não altera o texto salvo; o repositório real é exercitado
em armazenamento temporário para verificar persistência entre instâncias.

`AtlasEditorContextService.test.mjs` usa documentos e seleções simulados com posições
UTF-16 para exercitar os métodos públicos do serviço real. Ela cobre editor ausente,
documento vazio, seleção invertida, fallback para o documento, metadados, Unicode,
LF/CRLF/CR, numeração original e preservação de linhas vazias. O limite final exclusivo
da seleção é respeitado também nos trechos truncados. Os cenários com
`truncateCodeContext` real verificam segmentos distantes e marcadores de omissão sem
perder as referências de linha; a formatação usa o snapshot recebido e não relê o editor.

O carregador `loadTypeScript` aceita `mockImports` para substituir explicitamente
dependências nas fronteiras de importação, inclusive imports dinâmicos. O código dos módulos continua sendo
compilado do `src/`; os helpers não substituem os métodos internos testados.

O [inventário por módulo](cobertura-de-testes.md) registra as lacunas restantes e a
ordem sugerida. A presença de um arquivo de teste não é uma porcentagem de cobertura
de linhas ou branches; importações indiretas também não contam como suíte própria.

## Como adicionar cobertura

1. Crie `tests/unit/<área>/<NomeDoModulo>.test.mjs`, acompanhando a estrutura de `src/`.
2. Use `loadTypeScript` para carregar a implementação real. Para os controladores
   de chat, `moduleHarness` fornece configuração, webview e colaboradores novos
   para cada cenário, sem criar um router.
3. Verifique comportamento observável: resultado, mensagens, persistência ou efeito
   em um serviço. Evite testar métodos privados e detalhes sem efeito funcional.
4. Use `deferred` para operações em andamento e timers simulados para progresso.
   Não dependa de sleeps, rede ou arquivos de modelos reais.
5. Para interações entre módulos, acrescente um cenário em `tests/integration/`.
6. Rode o módulo durante o desenvolvimento e `npm test` antes de concluir.

O runner descobre novos arquivos `.test.mjs` automaticamente. Não é necessário
editar uma lista de testes ao adicionar um módulo.

## Limites desta etapa

Os serviços externos e a API do VS Code são simulados. Esta suíte valida a lógica
dos controladores, do serviço RAG e seus contratos; não substitui testes com engines, rede,
embeddings ou o Extension Host reais. Os comandos existentes de testes nativos e
RAG continuam separados por exigirem esses recursos.

`src/code-examples` permanece intacto. O comando `check-types:extension` apenas
desconsidera essa pasta durante a checagem, pois seus exemplos podem conter
imports incompletos propositalmente. O `tsconfig.json` principal não foi alterado.
O código de testes também fica fora do pacote da extensão por meio do `.vscodeignore`.
