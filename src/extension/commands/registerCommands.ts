import * as dns from "node:dns/promises";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { buildAuthAncestors, resolveEffectiveAuth } from "../../core/auth";
import { generateCodeSnippet } from "../../core/codegen/index";
import { resolveInheritedBaseUrl } from "../../core/http";
import { resolveProxyConfig } from "../../core/http/proxy";
import {
  detectImportFormat,
  exportNativeBundle,
  exportOpenApiSpec,
  exportPostmanCollection,
  exportPostmanEnvironment,
  importDotEnvToEnvironment,
  importHoppscotchExport,
  importInsomniaExport,
  importNativeBundle,
  importOpenApiSpec,
  importPostmanCollection,
  importPostmanEnvironment,
  mergeOpenApiResync,
  parseCurlCommand,
} from "../../core/interop/index";
import { buildVariableMap, interpolateString } from "../../core/variables";
import {
  createDefaultRequest,
  generateId,
  type Collection,
  type EntityId,
  type Environment,
  type Folder,
  type HttpRequest,
} from "../../shared/models";
import type { TupaOutputLogger } from "../output";
import type { WebviewPanelManager } from "../panels/panelManager";
import type { SettingsManager } from "../settings";
import type { EnvironmentStatusBar } from "../statusBar";
import type { ExtensionStorageRepository } from "../storageAdapter";
import type {
  CollectionsTreeProvider,
  CollectionTreeNode,
} from "../views/collectionsTree";
import type {
  EnvironmentsTreeProvider,
  EnvironmentTreeNode,
} from "../views/environmentsTree";
import type { HistoryTreeNode, HistoryTreeProvider } from "../views/historyTree";
import type { WorkspaceFileWatcher } from "../watcher";

type AnyTreeNode = CollectionTreeNode | EnvironmentTreeNode | HistoryTreeNode;

export interface CommandDependencies {
  context: vscode.ExtensionContext;
  repo: ExtensionStorageRepository;
  settingsManager: SettingsManager;
  logger: TupaOutputLogger;
  statusBar: EnvironmentStatusBar;
  collectionsTree: CollectionsTreeProvider;
  environmentsTree: EnvironmentsTreeProvider;
  historyTree: HistoryTreeProvider;
  panelManager: WebviewPanelManager;
  fileWatcher: WorkspaceFileWatcher;
  reconfigureStorage: () => Promise<void>;
}

function sanitizeFileSlug(name: string, fallback = "export"): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

async function persistImportedCollection(
  repo: ExtensionStorageRepository,
  collection: Collection,
  folders: Folder[],
  requests: HttpRequest[],
): Promise<void> {
  const savedCol = await repo.saveCollection(collection);
  for (const folder of folders) {
    await repo.saveFolder({
      ...folder,
      collectionId: savedCol.id,
    });
  }
  for (const req of requests) {
    await repo.saveRequest({
      ...req,
      collectionId: savedCol.id,
    });
  }
}

async function persistImportedEnvironment(
  repo: ExtensionStorageRepository,
  env: Environment,
): Promise<Environment> {
  if (env.kind === "global") {
    const existing = repo.getGlobalEnvironment();
    if (existing) {
      const existingNames = new Set(existing.variables.map((v) => v.name));
      const merged = [
        ...existing.variables,
        ...env.variables.filter((v) => !existingNames.has(v.name)),
      ];
      return repo.saveEnvironment({ ...existing, variables: merged });
    }
  }
  if (env.kind === "local") {
    const existing = repo.getLocalEnvironment();
    if (existing) {
      const existingNames = new Set(existing.variables.map((v) => v.name));
      const merged = [
        ...existing.variables,
        ...env.variables.filter((v) => !existingNames.has(v.name)),
      ];
      return repo.saveEnvironment({ ...existing, variables: merged });
    }
  }
  return repo.saveEnvironment(env);
}

export async function runChangeEnvironmentQuickPick(
  deps: CommandDependencies,
): Promise<void> {
  const envs = deps.repo.getEnvironments().filter((e) => e.kind === "named");
  const activeId = deps.repo.getActiveEnvironmentId();

  interface EnvQuickPickItem extends vscode.QuickPickItem {
    action: "none" | "select" | "new" | "open";
    envId?: EntityId;
  }

  const items: EnvQuickPickItem[] = [
    {
      label: "$(circle-slash) No Active Environment",
      description: activeId === null ? "Current" : undefined,
      action: "none",
    },
    ...envs.map((env): EnvQuickPickItem => ({
      label: env.id === activeId ? `$(check) ${env.name}` : `$(symbol-variable) ${env.name}`,
      description:
        env.id === activeId
          ? "Active"
          : `${env.variables.filter((v) => v.enabled).length} vars`,
      action: "select",
      envId: env.id,
    })),
    {
      label: "$(add) Create New Environment...",
      action: "new",
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Select Active Environment for Tupã HTTP",
  });

  if (!picked) return;

  if (picked.action === "none") {
    await deps.repo.setActiveEnvironment(null);
  } else if (picked.action === "select" && picked.envId) {
    await deps.repo.setActiveEnvironment(picked.envId);
  } else if (picked.action === "new") {
    const name = await vscode.window.showInputBox({
      prompt: "New Environment Name",
      placeHolder: "e.g., Development, Staging, Production",
    });
    if (!name?.trim()) return;
    const created = await deps.repo.createEnvironment(name.trim());
    await deps.repo.setActiveEnvironment(created.id);
    deps.panelManager.openEnvironmentPanel(created);
  }

  deps.environmentsTree.refresh();
  deps.statusBar.refresh();
  deps.panelManager.broadcastEnvironmentsChanged();
}

