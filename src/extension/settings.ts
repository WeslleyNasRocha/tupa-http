import * as vscode from "vscode";
import type { ClientCertificateConfig } from "../core/http/mtls";
import { DEFAULT_SETTINGS, STANDARD_HTTP_METHODS } from "../shared/constants";
import type { ExtensionSettings } from "../shared/models";

export interface ExtendedExtensionSettings extends ExtensionSettings {
  autoRunImportedCurl: boolean;
  restoreTabs: boolean;
  saveTokenPerEnvironment: boolean;
  activeEnvironmentPersistence: "workspaceState" | "file";
  storageSaveToWorkspace: boolean;
  storageWorkspaceRelativePath: string;
  storageCustomLocation: string;
  storageMultiRootWorkspaceName: string;
  storageJsonFileIndentSize: 2 | 4;
  storageFreezeModifiedTimestamps: boolean;
  storageEncryptSecrets: boolean;
  networkExcludeProxyHosts: string;
  networkCertificates: ClientCertificateConfig[];
  workspaceCertificates: ClientCertificateConfig[];
  userCertificates: ClientCertificateConfig[];
  httpProxyUrl: string;
  httpProxyStrictSSL: boolean;
}

function parseCustomMethods(raw: string): string[] {
  const stdSet = new Set<string>(STANDARD_HTTP_METHODS);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const part of raw.split(",")) {
    const method = part.trim().toUpperCase();
    if (!method || stdSet.has(method) || seen.has(method)) continue;
    seen.add(method);
    out.push(method);
  }
  return out;
}

function parseCertificateList(raw: unknown): ClientCertificateConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: ClientCertificateConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const host = typeof rec.host === "string" ? rec.host.trim() : "";
    if (!host) continue;
    out.push({
      host,
      ...(typeof rec.certPath === "string" && rec.certPath.trim()
        ? { certPath: rec.certPath.trim() }
        : {}),
      ...(typeof rec.keyPath === "string" && rec.keyPath.trim()
        ? { keyPath: rec.keyPath.trim() }
        : {}),
      ...(typeof rec.caPath === "string" && rec.caPath.trim()
        ? { caPath: rec.caPath.trim() }
        : {}),
      ...(typeof rec.pfxPath === "string" && rec.pfxPath.trim()
        ? { pfxPath: rec.pfxPath.trim() }
        : {}),
      ...(typeof rec.passphrase === "string" ? { passphrase: rec.passphrase } : {}),
      ...(typeof rec.enabled === "boolean" ? { enabled: rec.enabled } : {}),
    });
  }
  return out;
}

