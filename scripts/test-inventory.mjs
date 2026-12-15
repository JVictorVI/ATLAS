import { readdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const priorities = {
  AtlasCodeEditService: ["P0", "Grava arquivos, valida planos e oferece reversão."],
  AtlasCodeEditController: ["P0", "Confirmações, cancelamentos e identidade do arquivo analisado."],
  ApiKeyManager: ["P0", "Cadastro, edição e exposição de credenciais na interface."],
  AtlasConfigRepository: ["P0", "Persistência e migração de configurações do usuário."],
  AtlasHistoryRepository: ["P0", "Persistência e remoção do histórico de conversas."],
  AtlasRagRepository: ["P0", "Manifestos, fontes e substituição de coleções vetoriais."],
  AtlasSessionService: ["P0", "Histórico ativo e resumos executados em segundo plano."],
  AtlasSelectionService: ["P0", "Impede geração com seleção inválida ou modelo desabilitado."],
  AtlasInferenceService: ["P0", "Encaminha conteúdo ao provedor local ou em nuvem."],
  AtlasPathUtils: ["P0", "Contenção de caminhos usados para ler arquivos do projeto."],
  CloudApiService: ["P1", "Requisições externas, autenticação, streaming e erros de provedores."],
  LocalApiService: ["P1", "Requisições locais, streaming, limites e cancelamento."],
  AtlasLocalEngineService: ["P1", "Início e encerramento de processos e seleção de executáveis."],
  AtlasEngineDownloadService: ["P1", "Instalação, atualização e remoção de executáveis."],
  HuggingFaceModelService: ["P1", "Downloads, caminhos de destino e cancelamento de arquivos."],
  SecretStorageService: ["P1", "Fronteira com o armazenamento secreto do VS Code."],
  AtlasConfigManager: ["P1", "Integração das regras de configuração e seleção."],
  AtlasConfigDefaults: ["P1", "Normalização de configurações e compatibilidade com versões antigas."],
  AtlasSettingsService: ["P1", "Atualização e persistência das configurações."],
  AtlasProviderService: ["P1", "Cadastro e remoção de provedores usados na inferência."],
  AtlasModelRegistryService: ["P1", "Registro, atualização e remoção dos modelos disponíveis."],
  AtlasPromptAssemblyService: ["P1", "Montagem do contexto efetivamente enviado ao modelo."],
  AtlasSystemPromptPolicyService: ["P1", "Políticas de geração e limites de cada modo."],
  AtlasPromptModeResolver: ["P1", "Decisão entre conversa, análise e ações operacionais."],
  AtlasContextProfileService: ["P1", "Permissões de contexto, privacidade e limites de recuperação."],
  AtlasEmbeddingService: ["P1", "Geração de vetores e carregamento de modelos."],
  AtlasChromaService: ["P1", "Inicialização e encerramento do runtime vetorial."],
  ChatViewProvider: ["P1", "Composição dos serviços e inicialização da extensão."],
  AtlasEmbeddingModelDiscoveryService: ["P1", "Download, resolução e remoção de arquivos de modelos de embeddings."],
  ChatSessionController: ["P1", "Exclusão de sessões, seleção ativa e sincronização do histórico com a interface."],
  AtlasExternalDocumentParser: ["P1", "Extração de documentos externos, formatos inválidos e cancelamento."],
  AtlasQuickAnalysisController: ["P1", "Concorrência, cancelamento e associação das análises ao documento correto."],
  AtlasQuickAnalysisService: ["P1", "Contexto enviado à inferência e interpretação das respostas de análise."],
  AtlasCodeContext: ["P1", "Truncamento do código e preservação das referências de linhas."],
};

async function filesIn(directory, excluded = new Set()) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) { return excluded.has(entry.name) ? [] : filesIn(target, excluded); }
    return [target];
  }));
  return files.flat();
}

function hasRuntimeCode(file, content) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  return source.statements.some(node =>
    ts.isClassDeclaration(node) ||
    ts.isFunctionDeclaration(node) && Boolean(node.body) ||
    ts.isVariableStatement(node) || ts.isEnumDeclaration(node) || ts.isExpressionStatement(node),
  );
}

