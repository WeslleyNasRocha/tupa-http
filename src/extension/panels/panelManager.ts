import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { buildAuthAncestors, resolveEffectiveAuth, resolveInheritedAuth } from "../../core/auth";
import type { OAuth2TokenStore } from "../../core/auth/oauth2";
import {
  CODEGEN_TARGETS,
  generateCodeSnippet,
  generateTypesFromJson,
  TYPEGEN_LANGUAGES,
  type CodegenTargetId,
  type TypeGenLanguageId,
} from "../../core/codegen/index";
import { CookieJar } from "../../core/cookies";
import {
  computeInheritedHeadersPreview,
  executeHttpRequest,
  formatJson,
  resolveInheritedBaseUrl,
  type HeaderLayer,
  type VariableMutationCallbacks,
} from "../../core/http";
import { formatGraphqlQuery } from "../../core/http/graphql";
import { parseCurlCommand } from "../../core/interop/index";
import {
  computeReportTotals,
  exportCsvReport,
  exportHtmlReport,
  exportJsonReport,
  exportJunitXmlReport,
  loadRunnerDataFile,
  rerunSingleEntry,
  resolveRunnerTargets,
  runCollection,
} from "../../core/runner";
import { buildResolvedPreviewMap, buildVariableMap, interpolateString } from "../../core/variables";
import {
  createDefaultRequest,
  createEnvironmentVariable,
  generateId,
  type Collection,
  type CollectionRunConfig,
  type CollectionRunReport,
  type EntityId,
  type Environment,
  type ExecutionResult,
  type Folder,
  type HistoryEntry,
  type HttpRequest,
  type InheritedAuthSummary,
  type InheritedHeaderPreview,
  type ResolvedVariablePreview,
  type VariableScope,
} from "../../shared/models";
import type {
  ChainableRequestSummary,
  CookiePanelInitState,
  EnvironmentPanelInitState,
  HostEventEnvelope,
  HostEventPayload,
  InheritedChainSummary,
  PanelType,
  RequestPanelInitState,
  RpcErrorEnvelope,
  RpcRequestEnvelope,
  RpcResponseEnvelope,
  RunnerPanelInitState,
  SettingsPanelInitState,
  WebviewToHostPayload,
} from "../../shared/protocol";
import { acquireOAuth2Token } from "../oauth2Flow";
import type { TupaOutputLogger } from "../output";
import type { SettingsManager } from "../settings";
import type { ExtensionStorageRepository } from "../storageAdapter";
import { getMethodIconUri } from "../views/icons";
import { buildWebviewHtml } from "./webviewHtml";

interface ManagedPanel {
  key: string;
  panelType: PanelType;
  panel: vscode.WebviewPanel;
  entityId: EntityId;
  requestData?: HttpRequest;
  isPersisted?: boolean;
  isDirty?: boolean;
  settingsKind?: "collection" | "folder";
  runnerTargetKind?: "collection" | "folder" | "all";
  runnerTargetId?: EntityId;
  isPreview?: boolean;
  lastExecution?: ExecutionResult;
}

interface CachedExecution {
  result: ExecutionResult;
  rawBuffer: Buffer;
}

interface ActiveRunState {
  controller: AbortController;
  config: CollectionRunConfig;
  report?: CollectionRunReport;
}

export interface PanelManagerCallbacks {
  onCollectionsChanged: () => void;
  onEnvironmentsChanged: () => void;
  onHistoryChanged: () => void;
  onChangeEnvironmentRequested: () => Promise<void>;
  onLinkedEnvWatchersChanged?: () => void;
}

interface PersistedTabRecord {
  panelType: PanelType;
  entityId: EntityId;
  title: string;
  settingsKind?: "collection" | "folder";
  requestData?: HttpRequest;
  isPersisted?: boolean;
}

const OPEN_TABS_STATE_KEY = "tupaHttp.openTabs";
const MAX_CACHED_EXECUTIONS = 30;

function parseExcludeProxyHosts(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function truncateTitle(text: string, maxLen = 36): string {
  const trimmed = text.trim() || "New Request";
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function languageIdForContentType(contentType: string, text?: string): string {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (mime === "application/json" || mime.endsWith("+json")) return "json";
  if (mime === "application/xml" || mime === "text/xml" || mime.endsWith("+xml")) return "xml";
  if (mime === "text/html") return "html";
  if (mime === "text/css") return "css";
  if (mime === "application/javascript" || mime === "text/javascript") return "javascript";
  if (text) {
    const trimmed = text.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        JSON.parse(trimmed);
        return "json";
      } catch {
        // ignore
      }
    }
    if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
      return trimmed.toLowerCase().includes("<html") ? "html" : "xml";
    }
  }
  return "plaintext";
}