export function readExtendedExtensionSettings(): ExtendedExtensionSettings {
  const cfg = vscode.workspace.getConfiguration("tupaHttp");
  const httpCfg = vscode.workspace.getConfiguration("http");

  const rawHeaders = cfg.get<Array<{ name?: unknown; value?: unknown }>>(
    "defaultHeaders",
    DEFAULT_SETTINGS.defaultHeaders,
  );
  const defaultHeaders = Array.isArray(rawHeaders)
    ? rawHeaders
        .filter((h) => typeof h?.name === "string" && h.name.trim().length > 0)
        .map((h) => ({
          name: String(h.name).trim(),
          value: typeof h.value === "string" ? h.value : "",
        }))
    : DEFAULT_SETTINGS.defaultHeaders;

  const indentRaw = cfg.get<number>("editorIndentSize", DEFAULT_SETTINGS.editorIndentSize);
  const editorIndentSize: 2 | 4 = indentRaw === 4 ? 4 : 2;

  const storageIndentRaw = cfg.get<number>("storage.jsonFileIndentSize", 2);
  const storageJsonFileIndentSize: 2 | 4 = storageIndentRaw === 4 ? 4 : 2;

  const layoutRaw = cfg.get<string>("requestLayout", DEFAULT_SETTINGS.requestLayout);
  const requestLayout: "horizontal" | "vertical" =
    layoutRaw === "vertical" ? "vertical" : "horizontal";

  const sidebarRaw = cfg.get<string>("sidebar.layout", DEFAULT_SETTINGS.sidebarLayout);
  const sidebarLayout: "standard" | "compact" =
    sidebarRaw === "compact" ? "compact" : "standard";

  const httpVerRaw = cfg.get<string>("httpVersion", DEFAULT_SETTINGS.httpVersion);
  const httpVersion: "HTTP/1.1" | "HTTP/2" =
    httpVerRaw === "HTTP/2" ? "HTTP/2" : "HTTP/1.1";

  const logRaw = cfg.get<string>("logging.level", DEFAULT_SETTINGS.loggingLevel);
  const loggingLevel: "basic" | "verbose" = logRaw === "verbose" ? "verbose" : "basic";

  const persistRaw = cfg.get<string>("activeEnvironmentPersistence", "workspaceState");
  const activeEnvironmentPersistence: "workspaceState" | "file" =
    persistRaw === "file" ? "file" : "workspaceState";

  // Inspect workspace vs user mTLS certificates so workspace certs take precedence cleanly
  const certInspect = cfg.inspect<unknown>("network.certificates");
  const workspaceCertificates = parseCertificateList(
    certInspect?.workspaceFolderValue ?? certInspect?.workspaceValue,
  );
  const userCertificates = parseCertificateList(certInspect?.globalValue);
  const mergedCertificates = parseCertificateList(cfg.get<unknown>("network.certificates", []));

  const proxyUrl = (
    httpCfg.get<string>("proxy", "") ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ""
  ).trim();

  const proxyStrictSSL = httpCfg.get<boolean>("proxyStrictSSL", true);

  return {
    defaultUrl: cfg.get<string>("defaultUrl", DEFAULT_SETTINGS.defaultUrl),
    customMethods: parseCustomMethods(cfg.get<string>("customMethods", "")),
    defaultHeaders,
    autoContentType: cfg.get<boolean>("autoContentType", DEFAULT_SETTINGS.autoContentType),
    httpVersion,
    followRedirects: cfg.get<boolean>("followRedirects", DEFAULT_SETTINGS.followRedirects),
    requestTimeoutMs: Math.max(
      0,
      cfg.get<number>("requestTimeoutMs", DEFAULT_SETTINGS.requestTimeoutMs),
    ),
    saveRequestOnSend: cfg.get<boolean>(
      "saveRequestOnSend",
      DEFAULT_SETTINGS.saveRequestOnSend,
    ),
    deleteWithoutPrompt: cfg.get<boolean>(
      "deleteWithoutPrompt",
      DEFAULT_SETTINGS.deleteWithoutPrompt,
    ),
    requestLayout,
    editorFontSize: Math.max(
      0,
      cfg.get<number>("editorFontSize", DEFAULT_SETTINGS.editorFontSize),
    ),
    editorIndentSize,
    editorVariableHighlight: cfg.get<boolean>(
      "editorVariableHighlight",
      DEFAULT_SETTINGS.editorVariableHighlight,
    ),
    testValueColumnWidth: Math.max(
      10,
      Math.min(50, cfg.get<number>("testValueColumnWidth", DEFAULT_SETTINGS.testValueColumnWidth)),
    ),
    responseDisplayLimitMb: cfg.get<number>(
      "responseDisplayLimitMb",
      DEFAULT_SETTINGS.responseDisplayLimitMb,
    ),
    htmlReportResponseLimitKb: cfg.get<number>(
      "htmlReportResponseLimitKb",
      DEFAULT_SETTINGS.htmlReportResponseLimitKb,
    ),
    localOverridesActive: cfg.get<boolean>(
      "env.localOverridesActive",
      DEFAULT_SETTINGS.localOverridesActive,
    ),
    sidebarLayout,
    includeCollectionRunsInHistory: cfg.get<boolean>(
      "history.includeCollectionRuns",
      DEFAULT_SETTINGS.includeCollectionRunsInHistory,
    ),
    historyMaxEntries: Math.max(
      10,
      Math.min(1000, cfg.get<number>("history.maxEntries", DEFAULT_SETTINGS.historyMaxEntries)),
    ),
    rejectUnauthorized: cfg.get<boolean>(
      "network.rejectUnauthorized",
      DEFAULT_SETTINGS.rejectUnauthorized,
    ),
    loggingLevel,
    autoRunImportedCurl: cfg.get<boolean>("autoRunImportedCurl", false),
    restoreTabs: cfg.get<boolean>("restoreTabs", false),
    saveTokenPerEnvironment: cfg.get<boolean>("saveTokenPerEnvironment", false),
    activeEnvironmentPersistence,
    storageSaveToWorkspace: cfg.get<boolean>("storage.saveToWorkspace", false),
    storageWorkspaceRelativePath: cfg.get<string>("storage.workspaceRelativePath", "").trim(),
    storageCustomLocation: cfg.get<string>("storage.customLocation", "").trim(),
    storageMultiRootWorkspaceName: cfg.get<string>("storage.multiRootWorkspaceName", "").trim(),
    storageJsonFileIndentSize,
    storageFreezeModifiedTimestamps: cfg.get<boolean>("storage.freezeModifiedTimestamps", false),
    storageEncryptSecrets: cfg.get<boolean>("storage.encryptSecrets", false),
    networkExcludeProxyHosts: cfg.get<string>("network.excludeProxyHosts", "").trim(),
    networkCertificates: mergedCertificates,
    workspaceCertificates,
    userCertificates,
    httpProxyUrl: proxyUrl,
    httpProxyStrictSSL: proxyStrictSSL,
  };
}