export async function collectTestInventory(root = projectRoot) {
  const sourceFiles = await filesIn(path.join(root, "src"), new Set(["code-examples", "test"]));
  const testFiles = (await filesIn(path.join(root, "tests"))).filter(file => file.endsWith(".test.mjs"));
  const relative = file => path.relative(root, file).replaceAll("\\", "/");
  const existing = new Set(testFiles.map(relative));
  const modules = [];
  for (const file of sourceFiles.filter(file => file.endsWith(".ts") && !file.endsWith(".d.ts"))) {
    if (!hasRuntimeCode(file, await readFile(file, "utf8"))) { continue; }
    const source = relative(file);
    const name = path.basename(file, ".ts");
    const expectedUnit = `tests/unit/${source.slice(4, -3)}.test.mjs`;
    const integration = [...existing].filter(test => test.startsWith("tests/integration/") && path.posix.basename(test) === `${name}.test.mjs`);
    const [priority, reason] = priorities[name] ?? ["P2", "Ampliar após os fluxos de alteração, persistência e inferência."];
    modules.push({ source, name, priority, reason, status: existing.has(expectedUnit) ? "unit" : integration.length ? "integration" : "missing", unit: existing.has(expectedUnit) ? expectedUnit : null, integration });
  }
  modules.sort((a, b) => a.priority.localeCompare(b.priority) || a.source.localeCompare(b.source));
  return {
    summary: {
      total: modules.length,
      unit: modules.filter(item => item.status === "unit").length,
      integrationOnly: modules.filter(item => item.status === "integration").length,
      withoutOwnSuite: modules.filter(item => item.status === "missing").length,
    },
    modules,
  };
}

export function formatInventoryMarkdown(inventory) {
  const { summary, modules } = inventory;
  const labels = { unit: "Unitário próprio", integration: "Integração própria", missing: "Sem suíte própria" };
  const lines = [
    "# Inventário de testes por módulo", "",
    "Relatório gerado por `npm run test:inventory -- --write`.", "",
    `Dos **${summary.total} módulos executáveis**, **${summary.unit}** têm teste unitário próprio, **${summary.integrationOnly}** têm apenas suíte de integração própria e **${summary.withoutOwnSuite}** ainda não têm suíte específica.`, "",
    "A classificação verifica a estrutura dos arquivos de teste. Ela não mede linhas ou branches executados e não considera a importação indireta de um módulo como cobertura específica. Um módulo sem suíte própria pode ser exercitado por outros testes.", "",
    "São excluídos exemplos didáticos, testes de exemplo e contratos TypeScript sem código executável. O bootstrap da extensão é incluído. As prioridades usam impacto sobre arquivos, credenciais, persistência e execução; tamanho do arquivo não define criticidade.", "",
    "## Lacunas por prioridade", "",
    "P0: alteração de arquivos, credenciais, persistência e encaminhamento de inferência. P1: provedores, runtimes, downloads e políticas de contexto. P2: demais componentes e funções de apoio.", "",
    "| Prioridade | Módulo sem suíte própria | Motivo |", "| --- | --- | --- |",
    ...modules.filter(item => item.status === "missing").map(item => `| ${item.priority} | [${item.name}](../${item.source}) | ${item.reason} |`),
    "", "## Todos os módulos", "",
    "| Módulo | Situação | Prioridade |", "| --- | --- | --- |",
    ...modules.map(item => `| [${item.source}](../${item.source}) | ${labels[item.status]} | ${item.priority} |`),
    "", "A execução continua disponível por nome: `npm run test:module -- AtlasCodeEditService`. Para verificar comportamento e tipos, execute `npm test`.", "",
  ];
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(arg => !["--json", "--write"].includes(arg))) { throw new Error("Use --json ou --write."); }
  const inventory = await collectTestInventory();
  if (args.includes("--write")) {
    await writeFile(path.join(projectRoot, "docs/cobertura-de-testes.md"), formatInventoryMarkdown(inventory));
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify(inventory, null, 2));
  } else {
    console.log(JSON.stringify(inventory.summary, null, 2));
    for (const module of inventory.modules.filter(item => item.status === "missing")) {
      console.log(`${module.priority} ${module.source}`);
    }
  }
}