export class WebviewPanelManager implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly extensionUri: vscode.Uri;
  private readonly repo: ExtensionStorageRepository;
  private readonly settingsManager: SettingsManager;
  private readonly logger: TupaOutputLogger;
  private readonly oauth2TokenStore: OAuth2TokenStore;
  private readonly callbacks: PanelManagerCallbacks;

  private readonly panels = new Map<string, ManagedPanel>();
  private previewRequestPanelKey: string | null = null;
  private readonly executionCache = new Map<EntityId, CachedExecution>();
  private readonly activeControllers = new Map<EntityId, AbortController>();
  private readonly runs = new Map<EntityId, ActiveRunState>();
  private readonly cookieJar: CookieJar;
  private lastExecutedRequest: HttpRequest | null = null;

  constructor(
    context: vscode.ExtensionContext,
    repo: ExtensionStorageRepository,
    settingsManager: SettingsManager,
    logger: TupaOutputLogger,
    oauth2TokenStore: OAuth2TokenStore,
    callbacks: PanelManagerCallbacks,
  ) {
    this.context = context;
    this.extensionUri = context.extensionUri;
    this.repo = repo;
    this.settingsManager = settingsManager;
    this.logger = logger;
    this.oauth2TokenStore = oauth2TokenStore;
    this.callbacks = callbacks;
    this.cookieJar = new CookieJar(repo.getCookies());
  }

  reloadCookiesFromRepo(): void {
    this.cookieJar.loadFrom(this.repo.getCookies());
    this.broadcastCookiesUpdated();
  }

  getLastExecutedRequest(): HttpRequest | null {
    return this.lastExecutedRequest ? structuredClone(this.lastExecutedRequest) : null;
  }

  private getWorkspaceRoot(): string | undefined {
    return (
      this.repo.activeWorkspaceFolderPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    );
  }

  private persistOpenTabsState(): void {
    const records: PersistedTabRecord[] = [];
    for (const managed of this.panels.values()) {
      if (managed.panelType === "runner") continue;
      records.push({
        panelType: managed.panelType,
        entityId: managed.entityId,
        title: managed.panel.title,
        ...(managed.settingsKind ? { settingsKind: managed.settingsKind } : {}),
        ...(managed.panelType === "request" && !managed.isPersisted && managed.requestData
          ? { requestData: managed.requestData }
          : {}),
        ...(managed.isPersisted !== undefined ? { isPersisted: managed.isPersisted } : {}),
      });
    }
    void this.context.workspaceState.update(OPEN_TABS_STATE_KEY, records);
  }

  /**
   * Restores a serialized VS Code WebviewPanel across reloads when `tupaHttp.restoreTabs` is enabled.
   */
  async restorePanel(
    panelType: Exclude<PanelType, "runner">,
    panel: vscode.WebviewPanel,
    serializedState: unknown,
  ): Promise<void> {
    if (!this.settingsManager.fullSettings.restoreTabs) {
      panel.dispose();
      return;
    }

    const savedTabs = this.context.workspaceState.get<PersistedTabRecord[]>(
      OPEN_TABS_STATE_KEY,
      [],
    );
    const stateObj =
      serializedState && typeof serializedState === "object"
        ? (serializedState as Partial<PersistedTabRecord>)
        : {};
    const cleanTitle = panel.title.replace(/^●\s+/, "").trim();

    const matchedRecord =
      (stateObj.entityId
        ? savedTabs.find((t) => t.panelType === panelType && t.entityId === stateObj.entityId)
        : undefined) ??
      savedTabs.find(
        (t) => t.panelType === panelType && t.title.replace(/^●\s+/, "").trim() === cleanTitle,
      );

    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
        vscode.Uri.joinPath(this.extensionUri, "media"),
      ],
    };

    if (panelType === "cookies") {
      const key = "cookies:manager";
      const managed: ManagedPanel = {
        key,
        panelType: "cookies",
        panel,
        entityId: "cookies",
      };
      this.registerPanel(managed);
      panel.webview.html = buildWebviewHtml(panel.webview, this.extensionUri, "cookies", "cookies");
      return;
    }

    if (panelType === "environment") {
      const envId = stateObj.entityId ?? matchedRecord?.entityId;
      const env =
        (envId ? this.repo.getEnvironment(envId) : undefined) ??
        this.repo
          .getEnvironments()
          .find((e) => `Env: ${truncateTitle(e.name, 28)}` === cleanTitle);
      if (!env) {
        panel.dispose();
        return;
      }
      const key = `environment:${env.id}`;
      const managed: ManagedPanel = {
        key,
        panelType: "environment",
        panel,
        entityId: env.id,
      };
      this.registerPanel(managed);
      panel.webview.html = buildWebviewHtml(panel.webview, this.extensionUri, "environment", env.id);
      return;
    }

    if (panelType === "settings") {
      const kind =
        stateObj.settingsKind ??
        matchedRecord?.settingsKind ??
        (cleanTitle.startsWith("Folder:") ? "folder" : "collection");
      const targetId = stateObj.entityId ?? matchedRecord?.entityId;
      const entity =
        kind === "collection"
          ? (targetId ? this.repo.getCollection(targetId) : undefined) ??
            this.repo
              .getCollections()
              .find((c) => `Collection: ${truncateTitle(c.name, 24)}` === cleanTitle)
          : (targetId ? this.repo.getFolder(targetId) : undefined) ??
            this.repo
              .getFolders()
              .find((f) => `Folder: ${truncateTitle(f.name, 24)}` === cleanTitle);

      if (!entity) {
        panel.dispose();
        return;
      }

      const key = `settings:${kind}:${entity.id}`;
      const managed: ManagedPanel = {
        key,
        panelType: "settings",
        panel,
        entityId: entity.id,
        settingsKind: kind,
      };
      this.registerPanel(managed);
      panel.webview.html = buildWebviewHtml(panel.webview, this.extensionUri, "settings", entity.id);
      return;
    }

    // panelType === "request"
    const reqId = stateObj.entityId ?? matchedRecord?.entityId;
    const persisted =
      (reqId ? this.repo.getRequest(reqId) : undefined) ??
      this.repo.getRequests().find((r) => truncateTitle(r.name) === cleanTitle);
    const req =
      persisted ??
      stateObj.requestData ??
      matchedRecord?.requestData ??
      createDefaultRequest({ name: cleanTitle || "Restored Request" });

    const key = `request:${req.id}`;
    const managed: ManagedPanel = {
      key,
      panelType: "request",
      panel,
      entityId: req.id,
      requestData: structuredClone(req),
      isPersisted: Boolean(persisted),
      isDirty: false,
    };
    this.registerPanel(managed);
    this.updateRequestTabChrome(managed);
    panel.webview.html = buildWebviewHtml(panel.webview, this.extensionUri, "request", req.id);
  }

  /**
   * Synchronizes all open panels from the repository after an external disk reload (e.g. `git pull`).
   */
  syncAllPanelsFromRepo(): void {
    this.reloadCookiesFromRepo();
    this.broadcastEnvironmentsChanged();

    for (const managed of Array.from(this.panels.values())) {
      if (managed.panelType === "request" && managed.isPersisted) {
        const fresh = this.repo.getRequest(managed.entityId);
        if (fresh && !managed.isDirty) {
          managed.requestData = structuredClone(fresh);
          this.updateRequestTabChrome(managed);
          this.postEvent(managed.panel.webview, {
            type: "state/entityUpdated",
            kind: "request",
            entity: fresh,
          });
          const inherit = this.computeInheritanceInfo(fresh);
          this.postEvent(managed.panel.webview, {
            type: "state/inheritanceChanged",
            inheritedBaseUrl: inherit.inheritedBaseUrl,
            inheritedAuth: inherit.inheritedAuth,
            inheritedHeaders: inherit.inheritedHeaders,
          });
        }
      } else if (managed.panelType === "environment") {
        const fresh = this.repo.getEnvironment(managed.entityId);
        if (fresh) {
          managed.panel.title = `Env: ${truncateTitle(fresh.name, 28)}`;
          this.postEvent(managed.panel.webview, {
            type: "state/entityUpdated",
            kind: "environment",
            entity: fresh,
          });
        }
      } else if (managed.panelType === "settings") {
        const kind = managed.settingsKind ?? "collection";
        const fresh =
          kind === "collection"
            ? this.repo.getCollection(managed.entityId)
            : this.repo.getFolder(managed.entityId);
        if (fresh) {
          managed.panel.title = `${kind === "collection" ? "Collection" : "Folder"}: ${truncateTitle(fresh.name, 24)}`;
          this.postEvent(managed.panel.webview, {
            type: "state/entityUpdated",
            kind,
            entity: fresh,
          });
        }
      }
    }
  }

  // ---- Opening Panels ----

  openNewAdHocRequest(initialUrl?: string): ManagedPanel {
    const url = initialUrl ?? this.settingsManager.settings.defaultUrl;
    const req = createDefaultRequest({
      name: initialUrl ? truncateTitle(initialUrl, 28) : "New Request",
      url,
      auth: { type: "none" },
    });
    return this.openRequestPanel(req, { isPersisted: false, openInNewTab: true });
  }

  openRequestPanel(
    request: HttpRequest,
    options: { isPersisted: boolean; openInNewTab?: boolean; autoRun?: boolean } = {
      isPersisted: true,
    },
  ): ManagedPanel {
    const existingKey = `request:${request.id}`;
    const existing = this.panels.get(existingKey);
    if (existing) {
      existing.requestData = structuredClone(request);
      existing.isPersisted = options.isPersisted;
      existing.panel.reveal(vscode.ViewColumn.Active);
      this.updateRequestTabChrome(existing);
      if (options.autoRun) {
        this.postEvent(existing.panel.webview, {
          type: "command/triggerAction",
          action: "send",
        });
      }
      return existing;
    }

    // Reuse clean preview tab when single-clicking saved requests
    if (!options.openInNewTab && this.previewRequestPanelKey) {
      const preview = this.panels.get(this.previewRequestPanelKey);
      if (preview && !preview.isDirty) {
        this.panels.delete(preview.key);
        preview.key = existingKey;
        preview.entityId = request.id;
        preview.requestData = structuredClone(request);
        preview.isPersisted = options.isPersisted;
        preview.isDirty = false;
        preview.lastExecution = undefined;
        this.panels.set(existingKey, preview);
        this.previewRequestPanelKey = existingKey;
        this.updateRequestTabChrome(preview);
        preview.panel.webview.html = buildWebviewHtml(
          preview.panel.webview,
          this.extensionUri,
          "request",
          request.id,
        );
        preview.panel.reveal(vscode.ViewColumn.Active);
        return preview;
      }
    }

    const panel = vscode.window.createWebviewPanel(
      "tupa-http.request",
      truncateTitle(request.name),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );

    const managed: ManagedPanel = {
      key: existingKey,
      panelType: "request",
      panel,
      entityId: request.id,
      requestData: structuredClone(request),
      isPersisted: options.isPersisted,
      isDirty: false,
      isPreview: !options.openInNewTab,
    };

    if (!options.openInNewTab) {
      this.previewRequestPanelKey = existingKey;
    }

    this.registerPanel(managed);
    this.updateRequestTabChrome(managed);
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      "request",
      request.id,
    );

    if (options.autoRun) {
      // Trigger after webview/ready arrives by marking autoRun
      void this.executeAndPushToPanel(managed, request);
    }

    return managed;
  }

  openEnvironmentPanel(environment: Environment): void {
    const key = `environment:${environment.id}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "tupa-http.environment",
      `Env: ${truncateTitle(environment.name, 28)}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );

    const managed: ManagedPanel = {
      key,
      panelType: "environment",
      panel,
      entityId: environment.id,
    };
    this.registerPanel(managed);
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      "environment",
      environment.id,
    );
  }

  openSettingsPanel(kind: "collection" | "folder", entity: Collection | Folder): void {
    const key = `settings:${kind}:${entity.id}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "tupa-http.settings",
      `${kind === "collection" ? "Collection" : "Folder"}: ${truncateTitle(entity.name, 24)}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );

    const managed: ManagedPanel = {
      key,
      panelType: "settings",
      panel,
      entityId: entity.id,
      settingsKind: kind,
    };
    this.registerPanel(managed);
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      "settings",
      entity.id,
    );
  }

  openRunnerPanel(
    targetKind: "collection" | "folder" | "all",
    targetId?: EntityId,
  ): void {
    const runId = generateId();
    const { title } = resolveRunnerTargets(this.repo.asRunnerRepo(), targetKind, targetId);
    const panel = vscode.window.createWebviewPanel(
      "tupa-http.runner",
      `Run: ${truncateTitle(title, 26)}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );

    const managed: ManagedPanel = {
      key: `runner:${runId}`,
      panelType: "runner",
      panel,
      entityId: runId,
      runnerTargetKind: targetKind,
      runnerTargetId: targetId,
    };
    this.registerPanel(managed);
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      "runner",
      runId,
    );
  }

  openCookieManagerPanel(): void {
    const key = "cookies:manager";
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      this.broadcastCookiesUpdated();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "tupa-http.cookies",
      "Cookie Manager",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );

    const managed: ManagedPanel = {
      key,
      panelType: "cookies",
      panel,
      entityId: "cookies",
    };
    this.registerPanel(managed);
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      "cookies",
      "cookies",
    );
  }

  // ---- Panel Lifecycle & Messaging ----

  private registerPanel(managed: ManagedPanel): void {
    this.panels.set(managed.key, managed);
    this.persistOpenTabsState();

    const updateActiveContext = (): void => {
      if (managed.panel.active) {
        void vscode.commands.executeCommand(
          "setContext",
          "tupaHttp.activePanel",
          managed.panelType,
        );
      } else {
        const anyActive = Array.from(this.panels.values()).find((p) => p.panel.active);
        void vscode.commands.executeCommand(
          "setContext",
          "tupaHttp.activePanel",
          anyActive?.panelType ?? null,
        );
      }
    };

    updateActiveContext();

    managed.panel.onDidChangeViewState(() => {
      updateActiveContext();
    });

    managed.panel.webview.onDidReceiveMessage((msg: unknown) => {
      void this.handleIncomingMessage(managed, msg);
    });

    managed.panel.onDidDispose(() => {
      this.panels.delete(managed.key);
      if (this.previewRequestPanelKey === managed.key) {
        this.previewRequestPanelKey = null;
      }
      this.persistOpenTabsState();
      updateActiveContext();
    });
  }

  private updateRequestTabChrome(managed: ManagedPanel): void {
    if (managed.panelType !== "request" || !managed.requestData) return;
    const base = truncateTitle(managed.requestData.name);
    managed.panel.title = managed.isDirty ? `● ${base}` : base;
    managed.panel.iconPath = getMethodIconUri(
      this.extensionUri,
      managed.requestData.method,
    );
  }

  private postEvent(webview: vscode.Webview, payload: HostEventPayload): void {
    const envelope: HostEventEnvelope = {
      kind: "host-event",
      payload,
    };
    void webview.postMessage(envelope);
  }

  private postRpcOk(webview: vscode.Webview, correlationId: string, data: unknown): void {
    const envelope: RpcResponseEnvelope = {
      kind: "rpc-response",
      correlationId,
      ok: true,
      data,
    };
    void webview.postMessage(envelope);
  }

  private postRpcError(
    webview: vscode.Webview,
    correlationId: string,
    code: string,
    message: string,
  ): void {
    const envelope: RpcErrorEnvelope = {
      kind: "rpc-response",
      correlationId,
      ok: false,
      error: { code, message },
    };
    void webview.postMessage(envelope);
  }

  private async handleIncomingMessage(managed: ManagedPanel, raw: unknown): Promise<void> {
    if (!raw || typeof raw !== "object") return;
    const envelope = raw as Partial<RpcRequestEnvelope>;
    if (envelope.kind !== "rpc-request" || !envelope.correlationId || !envelope.payload) {
      return;
    }

    try {
      const data = await this.dispatchRpc(managed, envelope.payload);
      this.postRpcOk(managed.panel.webview, envelope.correlationId, data);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`RPC ${envelope.payload.type} failed: ${message}`);
      this.postRpcError(managed.panel.webview, envelope.correlationId, "ERR_RPC", message);
    }
  }

  private buildResolvedPreviewForRequest(
    collectionId: EntityId | null,
  ): Record<string, ResolvedVariablePreview> {
    const collection = collectionId ? this.repo.getCollection(collectionId) : null;
    const varMap = buildVariableMap({
      collectionVars: collection?.variables,
      localEnv: this.repo.getLocalEnvironment(),
      activeEnv: this.repo.getActiveEnvironment(),
      globalEnv: this.repo.getGlobalEnvironment(),
      localOverridesActive: this.settingsManager.settings.localOverridesActive,
    });
    return buildResolvedPreviewMap(varMap);
  }

  private computeInheritanceInfo(request: HttpRequest): {
    collectionName?: string;
    inheritedBaseUrl: string;
    inheritedAuth: InheritedAuthSummary;
    inheritedHeaders: InheritedHeaderPreview[];
  } {
    const { collection, foldersOuterToInner } = this.repo.getAncestryForRequest(request);
    const inheritedBaseUrl = resolveInheritedBaseUrl(collection, foldersOuterToInner);
    const authAncestors = buildAuthAncestors(collection, foldersOuterToInner);
    const { summary: inheritedAuth } = resolveInheritedAuth(authAncestors);

    const ancestorLayers: HeaderLayer[] = [];
    if (collection && collection.settings.headers.length > 0) {
      ancestorLayers.push({
        source: `Collection "${collection.name}"`,
        headers: collection.settings.headers
          .filter((h) => h.enabled)
          .map((h) => ({ name: h.name, value: h.value })),
      });
    }
    for (const folder of foldersOuterToInner) {
      if (folder.settings.headers.length > 0) {
        ancestorLayers.push({
          source: `Folder "${folder.name}"`,
          headers: folder.settings.headers
            .filter((h) => h.enabled)
            .map((h) => ({ name: h.name, value: h.value })),
        });
      }
    }

    const inheritedHeaders = computeInheritedHeadersPreview(
      this.settingsManager.settings.defaultHeaders,
      ancestorLayers,
      request.headers,
    );

    return {
      collectionName: collection?.name,
      inheritedBaseUrl,
      inheritedAuth,
      inheritedHeaders,
    };
  }

  private getChainableRequests(): ChainableRequestSummary[] {
    const out: ChainableRequestSummary[] = [];
    for (const col of this.repo.getCollections()) {
      for (const item of this.repo.getOrderedRequestsForCollection(col.id)) {
        out.push({
          id: item.request.id,
          name: item.request.name,
          method: item.request.method,
          url: item.request.url,
          collectionName: col.name,
          folderPath: item.folderPath,
        });
      }
    }
    return out;
  }

  private computeInheritedChains(
    collection: Collection | null,
    foldersOuterToInner: Folder[],
  ): InheritedChainSummary[] {
    const inherited: InheritedChainSummary[] = [];
    if (collection?.settings.scripts.chainedRequests) {
      for (const rule of collection.settings.scripts.chainedRequests) {
        inherited.push({
          sourceLabel: `Collection "${collection.name}"`,
          rule,
        });
      }
    }
    for (const folder of foldersOuterToInner) {
      if (folder.settings.scripts.chainedRequests) {
        for (const rule of folder.settings.scripts.chainedRequests) {
          inherited.push({
            sourceLabel: `Folder "${folder.name}"`,
            rule,
          });
        }
      }
    }
    return inherited;
  }

  private getRecentUrls(): string[] {
    const seen = new Set<string>();
    const urls: string[] = [];
    for (const entry of this.repo.getHistory()) {
      const url = entry.requestSnapshot.url.trim();
      if (url && !seen.has(url)) {
        seen.add(url);
        urls.push(url);
        if (urls.length >= 25) break;
      }
    }
    return urls;
  }

  private async dispatchRpc(
    managed: ManagedPanel,
    payload: WebviewToHostPayload,
  ): Promise<unknown> {
    switch (payload.type) {
      case "webview/ready": {
        if (managed.panelType === "request") {
          const stored = this.repo.getRequest(managed.entityId);
          const req = stored ?? managed.requestData ?? createDefaultRequest();
          managed.requestData = structuredClone(req);
          managed.isPersisted = Boolean(stored);
          const inherit = this.computeInheritanceInfo(req);
          const ancestry = this.repo.getAncestryForRequest(req);
          const init: RequestPanelInitState = {
            panelType: "request",
            request: req,
            isPersisted: Boolean(stored),
            collectionName: inherit.collectionName,
            inheritedBaseUrl: inherit.inheritedBaseUrl,
            inheritedAuth: inherit.inheritedAuth,
            inheritedHeaders: inherit.inheritedHeaders,
            availableRequests: this.getChainableRequests(),
            inheritedChains: this.computeInheritedChains(
              ancestry.collection,
              ancestry.foldersOuterToInner,
            ),
            environments: this.repo.getEnvironments(),
            activeEnvironmentId: this.repo.getActiveEnvironmentId(),
            resolvedPreviewMap: this.buildResolvedPreviewForRequest(req.collectionId),
            recentUrls: this.getRecentUrls(),
            settings: this.settingsManager.settings,
            ...(managed.lastExecution ? { lastExecution: managed.lastExecution } : {}),
          };
          return init;
        }

        if (managed.panelType === "environment") {
          const env = this.repo.getEnvironment(managed.entityId);
          if (!env) {
            throw new Error(`Environment not found: ${managed.entityId}`);
          }
          const init: EnvironmentPanelInitState = {
            panelType: "environment",
            environment: env,
            isActive: env.id === this.repo.getActiveEnvironmentId(),
            workspaceStorageEnabled: this.repo.isWorkspaceMode,
            encryptSecretsEnabled: this.settingsManager.fullSettings.storageEncryptSecrets,
            settings: this.settingsManager.settings,
          };
          return init;
        }

        if (managed.panelType === "settings") {
          const kind = managed.settingsKind ?? "collection";
          const availableRequests = this.getChainableRequests();
          if (kind === "collection") {
            const col = this.repo.getCollection(managed.entityId);
            if (!col) throw new Error(`Collection not found: ${managed.entityId}`);
            const init: SettingsPanelInitState = {
              panelType: "settings",
              kind: "collection",
              entity: col,
              environments: this.repo.getEnvironments(),
              inheritedAuth: { authType: "none", sourceLabel: "Root Collection" },
              availableRequests,
              inheritedChains: [],
              settings: this.settingsManager.settings,
            };
            return init;
          } else {
            const folder = this.repo.getFolder(managed.entityId);
            if (!folder) throw new Error(`Folder not found: ${managed.entityId}`);
            const ancestry = this.repo.getAncestryForFolder(folder.id);
            const authAncestors = buildAuthAncestors(
              ancestry.collection,
              ancestry.foldersOuterToInner,
            );
            const { summary } = resolveInheritedAuth(authAncestors);
            const init: SettingsPanelInitState = {
              panelType: "settings",
              kind: "folder",
              entity: folder,
              environments: this.repo.getEnvironments(),
              inheritedAuth: summary,
              availableRequests,
              inheritedChains: this.computeInheritedChains(
                ancestry.collection,
                ancestry.foldersOuterToInner,
              ),
              settings: this.settingsManager.settings,
            };
            return init;
          }
        }

        if (managed.panelType === "runner") {
          const targetKind = managed.runnerTargetKind ?? "all";
          const targetId = managed.runnerTargetId;
          const { title, targets } = resolveRunnerTargets(
            this.repo.asRunnerRepo(),
            targetKind,
            targetId,
          );
          const init: RunnerPanelInitState = {
            panelType: "runner",
            runId: managed.entityId,
            title,
            targetKind,
            targetId,
            requests: targets.map((t) => ({
              id: t.request.id,
              name: t.request.name,
              method: t.request.method,
              url: t.request.url,
              collectionId: t.collection.id,
              collectionName: t.collection.name,
              folderId: t.request.folderId,
              folderPath: t.folderPath,
            })),
            environments: this.repo.getEnvironments(),
            activeEnvironmentId: this.repo.getActiveEnvironmentId(),
            settings: this.settingsManager.settings,
          };
          return init;
        }

        if (managed.panelType === "cookies") {
          const init: CookiePanelInitState = {
            panelType: "cookies",
            cookies: this.cookieJar.getAll(),
            settings: this.settingsManager.settings,
          };
          return init;
        }
        return null;
      }

      case "request/dirtyChanged": {
        managed.isDirty = payload.isDirty;
        if (managed.requestData) {
          managed.requestData.method = payload.method;
          managed.requestData.name = payload.name;
        }
        if (payload.isDirty && this.previewRequestPanelKey === managed.key) {
          // Promote dirty preview tab to pinned tab
          managed.isPreview = false;
          this.previewRequestPanelKey = null;
        }
        this.updateRequestTabChrome(managed);
        return { ok: true };
      }

      case "request/save": {
        return this.saveRequestInteractive(managed, payload.request);
      }

      case "request/send": {
        const result = await this.executeAndPushToPanel(
          managed,
          payload.request,
          payload.environmentId,
        );
        return result;
      }

      case "request/cancel": {
        const controller = this.activeControllers.get(payload.executionId);
        if (controller) {
          controller.abort();
          this.activeControllers.delete(payload.executionId);
        }
        return { canceled: true };
      }

      case "request/openNewFromUrl": {
        this.openNewAdHocRequest(payload.url);
        return { opened: true };
      }

      case "request/openRequestById": {
        const req = this.repo.getRequest(payload.requestId);
        if (req) {
          this.openRequestPanel(req, { isPersisted: true, openInNewTab: true });
        }
        return { opened: Boolean(req) };
      }

      case "request/openSettings": {
        if (payload.kind === "collection") {
          const col = this.repo.getCollection(payload.entityId);
          if (col) this.openSettingsPanel("collection", col);
        } else {
          const fld = this.repo.getFolder(payload.entityId);
          if (fld) this.openSettingsPanel("folder", fld);
        }
        return { opened: true };
      }

      case "request/pickFile": {
        const uris = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: Boolean(payload.allowMultiple),
          filters: payload.filters,
        });
        if (!uris || uris.length === 0) {
          return { paths: [] };
        }
        const wsRoot = this.getWorkspaceRoot();
        const paths = uris.map((u) => {
          const fsPath = u.fsPath;
          if (wsRoot && fsPath.startsWith(wsRoot + path.sep)) {
            return path.relative(wsRoot, fsPath);
          }
          return fsPath;
        });
        return { paths };
      }

      case "response/saveToFile": {
        const cached = this.executionCache.get(payload.executionId);
        if (!cached || !cached.result.response) {
          throw new Error("Response data is no longer in cache.");
        }
        const suggested = cached.result.response.suggestedFileName || "response.bin";
        const defaultBase = this.getWorkspaceRoot()
          ? vscode.Uri.file(path.join(this.getWorkspaceRoot()!, suggested))
          : vscode.Uri.file(suggested);
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: defaultBase,
          title: "Save HTTP Response",
        });
        if (!saveUri) return { saved: false };
        await fs.writeFile(saveUri.fsPath, cached.rawBuffer);
        void vscode.window.showInformationMessage(`Saved response to ${path.basename(saveUri.fsPath)}`);
        return { saved: true, filePath: saveUri.fsPath };
      }

      case "response/openInEditor": {
        const cached = this.executionCache.get(payload.executionId);
        if (!cached || !cached.result.response) {
          throw new Error("Response data is no longer in cache.");
        }
        let text = cached.rawBuffer.toString("utf8");
        const lang = languageIdForContentType(cached.result.response.contentType, text);
        if (lang === "json") {
          try {
            text = formatJson(text, this.settingsManager.settings.editorIndentSize);
          } catch {
            // keep original text
          }
        }
        const doc = await vscode.workspace.openTextDocument({
          content: text,
          language: lang,
        });
        await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
        return { opened: true };
      }

      case "response/forceLoadFull": {
        const cached = this.executionCache.get(payload.executionId);
        if (!cached || !cached.result.response) {
          throw new Error("Response data is no longer in cache.");
        }
        return {
          bodyText: cached.rawBuffer.toString("utf8"),
          bodySizeBytes: cached.rawBuffer.byteLength,
        };
      }

      case "env/save": {
        const saved = await this.repo.saveEnvironment(payload.environment);
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();
        return saved;
      }

      case "env/setActive": {
        await this.repo.setActiveEnvironment(payload.environmentId);
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();
        return { activeEnvironmentId: this.repo.getActiveEnvironmentId() };
      }

      case "env/openQuickPick": {
        await this.callbacks.onChangeEnvironmentRequested();
        return { ok: true };
      }

      case "settings/saveEntity": {
        if (payload.kind === "collection") {
          const saved = await this.repo.saveCollection(payload.entity as Collection);
          this.callbacks.onCollectionsChanged();
          this.broadcastEnvironmentsChanged();
          this.broadcastInheritanceForCollection(saved.id);
          return saved;
        } else {
          const saved = await this.repo.saveFolder(payload.entity as Folder);
          this.callbacks.onCollectionsChanged();
          this.broadcastInheritanceForCollection(saved.collectionId);
          return saved;
        }
      }

      case "ui/copyToClipboard": {
        await vscode.env.clipboard.writeText(payload.text);
        return { copied: true };
      }

      case "ui/updateLayout": {
        await this.settingsManager.updateRequestLayout(payload.layout);
        return { layout: payload.layout };
      }

      case "runner/previewDataFile": {
        const rows = await loadRunnerDataFile(payload.filePath, this.getWorkspaceRoot());
        return { rowCount: rows.length, sampleKeys: rows[0] ? Object.keys(rows[0]) : [] };
      }

      case "runner/start": {
        const runId = payload.config.runId;
        const controller = new AbortController();
        const state: ActiveRunState = { controller, config: payload.config };
        this.runs.set(runId, state);

        const targetCollectionId =
          payload.config.targetKind === "collection"
            ? payload.config.targetId ?? null
            : payload.config.targetKind === "folder" && payload.config.targetId
              ? (this.repo.getFolder(payload.config.targetId)?.collectionId ?? null)
              : null;

        const varCallbacks = this.createVariableMutationCallbacks(
          targetCollectionId,
          payload.config.environmentId,
        );

        const report = await runCollection({
          config: payload.config,
          repo: this.repo.asRunnerRepo(),
          settings: this.settingsManager.settings,
          cookieJar: this.cookieJar,
          workspaceRoot: this.getWorkspaceRoot(),
          signal: controller.signal,
          variableCallbacks: varCallbacks,
          onProgress: (prog) => {
            this.postEvent(managed.panel.webview, {
              type: "runner/progress",
              runId: prog.runId,
              completed: prog.completed,
              total: prog.total,
              entry: prog.entry,
            });
          },
        });

        state.report = report;
        await this.repo.saveCookies(this.cookieJar.getAll());
        this.broadcastCookiesUpdated();
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();

        this.postEvent(managed.panel.webview, {
          type: "runner/finished",
          report,
        });
        return report;
      }

      case "runner/stop": {
        const active = this.runs.get(payload.runId);
        if (active) {
          active.controller.abort();
        }
        return { stopped: true };
      }

      case "runner/rerunSingle": {
        const active = this.runs.get(payload.runId);
        if (!active) {
          throw new Error("Runner session not found.");
        }
        const req = this.repo.getRequest(payload.requestId);
        const varCallbacks = this.createVariableMutationCallbacks(
          req?.collectionId ?? null,
          active.config.environmentId,
        );
        const updatedEntry = await rerunSingleEntry({
          config: active.config,
          repo: this.repo.asRunnerRepo(),
          settings: this.settingsManager.settings,
          requestId: payload.requestId,
          iteration: payload.iteration,
          cookieJar: this.cookieJar,
          workspaceRoot: this.getWorkspaceRoot(),
          variableCallbacks: varCallbacks,
        });
        await this.repo.saveCookies(this.cookieJar.getAll());
        this.broadcastCookiesUpdated();
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();

        if (updatedEntry && active.report) {
          const idx = active.report.entries.findIndex(
            (e) => e.requestId === payload.requestId && e.iteration === payload.iteration,
          );
          if (idx !== -1) {
            active.report.entries[idx] = updatedEntry;
            active.report.totals = computeReportTotals(active.report.entries);
          }
        }
        return { entry: updatedEntry, report: active.report };
      }

      case "runner/exportReport": {
        const active = this.runs.get(payload.runId);
        if (!active?.report) {
          throw new Error("No completed run report available to export.");
        }
        const extMap = {
          html: "html",
          json: "json",
          csv: "csv",
          junit: "xml",
        } as const;
        const ext = extMap[payload.format];
        const safeSlug = active.report.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "report";
        const fileName = `tupa-report-${safeSlug}.${ext}`;
        const defaultUri = this.getWorkspaceRoot()
          ? vscode.Uri.file(path.join(this.getWorkspaceRoot()!, fileName))
          : vscode.Uri.file(fileName);

        const saveUri = await vscode.window.showSaveDialog({
          defaultUri,
          title: `Export ${payload.format.toUpperCase()} Report`,
        });
        if (!saveUri) return { exported: false };

        let content: string;
        if (payload.format === "html") {
          content = exportHtmlReport(active.report, {
            responseLimitKb: this.settingsManager.settings.htmlReportResponseLimitKb,
            filter: payload.filter ?? "all",
          });
        } else if (payload.format === "json") {
          content = exportJsonReport(active.report, { filter: payload.filter ?? "all" });
        } else if (payload.format === "csv") {
          content = exportCsvReport(active.report, { filter: payload.filter ?? "all" });
        } else {
          content = exportJunitXmlReport(active.report);
        }

        await fs.writeFile(saveUri.fsPath, content, "utf8");
        void vscode.window.showInformationMessage(
          `Exported report to ${path.basename(saveUri.fsPath)}`,
        );
        return { exported: true, filePath: saveUri.fsPath };
      }

      case "cookies/list": {
        return { cookies: this.cookieJar.getAll() };
      }

      case "cookies/delete": {
        if (payload.clearAll) {
          this.cookieJar.clearAll();
        } else if (payload.cookieId) {
          this.cookieJar.deleteCookieById(payload.cookieId);
        } else if (payload.domain) {
          this.cookieJar.deleteCookiesForDomain(payload.domain);
        }
        const cookies = this.cookieJar.getAll();
        await this.repo.saveCookies(cookies);
        this.broadcastCookiesUpdated();
        return { cookies };
      }

      case "codegen/snippet": {
        const req = payload.request;
        const { collection, foldersOuterToInner } = this.repo.getAncestryForRequest(req);
        const baseUrl = resolveInheritedBaseUrl(collection, foldersOuterToInner);
        const authAncestors = buildAuthAncestors(collection, foldersOuterToInner);
        const effectiveAuth = resolveEffectiveAuth(req.auth, authAncestors).auth;

        const ancestorHeaders: Array<{ name: string; value: string }> = [
          ...this.settingsManager.settings.defaultHeaders,
        ];
        if (collection) {
          for (const h of collection.settings.headers) {
            if (h.enabled && h.name.trim()) ancestorHeaders.push({ name: h.name, value: h.value });
          }
        }
        for (const folder of foldersOuterToInner) {
          for (const h of folder.settings.headers) {
            if (h.enabled && h.name.trim()) ancestorHeaders.push({ name: h.name, value: h.value });
          }
        }

        let interpolateFn: ((text: string) => string) | undefined;
        if (payload.resolveVariables !== false) {
          const varMap = buildVariableMap({
            collectionVars: collection?.variables,
            localEnv: this.repo.getLocalEnvironment(),
            activeEnv: this.repo.getActiveEnvironment(),
            globalEnv: this.repo.getGlobalEnvironment(),
            localOverridesActive: this.settingsManager.settings.localOverridesActive,
          });
          interpolateFn = (text: string) =>
            interpolateString(text, varMap, {
              requestName: req.name,
              collectionName: collection?.name,
              workspaceRoot: this.getWorkspaceRoot(),
            }).value;
        }

        const targetId = payload.targetId as CodegenTargetId;
        const targetMeta = CODEGEN_TARGETS.find((t) => t.id === targetId);
        const snippet = generateCodeSnippet(req, targetId, {
          baseUrl,
          inheritedHeaders: ancestorHeaders,
          resolvedAuth: effectiveAuth,
          interpolate: interpolateFn,
          autoContentType: this.settingsManager.settings.autoContentType,
          indentSize: this.settingsManager.settings.editorIndentSize,
          followRedirects: this.settingsManager.settings.followRedirects,
        });
        return {
          snippet,
          languageId: targetMeta?.editorLanguageId ?? "plaintext",
        };
      }

      case "codegen/types": {
        const langId = payload.language as TypeGenLanguageId;
        const langMeta = TYPEGEN_LANGUAGES.find((l) => l.id === langId);
        const code = generateTypesFromJson(payload.json, langId, payload.rootName || "Root");
        return {
          code,
          languageId: langMeta?.editorLanguageId ?? "plaintext",
        };
      }

      case "graphql/format": {
        const formatted = formatGraphqlQuery(
          payload.query,
          payload.indentSize ?? this.settingsManager.settings.editorIndentSize,
        );
        return { formatted };
      }

      case "interop/importCurl": {
        const parsed = parseCurlCommand(payload.curlCommand);
        const { warnings, insecure: _insecure, ...req } = parsed;
        if (payload.mode === "newTab") {
          this.openRequestPanel(req, {
            isPersisted: false,
            openInNewTab: true,
            autoRun: this.settingsManager.fullSettings.autoRunImportedCurl,
          });
        }
        return { request: req, warnings };
      }

      case "auth/oauth2GetToken": {
        const colId = payload.collectionId ?? managed.requestData?.collectionId ?? null;
        const collection = colId ? this.repo.getCollection(colId) : null;
        const varMap = buildVariableMap({
          collectionVars: collection?.variables,
          localEnv: this.repo.getLocalEnvironment(),
          activeEnv: this.repo.getActiveEnvironment(),
          globalEnv: this.repo.getGlobalEnvironment(),
          localOverridesActive: this.settingsManager.settings.localOverridesActive,
        });
        const token = await acquireOAuth2Token({
          ownerId: payload.ownerId,
          config: payload.auth,
          environmentId: this.repo.getActiveEnvironmentId(),
          saveTokenPerEnvironment: this.settingsManager.fullSettings.saveTokenPerEnvironment,
          tokenStore: this.oauth2TokenStore,
          logger: this.logger,
          interpolate: (text) =>
            interpolateString(text, varMap, { workspaceRoot: this.getWorkspaceRoot() }).value,
        });
        return {
          accessToken: token.accessToken,
          tokenType: token.tokenType,
          expiresAt: token.expiresAt,
          scope: token.scope,
          hasRefreshToken: Boolean(token.refreshToken),
        };
      }

      case "auth/oauth2ClearToken": {
        await this.oauth2TokenStore.deleteToken({
          ownerId: payload.ownerId,
          environmentId: this.repo.getActiveEnvironmentId(),
          saveTokenPerEnvironment: this.settingsManager.fullSettings.saveTokenPerEnvironment,
        });
        this.logger.info(`Cleared cached OAuth 2.0 token (owner: ${payload.ownerId}).`);
        return { cleared: true };
      }

      case "auth/oauth2GetStatus": {
        const token = await this.oauth2TokenStore.getToken({
          ownerId: payload.ownerId,
          environmentId: this.repo.getActiveEnvironmentId(),
          saveTokenPerEnvironment: this.settingsManager.fullSettings.saveTokenPerEnvironment,
        });
        return {
          hasToken: Boolean(token),
          expired: token ? this.oauth2TokenStore.isTokenExpired(token) : undefined,
          expiresAt: token?.expiresAt,
          scope: token?.scope,
        };
      }

      case "editor/openContent": {
        const doc = await vscode.workspace.openTextDocument({
          content: payload.content,
          language: payload.languageId || "plaintext",
        });
        await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
        return { opened: true };
      }

      case "env/reloadLinked": {
        const updated = await this.repo.reloadLinkedEnvFile(payload.environmentId);
        if (!updated) {
          throw new Error("Environment has no linked .env file.");
        }
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();
        return updated;
      }

      case "env/unlinkFile": {
        const env = this.repo.getEnvironment(payload.environmentId);
        if (!env) throw new Error(`Environment not found: ${payload.environmentId}`);
        const { linkedEnvFilePath: _removed, ...rest } = env;
        const saved = await this.repo.saveEnvironment(rest);
        this.callbacks.onLinkedEnvWatchersChanged?.();
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();
        return saved;
      }
    }
  }

  private createVariableMutationCallbacks(
    collectionId: EntityId | null,
    environmentOverrideId?: EntityId | null,
  ): VariableMutationCallbacks {
    const resolveTargetEnv = (scope: VariableScope): Environment | null => {
      if (scope === "global") return this.repo.getGlobalEnvironment();
      if (scope === "local") return this.repo.getLocalEnvironment();
      if (scope === "active") {
        if (environmentOverrideId) {
          return this.repo.getEnvironment(environmentOverrideId) ?? this.repo.getActiveEnvironment();
        }
        return this.repo.getActiveEnvironment() ?? this.repo.getLocalEnvironment();
      }
      return null;
    };

    return {
      setVariable: async (name: string, value: string, scope: VariableScope) => {
        if (scope === "collection" && collectionId) {
          const col = this.repo.getCollection(collectionId);
          if (!col) return;
          const existing = col.variables.find((v) => v.name === name);
          if (existing) {
            existing.value = value;
            existing.enabled = true;
          } else {
            col.variables.push(createEnvironmentVariable(name, value, true, false));
          }
          await this.repo.saveCollection(col);
          this.callbacks.onCollectionsChanged();
          return;
        }

        const env = resolveTargetEnv(scope);
        if (!env) return;
        const existing = env.variables.find((v) => v.name === name);
        if (existing) {
          existing.value = value;
          existing.enabled = true;
        } else {
          env.variables.push(createEnvironmentVariable(name, value, true, false));
        }
        await this.repo.saveEnvironment(env);
        this.callbacks.onEnvironmentsChanged();
      },
      unsetVariable: async (name: string, scope: VariableScope) => {
        if (scope === "collection" && collectionId) {
          const col = this.repo.getCollection(collectionId);
          if (!col) return;
          col.variables = col.variables.filter((v) => v.name !== name);
          await this.repo.saveCollection(col);
          this.callbacks.onCollectionsChanged();
          return;
        }
        const env = resolveTargetEnv(scope);
        if (!env) return;
        env.variables = env.variables.filter((v) => v.name !== name);
        await this.repo.saveEnvironment(env);
        this.callbacks.onEnvironmentsChanged();
      },
    };
  }

  async saveRequestInteractive(
    managed: ManagedPanel,
    request: HttpRequest,
  ): Promise<{ saved: boolean; request: HttpRequest }> {
    let targetReq = structuredClone(request);

    if (!targetReq.collectionId) {
      const collections = this.repo.getCollections();
      let chosenCollectionId: EntityId | undefined;

      if (collections.length === 0) {
        const colName = await vscode.window.showInputBox({
          prompt: "No collections exist yet. Enter a name for a new Collection",
          value: "My Collection",
        });
        if (!colName) {
          return { saved: false, request: targetReq };
        }
        const created = await this.repo.createCollection(colName);
        chosenCollectionId = created.id;
      } else {
        const picked = await vscode.window.showQuickPick(
          [
            ...collections.map((c) => ({ label: c.name, collectionId: c.id })),
            { label: "$(add) Create New Collection...", collectionId: "__NEW__" },
          ],
          { placeHolder: "Select a Collection to save this request" },
        );
        if (!picked) {
          return { saved: false, request: targetReq };
        }
        if (picked.collectionId === "__NEW__") {
          const colName = await vscode.window.showInputBox({
            prompt: "New Collection Name",
            value: "My Collection",
          });
          if (!colName) return { saved: false, request: targetReq };
          const created = await this.repo.createCollection(colName);
          chosenCollectionId = created.id;
        } else {
          chosenCollectionId = picked.collectionId;
        }
      }

      const defaultName =
        targetReq.name && targetReq.name !== "New Request"
          ? targetReq.name
          : targetReq.url || "New Request";
      const reqName = await vscode.window.showInputBox({
        prompt: "Request Name",
        value: defaultName,
      });
      if (!reqName) {
        return { saved: false, request: targetReq };
      }

      targetReq = {
        ...targetReq,
        collectionId: chosenCollectionId,
        folderId: null,
        name: reqName.trim(),
      };
    }

    const saved = await this.repo.saveRequest(targetReq);
    managed.requestData = structuredClone(saved);
    managed.isPersisted = true;
    managed.isDirty = false;
    this.updateRequestTabChrome(managed);
    this.callbacks.onCollectionsChanged();

    const inherit = this.computeInheritanceInfo(saved);
    this.postEvent(managed.panel.webview, {
      type: "state/inheritanceChanged",
      inheritedBaseUrl: inherit.inheritedBaseUrl,
      inheritedAuth: inherit.inheritedAuth,
      inheritedHeaders: inherit.inheritedHeaders,
    });
    return { saved: true, request: saved };
  }

  async executeAndPushToPanel(
    managed: ManagedPanel,
    request: HttpRequest,
    environmentOverrideId?: EntityId | null,
  ): Promise<ExecutionResult> {
    const settings = this.settingsManager.settings;
    const fullSettings = this.settingsManager.fullSettings;
    const excludeProxyHosts = parseExcludeProxyHosts(fullSettings.networkExcludeProxyHosts);
    const resolveRequestById = (targetId: string) => {
      const targetReq = this.repo.getRequest(targetId) ?? this.repo.findRequestByIdOrName(targetId);
      if (!targetReq) return null;
      const anc = this.repo.getAncestryForRequest(targetReq);
      return {
        request: targetReq,
        collection: anc.collection,
        foldersOuterToInner: anc.foldersOuterToInner,
      };
    };

    // Auto-save dirty collection requests on Send when setting enabled
    if (settings.saveRequestOnSend && request.collectionId && managed.isPersisted) {
      const saved = await this.repo.saveRequest(request);
      managed.requestData = structuredClone(saved);
      managed.isDirty = false;
      this.updateRequestTabChrome(managed);
      this.callbacks.onCollectionsChanged();
    } else {
      managed.requestData = structuredClone(request);
      this.updateRequestTabChrome(managed);
    }

    const executionId = generateId();
    const controller = new AbortController();
    this.activeControllers.set(executionId, controller);
    this.postEvent(managed.panel.webview, {
      type: "request/executionStarted",
      executionId,
    });

    const { collection, foldersOuterToInner } = this.repo.getAncestryForRequest(request);
    const activeEnv =
      environmentOverrideId !== undefined
        ? environmentOverrideId
          ? (this.repo.getEnvironment(environmentOverrideId) ?? null)
          : null
        : collection?.settings.defaultEnvironmentId
          ? (this.repo.getEnvironment(collection.settings.defaultEnvironmentId) ??
            this.repo.getActiveEnvironment())
          : this.repo.getActiveEnvironment();

    this.logger.info(`Sending ${request.method} ${request.url}`);

    try {
      const varCallbacks = this.createVariableMutationCallbacks(
        request.collectionId,
        environmentOverrideId,
      );
      const { result, rawBodyBuffer, cookiesChanged, variablesChanged } =
        await executeHttpRequest({
          request,
          collection,
          foldersOuterToInner,
          localEnv: this.repo.getLocalEnvironment(),
          activeEnv,
          globalEnv: this.repo.getGlobalEnvironment(),
          settings,
          workspaceRoot: this.getWorkspaceRoot(),
          signal: controller.signal,
          executionId,
          cookieJar: this.cookieJar,
          variableCallbacks: varCallbacks,
          httpVersion: fullSettings.httpVersion,
          proxyUrl: fullSettings.httpProxyUrl || undefined,
          excludeProxyHosts,
          proxyStrictSSL: fullSettings.httpProxyStrictSSL,
          workspaceCertificates: fullSettings.workspaceCertificates,
          userCertificates: fullSettings.userCertificates,
          oauth2TokenStore: this.oauth2TokenStore,
          saveTokenPerEnvironment: fullSettings.saveTokenPerEnvironment,
          collectionChains: collection?.settings.scripts.chainedRequests,
          folderChains: foldersOuterToInner.map(
            (f) => f.settings.scripts.chainedRequests ?? [],
          ),
          requestChains: request.scripts.chainedRequests,
          resolveRequestById,
          onRunRequest: async (idOrName) => {
            const subReq = this.repo.findRequestByIdOrName(idOrName);
            if (!subReq) {
              throw new Error(`tupa.runRequest(): request "${idOrName}" not found.`);
            }
            const subAnc = this.repo.getAncestryForRequest(subReq);
            const subOut = await executeHttpRequest({
              request: subReq,
              collection: subAnc.collection,
              foldersOuterToInner: subAnc.foldersOuterToInner,
              localEnv: this.repo.getLocalEnvironment(),
              activeEnv,
              globalEnv: this.repo.getGlobalEnvironment(),
              settings,
              workspaceRoot: this.getWorkspaceRoot(),
              signal: controller.signal,
              cookieJar: this.cookieJar,
              variableCallbacks: varCallbacks,
              httpVersion: fullSettings.httpVersion,
              proxyUrl: fullSettings.httpProxyUrl || undefined,
              excludeProxyHosts,
              proxyStrictSSL: fullSettings.httpProxyStrictSSL,
              workspaceCertificates: fullSettings.workspaceCertificates,
              userCertificates: fullSettings.userCertificates,
              oauth2TokenStore: this.oauth2TokenStore,
              saveTokenPerEnvironment: fullSettings.saveTokenPerEnvironment,
              resolveRequestById,
            });
            return subOut.result;
          },
        });

      if (cookiesChanged) {
        await this.repo.saveCookies(this.cookieJar.getAll());
        this.broadcastCookiesUpdated();
      }

      if (variablesChanged) {
        this.callbacks.onEnvironmentsChanged();
        this.broadcastEnvironmentsChanged();
      }

      this.cacheExecution(executionId, result, rawBodyBuffer);
      managed.lastExecution = result;
      this.lastExecutedRequest = structuredClone(request);

      if (result.response) {
        this.logger.info(
          `Completed ${result.resolvedMethod} ${result.resolvedUrl} -> ${result.response.status} ${result.response.statusText} (${result.response.timing.totalMs} ms, ${result.response.bodySizeBytes} B)`,
        );
      } else if (result.error) {
        this.logger.error(
          `Failed ${result.resolvedMethod} ${result.resolvedUrl}: [${result.error.code}] ${result.error.message}`,
        );
      }

      // Record History for ad-hoc requests (or all requests if setting enabled)
      if (!request.collectionId || settings.includeCollectionRunsInHistory) {
        const historyEntry: HistoryEntry = {
          id: generateId(),
          executedAt: result.executedAt,
          sourceCollectionId: request.collectionId,
          sourceRequestId: request.collectionId ? request.id : null,
          requestSnapshot: structuredClone(request),
          status: result.response?.status,
          statusText: result.response?.statusText,
          durationMs: result.response?.timing.totalMs,
          errorMessage: result.error?.message,
        };
        await this.repo.addHistoryEntry(historyEntry, settings.historyMaxEntries);
        this.callbacks.onHistoryChanged();
      }

      this.postEvent(managed.panel.webview, {
        type: "request/executionCompleted",
        result,
      });

      return result;
    } finally {
      this.activeControllers.delete(executionId);
    }
  }

  private cacheExecution(
    executionId: EntityId,
    result: ExecutionResult,
    rawBuffer: Buffer,
  ): void {
    this.executionCache.set(executionId, { result, rawBuffer });
    if (this.executionCache.size > MAX_CACHED_EXECUTIONS) {
      const oldestKey = this.executionCache.keys().next().value;
      if (oldestKey) {
        this.executionCache.delete(oldestKey);
      }
    }
  }

  // ---- Broadcast Updates to Open Webviews ----

  broadcastSettingsChanged(settings = this.settingsManager.settings): void {
    for (const managed of this.panels.values()) {
      this.postEvent(managed.panel.webview, {
        type: "state/settingsChanged",
        settings,
      });
    }
  }

  broadcastEnvironmentsChanged(): void {
    const environments = this.repo.getEnvironments();
    const activeEnvironmentId = this.repo.getActiveEnvironmentId();

    for (const managed of this.panels.values()) {
      const colId =
        managed.panelType === "request" ? (managed.requestData?.collectionId ?? null) : null;
      this.postEvent(managed.panel.webview, {
        type: "state/environmentsChanged",
        environments,
        activeEnvironmentId,
        resolvedPreviewMap: this.buildResolvedPreviewForRequest(colId),
      });
    }
  }

  notifyEntityUpdated(
    kind: "request" | "collection" | "folder" | "environment",
    entity: HttpRequest | Collection | Folder | Environment,
  ): void {
    for (const managed of this.panels.values()) {
      if (kind === "request" && managed.panelType === "request" && managed.entityId === entity.id) {
        const req = entity as HttpRequest;
        managed.requestData = structuredClone(req);
        this.updateRequestTabChrome(managed);
        this.postEvent(managed.panel.webview, {
          type: "state/entityUpdated",
          kind,
          entity,
        });
      } else if (
        kind === "environment" &&
        managed.panelType === "environment" &&
        managed.entityId === entity.id
      ) {
        managed.panel.title = `Env: ${truncateTitle(entity.name, 28)}`;
        this.postEvent(managed.panel.webview, {
          type: "state/entityUpdated",
          kind,
          entity,
        });
      } else if (
        (kind === "collection" || kind === "folder") &&
        managed.panelType === "settings" &&
        managed.entityId === entity.id
      ) {
        managed.panel.title = `${kind === "collection" ? "Collection" : "Folder"}: ${truncateTitle(entity.name, 24)}`;
        this.postEvent(managed.panel.webview, {
          type: "state/entityUpdated",
          kind,
          entity,
        });
      }
    }
  }

  notifyEntityDeleted(
    kind: "request" | "collection" | "folder" | "environment",
    id: EntityId,
  ): void {
    for (const managed of Array.from(this.panels.values())) {
      if (managed.entityId === id) {
        this.postEvent(managed.panel.webview, {
          type: "state/entityDeleted",
          kind,
          id,
        });
        if (kind !== "request") {
          managed.panel.dispose();
        } else {
          managed.isPersisted = false;
          if (managed.requestData) {
            managed.requestData.collectionId = null;
            managed.requestData.folderId = null;
          }
        }
      }
    }
  }

  broadcastInheritanceForCollection(collectionId: EntityId): void {
    for (const managed of this.panels.values()) {
      if (
        managed.panelType === "request" &&
        managed.requestData &&
        managed.requestData.collectionId === collectionId
      ) {
        const inherit = this.computeInheritanceInfo(managed.requestData);
        this.postEvent(managed.panel.webview, {
          type: "state/inheritanceChanged",
          inheritedBaseUrl: inherit.inheritedBaseUrl,
          inheritedAuth: inherit.inheritedAuth,
          inheritedHeaders: inherit.inheritedHeaders,
        });
      }
    }
  }

  broadcastCookiesUpdated(): void {
    const cookies = this.cookieJar.getAll();
    for (const managed of this.panels.values()) {
      if (managed.panelType === "cookies") {
        this.postEvent(managed.panel.webview, {
          type: "cookies/updated",
          cookies,
        });
      }
    }
  }

  dispose(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
    for (const run of this.runs.values()) {
      run.controller.abort();
    }
    this.runs.clear();
    for (const managed of Array.from(this.panels.values())) {
      managed.panel.dispose();
    }
    this.panels.clear();
    this.executionCache.clear();
  }
}
