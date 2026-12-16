import * as vscode from "vscode";
import type { ExtensionStorageRepository } from "../storageAdapter";
import type { Environment } from "../../shared/models";

export interface EnvironmentTreeNode {
  kind: "environment";
  environment: Environment;
}

export class EnvironmentsTreeProvider
  implements vscode.TreeDataProvider<EnvironmentTreeNode>, vscode.Disposable
{
  private readonly emitter = new vscode.EventEmitter<EnvironmentTreeNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  private readonly repo: ExtensionStorageRepository;

  constructor(repo: ExtensionStorageRepository) {
    this.repo = repo;
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: EnvironmentTreeNode): vscode.TreeItem {
    const env = element.environment;
    const activeId = this.repo.getActiveEnvironmentId();
    const isActive = env.kind === "named" && env.id === activeId;

    const item = new vscode.TreeItem(env.name, vscode.TreeItemCollapsibleState.None);
    item.id = `env:${env.id}`;

    const linkedSuffix = env.linkedEnvFilePath ? " • .env" : "";
    if (env.kind === "global") {
      item.contextValue = "environment.global";
      item.iconPath = new vscode.ThemeIcon("globe");
      item.description = `${env.variables.filter((v) => v.enabled).length} vars${linkedSuffix}`;
    } else if (env.kind === "local") {
      item.contextValue = "environment.local";
      item.iconPath = new vscode.ThemeIcon("home");
      item.description = `Local • ${env.variables.filter((v) => v.enabled).length} vars${linkedSuffix}`;
    } else {
      item.contextValue = isActive ? "environment.named.active" : "environment.named";
      item.iconPath = isActive
        ? new vscode.ThemeIcon("check", new vscode.ThemeColor("testing.iconPassed"))
        : new vscode.ThemeIcon("symbol-variable");
      item.description = isActive
        ? `Active • ${env.variables.filter((v) => v.enabled).length} vars${linkedSuffix}`
        : `${env.variables.filter((v) => v.enabled).length} vars${linkedSuffix}`;
    }

    item.tooltip =
      `${env.name} (${env.kind})${isActive ? " — Active Environment" : ""}` +
      (env.linkedEnvFilePath ? `\nLinked .env: ${env.linkedEnvFilePath}` : "");
    item.command = {
      command: "tupa-http.openEnvironment",
      title: "Edit Environment",
      arguments: [element],
    };

    return item;
  }

  getChildren(element?: EnvironmentTreeNode): EnvironmentTreeNode[] {
    if (element) return [];
    return this.repo
      .getEnvironments()
      .map((environment) => ({ kind: "environment", environment }));
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
