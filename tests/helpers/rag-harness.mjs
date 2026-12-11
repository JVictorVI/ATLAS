import { loadTypeScript } from "./load-typescript.mjs";
import { createRagEnvironment } from "./rag-environment.mjs";

export { createRagEnvironment, result } from "./rag-environment.mjs";

const load = await loadTypeScript("src/services/AtlasRagService.ts");

export function createRagHarness(t, initialProjects = []) {
  const h = createRagEnvironment(t, initialProjects);
  const { AtlasRagService } = load(h.vscode);
  const service = new AtlasRagService(h.deps.configManager, h.chromaService, h.embeddingService, h.repository);
  service.onProjectsChanged(value => { h.events.push(structuredClone(value)); });
  t.after(() => service.dispose());
  return { ...h, service };
}
