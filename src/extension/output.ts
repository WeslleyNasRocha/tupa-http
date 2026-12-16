import * as vscode from "vscode";
import type { ExtensionSettings } from "../shared/models";

export class TupaOutputLogger implements vscode.Disposable {
  private readonly channel: vscode.OutputChannel;
  private level: ExtensionSettings["loggingLevel"] = "basic";

  constructor() {
    this.channel = vscode.window.createOutputChannel("Tupã HTTP");
  }

  setLevel(level: ExtensionSettings["loggingLevel"]): void {
    this.level = level;
  }

  info(message: string): void {
    this.append("INFO", message);
  }

  verbose(message: string): void {
    if (this.level === "verbose") {
      this.append("DEBUG", message);
    }
  }

  error(message: string): void {
    this.append("ERROR", message);
  }

  show(): void {
    this.channel.show(true);
  }

  private append(tag: string, message: string): void {
    const ts = new Date().toISOString();
    this.channel.appendLine(`[${ts}] [${tag}] ${message}`);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
