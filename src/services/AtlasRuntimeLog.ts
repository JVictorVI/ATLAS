import * as vscode from "vscode";

let channel: vscode.OutputChannel | undefined;
const reportedErrors = new WeakSet<Error>();

export function initializeAtlasRuntimeLog(context: vscode.ExtensionContext): void {
  const initializedChannel = vscode.window.createOutputChannel("ATLAS");
  channel = initializedChannel;
  context.subscriptions.push(initializedChannel, {
    dispose: () => {
      if (channel === initializedChannel) { channel = undefined; }
    },
  });
  context.subscriptions.push(vscode.commands.registerCommand("atlas.mostrarLogs", () => {
    channel?.show(true);
  }));
}

export function logAtlasRuntimeError(service: string, error: Error): void {
  if (!channel || reportedErrors.has(error)) {
    return;
  }
  try {
    channel.appendLine(`[${new Date().toISOString()}] [${service}] ${error.message}`);
    reportedErrors.add(error);
  } catch {
    // A disposed or unavailable output must not replace the original runtime error.
  }
}
