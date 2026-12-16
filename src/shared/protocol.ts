import type {
  AuthConfig,
  ChainedRequestRule,
  Collection,
  CollectionRunConfig,
  CollectionRunReport,
  EntityId,
  Environment,
  ExecutionResult,
  ExtensionSettings,
  Folder,
  HttpRequest,
  InheritedAuthSummary,
  InheritedHeaderPreview,
  RequestRunSummary,
  ResolvedVariablePreview,
  StoredCookie,
} from "./models";

export type PanelType = "request" | "environment" | "settings" | "runner" | "cookies";

export interface RpcRequestEnvelope<T extends WebviewToHostPayload = WebviewToHostPayload> {
  kind: "rpc-request";
  correlationId: string;
  payload: T;
}

export interface RpcResponseEnvelope<T = unknown> {
  kind: "rpc-response";
  correlationId: string;
  ok: true;
  data: T;
}

export interface RpcErrorEnvelope {
  kind: "rpc-response";
  correlationId: string;
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export interface HostEventEnvelope<T extends HostEventPayload = HostEventPayload> {
  kind: "host-event";
  payload: T;
}

export type AnyHostToWebviewMessage =
  | RpcResponseEnvelope
  | RpcErrorEnvelope
  | HostEventEnvelope;

export type WebviewToHostPayload =
  | { type: "webview/ready"; panelType: PanelType; entityId?: EntityId }
  | { type: "request/send"; request: HttpRequest; environmentId?: EntityId | null }
  | { type: "request/cancel"; executionId: EntityId }
  | { type: "request/save"; request: HttpRequest }
  | { type: "request/dirtyChanged"; isDirty: boolean; method: string; name: string }
  | { type: "request/openNewFromUrl"; url: string }
  | { type: "request/openRequestById"; requestId: EntityId }
  | { type: "request/openSettings"; kind: "collection" | "folder"; entityId: EntityId }
  | {
      type: "request/pickFile";
      allowMultiple?: boolean;
      filters?: Record<string, string[]>;
    }
  | { type: "response/saveToFile"; executionId: EntityId }
  | { type: "response/openInEditor"; executionId: EntityId }
  | { type: "response/forceLoadFull"; executionId: EntityId }
  | { type: "env/save"; environment: Environment }
  | { type: "env/setActive"; environmentId: EntityId | null }
  | { type: "env/openQuickPick" }
  | { type: "settings/saveEntity"; kind: "collection" | "folder"; entity: Collection | Folder }
  | { type: "runner/start"; config: CollectionRunConfig }
  | { type: "runner/stop"; runId: EntityId }
  | { type: "runner/rerunSingle"; runId: EntityId; requestId: EntityId; iteration: number }
  | {
      type: "runner/exportReport";
      runId: EntityId;
      format: "html" | "json" | "csv" | "junit";
      filter?: "all" | "failed";
    }
  | { type: "runner/previewDataFile"; filePath: string }
  | { type: "cookies/list" }
  | { type: "cookies/delete"; cookieId?: EntityId; domain?: string; clearAll?: boolean }
  | { type: "ui/copyToClipboard"; text: string }
  | { type: "ui/updateLayout"; layout: "horizontal" | "vertical" }
  | {
      type: "codegen/snippet";
      request: HttpRequest;
      targetId: string;
      resolveVariables?: boolean;
    }
  | {
      type: "codegen/types";
      json: string;
      language: string;
      rootName: string;
    }
  | {
      type: "graphql/format";
      query: string;
      indentSize?: number;
    }
  | {
      type: "interop/importCurl";
      curlCommand: string;
      mode?: "update" | "newTab";
    }
  | {
      type: "auth/oauth2GetToken";
      ownerId: EntityId;
      auth: Extract<AuthConfig, { type: "oauth2" }>;
      collectionId?: EntityId | null;
    }
  | {
      type: "auth/oauth2ClearToken";
      ownerId: EntityId;
    }
  | {
      type: "auth/oauth2GetStatus";
      ownerId: EntityId;
    }
  | {
      type: "editor/openContent";
      content: string;
      languageId: string;
      title?: string;
    }
  | {
      type: "env/reloadLinked";
      environmentId: EntityId;
    }
  | {
      type: "env/unlinkFile";
      environmentId: EntityId;
    };

export type HostEventPayload =
  | { type: "state/settingsChanged"; settings: ExtensionSettings }
  | {
      type: "state/environmentsChanged";
      environments: Environment[];
      activeEnvironmentId: EntityId | null;
      resolvedPreviewMap: Record<string, ResolvedVariablePreview>;
    }
  | {
      type: "state/entityUpdated";
      kind: "request" | "collection" | "folder" | "environment";
      entity: HttpRequest | Collection | Folder | Environment;
    }
  | {
      type: "state/entityDeleted";
      kind: "request" | "collection" | "folder" | "environment";
      id: EntityId;
    }
  | {
      type: "state/inheritanceChanged";
      inheritedBaseUrl: string;
      inheritedAuth: InheritedAuthSummary;
      inheritedHeaders: InheritedHeaderPreview[];
    }
  | { type: "request/executionStarted"; executionId: EntityId }
  | { type: "request/executionCompleted"; result: ExecutionResult }
  | {
      type: "runner/progress";
      runId: EntityId;
      completed: number;
      total: number;
      entry: RequestRunSummary;
    }
  | { type: "runner/finished"; report: CollectionRunReport }
  | { type: "cookies/updated"; cookies: StoredCookie[] }
  | { type: "command/triggerAction"; action: "send" | "save" | "changeEnv" };

export interface ChainableRequestSummary {
  id: EntityId;
  name: string;
  method: string;
  url?: string;
  collectionName?: string;
  folderPath?: string[];
}

export interface InheritedChainSummary {
  sourceLabel: string;
  rule: ChainedRequestRule;
}

export interface RequestPanelInitState {
  panelType: "request";
  request: HttpRequest;
  isPersisted: boolean;
  collectionName?: string;
  inheritedBaseUrl: string;
  inheritedAuth: InheritedAuthSummary;
  inheritedHeaders: InheritedHeaderPreview[];
  availableRequests?: ChainableRequestSummary[];
  inheritedChains?: InheritedChainSummary[];
  environments: Environment[];
  activeEnvironmentId: EntityId | null;
  resolvedPreviewMap: Record<string, ResolvedVariablePreview>;
  recentUrls: string[];
  settings: ExtensionSettings;
  lastExecution?: ExecutionResult;
}

export interface EnvironmentPanelInitState {
  panelType: "environment";
  environment: Environment;
  isActive: boolean;
  workspaceStorageEnabled?: boolean;
  encryptSecretsEnabled?: boolean;
  settings: ExtensionSettings;
}

export interface SettingsPanelInitState {
  panelType: "settings";
  kind: "collection" | "folder";
  entity: Collection | Folder;
  environments: Environment[];
  inheritedAuth: InheritedAuthSummary;
  availableRequests?: ChainableRequestSummary[];
  inheritedChains?: InheritedChainSummary[];
  settings: ExtensionSettings;
}

export interface RunnerTreeRequestItem {
  id: EntityId;
  name: string;
  method: string;
  url: string;
  collectionId: EntityId;
  collectionName: string;
  folderId: EntityId | null;
  folderPath: string[];
}

export interface RunnerPanelInitState {
  panelType: "runner";
  runId: EntityId;
  title: string;
  targetKind: "collection" | "folder" | "all";
  targetId?: EntityId;
  requests: RunnerTreeRequestItem[];
  environments: Environment[];
  activeEnvironmentId: EntityId | null;
  settings: ExtensionSettings;
}

export interface CookiePanelInitState {
  panelType: "cookies";
  cookies: StoredCookie[];
  settings: ExtensionSettings;
}

export type PanelInitState =
  | RequestPanelInitState
  | EnvironmentPanelInitState
  | SettingsPanelInitState
  | RunnerPanelInitState
  | CookiePanelInitState;
