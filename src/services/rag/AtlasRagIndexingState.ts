/** Coordinates imports and project indexing, including changes observed by watchers. */
export class AtlasRagIndexingState {
  public activeProjectIndexingOperations = 0;
  public activeExternalIndexingOperations = 0;
  public readonly indexingProjects = new Set<string>();

  public acquireIndexingSlot(
    operation: "project" | "external",
  ): () => void {
    if (operation === "project" && this.activeExternalIndexingOperations > 0) {
      throw new Error(
        "Aguarde a indexação dos materiais complementares terminar antes de indexar um projeto.",
      );
    }

    if (operation === "external" && this.activeProjectIndexingOperations > 0) {
      throw new Error(
        "Aguarde a indexação do projeto terminar antes de adicionar materiais complementares.",
      );
    }

    if (operation === "project") {
      this.activeProjectIndexingOperations += 1;
    } else {
      this.activeExternalIndexingOperations += 1;
    }

    let released = false;
    return () => {
      if (released) {
        return;
      }

      released = true;
      if (operation === "project") {
        this.activeProjectIndexingOperations -= 1;
      } else {
        this.activeExternalIndexingOperations -= 1;
      }
    };
  }
}
