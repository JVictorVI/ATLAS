/** Shared cancellation state prevents deleting indexes during either import workflow. */
export class ChatRagIndexingState {
  public ragIndexController: AbortController | null = null;
  public ragExternalDocumentsController: AbortController | null = null;
}
