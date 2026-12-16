import * as vscode from "vscode";
import type { ExtensionStorageRepository } from "../storageAdapter";
import type { ExtensionSettings, HistoryEntry } from "../../shared/models";
import { getMethodIconUri } from "./icons";

export interface HistoryTreeNode {
  kind: "historyEntry";
  entry: HistoryEntry;
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export class HistoryTreeProvider
  implements vscode.TreeDataProvider<HistoryTreeNode>, vscode.Disposable
{
  private readonly emitter = new vscode.EventEmitter<HistoryTreeNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  private filterQuery = "";
  private readonly repo: ExtensionStorageRepository;
  private readonly extensionUri: vscode.Uri;
  private readonly getSettings: () => ExtensionSettings;

  constructor(
    repo: ExtensionStorageRepository,
    extensionUri: vscode.Uri,
    getSettings: () => ExtensionSettings,
  ) {
    this.repo = repo;
    this.extensionUri = extensionUri;
    this.getSettings = getSettings;
  }

  get currentFilter(): string {
    return this.filterQuery;
  }

  setFilter(query: string): void {
    this.filterQuery = query.trim().toLowerCase();
    this.refresh();
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: HistoryTreeNode): vscode.TreeItem {
    const entry = element.entry;
    const req = entry.requestSnapshot;
    const label = req.url || req.name || "(empty URL)";
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.id = `hist:${entry.id}`;
    item.contextValue = "historyEntry";
    item.iconPath = getMethodIconUri(this.extensionUri, req.method);

    const compact = this.getSettings().sidebarLayout === "compact";
    if (!compact) {
      const statusPart = entry.status !== undefined ? `${entry.status}` : entry.errorMessage ? "ERR" : "";
      const timePart = formatRelativeTime(entry.executedAt);
      item.description = [statusPart, timePart].filter(Boolean).join(" • ");
    } else if (entry.status !== undefined) {
      item.description = `${entry.status}`;
    }

    item.tooltip =
      `${req.method} ${req.url}\n` +
      (entry.status !== undefined
        ? `Status: ${entry.status} ${entry.statusText ?? ""}\n`
        : entry.errorMessage
          ? `Error: ${entry.errorMessage}\n`
          : "") +
      `Executed: ${new Date(entry.executedAt).toLocaleString()}`;

    item.command = {
      command: "tupa-http.openRequest",
      title: "Open Request",
      arguments: [element],
    };

    return item;
  }

  getChildren(element?: HistoryTreeNode): HistoryTreeNode[] {
    if (element) return [];
    return this.repo
      .getHistory()
      .filter((entry) => {
        if (!this.filterQuery) return true;
        const req = entry.requestSnapshot;
        return (
          req.url.toLowerCase().includes(this.filterQuery) ||
          req.name.toLowerCase().includes(this.filterQuery) ||
          req.method.toLowerCase().includes(this.filterQuery) ||
          String(entry.status ?? "").includes(this.filterQuery)
        );
      })
      .map((entry) => ({ kind: "historyEntry", entry }));
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
