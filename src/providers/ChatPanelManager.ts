import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { ApiKeyManager } from "../managers/ApiKeyManager";

type AtlasPanelGroup = "chat" | "config" | "library" | "search";

type MessageHandler = (
  data: unknown,
  webview: vscode.Webview,
) => Promise<void> | void;

type WebviewHtmlOptions = {
  initialSearchModelId?: string;
};

export class ChatPanelManager {
  private chatPanel?: vscode.WebviewPanel;
  private configPanel?: vscode.WebviewPanel;
  private libraryPanel?: vscode.WebviewPanel;
  private searchPanel?: vscode.WebviewPanel;
  private onMessage?: MessageHandler;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly apiKeyManager: ApiKeyManager,
  ) {}

  public setMessageHandler(handler: MessageHandler): void {
    this.onMessage = handler;
  }

  public postMessage(message: unknown): void {
    const panels = [
      this.chatPanel,
      this.configPanel,
      this.libraryPanel,
      this.searchPanel,
    ];

    for (const panel of panels) {
      if (panel) {
        try {
          void Promise.resolve(panel.webview.postMessage(message)).catch((error) => {
            console.error("[ATLAS] Erro ao enviar mensagem ao painel:", error);
          });
        } catch (error) {
          console.error("[ATLAS] Erro ao enviar mensagem ao painel:", error);
        }
      }
    }
  }

  public getLocalResourceRoots(): vscode.Uri[] {
    return [
      vscode.Uri.joinPath(this.context.extensionUri, "src", "webview", "chat"),
      vscode.Uri.joinPath(
        this.context.extensionUri,
        "src",
        "webview",
        "api-keys",
      ),
      vscode.Uri.joinPath(this.context.extensionUri, "src", "webview", "rag"),
      vscode.Uri.joinPath(this.context.extensionUri, "assets"),
      vscode.Uri.joinPath(
        this.context.extensionUri,
        "src",
        "webview",
        "vendor",
      ),
      vscode.Uri.joinPath(
        this.context.extensionUri,
        "src",
        "webview",
        "search",
      ),
      vscode.Uri.joinPath(
        this.context.extensionUri,
        "src",
        "webview",
        "library",
      ),
      vscode.Uri.joinPath(this.context.extensionUri, "src", "webview", "atlas"),
      vscode.Uri.joinPath(this.context.extensionUri, "src", "webview", "shared"),
    ];
  }

  public setInitialHtml(
    webview: vscode.Webview,
    selectedView?: string,
  ): string {
    return this.getHtmlForWebview(webview, selectedView);
  }

  public openPanel(
    selectedView?: string,
    options: WebviewHtmlOptions = {},
  ): void {
    const normalizedView = this.normalizeSelectedView(selectedView);
    const panelGroup = this.getPanelGroup(normalizedView);
    const panelTitle = this.getPanelTitle(normalizedView);

    const existingPanel = this.getPanelByGroup(panelGroup);

    if (existingPanel) {
      existingPanel.title = panelTitle;
      existingPanel.iconPath = this.getAtlasLogoUri();
      existingPanel.reveal(vscode.ViewColumn.One);
      existingPanel.webview.html = this.getHtmlForWebview(
        existingPanel.webview,
        normalizedView,
        options,
      );
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      `atlasEditorPanel.${panelGroup}`,
      panelTitle,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: this.getLocalResourceRoots(),
      },
    );

    panel.iconPath = this.getAtlasLogoUri();
    panel.webview.html = this.getHtmlForWebview(
      panel.webview,
      normalizedView,
      options,
    );

    panel.webview.onDidReceiveMessage((data) => {
      this.handleMessage(data, panel.webview);
    });

    panel.onDidDispose(() => {
      this.clearPanelReference(panelGroup);
    });

    this.setPanelByGroup(panelGroup, panel);

    void this.apiKeyManager.sendCredentialsToWebview(panel.webview).catch((error) => {
      console.error("[ATLAS] Erro ao enviar credenciais ao painel:", error);
    });
  }

  public openSearchModelDetails(modelId: string): void {
    this.openPanel("search", { initialSearchModelId: modelId });
  }

  public normalizeSelectedView(selectedView?: string): string {
    if (!selectedView || selectedView === "chat") {
      return "chat";
    }

    if (selectedView === "config" || selectedView === "api-keys") {
      return "api-keys";
    }

    if (selectedView === "rag") {
      return "rag";
    }

    if (selectedView === "atlas") {
      return "atlas";
    }

    if (selectedView === "search") {
      return "search";
    }

    if (selectedView === "library") {
      return "library";
    }

    return "chat";
  }

  private handleMessage(data: unknown, webview: vscode.Webview): void {
    try {
      void Promise.resolve(this.onMessage?.(data, webview)).catch((error) => {
        console.error("[ATLAS] Erro ao processar mensagem do painel:", error);
      });
    } catch (error) {
      console.error("[ATLAS] Erro ao processar mensagem do painel:", error);
    }
  }

  public getPanelGroup(selectedView?: string): AtlasPanelGroup {
    const normalizedView = this.normalizeSelectedView(selectedView);

    if (
      normalizedView === "api-keys" ||
      normalizedView === "rag" ||
      normalizedView === "atlas"
    ) {
      return "config";
    }

    if (normalizedView === "library") {
      return "library";
    }

    if (normalizedView === "search") {
      return "search";
    }

    return "chat";
  }

  public getPanelTitle(selectedView?: string): string {
    const normalizedView = this.normalizeSelectedView(selectedView);

    if (
      normalizedView === "api-keys" ||
      normalizedView === "rag" ||
      normalizedView === "atlas"
    ) {
      return "Configurações";
    }

    if (normalizedView === "library") {
      return "Biblioteca";
    }

    if (normalizedView === "search") {
      return "Repositório de Modelos";
    }

    return "Chat";
  }

  public getHtmlForWebview(
    webview: vscode.Webview,
    selectedView?: string,
    options: WebviewHtmlOptions = {},
  ): string {
    const normalizedView = this.normalizeSelectedView(selectedView);

    const webviewPath = path.join(
      this.context.extensionUri.fsPath,
      "src",
      "webview",
      normalizedView,
    );

    const htmlPath = this.resolveHtmlPath(webviewPath, normalizedView);

    const styleUri = this.getVersionedWebviewUri(
      webview,
      path.join(webviewPath, "styles.css"),
    );
    const scriptUri = this.getVersionedWebviewUri(
      webview,
      path.join(webviewPath, "script.js"),
    );
    const scriptTags = this.buildScriptTags(
      webview,
      webviewPath,
      normalizedView,
    );
    const codiconsUri = this.getVersionedWebviewUri(
      webview,
      path.join(
        this.context.extensionUri.fsPath,
        "src",
        "webview",
        "vendor",
        "codicons",
        "codicon.css",
      ),
    );
    const huggingFaceIconUri = this.getVersionedWebviewUri(
      webview,
      path.join(this.context.extensionUri.fsPath, "assets", "hugging-face-icon.png"),
    );

    const markedUri = this.tryGetMarkedUri(webview);
    const initialSearchModelId =
      normalizedView === "search" && options.initialSearchModelId
        ? JSON.stringify(options.initialSearchModelId).replace(/</g, "\\u003c")
        : "null";
    let html = fs.readFileSync(htmlPath, "utf8");

    html = html
      .replace(/{{cspSource}}/g, webview.cspSource)
      .replace(/{{styleUri}}/g, styleUri)
      .replace(/{{scriptUri}}/g, scriptUri)
      .replace(/{{scriptTags}}/g, scriptTags)
      .replace(/{{codiconsUri}}/g, codiconsUri)
      .replace(/{{huggingFaceIconUri}}/g, huggingFaceIconUri)
      .replace(/{{markedUri}}/g, markedUri)
      .replace(/{{initialSearchModelId}}/g, () => initialSearchModelId);

    return html;
  }

  private getVersionedWebviewUri(
    webview: vscode.Webview,
    filePath: string,
  ): string {
    const uri = webview.asWebviewUri(vscode.Uri.file(filePath)).toString();

    let version = "0";

    try {
      version = String(Math.trunc(fs.statSync(filePath).mtimeMs));
    } catch {
      // Arquivo pode nao existir (ex.: marked.min.js opcional); mantem uri sem cache-busting confiavel.
    }

    return `${uri}${uri.includes("?") ? "&" : "?"}v=${version}`;
  }

  private buildScriptTags(
    webview: vscode.Webview,
    webviewPath: string,
    selectedView: string,
  ): string {
    const scriptsByView: Record<string, string[]> = {
      chat: [
        "../shared/download-view.js",
        "scripts/state.js",
        "scripts/sidebar.js",
        "scripts/navigation.js",
        "scripts/model-popover.js",
        "scripts/chat-events.js",
        "scripts/local-views.js",
        "scripts/navbar.js",
        "scripts/search.js",
        "scripts/message-bus.js",
        "scripts/shortcuts.js",
      ],
      "api-keys": [
        "scripts/state.js",
        "scripts/dom-utils.js",
        "scripts/credentials.js",
        "scripts/cloud-config.js",
        "scripts/behavior.js",
        "scripts/script.js",
      ],
      library: [
        "scripts/state.js",
        "scripts/dom-utils.js",
        "scripts/gpu-slider.js",
        "scripts/model-view.js",
        "scripts/controls.js",
        "scripts/script.js",
      ],
      rag: [
        "scripts/state.js",
        "scripts/parsers.js",
        "scripts/settings.js",
        "scripts/loading.js",
        "scripts/embedding-models.js",
        "scripts/indexing-progress.js",
        "scripts/external-documents.js",
        "scripts/projects.js",
        "scripts/events.js",
        "scripts/message-bus.js",
        "scripts/script.js",
      ],
      atlas: [
        "scripts/state.js",
        "scripts/dom-utils.js",
        "scripts/loading.js",
        "scripts/static-analysis.js",
        "scripts/context-profiles.js",
        "scripts/engine-download.js",
        "scripts/settings.js",
        "scripts/message-bus.js",
        "scripts/script.js",
      ],
      search: [
        "../shared/download-view.js",
        "scripts/state.js",
        "scripts/dom-utils.js",
        "scripts/model-utils.js",
        "scripts/render-components.js",
        "scripts/render-downloads.js",
        "scripts/render-sidebar.js",
        "scripts/compatibility-diagnostics.js",
        "scripts/render-details.js",
        "scripts/render.js",
        "scripts/search-requests.js",
        "scripts/events.js",
        "scripts/message-bus.js",
        "scripts/script.js",
      ],
    };
    const scriptFiles = scriptsByView[selectedView] ?? ["script.js"];

    return scriptFiles
      .map((scriptFile) => {
        const uri = this.getVersionedWebviewUri(
          webview,
          path.join(webviewPath, scriptFile),
        );

        return `<script src="${uri}"></script>`;
      })
      .join("\n    ");
  }

  private resolveHtmlPath(webviewPath: string, selectedView: string): string {
    if (selectedView === "api-keys") {
      return path.join(webviewPath, "api-keys.html");
    }

    if (selectedView === "search") {
      return path.join(webviewPath, "search.html");
    }

    if (selectedView === "rag") {
      return path.join(webviewPath, "rag.html");
    }

    if (selectedView === "library") {
      return path.join(webviewPath, "library.html");
    }

    if (selectedView === "atlas") {
      return path.join(webviewPath, "atlas.html");
    }

    return path.join(webviewPath, "chat.html");
  }

  private tryGetMarkedUri(webview: vscode.Webview): string {
    try {
      return this.getVersionedWebviewUri(
        webview,
        path.join(
          this.context.extensionUri.fsPath,
          "src",
          "webview",
          "chat",
          "vendor",
          "marked.min.js",
        ),
      );
    } catch {
      return "";
    }
  }

  private getAtlasLogoUri(): vscode.Uri {
    return vscode.Uri.joinPath(
      this.context.extensionUri,
      "assets",
      "atlas-logo.svg",
    );
  }

  private getPanelByGroup(
    group: AtlasPanelGroup,
  ): vscode.WebviewPanel | undefined {
    if (group === "chat") {
      return this.chatPanel;
    }

    if (group === "config") {
      return this.configPanel;
    }

    if (group === "search") {
      return this.searchPanel;
    }

    return this.libraryPanel;
  }

  private setPanelByGroup(
    group: AtlasPanelGroup,
    panel: vscode.WebviewPanel,
  ): void {
    if (group === "chat") {
      this.chatPanel = panel;
      return;
    }

    if (group === "config") {
      this.configPanel = panel;
      return;
    }

    if (group === "search") {
      this.searchPanel = panel;
      return;
    }

    this.libraryPanel = panel;
  }

  private clearPanelReference(group: AtlasPanelGroup): void {
    if (group === "chat") {
      this.chatPanel = undefined;
      return;
    }

    if (group === "config") {
      this.configPanel = undefined;
      return;
    }

    if (group === "search") {
      this.searchPanel = undefined;
      return;
    }

    this.libraryPanel = undefined;
  }
}
