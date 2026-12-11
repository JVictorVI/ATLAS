import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import * as vscode from "vscode";
import { ChildProcess, spawn } from "child_process";
import { ChromaClient } from "chromadb";
import { RagRuntimeStatus } from "../interfaces/AtlasRagTypes";
import { AtlasRuntimeDiagnostics } from "../utils/AtlasRuntimeDiagnostics";
import { logAtlasRuntimeError } from "./AtlasRuntimeLog";
import { getAtlasNativeLaunch } from "../utils/AtlasNativeRuntime";

export class AtlasChromaService {
  private process: ChildProcess | null = null;
  private client: ChromaClient | null = null;
  private startupPromise: Promise<ChromaClient> | null = null;
  private startupController: AbortController | null = null;
  private startupError: Error | null = null;
  private port: number | null = null;
  private readonly host = "127.0.0.1";
  private readonly dataPath: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.dataPath = path.join(
      this.context.globalStorageUri.fsPath,
      "rag",
      "chroma",
    );
  }

  public async ensureReady(): Promise<ChromaClient> {
    if (this.client && this.process) {
      return this.client;
    }

    if (this.startupPromise) {
      return this.startupPromise;
    }

    const controller = new AbortController();
    this.startupController = controller;
    const startup = this.start(controller.signal);
    this.startupPromise = startup;

    try {
      return await startup;
    } catch (error) {
      if (this.startupPromise === startup) {
        const child = this.process;
        this.clearStoppedProcess();
        child?.kill();
        this.startupError = error instanceof Error ? error : new Error(String(error));
        logAtlasRuntimeError("ChromaDB", this.startupError);
      }
      throw error;
    } finally {
      if (this.startupPromise === startup) {
        this.startupPromise = null;
        this.startupController = null;
      }
    }
  }

  public getStatus(): RagRuntimeStatus {
    return {
      available: this.resolveBindingPath() !== null,
      running: this.process !== null && this.client !== null,
      host: this.host,
      port: this.port,
      dataPath: this.dataPath,
      errorMessage: this.startupError?.message,
    };
  }

  public stop(): void {
    const child = this.process;
    this.startupController?.abort();
    this.startupController = null;
    this.startupPromise = null;
    this.clearStoppedProcess();
    this.startupError = null;
    child?.kill();
  }

  private async start(signal: AbortSignal): Promise<ChromaClient> {
    const bindingPath = this.resolveBindingPath();

    if (!bindingPath) {
      throw new Error(
        `Runtime ChromaDB não encontrado para ${process.platform}-${process.arch}.`,
      );
    }

    const runnerPath = path.join(
      this.context.extensionPath,
      "resources",
      "chroma",
      "chroma-runner.cjs",
    );

    if (!fs.existsSync(runnerPath)) {
      throw new Error(`Launcher do ChromaDB não encontrado: ${runnerPath}`);
    }

    fs.mkdirSync(this.dataPath, { recursive: true });
    const port = await this.findAvailablePort(signal);
    this.throwIfStartupAborted(signal);
    this.port = port;
    this.startupError = null;

    const diagnostics = new AtlasRuntimeDiagnostics();
    const launch = getAtlasNativeLaunch(
      this.context.extensionPath,
      process.execPath,
      [
        runnerPath,
        "run",
        "--host",
        this.host,
        "--port",
        String(this.port),
        "--path",
        this.dataPath,
      ],
    );
    const child = spawn(
      launch.command,
      launch.args,
      {
        cwd: path.dirname(runnerPath),
        env: {
          ...process.env,
          ATLAS_CHROMA_BINDING: bindingPath,
          CHROMADB_VERSION: "bundled",
          ELECTRON_RUN_AS_NODE: "1",
        },
        windowsHide: true,
      },
    );
    this.process = child;

    child.stdout?.on("data", (chunk) => {
      diagnostics.append(chunk);
      console.log(`[ATLAS ChromaDB] ${chunk.toString().trim()}`);
    });

    child.stderr?.on("data", (chunk) => {
      diagnostics.append(chunk);
      console.warn(`[ATLAS ChromaDB] ${chunk.toString().trim()}`);
    });

    child.on("error", (error) => {
      if (this.process !== child) {
        return;
      }
      this.startupError = diagnostics.failure("Não foi possível iniciar o ChromaDB.", error.message);
      logAtlasRuntimeError("ChromaDB", this.startupError);
      this.clearStoppedProcess();
    });

    child.on("close", (code, signal) => {
      if (this.process !== child) {
        return;
      }
      this.startupError = diagnostics.failure(
        `O ChromaDB encerrou ${signal ? `com o sinal ${signal}` : `com o código ${code}`}.`,
      );
      logAtlasRuntimeError("ChromaDB", this.startupError);

      this.clearStoppedProcess();
    });

    const client = new ChromaClient({
      host: this.host,
      port: this.port,
      ssl: false,
    });

    await this.waitUntilReady(client, child, signal);
    this.throwIfStartupAborted(signal);
    this.client = client;
    return client;
  }

  private resolveBindingPath(): string | null {
    const bundledPath = path.join(
      this.context.extensionPath,
      "resources",
      "chroma",
      `${process.platform}-${process.arch}`,
      "chromadb-binding.node",
    );

    if (fs.existsSync(bundledPath)) {
      return bundledPath;
    }

    const packageName = this.getBindingPackageName();

    if (!packageName) {
      return null;
    }

    try {
      return require.resolve(packageName);
    } catch {
      return null;
    }
  }

  private getBindingPackageName(): string | null {
    const key = `${process.platform}-${process.arch}`;
    const packages: Record<string, string> = {
      "darwin-arm64": "chromadb-js-bindings-darwin-arm64",
      "darwin-x64": "chromadb-js-bindings-darwin-x64",
      "linux-arm64": "chromadb-js-bindings-linux-arm64-gnu",
      "linux-x64": "chromadb-js-bindings-linux-x64-gnu",
      "win32-x64": "chromadb-js-bindings-win32-x64-msvc",
    };

    return packages[key] ?? null;
  }

  private async waitUntilReady(
    client: ChromaClient,
    child: ChildProcess,
    signal: AbortSignal,
  ): Promise<void> {
    const deadline = Date.now() + 30000;
    const timeoutError = new Error("O ChromaDB não ficou pronto dentro de 30 segundos.");
    let timer: ReturnType<typeof setTimeout>;
    let abortStartup!: () => void;
    let processFailed!: () => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(timeoutError), 30000);
      abortStartup = () => reject(this.createStartupAbortError());
      processFailed = () => reject(
        this.startupError ?? new Error("O ChromaDB encerrou antes de ficar pronto."),
      );
      signal.addEventListener("abort", abortStartup, { once: true });
      child.on("error", processFailed);
      child.on("close", processFailed);
    });

    try {
      while (Date.now() < deadline) {
        this.throwIfStartupAborted(signal);
        if (this.startupError) {
          throw this.startupError;
        }

        if (this.process !== child) {
          throw new Error("O ChromaDB encerrou antes de ficar pronto.");
        }

        try {
          await Promise.race([client.heartbeat(), interrupted]);
        } catch (error) {
          this.throwIfStartupAborted(signal);
          if (this.startupError) {
            throw this.startupError;
          }
          if (error === timeoutError) {
            throw error;
          }
          await Promise.race([
            new Promise((resolve) => setTimeout(resolve, 400)),
            interrupted,
          ]);
          continue;
        }

        this.throwIfStartupAborted(signal);
        if (this.startupError) {
          throw this.startupError;
        }
        if (this.process !== child) {
          throw new Error("O ChromaDB encerrou antes de ficar pronto.");
        }
        if (this.process === child && child.exitCode === null && child.signalCode === null) {
          return;
        }
        // The process may have exited before its close event has arrived.
        await Promise.race([
          new Promise((resolve) => setTimeout(resolve, 400)),
          interrupted,
        ]);
      }
      throw timeoutError;
    } finally {
      clearTimeout(timer!);
      signal.removeEventListener("abort", abortStartup);
      child.removeListener("error", processFailed);
      child.removeListener("close", processFailed);
    }
  }

  private async findAvailablePort(signal: AbortSignal): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      let settled = false;
      const finish = (error?: Error, port?: number) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", abortStartup);
        if (error) {
          reject(error);
        } else {
          resolve(port!);
        }
      };
      const abortStartup = () => {
        server.close(() => undefined);
        finish(this.createStartupAbortError());
      };

      server.unref();
      server.on("error", (error) => finish(error));
      signal.addEventListener("abort", abortStartup, { once: true });
      server.listen(0, this.host, () => {
        if (settled) {
          return;
        }
        const address = server.address();

        if (!address || typeof address === "string") {
          server.close();
          finish(new Error("Não foi possível reservar uma porta para o ChromaDB."));
          return;
        }

        const selectedPort = address.port;
        server.close((error) => {
          if (error) {
            finish(error);
            return;
          }

          finish(undefined, selectedPort);
        });
      });
    });
  }

  private createStartupAbortError(): Error {
    const error = new Error("Inicialização do ChromaDB cancelada.");
    error.name = "AbortError";
    return error;
  }

  private throwIfStartupAborted(signal: AbortSignal): void {
    if (signal.aborted) {
      throw this.createStartupAbortError();
    }
  }

  private clearStoppedProcess(): void {
    this.process = null;
    this.client = null;
    this.port = null;
  }
}
