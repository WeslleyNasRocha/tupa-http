import * as vscode from "vscode";
import type { ExtensionStorageRepository } from "../storageAdapter";
import type { Collection, EntityId, Folder, HttpRequest } from "../../shared/models";
import { getMethodIconUri } from "./icons";

export type CollectionTreeNode =
  | { kind: "collection"; collection: Collection }
  | { kind: "folder"; folder: Folder }
  | { kind: "request"; request: HttpRequest };

const DND_MIME = "application/vnd.code.tree.tupa-http.collections";

export interface DragPayload {
  kind: "folder" | "request";
  id: EntityId;
}

export class CollectionsTreeProvider
  implements
    vscode.TreeDataProvider<CollectionTreeNode>,
    vscode.TreeDragAndDropController<CollectionTreeNode>,
    vscode.Disposable
{
  readonly dropMimeTypes = [DND_MIME];
  readonly dragMimeTypes = [DND_MIME];

  private readonly emitter = new vscode.EventEmitter<CollectionTreeNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  private filterQuery = "";
  private sidebarRefresh: (() => void) | null = null;
  private readonly repo: ExtensionStorageRepository;
  private readonly extensionUri: vscode.Uri;
  private readonly onDidMutate?: () => void;

  constructor(
    repo: ExtensionStorageRepository,
    extensionUri: vscode.Uri,
    onDidMutate?: () => void,
  ) {
    this.repo = repo;
    this.extensionUri = extensionUri;
    this.onDidMutate = onDidMutate;
  }

  get currentFilter(): string {
    return this.filterQuery;
  }

  setFilter(query: string): void {
    this.filterQuery = query.trim().toLowerCase();
    this.refresh();
  }

  bindSidebar(refresh: () => void): void {
    this.sidebarRefresh = refresh;
  }

  refresh(node?: CollectionTreeNode): void {
    this.emitter.fire(node);
    this.sidebarRefresh?.();
  }

  getTreeItem(element: CollectionTreeNode): vscode.TreeItem {
    switch (element.kind) {
      case "collection": {
        const item = new vscode.TreeItem(
          element.collection.name,
          this.filterQuery
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = `col:${element.collection.id}`;
        item.contextValue = element.collection.sourceSync ? "collection.openapi" : "collection";
        item.iconPath = new vscode.ThemeIcon("folder-library");
        const count = this.repo.getRequests(element.collection.id).length;
        item.description = count > 0 ? `${count}` : undefined;
        item.tooltip = element.collection.settings.baseUrl
          ? `${element.collection.name}\nBase URL: ${element.collection.settings.baseUrl}`
          : element.collection.name;
        return item;
      }

      case "folder": {
        const item = new vscode.TreeItem(
          element.folder.name,
          this.filterQuery
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = `fld:${element.folder.id}`;
        item.contextValue = "folder";
        item.iconPath = new vscode.ThemeIcon("folder");
        item.tooltip = element.folder.settings.baseUrl
          ? `${element.folder.name}\nBase URL: ${element.folder.settings.baseUrl}`
          : element.folder.name;
        return item;
      }

      case "request": {
        const item = new vscode.TreeItem(
          element.request.name,
          vscode.TreeItemCollapsibleState.None,
        );
        item.id = `req:${element.request.id}`;
        item.contextValue = "request";
        item.iconPath = getMethodIconUri(this.extensionUri, element.request.method);
        item.tooltip = `${element.request.method} ${element.request.url || "(no URL)"}`;
        item.command = {
          command: "tupa-http.openRequest",
          title: "Open Request",
          arguments: [element],
        };
        return item;
      }
    }
  }

  getChildren(element?: CollectionTreeNode): CollectionTreeNode[] {
    if (!element) {
      return this.repo
        .getCollections()
        .filter((col) => this.matchesCollection(col))
        .map((collection) => ({ kind: "collection", collection }));
    }

    if (element.kind === "collection") {
      const folders = this.repo
        .getFolders(element.collection.id, null)
        .filter((f) => this.matchesFolder(f))
        .map((folder): CollectionTreeNode => ({ kind: "folder", folder }));

      const requests = this.repo
        .getRequests(element.collection.id, null)
        .filter((r) => this.matchesRequest(r))
        .map((request): CollectionTreeNode => ({ kind: "request", request }));

      return [...folders, ...requests];
    }

    if (element.kind === "folder") {
      const folders = this.repo
        .getFolders(element.folder.collectionId, element.folder.id)
        .filter((f) => this.matchesFolder(f))
        .map((folder): CollectionTreeNode => ({ kind: "folder", folder }));

      const requests = this.repo
        .getRequests(element.folder.collectionId, element.folder.id)
        .filter((r) => this.matchesRequest(r))
        .map((request): CollectionTreeNode => ({ kind: "request", request }));

      return [...folders, ...requests];
    }

    return [];
  }

  private matchesRequest(req: HttpRequest): boolean {
    if (!this.filterQuery) return true;
    return (
      req.name.toLowerCase().includes(this.filterQuery) ||
      req.url.toLowerCase().includes(this.filterQuery) ||
      req.method.toLowerCase().includes(this.filterQuery)
    );
  }

  private matchesFolder(folder: Folder): boolean {
    if (!this.filterQuery) return true;
    if (folder.name.toLowerCase().includes(this.filterQuery)) return true;
    const childReqs = this.repo.getRequests(folder.collectionId, folder.id);
    if (childReqs.some((r) => this.matchesRequest(r))) return true;
    const childFolders = this.repo.getFolders(folder.collectionId, folder.id);
    return childFolders.some((f) => this.matchesFolder(f));
  }

  private matchesCollection(col: Collection): boolean {
    if (!this.filterQuery) return true;
    if (col.name.toLowerCase().includes(this.filterQuery)) return true;
    const rootReqs = this.repo.getRequests(col.id, null);
    if (rootReqs.some((r) => this.matchesRequest(r))) return true;
    const rootFolders = this.repo.getFolders(col.id, null);
    return rootFolders.some((f) => this.matchesFolder(f));
  }

  // ---- Drag and Drop ----

  handleDrag(
    source: readonly CollectionTreeNode[],
    dataTransfer: vscode.DataTransfer,
  ): void {
    const payloads: DragPayload[] = [];
    for (const node of source) {
      if (node.kind === "request") {
        payloads.push({ kind: "request", id: node.request.id });
      } else if (node.kind === "folder") {
        payloads.push({ kind: "folder", id: node.folder.id });
      }
    }
    if (payloads.length > 0) {
      dataTransfer.set(DND_MIME, new vscode.DataTransferItem(JSON.stringify(payloads)));
    }
  }

  async handleDrop(
    target: CollectionTreeNode | undefined,
    dataTransfer: vscode.DataTransfer,
  ): Promise<void> {
    if (!target) return;
    const transferItem = dataTransfer.get(DND_MIME);
    if (!transferItem) return;

    let payloads: DragPayload[];
    try {
      payloads = JSON.parse(await transferItem.asString()) as DragPayload[];
    } catch {
      return;
    }
    await this.applyMoves(payloads, target);
  }

  async relocate(item: DragPayload, target: CollectionTreeNode): Promise<void> {
    await this.applyMoves([item], target);
  }

  private async applyMoves(
    payloads: DragPayload[],
    target: CollectionTreeNode,
  ): Promise<void> {
    let targetCollectionId: EntityId;
    let targetFolderId: EntityId | null;
    let targetSortOrder: number | undefined;

    if (target.kind === "collection") {
      targetCollectionId = target.collection.id;
      targetFolderId = null;
    } else if (target.kind === "folder") {
      targetCollectionId = target.folder.collectionId;
      targetFolderId = target.folder.id;
    } else {
      if (!target.request.collectionId) return;
      targetCollectionId = target.request.collectionId;
      targetFolderId = target.request.folderId;
      targetSortOrder = target.request.sortOrder - 1;
    }

    for (const item of payloads) {
      if (item.kind === "request") {
        const siblings = this.repo.getRequests(targetCollectionId, targetFolderId);
        const order =
          targetSortOrder ??
          siblings.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 10;
        await this.repo.moveRequest(item.id, targetCollectionId, targetFolderId, order);
      } else if (item.kind === "folder") {
        if (item.id === targetFolderId) continue;
        const siblings = this.repo.getFolders(targetCollectionId, targetFolderId);
        const order = siblings.reduce((m, f) => Math.max(m, f.sortOrder), 0) + 10;
        await this.repo.moveFolder(item.id, targetCollectionId, targetFolderId, order);
      }
    }

    this.refresh();
    this.onDidMutate?.();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
