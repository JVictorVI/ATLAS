# Inventário de testes por módulo

Relatório gerado por `npm run test:inventory -- --write`.

Dos **84 módulos executáveis**, **59** têm teste unitário próprio, **3** têm apenas suíte de integração própria e **22** ainda não têm suíte específica.

A classificação verifica a estrutura dos arquivos de teste. Ela não mede linhas ou branches executados e não considera a importação indireta de um módulo como cobertura específica. Um módulo sem suíte própria pode ser exercitado por outros testes.

São excluídos exemplos didáticos, testes de exemplo e contratos TypeScript sem código executável. O bootstrap da extensão é incluído. As prioridades usam impacto sobre arquivos, credenciais, persistência e execução; tamanho do arquivo não define criticidade.

## Lacunas por prioridade

P0: alteração de arquivos, credenciais, persistência e encaminhamento de inferência. P1: provedores, runtimes, downloads e políticas de contexto. P2: demais componentes e funções de apoio.

| Prioridade | Módulo sem suíte própria | Motivo |
| --- | --- | --- |
| P2 | [extension](../src/extension.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasQuickAnalysisController](../src/providers/AtlasQuickAnalysisController.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [ChatModelWebviewService](../src/providers/ChatModelWebviewService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [ChatPanelManager](../src/providers/ChatPanelManager.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [ChatSessionController](../src/providers/ChatSessionController.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasDocumentStructureService](../src/services/AtlasDocumentStructureService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasEmbeddingModelDiscoveryService](../src/services/AtlasEmbeddingModelDiscoveryService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasExternalDocumentParser](../src/services/AtlasExternalDocumentParser.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasLayoutService](../src/services/AtlasLayoutService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasLocalModelDefaults](../src/services/AtlasLocalModelDefaults.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasLocalModelDiscoveryService](../src/services/AtlasLocalModelDiscoveryService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasQuickAnalysisService](../src/services/AtlasQuickAnalysisService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasRuntimeLog](../src/services/AtlasRuntimeLog.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [HardwareDiagnosticService](../src/services/HardwareDiagnosticService.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasArchitectureRagQueries](../src/utils/AtlasArchitectureRagQueries.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasCodeContext](../src/utils/AtlasCodeContext.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasExternalDocumentChunks](../src/utils/AtlasExternalDocumentChunks.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasNativeRuntime](../src/utils/AtlasNativeRuntime.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasRagCodeContext](../src/utils/AtlasRagCodeContext.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasRuntimeDiagnostics](../src/utils/AtlasRuntimeDiagnostics.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [AtlasStoragePaths](../src/utils/AtlasStoragePaths.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |
| P2 | [ModelParameterCount](../src/utils/ModelParameterCount.ts) | Ampliar após os fluxos de alteração, persistência e inferência. |

## Todos os módulos

| Módulo | Situação | Prioridade |
| --- | --- | --- |
| [src/managers/ApiKeyManager.ts](../src/managers/ApiKeyManager.ts) | Unitário próprio | P0 |
| [src/providers/AtlasCodeEditController.ts](../src/providers/AtlasCodeEditController.ts) | Unitário próprio | P0 |
| [src/repository/AtlasConfigRepository.ts](../src/repository/AtlasConfigRepository.ts) | Unitário próprio | P0 |
| [src/repository/AtlasHistoryRepository.ts](../src/repository/AtlasHistoryRepository.ts) | Unitário próprio | P0 |
| [src/repository/AtlasRagRepository.ts](../src/repository/AtlasRagRepository.ts) | Unitário próprio | P0 |
| [src/services/AtlasCodeEditService.ts](../src/services/AtlasCodeEditService.ts) | Unitário próprio | P0 |
| [src/services/AtlasInferenceService.ts](../src/services/AtlasInferenceService.ts) | Unitário próprio | P0 |
| [src/services/AtlasSelectionService.ts](../src/services/AtlasSelectionService.ts) | Unitário próprio | P0 |
| [src/services/AtlasSessionService.ts](../src/services/AtlasSessionService.ts) | Unitário próprio | P0 |
| [src/utils/AtlasPathUtils.ts](../src/utils/AtlasPathUtils.ts) | Unitário próprio | P0 |
| [src/managers/AtlasConfigManager.ts](../src/managers/AtlasConfigManager.ts) | Unitário próprio | P1 |
| [src/prompt/AtlasPromptAssemblyService.ts](../src/prompt/AtlasPromptAssemblyService.ts) | Unitário próprio | P1 |
| [src/prompt/AtlasPromptModeResolver.ts](../src/prompt/AtlasPromptModeResolver.ts) | Unitário próprio | P1 |
| [src/prompt/AtlasSystemPromptPolicyService.ts](../src/prompt/AtlasSystemPromptPolicyService.ts) | Unitário próprio | P1 |
| [src/providers/ChatViewProvider.ts](../src/providers/ChatViewProvider.ts) | Unitário próprio | P1 |
| [src/repository/AtlasConfigDefaults.ts](../src/repository/AtlasConfigDefaults.ts) | Unitário próprio | P1 |
| [src/services/AtlasChromaService.ts](../src/services/AtlasChromaService.ts) | Unitário próprio | P1 |
| [src/services/AtlasContextProfileService.ts](../src/services/AtlasContextProfileService.ts) | Unitário próprio | P1 |
| [src/services/AtlasEmbeddingService.ts](../src/services/AtlasEmbeddingService.ts) | Unitário próprio | P1 |
| [src/services/AtlasEngineDownloadService.ts](../src/services/AtlasEngineDownloadService.ts) | Unitário próprio | P1 |
| [src/services/AtlasLocalEngineService.ts](../src/services/AtlasLocalEngineService.ts) | Unitário próprio | P1 |
| [src/services/AtlasModelRegistryService.ts](../src/services/AtlasModelRegistryService.ts) | Unitário próprio | P1 |
| [src/services/AtlasProviderService.ts](../src/services/AtlasProviderService.ts) | Unitário próprio | P1 |
| [src/services/AtlasSettingsService.ts](../src/services/AtlasSettingsService.ts) | Unitário próprio | P1 |
| [src/services/CloudApiService.ts](../src/services/CloudApiService.ts) | Unitário próprio | P1 |
| [src/services/HuggingFaceModelService.ts](../src/services/HuggingFaceModelService.ts) | Unitário próprio | P1 |
| [src/services/LocalApiService.ts](../src/services/LocalApiService.ts) | Unitário próprio | P1 |
| [src/services/SecretStorageService.ts](../src/services/SecretStorageService.ts) | Unitário próprio | P1 |
| [src/extension.ts](../src/extension.ts) | Sem suíte própria | P2 |
| [src/prompt/AtlasPromptCustomizationService.ts](../src/prompt/AtlasPromptCustomizationService.ts) | Unitário próprio | P2 |
| [src/providers/AtlasEditorContextService.ts](../src/providers/AtlasEditorContextService.ts) | Unitário próprio | P2 |
| [src/providers/AtlasQuickAnalysisController.ts](../src/providers/AtlasQuickAnalysisController.ts) | Sem suíte própria | P2 |
| [src/providers/chat/ChatCloudController.ts](../src/providers/chat/ChatCloudController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatCodeActionController.ts](../src/providers/chat/ChatCodeActionController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatEngineController.ts](../src/providers/chat/ChatEngineController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatEngineDownloadController.ts](../src/providers/chat/ChatEngineDownloadController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatEngineState.ts](../src/providers/chat/ChatEngineState.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatHardwareController.ts](../src/providers/chat/ChatHardwareController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatHuggingFaceController.ts](../src/providers/chat/ChatHuggingFaceController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatModelController.ts](../src/providers/chat/ChatModelController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagDocumentsController.ts](../src/providers/chat/ChatRagDocumentsController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagEmbeddingController.ts](../src/providers/chat/ChatRagEmbeddingController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagIndexingState.ts](../src/providers/chat/ChatRagIndexingState.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagIndexTargetSelector.ts](../src/providers/chat/ChatRagIndexTargetSelector.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagProjectsController.ts](../src/providers/chat/ChatRagProjectsController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagSettingsController.ts](../src/providers/chat/ChatRagSettingsController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRagStateService.ts](../src/providers/chat/ChatRagStateService.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatRouterUtils.ts](../src/providers/chat/ChatRouterUtils.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatSettingsController.ts](../src/providers/chat/ChatSettingsController.ts) | Unitário próprio | P2 |
| [src/providers/chat/ChatSettingsPresenter.ts](../src/providers/chat/ChatSettingsPresenter.ts) | Unitário próprio | P2 |
| [src/providers/ChatMessageRouter.ts](../src/providers/ChatMessageRouter.ts) | Integração própria | P2 |
| [src/providers/ChatModelWebviewService.ts](../src/providers/ChatModelWebviewService.ts) | Sem suíte própria | P2 |
| [src/providers/ChatPanelManager.ts](../src/providers/ChatPanelManager.ts) | Sem suíte própria | P2 |
| [src/providers/ChatResponseController.ts](../src/providers/ChatResponseController.ts) | Integração própria | P2 |
| [src/providers/ChatSessionController.ts](../src/providers/ChatSessionController.ts) | Sem suíte própria | P2 |
| [src/services/AtlasDocumentStructureService.ts](../src/services/AtlasDocumentStructureService.ts) | Sem suíte própria | P2 |
| [src/services/AtlasEmbeddingModelDiscoveryService.ts](../src/services/AtlasEmbeddingModelDiscoveryService.ts) | Sem suíte própria | P2 |
| [src/services/AtlasExternalDocumentParser.ts](../src/services/AtlasExternalDocumentParser.ts) | Sem suíte própria | P2 |
| [src/services/AtlasLayoutService.ts](../src/services/AtlasLayoutService.ts) | Sem suíte própria | P2 |
| [src/services/AtlasLocalModelDefaults.ts](../src/services/AtlasLocalModelDefaults.ts) | Sem suíte própria | P2 |
| [src/services/AtlasLocalModelDiscoveryService.ts](../src/services/AtlasLocalModelDiscoveryService.ts) | Sem suíte própria | P2 |
| [src/services/AtlasQuickAnalysisService.ts](../src/services/AtlasQuickAnalysisService.ts) | Sem suíte própria | P2 |
| [src/services/AtlasRagService.ts](../src/services/AtlasRagService.ts) | Integração própria | P2 |
| [src/services/AtlasRuntimeLog.ts](../src/services/AtlasRuntimeLog.ts) | Sem suíte própria | P2 |
| [src/services/HardwareDiagnosticService.ts](../src/services/HardwareDiagnosticService.ts) | Sem suíte própria | P2 |
| [src/services/rag/AtlasRagChunkStore.ts](../src/services/rag/AtlasRagChunkStore.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagDocumentIndexer.ts](../src/services/rag/AtlasRagDocumentIndexer.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagFileService.ts](../src/services/rag/AtlasRagFileService.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagIncrementalIndexer.ts](../src/services/rag/AtlasRagIncrementalIndexer.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagIndexingState.ts](../src/services/rag/AtlasRagIndexingState.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagIndexPolicy.ts](../src/services/rag/AtlasRagIndexPolicy.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagProjectIndexer.ts](../src/services/rag/AtlasRagProjectIndexer.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagProjectWatcher.ts](../src/services/rag/AtlasRagProjectWatcher.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagResultSelector.ts](../src/services/rag/AtlasRagResultSelector.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagRetrievalService.ts](../src/services/rag/AtlasRagRetrievalService.ts) | Unitário próprio | P2 |
| [src/services/rag/AtlasRagUtils.ts](../src/services/rag/AtlasRagUtils.ts) | Unitário próprio | P2 |
| [src/utils/AtlasArchitectureRagQueries.ts](../src/utils/AtlasArchitectureRagQueries.ts) | Sem suíte própria | P2 |
| [src/utils/AtlasCodeContext.ts](../src/utils/AtlasCodeContext.ts) | Sem suíte própria | P2 |
| [src/utils/AtlasExternalDocumentChunks.ts](../src/utils/AtlasExternalDocumentChunks.ts) | Sem suíte própria | P2 |
| [src/utils/AtlasNativeRuntime.ts](../src/utils/AtlasNativeRuntime.ts) | Sem suíte própria | P2 |
| [src/utils/AtlasRagCodeContext.ts](../src/utils/AtlasRagCodeContext.ts) | Sem suíte própria | P2 |
| [src/utils/AtlasRuntimeDiagnostics.ts](../src/utils/AtlasRuntimeDiagnostics.ts) | Sem suíte própria | P2 |
| [src/utils/AtlasStoragePaths.ts](../src/utils/AtlasStoragePaths.ts) | Sem suíte própria | P2 |
| [src/utils/ModelParameterCount.ts](../src/utils/ModelParameterCount.ts) | Sem suíte própria | P2 |

A execução continua disponível por nome: `npm run test:module -- AtlasCodeEditService`. Para verificar comportamento e tipos, execute `npm test`.