export function readExtensionSettings(): ExtensionSettings {
  return stripExtendedSettings(readExtendedExtensionSettings());
}

export function stripExtendedSettings(full: ExtendedExtensionSettings): ExtensionSettings {
  return {
    defaultUrl: full.defaultUrl,
    customMethods: full.customMethods,
    defaultHeaders: full.defaultHeaders,
    autoContentType: full.autoContentType,
    httpVersion: full.httpVersion,
    followRedirects: full.followRedirects,
    requestTimeoutMs: full.requestTimeoutMs,
    saveRequestOnSend: full.saveRequestOnSend,
    deleteWithoutPrompt: full.deleteWithoutPrompt,
    requestLayout: full.requestLayout,
    editorFontSize: full.editorFontSize,
    editorIndentSize: full.editorIndentSize,
    editorVariableHighlight: full.editorVariableHighlight,
    testValueColumnWidth: full.testValueColumnWidth,
    responseDisplayLimitMb: full.responseDisplayLimitMb,
    htmlReportResponseLimitKb: full.htmlReportResponseLimitKb,
    localOverridesActive: full.localOverridesActive,
    sidebarLayout: full.sidebarLayout,
    includeCollectionRunsInHistory: full.includeCollectionRunsInHistory,
    historyMaxEntries: full.historyMaxEntries,
    rejectUnauthorized: full.rejectUnauthorized,
    loggingLevel: full.loggingLevel,
  };
}

export class SettingsManager implements vscode.Disposable {
  private current: ExtendedExtensionSettings;
  private readonly emitter = new vscode.EventEmitter<ExtendedExtensionSettings>();
  readonly onDidChange = this.emitter.event;
  private readonly watcher: vscode.Disposable;

  constructor() {
    this.current = readExtendedExtensionSettings();
    this.watcher = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("tupaHttp") || e.affectsConfiguration("http")) {
        this.current = readExtendedExtensionSettings();
        this.emitter.fire(this.current);
      }
    });
  }

  get settings(): ExtensionSettings {
    return stripExtendedSettings(this.current);
  }

  get fullSettings(): ExtendedExtensionSettings {
    return this.current;
  }

  async updateRequestLayout(layout: "horizontal" | "vertical"): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("tupaHttp");
    await cfg.update("requestLayout", layout, vscode.ConfigurationTarget.Global);
  }

  async updateMultiRootWorkspaceName(folderName: string): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("tupaHttp");
    const target = vscode.workspace.workspaceFolders?.length
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await cfg.update("storage.multiRootWorkspaceName", folderName, target);
  }

  dispose(): void {
    this.watcher.dispose();
    this.emitter.dispose();
  }
}
