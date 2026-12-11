import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createChatEnvironment } from "../../helpers/chat-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { SecretStorageService } = (await loadTypeScript("src/services/SecretStorageService.ts"))({});
// ApiKeyManager's VS Code calls need a fresh module bound to this test's UI.
const load = await loadTypeScript("src/managers/ApiKeyManager.ts");
function create() {
  const h = createChatEnvironment();
  const keys = new Map();
  const providers = structuredClone(h.config.providers);
  const context = { secrets: {
    get: async key => keys.get(key),
    store: async (key, value) => { keys.set(key, value); },
    delete: async key => { keys.delete(key); },
  } };
  h.deps.configManager.getAllProviders = () => providers;
  h.deps.configManager.addProvider = provider => { providers.push(provider); };
  h.deps.configManager.updateProvider = (id, value) => { Object.assign(providers.find(provider => provider.id === id), value); };
  h.deps.configManager.removeProvider = id => { const index = providers.findIndex(provider => provider.id === id); if (index >= 0) { providers.splice(index, 1); } };
  const storage = new SecretStorageService(context);
  const manager = new (load(h.vscode).ApiKeyManager)(storage, h.deps.configManager);
  return Object.assign(h, { keys, providers, context, manager });
}

describe("ApiKeyManager", () => {
  test("credential lists never expose complete keys and do not list the Hugging Face token", async () => {
    const h = create();
    const secret = "sk-test-private-middle-1234";
    h.keys.set("atlas.apiKey.OpenAI", secret);
    h.keys.set("atlas.apiKey.HuggingFace", "hf-private-token");
    await h.manager.sendCredentialsToWebview(h.webview);
    const view = h.last("credenciaisAtualizadas").value;
    assert.equal(view.length, 1);
    assert.equal(view[0].maskedKey, "sk-t...1234");
    assert.equal(JSON.stringify(view).includes(secret), false);
    assert.equal(JSON.stringify(view).includes("hf-private-token"), false);
    assert.equal(await h.manager.getRawKey("HuggingFace"), "hf-private-token");
  });

  test("short keys are completely masked and malformed metadata does not break listing", async () => {
    const h = create();
    h.keys.set("atlas.apiKey.OpenAI", "tiny");
    h.keys.set("atlas.apiKeyMetadata.OpenAI", "{invalid");
    const [credential] = await h.manager.listCredentials();
    assert.equal(credential.maskedKey, "********");
    assert.equal(credential.addedAt, "Não informado");
    h.keys.set("atlas.apiKey.OpenAI", "   ");
    assert.equal(await h.manager.getRawKey("OpenAI"), undefined);
  });

  test("adding a key requires confirmation, trims the secret and preserves its original addition date", async () => {
    const h = create();
    const addedAt = "2026-01-01T00:00:00Z";
    h.keys.set("atlas.apiKeyMetadata.OpenAI", JSON.stringify({ addedAt }));
    h.vscode.window.showQuickPick = async items => items.find(item => item.providerId === "OpenAI");
    h.vscode.window.showInputBox = async options => {
      assert.equal(options.password, true);
      assert.match(options.validateInput(""), /vazia/);
      assert.match(options.validateInput("short"), /curta/);
      assert.equal(options.validateInput("long-enough-key"), undefined);
      return "  long-enough-key  ";
    };
    h.vscode.window.showInformationMessage = async (_message, options) => options?.modal ? "Salvar" : undefined;
    await h.manager.addKey(h.webview);
    assert.equal(h.keys.get("atlas.apiKey.OpenAI"), "long-enough-key");
    assert.equal(JSON.parse(h.keys.get("atlas.apiKeyMetadata.OpenAI")).addedAt, addedAt);
    assert.equal(h.last("credenciaisAtualizadas").value[0].hasKey, true);
  });

  test("declining key storage leaves the secret backend unchanged", async () => {
    const h = create();
    h.vscode.window.showQuickPick = async items => items.find(item => item.providerId === "OpenAI");
    h.vscode.window.showInputBox = async () => "long-enough-key";
    await h.manager.addKey(h.webview);
    assert.equal(h.keys.size, 0);
    assert.equal(h.last("credenciaisAtualizadas"), undefined);
  });

  test("canceling provider editing cannot partially change its name or URL", async () => {
    const h = create();
    const before = structuredClone(h.providers);
    const answers = ["New name", undefined];
    h.vscode.window.showInputBox = async () => answers.shift();
    await h.manager.editKey("OpenAI", h.webview);
    assert.deepEqual(h.providers, before);
    assert.equal(h.keys.size, 0);
  });

  test("confirmed edits retain the provider identity and credential addition date", async () => {
    const h = create();
    h.keys.set("atlas.apiKeyMetadata.OpenAI", JSON.stringify({ addedAt: "2026-01-01T00:00:00Z" }));
    const answers = [" Renamed provider ", " https://example.test/v1 ", " replacement-secret "];
    h.vscode.window.showInputBox = async () => answers.shift();
    h.vscode.window.showInformationMessage = async (_message, options) => options?.modal ? "Salvar" : undefined;
    await h.manager.editKey("OpenAI", h.webview);
    assert.equal(h.keys.get("atlas.apiKey.OpenAI"), "replacement-secret");
    assert.equal(h.providers.find(provider => provider.id === "OpenAI").label, "Renamed provider");
    assert.equal(h.manager.getProviderBaseUrl("OpenAI"), "https://example.test/v1");
    assert.equal(JSON.parse(h.keys.get("atlas.apiKeyMetadata.OpenAI")).addedAt, "2026-01-01T00:00:00Z");
  });

  test("credential storage errors do not report a successful provider update", async () => {
    const h = create();
    const originalLabel = h.providers.find(provider => provider.id === "OpenAI").label;
    const answers = ["New label", "https://example.test/v1", "replacement-secret"];
    h.vscode.window.showInputBox = async () => answers.shift();
    h.vscode.window.showInformationMessage = async () => "Salvar";
    h.context.secrets.store = async () => { throw new Error("Secret backend unavailable"); };
    await h.manager.editKey("OpenAI", h.webview);
    assert.equal(h.providers.find(provider => provider.id === "OpenAI").label, originalLabel);
    assert.equal(h.last("credenciaisAtualizadas"), undefined);
    assert.ok(h.notifications.some(([level, message]) => level === "error" && message === "Secret backend unavailable"));
  });

  test("deleting a key requires confirmation and removes only that provider's stored secrets", async () => {
    const h = create();
    h.keys.set("atlas.apiKey.OpenAI", "openai-secret");
    h.keys.set("atlas.apiKeyMetadata.OpenAI", "{}");
    h.keys.set("atlas.apiKey.Claude", "claude-secret");
    await h.manager.deleteKey("OpenAI", h.webview);
    assert.equal(h.keys.has("atlas.apiKey.OpenAI"), true);
    h.vscode.window.showWarningMessage = async () => "Excluir";
    await h.manager.deleteKey("OpenAI", h.webview);
    assert.equal(h.keys.has("atlas.apiKey.OpenAI"), false);
    assert.equal(h.keys.has("atlas.apiKeyMetadata.OpenAI"), false);
    assert.equal(h.keys.get("atlas.apiKey.Claude"), "claude-secret");
    assert.equal(h.providers.some(provider => provider.id === "OpenAI"), false);
  });

  test("unrelated messages are not consumed and unknown providers cannot be deleted", async () => {
    const h = create();
    assert.equal(await h.manager.handleMessage({ type: "enviarPergunta" }, h.webview), false);
    assert.equal(await h.manager.handleMessage({ type: "listarChaves" }, h.webview), true);
    await h.manager.deleteKey("missing", h.webview);
    assert.ok(h.notifications.some(([level]) => level === "error"));
  });
});