export function registerAllCommands(
  context: vscode.ExtensionContext,
  deps: CommandDependencies,
): void {
  const confirmDelete = async (label: string): Promise<boolean> => {
    if (deps.settingsManager.settings.deleteWithoutPrompt) return true;
    const answer = await vscode.window.showWarningMessage(
      `Delete "${label}"? This action cannot be undone.`,
      { modal: true },
      "Delete",
    );
    return answer === "Delete";
  };

  const register = <TArgs extends unknown[]>(
    id: string,
    handler: (...args: TArgs) => unknown,
  ): void => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, handler as (...args: unknown[]) => unknown),
    );
  };

  const getDefaultSaveDir = (): string | undefined =>
    deps.repo.activeWorkspaceFolderPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  const refreshAllUi = (): void => {
    deps.collectionsTree.refresh();
    deps.environmentsTree.refresh();
    deps.historyTree.refresh();
    deps.statusBar.refresh();
    deps.fileWatcher.syncLinkedEnvWatchers();
    deps.panelManager.broadcastEnvironmentsChanged();
  };

  // ---- Request Commands ----

  register("tupa-http.newRequest", () => {
    deps.panelManager.openNewAdHocRequest();
  });

  register("tupa-http.newRequestInContainer", async (node?: CollectionTreeNode) => {
    if (!node) {
      deps.panelManager.openNewAdHocRequest();
      return;
    }
    const collectionId =
      node.kind === "collection"
        ? node.collection.id
        : node.kind === "folder"
          ? node.folder.collectionId
          : node.request.collectionId;
    const folderId =
      node.kind === "folder"
        ? node.folder.id
        : node.kind === "request"
          ? node.request.folderId
          : null;

    if (!collectionId) return;

    const name = await vscode.window.showInputBox({
      prompt: "New Request Name",
      value: "New Request",
    });
    if (!name?.trim()) return;

    const created = await deps.repo.createRequest(collectionId, folderId, {
      name: name.trim(),
      url: deps.settingsManager.settings.defaultUrl,
    });
    deps.collectionsTree.refresh();
    deps.panelManager.openRequestPanel(created, { isPersisted: true });
  });

  register("tupa-http.openRequest", (node?: AnyTreeNode) => {
    if (!node) return;
    if (node.kind === "request") {
      const fresh = deps.repo.getRequest(node.request.id) ?? node.request;
      deps.panelManager.openRequestPanel(fresh, { isPersisted: true });
    } else if (node.kind === "historyEntry") {
      const snap = structuredClone(node.entry.requestSnapshot);
      snap.id = generateId();
      snap.collectionId = null;
      snap.folderId = null;
      deps.panelManager.openRequestPanel(snap, { isPersisted: false });
    }
  });

  register("tupa-http.openRequestInNewTab", (node?: AnyTreeNode) => {
    if (!node) return;
    if (node.kind === "request") {
      const fresh = deps.repo.getRequest(node.request.id) ?? node.request;
      deps.panelManager.openRequestPanel(fresh, {
        isPersisted: true,
        openInNewTab: true,
      });
    } else if (node.kind === "historyEntry") {
      const snap = structuredClone(node.entry.requestSnapshot);
      snap.id = generateId();
      snap.collectionId = null;
      snap.folderId = null;
      deps.panelManager.openRequestPanel(snap, {
        isPersisted: false,
        openInNewTab: true,
      });
    }
  });

  register("tupa-http.runRequest", (node?: CollectionTreeNode) => {
    if (!node || node.kind !== "request") return;
    const fresh = deps.repo.getRequest(node.request.id) ?? node.request;
    deps.panelManager.openRequestPanel(fresh, {
      isPersisted: true,
      autoRun: true,
    });
  });

  register("tupa-http.runLastRequest", () => {
    const last =
      deps.panelManager.getLastExecutedRequest() ??
      deps.repo.getHistory()[0]?.requestSnapshot;
    if (!last) {
      void vscode.window.showInformationMessage("No previous Tupã HTTP request to run.");
      return;
    }
    const isPersisted = Boolean(last.collectionId && deps.repo.getRequest(last.id));
    deps.panelManager.openRequestPanel(last, {
      isPersisted,
      autoRun: true,
    });
  });

  register("tupa-http.copyAsCurl", async (node?: AnyTreeNode) => {
    const req =
      node?.kind === "request"
        ? (deps.repo.getRequest(node.request.id) ?? node.request)
        : node?.kind === "historyEntry"
          ? node.entry.requestSnapshot
          : deps.panelManager.getLastExecutedRequest();
    if (!req) {
      void vscode.window.showInformationMessage("No request selected to copy as cURL.");
      return;
    }

    const { collection, foldersOuterToInner } = deps.repo.getAncestryForRequest(req);
    const baseUrl = resolveInheritedBaseUrl(collection, foldersOuterToInner);
    const authAncestors = buildAuthAncestors(collection, foldersOuterToInner);
    const effectiveAuth = resolveEffectiveAuth(req.auth, authAncestors).auth;

    const inheritedHeaders: Array<{ name: string; value: string }> = [
      ...deps.settingsManager.settings.defaultHeaders,
    ];
    if (collection) {
      for (const h of collection.settings.headers) {
        if (h.enabled && h.name.trim()) inheritedHeaders.push({ name: h.name, value: h.value });
      }
    }
    for (const folder of foldersOuterToInner) {
      for (const h of folder.settings.headers) {
        if (h.enabled && h.name.trim()) inheritedHeaders.push({ name: h.name, value: h.value });
      }
    }

    const varMap = buildVariableMap({
      collectionVars: collection?.variables,
      localEnv: deps.repo.getLocalEnvironment(),
      activeEnv: deps.repo.getActiveEnvironment(),
      globalEnv: deps.repo.getGlobalEnvironment(),
      localOverridesActive: deps.settingsManager.settings.localOverridesActive,
    });

    const snippet = generateCodeSnippet(req, "curl", {
      baseUrl,
      inheritedHeaders,
      resolvedAuth: effectiveAuth,
      interpolate: (text) => interpolateString(text, varMap).value,
      autoContentType: deps.settingsManager.settings.autoContentType,
      followRedirects: deps.settingsManager.settings.followRedirects,
    });

    await vscode.env.clipboard.writeText(snippet);
    void vscode.window.showInformationMessage(`Copied "${req.name}" as cURL to clipboard.`);
  });

  register("tupa-http.importCurl", async () => {
    let prefill = "";
    try {
      const clip = (await vscode.env.clipboard.readText()).trim();
      if (/^(?:\$\s+)?(?:[^\s]*[/\\])?curl(?:\.exe)?(?:\s+|$)/i.test(clip)) {
        prefill = clip;
      }
    } catch {
      // Clipboard unavailable
    }

    const input = await vscode.window.showInputBox({
      prompt: "Paste a cURL command to import into Tupã HTTP",
      placeHolder: "curl -X POST https://api.example.com/v1/items -H 'Content-Type: application/json' -d '{\"a\":1}'",
      value: prefill,
      ignoreFocusOut: true,
    });
    if (!input?.trim()) return;

    try {
      const parsed = parseCurlCommand(input);
      const { warnings, insecure: _insecure, ...req } = parsed;
      if (warnings.length > 0) {
        deps.logger.info(`cURL import warnings: ${warnings.join("; ")}`);
      }
      deps.panelManager.openRequestPanel(req, {
        isPersisted: false,
        openInNewTab: true,
        autoRun: deps.settingsManager.fullSettings.autoRunImportedCurl,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Failed to parse cURL command: ${msg}`);
    }
  });

  // ---- Collection & Folder Commands ----

  register("tupa-http.newCollection", async () => {
    const name = await vscode.window.showInputBox({
      prompt: "New Collection Name",
      placeHolder: "e.g., Users API",
    });
    if (!name?.trim()) return;
    await deps.repo.createCollection(name.trim());
    deps.collectionsTree.refresh();
  });

  register("tupa-http.newFolder", async (node?: CollectionTreeNode) => {
    if (!node || (node.kind !== "collection" && node.kind !== "folder")) return;
    const collectionId =
      node.kind === "collection" ? node.collection.id : node.folder.collectionId;
    const parentFolderId = node.kind === "folder" ? node.folder.id : null;

    const name = await vscode.window.showInputBox({
      prompt: "New Folder Name",
      placeHolder: "e.g., Authentication",
    });
    if (!name?.trim()) return;
    await deps.repo.createFolder(collectionId, name.trim(), parentFolderId);
    deps.collectionsTree.refresh();
  });

  register("tupa-http.openCollectionSettings", (node?: CollectionTreeNode) => {
    if (!node) return;
    if (node.kind === "collection") {
      const fresh = deps.repo.getCollection(node.collection.id) ?? node.collection;
      deps.panelManager.openSettingsPanel("collection", fresh);
    } else if (node.kind === "folder") {
      const fresh = deps.repo.getFolder(node.folder.id) ?? node.folder;
      deps.panelManager.openSettingsPanel("folder", fresh);
    }
  });

  register("tupa-http.runCollection", async (node?: CollectionTreeNode) => {
    if (node?.kind === "collection") {
      deps.panelManager.openRunnerPanel("collection", node.collection.id);
      return;
    }
    if (node?.kind === "folder") {
      deps.panelManager.openRunnerPanel("folder", node.folder.id);
      return;
    }
    const cols = deps.repo.getCollections();
    if (cols.length === 0) {
      void vscode.window.showInformationMessage("No collections available to run.");
      return;
    }
    const picked = await vscode.window.showQuickPick(
      cols.map((c) => ({ label: c.name, id: c.id })),
      { placeHolder: "Select a Collection to run" },
    );
    if (picked) {
      deps.panelManager.openRunnerPanel("collection", picked.id);
    }
  });

  register("tupa-http.runFolder", (node?: CollectionTreeNode) => {
    if (node?.kind === "folder") {
      deps.panelManager.openRunnerPanel("folder", node.folder.id);
    }
  });

  register("tupa-http.runAllCollections", () => {
    deps.panelManager.openRunnerPanel("all");
  });

  register("tupa-http.openCookieManager", () => {
    deps.panelManager.openCookieManagerPanel();
  });

  register("tupa-http.renameItem", async (node?: AnyTreeNode) => {
    if (!node) return;

    if (node.kind === "collection") {
      const next = await vscode.window.showInputBox({
        prompt: "Rename Collection",
        value: node.collection.name,
      });
      if (!next?.trim()) return;
      const saved = await deps.repo.saveCollection({
        ...node.collection,
        name: next.trim(),
      });
      deps.collectionsTree.refresh();
      deps.panelManager.notifyEntityUpdated("collection", saved);
    } else if (node.kind === "folder") {
      const next = await vscode.window.showInputBox({
        prompt: "Rename Folder",
        value: node.folder.name,
      });
      if (!next?.trim()) return;
      const saved = await deps.repo.saveFolder({
        ...node.folder,
        name: next.trim(),
      });
      deps.collectionsTree.refresh();
      deps.panelManager.notifyEntityUpdated("folder", saved);
    } else if (node.kind === "request") {
      const next = await vscode.window.showInputBox({
        prompt: "Rename Request",
        value: node.request.name,
      });
      if (!next?.trim()) return;
      const saved = await deps.repo.saveRequest({
        ...node.request,
        name: next.trim(),
      });
      deps.collectionsTree.refresh();
      deps.panelManager.notifyEntityUpdated("request", saved);
    } else if (node.kind === "environment" && node.environment.kind === "named") {
      const next = await vscode.window.showInputBox({
        prompt: "Rename Environment",
        value: node.environment.name,
      });
      if (!next?.trim()) return;
      const saved = await deps.repo.saveEnvironment({
        ...node.environment,
        name: next.trim(),
      });
      deps.environmentsTree.refresh();
      deps.statusBar.refresh();
      deps.panelManager.notifyEntityUpdated("environment", saved);
      deps.panelManager.broadcastEnvironmentsChanged();
    }
  });

  register("tupa-http.duplicateItem", async (node?: AnyTreeNode) => {
    if (!node) return;
    if (node.kind === "collection") {
      await deps.repo.duplicateCollection(node.collection.id);
      deps.collectionsTree.refresh();
    } else if (node.kind === "folder") {
      await deps.repo.duplicateFolder(node.folder.id);
      deps.collectionsTree.refresh();
    } else if (node.kind === "request") {
      await deps.repo.duplicateRequest(node.request.id);
      deps.collectionsTree.refresh();
    } else if (node.kind === "environment") {
      await deps.repo.duplicateEnvironment(node.environment.id);
      deps.environmentsTree.refresh();
      deps.panelManager.broadcastEnvironmentsChanged();
    } else if (node.kind === "historyEntry") {
      const cloned = createDefaultRequest({
        ...structuredClone(node.entry.requestSnapshot),
        id: generateId(),
        collectionId: null,
        folderId: null,
      });
      deps.panelManager.openRequestPanel(cloned, {
        isPersisted: false,
        openInNewTab: true,
      });
    }
  });

  register("tupa-http.deleteItem", async (node?: AnyTreeNode) => {
    if (!node) return;

    if (node.kind === "collection") {
      if (!(await confirmDelete(node.collection.name))) return;
      await deps.repo.deleteCollection(node.collection.id);
      deps.collectionsTree.refresh();
      deps.panelManager.notifyEntityDeleted("collection", node.collection.id);
    } else if (node.kind === "folder") {
      if (!(await confirmDelete(node.folder.name))) return;
      const deletedReqIds = await deps.repo.deleteFolder(node.folder.id);
      deps.collectionsTree.refresh();
      deps.panelManager.notifyEntityDeleted("folder", node.folder.id);
      for (const reqId of deletedReqIds) {
        deps.panelManager.notifyEntityDeleted("request", reqId);
      }
    } else if (node.kind === "request") {
      if (!(await confirmDelete(node.request.name))) return;
      await deps.repo.deleteRequest(node.request.id);
      deps.collectionsTree.refresh();
      deps.panelManager.notifyEntityDeleted("request", node.request.id);
    } else if (node.kind === "environment" && node.environment.kind === "named") {
      if (!(await confirmDelete(node.environment.name))) return;
      await deps.repo.deleteEnvironment(node.environment.id);
      deps.fileWatcher.syncLinkedEnvWatchers();
      deps.environmentsTree.refresh();
      deps.statusBar.refresh();
      deps.panelManager.notifyEntityDeleted("environment", node.environment.id);
      deps.panelManager.broadcastEnvironmentsChanged();
    } else if (node.kind === "historyEntry") {
      await deps.repo.deleteHistoryEntry(node.entry.id);
      deps.historyTree.refresh();
    }
  });

  register("tupa-http.filterCollections", async () => {
    const query = await vscode.window.showInputBox({
      prompt: "Filter Collections & Requests (leave empty to clear)",
      value: deps.collectionsTree.currentFilter,
    });
    if (query === undefined) return;
    deps.collectionsTree.setFilter(query);
  });

  register("tupa-http.resetSortOrder", async () => {
    await deps.repo.resetSortOrder();
    deps.collectionsTree.refresh();
    void vscode.window.showInformationMessage("Tupã HTTP collection sort numbers reset.");
  });

  // ---- Environment Commands ----

  register("tupa-http.newEnvironment", async () => {
    const name = await vscode.window.showInputBox({
      prompt: "New Environment Name",
      placeHolder: "e.g., Development, Staging, Production",
    });
    if (!name?.trim()) return;
    const env = await deps.repo.createEnvironment(name.trim());
    deps.environmentsTree.refresh();
    deps.panelManager.broadcastEnvironmentsChanged();
    deps.panelManager.openEnvironmentPanel(env);
  });

  register("tupa-http.openEnvironment", (node?: EnvironmentTreeNode) => {
    if (!node) return;
    const fresh = deps.repo.getEnvironment(node.environment.id) ?? node.environment;
    deps.panelManager.openEnvironmentPanel(fresh);
  });

  register("tupa-http.changeEnvironment", async () => {
    await runChangeEnvironmentQuickPick(deps);
  });

  register("tupa-http.setActiveEnvironment", async (node?: EnvironmentTreeNode) => {
    if (!node || node.environment.kind !== "named") return;
    await deps.repo.setActiveEnvironment(node.environment.id);
    deps.environmentsTree.refresh();
    deps.statusBar.refresh();
    deps.panelManager.broadcastEnvironmentsChanged();
  });

  register("tupa-http.deactivateEnvironment", async () => {
    await deps.repo.setActiveEnvironment(null);
    deps.environmentsTree.refresh();
    deps.statusBar.refresh();
    deps.panelManager.broadcastEnvironmentsChanged();
  });

  register("tupa-http.linkEnvFile", async (node?: EnvironmentTreeNode) => {
    let targetEnv: Environment | undefined = node
      ? (deps.repo.getEnvironment(node.environment.id) ?? node.environment)
      : undefined;

    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      title: "Select .env File to Link",
      filters: {
        "DotEnv Files": ["env", "local", "development", "production", "staging"],
        "All Files": ["*"],
      },
    });
    const fileUri = uris?.[0];
    if (!fileUri) return;

    const absPath = fileUri.fsPath;
    const wsRoot = getDefaultSaveDir();
    const storedPath =
      wsRoot && absPath.startsWith(wsRoot + path.sep) ? path.relative(wsRoot, absPath) : absPath;

    if (!targetEnv) {
      const envs = deps.repo.getEnvironments();
      const picked = await vscode.window.showQuickPick(
        [
          { label: "$(add) Create New Environment from .env file", id: "__NEW__" },
          ...envs.map((e) => ({ label: e.name, description: e.kind, id: e.id })),
        ],
        { placeHolder: "Choose an Environment to link with this .env file" },
      );
      if (!picked) return;

      if (picked.id === "__NEW__") {
        const content = await fs.readFile(absPath, "utf8");
        const baseName = path.basename(absPath);
        const suggestedName = baseName === ".env" ? "DotEnv" : baseName.replace(/^\.env\.?/, "") || "DotEnv";
        const envName = await vscode.window.showInputBox({
          prompt: "Name for linked Environment",
          value: suggestedName,
        });
        if (!envName?.trim()) return;
        const created = importDotEnvToEnvironment(content, envName.trim(), storedPath);
        const saved = await deps.repo.saveEnvironment(created);
        refreshAllUi();
        deps.panelManager.openEnvironmentPanel(saved);
        void vscode.window.showInformationMessage(
          `Created and linked "${saved.name}" to ${storedPath}.`,
        );
        return;
      }

      targetEnv = deps.repo.getEnvironment(picked.id);
    }

    if (!targetEnv) return;

    try {
      await deps.repo.saveEnvironment({
        ...targetEnv,
        linkedEnvFilePath: storedPath,
      });
      const reloaded = await deps.repo.reloadLinkedEnvFile(targetEnv.id);
      refreshAllUi();
      if (reloaded) {
        deps.panelManager.notifyEntityUpdated("environment", reloaded);
        deps.panelManager.openEnvironmentPanel(reloaded);
      }
      void vscode.window.showInformationMessage(
        `Linked "${targetEnv.name}" to ${storedPath} (auto-reload active).`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Failed to link .env file: ${msg}`);
    }
  });

  // ---- Import & Export Commands ----

  register("tupa-http.importCollection", async () => {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: true,
      title: "Import Collection (Postman, OpenAPI, Insomnia, Hoppscotch, Tupã Native)",
      filters: {
        "API Collections & Specs": ["json", "yaml", "yml"],
        "All Files": ["*"],
      },
    });
    if (!uris || uris.length === 0) return;

    let colCount = 0;
    let folderCount = 0;
    let reqCount = 0;
    let envCount = 0;
    const warnings: string[] = [];
    const nativePayloads: string[] = [];

    try {
      for (const uri of uris) {
        const content = await fs.readFile(uri.fsPath, "utf8");
        const format = detectImportFormat(content);
        deps.logger.info(`Importing "${path.basename(uri.fsPath)}" (detected: ${format})`);

        switch (format) {
          case "postman-collection": {
            const res = importPostmanCollection(content);
            await persistImportedCollection(deps.repo, res.collection, res.folders, res.requests);
            colCount++;
            folderCount += res.folders.length;
            reqCount += res.requests.length;
            warnings.push(...res.warnings);
            break;
          }
          case "openapi-json":
          case "openapi-yaml": {
            const res = importOpenApiSpec(content);
            await persistImportedCollection(deps.repo, res.collection, res.folders, res.requests);
            colCount++;
            folderCount += res.folders.length;
            reqCount += res.requests.length;
            warnings.push(...res.warnings);
            break;
          }
          case "insomnia-v4":
          case "insomnia-v5": {
            const res = importInsomniaExport(content);
            for (const c of res.collections) {
              await persistImportedCollection(deps.repo, c.collection, c.folders, c.requests);
              colCount++;
              folderCount += c.folders.length;
              reqCount += c.requests.length;
            }
            for (const env of res.environments) {
              await persistImportedEnvironment(deps.repo, env);
              envCount++;
            }
            warnings.push(...res.warnings);
            break;
          }
          case "hoppscotch-collection":
          case "hoppscotch-environment": {
            const res = importHoppscotchExport(content);
            for (const c of res.collections) {
              await persistImportedCollection(deps.repo, c.collection, c.folders, c.requests);
              colCount++;
              folderCount += c.folders.length;
              reqCount += c.requests.length;
            }
            for (const env of res.environments) {
              await persistImportedEnvironment(deps.repo, env);
              envCount++;
            }
            warnings.push(...res.warnings);
            break;
          }
          case "tupa-native": {
            nativePayloads.push(content);
            break;
          }
          case "postman-environment": {
            const env = importPostmanEnvironment(content);
            await persistImportedEnvironment(deps.repo, env);
            envCount++;
            break;
          }
          case "dotenv": {
            const env = importDotEnvToEnvironment(content, path.basename(uri.fsPath));
            await persistImportedEnvironment(deps.repo, env);
            envCount++;
            break;
          }
          case "curl": {
            const parsed = parseCurlCommand(content);
            const { warnings: cw, insecure: _in, ...req } = parsed;
            warnings.push(...cw);
            deps.panelManager.openRequestPanel(req, { isPersisted: false, openInNewTab: true });
            reqCount++;
            break;
          }
          default:
            warnings.push(`Unsupported or unrecognized format in ${path.basename(uri.fsPath)}`);
        }
      }

      if (nativePayloads.length > 0) {
        const bundle = importNativeBundle(nativePayloads, { regenerateIds: true });
        for (const c of bundle.collections) {
          await persistImportedCollection(deps.repo, c.collection, c.folders, c.requests);
          colCount++;
          folderCount += c.folders.length;
          reqCount += c.requests.length;
        }
        for (const env of bundle.environments) {
          await persistImportedEnvironment(deps.repo, env);
          envCount++;
        }
        if (bundle.standaloneRequests.length > 0) {
          const fallbackCol = await deps.repo.createCollection("Imported Requests");
          colCount++;
          for (const req of bundle.standaloneRequests) {
            await deps.repo.saveRequest({
              ...req,
              collectionId: fallbackCol.id,
              folderId: null,
            });
            reqCount++;
          }
        }
        warnings.push(...bundle.warnings);
      }

      refreshAllUi();
      if (warnings.length > 0) {
        deps.logger.info(`Import warnings:\n- ${warnings.join("\n- ")}`);
      }
      const parts = [
        colCount ? `${colCount} collection(s)` : null,
        folderCount ? `${folderCount} folder(s)` : null,
        reqCount ? `${reqCount} request(s)` : null,
        envCount ? `${envCount} environment(s)` : null,
      ].filter(Boolean);

      if (parts.length === 0) {
        void vscode.window.showWarningMessage(
          warnings[0] ?? "No importable collections or environments found.",
        );
      } else {
        void vscode.window.showInformationMessage(`Imported ${parts.join(", ")}.`);
        const baseUrlWarning = warnings.find((w) => /base URL|Server URL/.test(w));
        if (baseUrlWarning) void vscode.window.showWarningMessage(baseUrlWarning);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error(`Import failed: ${msg}`);
      void vscode.window.showErrorMessage(`Import failed: ${msg}`);
    }
  });

  register("tupa-http.importEnvironment", async () => {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: true,
      title: "Import Environment (Postman, Hoppscotch, Tupã Native, .env)",
      filters: {
        "Environment Files": ["json", "env"],
        "All Files": ["*"],
      },
    });
    if (!uris || uris.length === 0) return;

    const importedEnvs: Environment[] = [];

    try {
      for (const uri of uris) {
        const content = await fs.readFile(uri.fsPath, "utf8");
        const format = detectImportFormat(content);
        deps.logger.info(`Importing environment "${path.basename(uri.fsPath)}" (${format})`);

        if (format === "postman-environment") {
          importedEnvs.push(await persistImportedEnvironment(deps.repo, importPostmanEnvironment(content)));
        } else if (format === "hoppscotch-environment" || format === "hoppscotch-collection") {
          const res = importHoppscotchExport(content);
          for (const env of res.environments) {
            importedEnvs.push(await persistImportedEnvironment(deps.repo, env));
          }
        } else if (format === "tupa-native") {
          const bundle = importNativeBundle(content, { regenerateIds: true });
          for (const env of bundle.environments) {
            importedEnvs.push(await persistImportedEnvironment(deps.repo, env));
          }
        } else if (format === "dotenv" || path.basename(uri.fsPath).startsWith(".env")) {
          const baseName = path.basename(uri.fsPath);
          const envName = baseName === ".env" ? "DotEnv" : baseName.replace(/^\.env\.?/, "") || baseName;
          const env = importDotEnvToEnvironment(content, envName);
          importedEnvs.push(await persistImportedEnvironment(deps.repo, env));
        } else {
          throw new Error(`Unrecognized environment format in ${path.basename(uri.fsPath)}`);
        }
      }

      refreshAllUi();
      if (importedEnvs.length > 0) {
        deps.panelManager.openEnvironmentPanel(importedEnvs[0]!);
        void vscode.window.showInformationMessage(
          `Imported ${importedEnvs.length} environment(s).`,
        );
      } else {
        void vscode.window.showWarningMessage("No environments found in the selected file(s).");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error(`Environment import failed: ${msg}`);
      void vscode.window.showErrorMessage(`Environment import failed: ${msg}`);
    }
  });

  register("tupa-http.importFromUrl", async () => {
    const url = await vscode.window.showInputBox({
      prompt: "Enter OpenAPI 3.x or Swagger 2.0 URL (JSON or YAML)",
      placeHolder: "https://petstore3.swagger.io/api/v3/openapi.json",
      ignoreFocusOut: true,
    });
    if (!url?.trim()) return;

    const trimmedUrl = url.trim();
    try {
      const text = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Fetching OpenAPI spec from ${trimmedUrl}…`,
        },
        async () => {
          const res = await fetch(trimmedUrl);
          if (!res.ok) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
          }
          return res.text();
        },
      );

      const imported = importOpenApiSpec(text, { sourceUrl: trimmedUrl });
      const collectionWithSync: Collection = {
        ...imported.collection,
        sourceSync: imported.collection.sourceSync ?? {
          kind: "openapi",
          url: trimmedUrl,
          lastSyncedAt: new Date().toISOString(),
        },
      };

      await persistImportedCollection(
        deps.repo,
        collectionWithSync,
        imported.folders,
        imported.requests,
      );
      refreshAllUi();

      void vscode.window.showInformationMessage(
        `Imported "${collectionWithSync.name}" (${imported.folders.length} folders, ${imported.requests.length} requests) from URL.`,
      );
      const baseUrlWarning = imported.warnings.find((w) => /base URL|Server URL/.test(w));
      if (baseUrlWarning) void vscode.window.showWarningMessage(baseUrlWarning);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error(`Import from URL failed: ${msg}`);
      void vscode.window.showErrorMessage(`Failed to import from URL: ${msg}`);
    }
  });

  register("tupa-http.resyncOpenApi", async (node?: CollectionTreeNode) => {
    let targetCol: Collection | undefined =
      node?.kind === "collection"
        ? (deps.repo.getCollection(node.collection.id) ?? node.collection)
        : undefined;

    if (!targetCol) {
      const syncedCols = deps.repo.getCollections().filter((c) => Boolean(c.sourceSync?.url));
      if (syncedCols.length === 0) {
        void vscode.window.showInformationMessage(
          "No collections are linked to an OpenAPI URL. Use 'Import from URL' first.",
        );
        return;
      }
      const picked = await vscode.window.showQuickPick(
        syncedCols.map((c) => ({
          label: c.name,
          description: c.sourceSync?.url,
          id: c.id,
        })),
        { placeHolder: "Select OpenAPI Collection to Re-Sync" },
      );
      if (!picked) return;
      targetCol = deps.repo.getCollection(picked.id);
    }

    if (!targetCol?.sourceSync?.url) {
      void vscode.window.showWarningMessage(
        `Collection "${targetCol?.name ?? ""}" does not have a linked OpenAPI URL.`,
      );
      return;
    }

    const syncUrl = targetCol.sourceSync.url;
    try {
      const text = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Re-syncing "${targetCol.name}" from ${syncUrl}…`,
        },
        async () => {
          const res = await fetch(syncUrl);
          if (!res.ok) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
          }
          return res.text();
        },
      );

      const incoming = importOpenApiSpec(text, { sourceUrl: syncUrl });
      const existingFolders = deps.repo.getFolders(targetCol.id);
      const existingRequests = deps.repo.getRequests(targetCol.id);

      const merged = mergeOpenApiResync(
        {
          collection: targetCol,
          folders: existingFolders,
          requests: existingRequests,
        },
        incoming,
        { sourceUrl: syncUrl },
      );

      await persistImportedCollection(
        deps.repo,
        merged.collection,
        merged.folders,
        merged.requests,
      );
      refreshAllUi();
      deps.panelManager.syncAllPanelsFromRepo();

      void vscode.window.showInformationMessage(
        `Re-synced "${merged.collection.name}": +${merged.added.length} added, ~${merged.updated.length} updated.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error(`OpenAPI re-sync failed: ${msg}`);
      void vscode.window.showErrorMessage(`OpenAPI re-sync failed: ${msg}`);
    }
  });

  register("tupa-http.exportCollection", async (node?: CollectionTreeNode) => {
    let col: Collection | undefined =
      node?.kind === "collection"
        ? (deps.repo.getCollection(node.collection.id) ?? node.collection)
        : undefined;

    if (!col) {
      const cols = deps.repo.getCollections();
      if (cols.length === 0) {
        void vscode.window.showInformationMessage("No collections available to export.");
        return;
      }
      const picked = await vscode.window.showQuickPick(
        cols.map((c) => ({ label: c.name, id: c.id })),
        { placeHolder: "Select Collection to Export" },
      );
      if (!picked) return;
      col = deps.repo.getCollection(picked.id);
    }
    if (!col) return;

    const formatPick = await vscode.window.showQuickPick(
      [
        { label: "Tupã HTTP Native JSON", description: ".json (lossless)", format: "native" as const },
        { label: "Postman Collection v2.1", description: ".postman_collection.json", format: "postman" as const },
        { label: "OpenAPI 3.0 (JSON)", description: ".openapi.json", format: "openapi-json" as const },
        { label: "OpenAPI 3.0 (YAML)", description: ".openapi.yaml", format: "openapi-yaml" as const },
      ],
      { placeHolder: `Choose Export Format for "${col.name}"` },
    );
    if (!formatPick) return;

    const slug = sanitizeFileSlug(col.name, "collection");
    const extMap = {
      native: `${slug}.tupa.json`,
      postman: `${slug}.postman_collection.json`,
      "openapi-json": `${slug}.openapi.json`,
      "openapi-yaml": `${slug}.openapi.yaml`,
    };
    const wsRoot = getDefaultSaveDir();
    const defaultUri = wsRoot
      ? vscode.Uri.file(path.join(wsRoot, extMap[formatPick.format]))
      : vscode.Uri.file(extMap[formatPick.format]);

    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      title: `Export Collection "${col.name}"`,
    });
    if (!saveUri) return;

    const folders = deps.repo.getFolders(col.id);
    const requests = deps.repo.getRequests(col.id);
    const indent = deps.settingsManager.fullSettings.storageJsonFileIndentSize;

    let output: string;
    if (formatPick.format === "native") {
      const bundle = exportNativeBundle({ collection: col, folders, requests });
      output = JSON.stringify(bundle, null, indent) + "\n";
    } else if (formatPick.format === "postman") {
      const pm = exportPostmanCollection(col, folders, requests);
      output = JSON.stringify(pm, null, indent) + "\n";
    } else if (formatPick.format === "openapi-json") {
      output = exportOpenApiSpec(col, folders, requests, "json");
    } else {
      output = exportOpenApiSpec(col, folders, requests, "yaml");
    }

    await fs.writeFile(saveUri.fsPath, output, "utf8");
    void vscode.window.showInformationMessage(
      `Exported "${col.name}" to ${path.basename(saveUri.fsPath)}.`,
    );
  });

  register("tupa-http.exportEnvironment", async (node?: EnvironmentTreeNode) => {
    let env: Environment | undefined = node
      ? (deps.repo.getEnvironment(node.environment.id) ?? node.environment)
      : undefined;

    if (!env) {
      const envs = deps.repo.getEnvironments();
      if (envs.length === 0) {
        void vscode.window.showInformationMessage("No environments available to export.");
        return;
      }
      const picked = await vscode.window.showQuickPick(
        envs.map((e) => ({ label: e.name, description: e.kind, id: e.id })),
        { placeHolder: "Select Environment to Export" },
      );
      if (!picked) return;
      env = deps.repo.getEnvironment(picked.id);
    }
    if (!env) return;

    const formatPick = await vscode.window.showQuickPick(
      [
        { label: "Tupã HTTP Native JSON", description: ".env.json", format: "native" as const },
        { label: "Postman Environment JSON", description: ".postman_environment.json", format: "postman" as const },
      ],
      { placeHolder: `Choose Export Format for "${env.name}"` },
    );
    if (!formatPick) return;

    const secretsPick = await vscode.window.showQuickPick(
      [
        {
          label: "$(shield) Strip Secrets (Recommended)",
          description: "Blank out all variables marked as Secret",
          stripSecrets: true,
        },
        {
          label: "$(warning) Include Secret Values",
          description: "Export plaintext values including Secrets",
          stripSecrets: false,
        },
      ],
      { placeHolder: "How should Secret variables be exported?" },
    );
    if (!secretsPick) return;

    const slug = sanitizeFileSlug(env.name, "environment");
    const defaultName =
      formatPick.format === "native"
        ? `${slug}.tupa-env.json`
        : `${slug}.postman_environment.json`;
    const wsRoot = getDefaultSaveDir();
    const defaultUri = wsRoot
      ? vscode.Uri.file(path.join(wsRoot, defaultName))
      : vscode.Uri.file(defaultName);

    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      title: `Export Environment "${env.name}"`,
    });
    if (!saveUri) return;

    const indent = deps.settingsManager.fullSettings.storageJsonFileIndentSize;
    const output =
      formatPick.format === "native"
        ? JSON.stringify(
            exportNativeBundle({ environment: env }, { stripSecrets: secretsPick.stripSecrets }),
            null,
            indent,
          ) + "\n"
        : JSON.stringify(
            exportPostmanEnvironment(env, { stripSecrets: secretsPick.stripSecrets }),
            null,
            indent,
          ) + "\n";

    await fs.writeFile(saveUri.fsPath, output, "utf8");
    void vscode.window.showInformationMessage(
      `Exported "${env.name}" to ${path.basename(saveUri.fsPath)}${secretsPick.stripSecrets ? " (secrets stripped)" : ""}.`,
    );
  });

  // ---- History Commands ----

  register("tupa-http.saveHistoryToCollection", async (node?: HistoryTreeNode) => {
    if (!node || node.kind !== "historyEntry") return;
    const collections = deps.repo.getCollections();
    let targetCollectionId: EntityId;

    if (collections.length === 0) {
      const colName = await vscode.window.showInputBox({
        prompt: "Enter a name for a new Collection",
        value: "My Collection",
      });
      if (!colName?.trim()) return;
      const created = await deps.repo.createCollection(colName.trim());
      targetCollectionId = created.id;
    } else {
      const picked = await vscode.window.showQuickPick(
        collections.map((c) => ({ label: c.name, id: c.id })),
        { placeHolder: "Choose Collection to save History entry" },
      );
      if (!picked) return;
      targetCollectionId = picked.id;
    }

    const reqName = await vscode.window.showInputBox({
      prompt: "Request Name",
      value: node.entry.requestSnapshot.url || node.entry.requestSnapshot.name || "Saved Request",
    });
    if (!reqName?.trim()) return;

    const snap = structuredClone(node.entry.requestSnapshot);
    const created = await deps.repo.createRequest(targetCollectionId, null, {
      ...snap,
      id: generateId(),
      name: reqName.trim(),
    });
    deps.collectionsTree.refresh();
    deps.panelManager.openRequestPanel(created, { isPersisted: true });
  });

  register("tupa-http.filterHistory", async () => {
    const query = await vscode.window.showInputBox({
      prompt: "Filter History (leave empty to clear)",
      value: deps.historyTree.currentFilter,
    });
    if (query === undefined) return;
    deps.historyTree.setFilter(query);
  });

  register("tupa-http.clearHistory", async () => {
    if (!(await confirmDelete("all History entries"))) return;
    await deps.repo.clearHistory();
    deps.historyTree.refresh();
  });

  // ---- Workspace, Diagnostics & System Commands ----

  register("tupa-http.selectWorkspaceFolder", async () => {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      void vscode.window.showInformationMessage("No workspace folder is currently open.");
      return;
    }

    const currentName = deps.settingsManager.fullSettings.storageMultiRootWorkspaceName;
    const picked = await vscode.window.showQuickPick(
      folders.map((f) => ({
        label: f.name === currentName ? `$(check) ${f.name}` : f.name,
        description: f.uri.fsPath,
        folderName: f.name,
      })),
      { placeHolder: "Select Workspace Folder for Tupã HTTP (.tupa-http/)" },
    );
    if (!picked) return;

    await deps.settingsManager.updateMultiRootWorkspaceName(picked.folderName);
    await deps.reconfigureStorage();
    void vscode.window.showInformationMessage(
      `Tupã HTTP workspace folder set to "${picked.folderName}".`,
    );
  });

  register("tupa-http.dnsTest", async () => {
    const hostInput = await vscode.window.showInputBox({
      prompt: "Enter hostname to test DNS resolution",
      value: "localhost",
      placeHolder: "e.g., localhost, api.example.com",
    });
    if (!hostInput?.trim()) return;

    const hostname = hostInput
      .trim()
      .replace(/^https?:\/\//i, "")
      .split(/[/:]/)[0]!;

    const start = performance.now();
    try {
      const addresses = await dns.lookup(hostname, { all: true });
      const elapsedMs = Math.round((performance.now() - start) * 10) / 10;
      const formatted = addresses.map((a) => `IPv${a.family}: ${a.address}`).join(", ");
      deps.logger.info(`DNS Test "${hostname}" resolved in ${elapsedMs} ms -> ${formatted}`);
      deps.logger.show();
      void vscode.window.showInformationMessage(
        `DNS "${hostname}" (${elapsedMs} ms): ${formatted}`,
      );
    } catch (err) {
      const elapsedMs = Math.round((performance.now() - start) * 10) / 10;
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error(`DNS Test "${hostname}" failed in ${elapsedMs} ms: ${msg}`);
      deps.logger.show();
      void vscode.window.showErrorMessage(`DNS lookup failed for "${hostname}": ${msg}`);
    }
  });

  register("tupa-http.showDebugInfo", () => {
    const pkg = deps.context.extension.packageJSON as { version?: string } | undefined;
    const version = pkg?.version ?? "0.1.0";
    const full = deps.settingsManager.fullSettings;

    let sanitizedProxy = "(none)";
    if (full.httpProxyUrl) {
      try {
        const resolved = resolveProxyConfig("https://example.com", full.httpProxyUrl);
        sanitizedProxy = resolved.proxy ? resolved.proxy.url : "(configured)";
      } catch {
        sanitizedProxy = "(invalid URL)";
      }
    }

    const lines = [
      "=== Tupã HTTP Debug Info ===",
      `Extension Version: ${version}`,
      `VS Code Version:   ${vscode.version}`,
      `Node Runtime:      ${process.version} (${process.platform}/${process.arch})`,
      `Storage Mode:      ${deps.repo.isWorkspaceMode ? "Workspace (.tupa-http/)" : "Global"}`,
      `Storage Path:      ${deps.repo.storageRoot}`,
      `Secret Encryption: ${full.storageEncryptSecrets ? "Enabled (AES-256-GCM)" : "Disabled"}`,
      `Entities:          ${deps.repo.getCollections().length} collections, ${deps.repo.getFolders().length} folders, ${deps.repo.getRequests().length} requests, ${deps.repo.getEnvironments().length} environments`,
      `Local State:       ${deps.repo.getHistory().length} history entries, ${deps.repo.getCookies().length} cookies`,
      `HTTP Version:      ${full.httpVersion}`,
      `TLS Verification:  ${full.rejectUnauthorized ? "Strict" : "Insecure (rejectUnauthorized=false)"}`,
      `HTTP Proxy:        ${sanitizedProxy}`,
      `Excluded Hosts:    ${full.networkExcludeProxyHosts || "(none)"}`,
      `mTLS Certs:        ${full.networkCertificates.length} configured (${full.workspaceCertificates.length} workspace, ${full.userCertificates.length} user)`,
      `Restore Tabs:      ${full.restoreTabs ? "Enabled" : "Disabled"}`,
      `OAuth2 Per-Env:    ${full.saveTokenPerEnvironment ? "Enabled" : "Disabled"}`,
      "============================",
    ];

    for (const line of lines) {
      deps.logger.info(line);
    }
    deps.logger.show();
    void vscode.window.showInformationMessage(
      `Tupã HTTP v${version} • Storage: ${deps.repo.isWorkspaceMode ? "Workspace" : "Global"} • ${deps.repo.getCollections().length} collections, ${deps.repo.getRequests().length} requests (see Output panel).`,
    );
  });

  register("tupa-http.reloadData", async () => {
    await deps.repo.load();
    deps.collectionsTree.refresh();
    deps.environmentsTree.refresh();
    deps.historyTree.refresh();
    deps.statusBar.refresh();
    deps.fileWatcher.syncLinkedEnvWatchers();
    deps.panelManager.syncAllPanelsFromRepo();
    deps.logger.info("Reloaded Tupã HTTP data from disk.");
  });

  register("tupa-http.openSettings", () => {
    void vscode.commands.executeCommand("workbench.action.openSettings", "tupaHttp");
  });

  register("tupa-http.showLogs", () => {
    deps.logger.show();
  });
}
