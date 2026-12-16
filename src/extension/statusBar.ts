import * as vscode from "vscode";
import type { ExtensionStorageRepository } from "./storageAdapter";

export class EnvironmentStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly repo: ExtensionStorageRepository;

  constructor(repo: ExtensionStorageRepository) {
    this.repo = repo;
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.item.command = "tupa-http.changeEnvironment";
    this.refresh();
    this.item.show();
  }

  refresh(): void {
    const active = this.repo.getActiveEnvironment();
    const label = active ? active.name : "No Env";
    this.item.text = `$(globe) Tupã: ${label}`;
    const storageLabel = this.repo.isWorkspaceMode
      ? `Workspace (\`${this.repo.storageRoot}\`)`
      : "Global";
    this.item.tooltip = new vscode.MarkdownString(
      `**Tupã HTTP Environment**\n\n` +
        `Active: \`${label}\`\n\n` +
        `Storage: ${storageLabel}\n\n` +
        `Click to switch environment (\`Ctrl/Cmd+E\`)`,
    );
    void vscode.commands.executeCommand(
      "setContext",
      "tupaHttp.hasActiveEnvironment",
      Boolean(active),
    );
  }

  dispose(): void {
    this.item.dispose();
  }
}
