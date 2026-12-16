# Tupã HTTP (`tupa-http`) — Data Model, Persistence & Message Protocol

This document defines the canonical TypeScript conceptual schemas (`src/shared/models.ts`), on-disk storage formats for Global and `.tupa-http/` Workspace storage, and the typed Extension Host <-> Webview RPC protocol (`src/shared/protocol.ts`).

All persisted JSON files include `schemaVersion: 1` to support deterministic future migrations.

---

## 1. Domain Schemas (`src/shared/models.ts`)

### 1.1 Primitives & Common Types

```ts
export type EntityId = string; // UUIDv4 or ULID
export type IsoTimestamp = string; // UTC ISO-8601

export type StandardHttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS";

export type HttpMethod = StandardHttpMethod | (string & {});

export interface KeyValueItem {
  id: EntityId;
  name: string;
  value: string;
  enabled: boolean;
  description?: string;
}

export interface MultipartField {
  id: EntityId;
  kind: "text" | "file";
  name: string;
  value: string; // Text value or workspace-relative/absolute file path
  contentType?: string; // Optional per-part Content-Type override
  enabled: boolean;
}
```

### 1.2 Request Body

```ts
export type RequestBody =
  | { type: "none" }
  | { type: "json"; content: string }
  | { type: "xml"; content: string }
  | { type: "text"; content: string }
  | { type: "formUrlEncoded"; fields: KeyValueItem[] }
  | { type: "multipart"; fields: MultipartField[] }
  | { type: "binary"; filePath: string; fileName?: string }
  | { type: "graphql"; query: string; variables: string };
```

> **Git-Diff Note:** When serializing long multi-line text bodies (`json`, `xml`, `text`, `graphql.query`, `docs`) to `.tupa-http/` JSON files, serializers may optionally normalize line endings to `\n` and store multi-line strings as `string[]` lines on disk (hydrated back to `\n`-joined strings in memory) so Git diffs remain line-granular.

### 1.3 Authentication Configuration

```ts
export type OAuth2GrantType =
  | "authorization_code"
  | "client_credentials"
  | "password"
  | "implicit";

export type AuthConfig =
  | { type: "inherit" }
  | { type: "none" }
  | { type: "basic"; username: string; password: string }
  | { type: "bearer"; token: string; prefix?: string } // Default prefix: "Bearer"
  | { type: "apiKey"; key: string; value: string; addTo: "header" | "query" }
  | {
      type: "oauth2";
      grantType: OAuth2GrantType;
      authUrl?: string;
      tokenUrl: string;
      callbackUrl?: string;
      clientId: string;
      clientSecret?: string;
      scope?: string;
      state?: string;
      audience?: string;
      resource?: string;
      origin?: string;
      username?: string;
      password?: string;
      usePkce?: boolean;
      pkceMethod?: "S256" | "plain";
      clientAuth: "header" | "body";
      tokenPrefix?: string; // Default: "Bearer"
      autoRefresh?: boolean;
      customParams?: KeyValueItem[];
    }
  | {
      type: "awsSigV4";
      accessKey: string;
      secretKey: string;
      sessionToken?: string;
      region: string;
      service: string;
      addAuthTo: "header" | "query";
    }
  | {
      type: "digest";
      username: string;
      password: string;
      realm?: string;
      algorithm?: "MD5" | "SHA-256";
    }
  | {
      type: "ntlm";
      username: string;
      password: string;
      domain?: string;
      workstation?: string;
    };
```

### 1.4 Assertions, Variable Extractions & Chaining

```ts
export type AssertionTarget =
  | "status"
  | "responseTime"
  | "contentLength"
  | "bodyText"
  | "jsonQuery"
  | "xmlQuery"
  | "header"
  | "cookie"
  | "jsonSchema";

export type AssertionOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "notContains"
  | "startsWith"
  | "endsWith"
  | "matchesRegex"
  | "isJson"
  | "isType"
  | "exists"
  | "notExists"
  | "isNull"
  | "notNull"
  | "isEmail"
  | "isUrl"
  | "count"
  | "includes"
  | "matchesSchema";

export interface DeclarativeAssertion {
  id: EntityId;
  enabled: boolean;
  target: AssertionTarget;
  property?: string; // JSONPath/dot path, XML path, header name, cookie name
  operator: AssertionOperator;
  expected: string; // Supports {{variable}} templates or inline JSON schema / file ref
}

export type VariableScope =
  | "active"
  | "local"
  | "global"
  | "collection"
  | "request";

export interface VariableExtraction {
  id: EntityId;
  enabled: boolean;
  source: "jsonQuery" | "xmlQuery" | "header" | "cookie" | "bodyText";
  expression: string; // Path, header/cookie name, or regex pattern
  variableName: string;
  scope: VariableScope;
  mode: "always" | "ifPresent" | "setNull";
}

export type ChainConditionOperator =
  | "*"
  | "="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "*="
  | "^="
  | "$=";

export interface ChainedRequestRule {
  id: EntityId;
  enabled: boolean;
  targetRequestId: EntityId;
  conditionVariable?: string;
  conditionOperator: ChainConditionOperator;
  conditionValue?: string;
  stopOnFail: boolean;
}

export interface RequestScripts {
  clearCookiesBeforeSend?: boolean;
  chainedRequests?: ChainedRequestRule[];
  preRequestScript?: string;
  postResponseScript?: string;
}
```

### 1.5 HTTP Request, Collection & Folder

```ts
export interface HttpRequest {
  schemaVersion: 1;
  id: EntityId;
  collectionId: EntityId | null; // null for ad-hoc / history-only requests
  folderId: EntityId | null;
  name: string;
  sortOrder: number;
  method: HttpMethod;
  url: string;
  queryParams: KeyValueItem[];
  pathParams: KeyValueItem[];
  headers: KeyValueItem[];
  auth: AuthConfig;
  body: RequestBody;
  assertions: DeclarativeAssertion[];
  extractions: VariableExtraction[];
  scripts: RequestScripts;
  docs?: string;
  options?: {
    timeoutMs?: number;
    followRedirects?: boolean;
    useCookieJar?: boolean;
  };
  createdAt: IsoTimestamp;
  updatedAt?: IsoTimestamp;
}

export interface InheritedSettings {
  baseUrl?: string;
  timeoutMs?: number;
  defaultEnvironmentId?: EntityId | null;
  auth: AuthConfig;
  headers: KeyValueItem[];
  assertions: DeclarativeAssertion[];
  extractions: VariableExtraction[];
  scripts: RequestScripts;
}

export interface Folder {
  schemaVersion: 1;
  id: EntityId;
  collectionId: EntityId;
  parentFolderId: EntityId | null;
  name: string;
  sortOrder: number;
  settings: InheritedSettings;
  docs?: string;
  createdAt: IsoTimestamp;
  updatedAt?: IsoTimestamp;
}

export interface Collection {
  schemaVersion: 1;
  id: EntityId;
  name: string;
  sortOrder: number;
  settings: InheritedSettings;
  variables: EnvironmentVariable[];
  docs?: string;
  sourceSync?: {
    kind: "openapi";
    url: string;
    lastSyncedAt: IsoTimestamp;
  };
  createdAt: IsoTimestamp;
  updatedAt?: IsoTimestamp;
}
```

### 1.6 Environments & Variables

```ts
export interface EnvironmentVariable {
  id: EntityId;
  name: string;
  value: string;
  enabled: boolean;
  secret: boolean;
  encrypted?: boolean; // True when value holds AES-256-GCM ciphertext payload
}

export type EnvironmentKind = "named" | "global" | "local";

export interface Environment {
  schemaVersion: 1;
  id: EntityId;
  name: string;
  kind: EnvironmentKind;
  sortOrder: number;
  linkedEnvFilePath?: string; // Optional relative/absolute path to .env file
  variables: EnvironmentVariable[];
  createdAt: IsoTimestamp;
  updatedAt?: IsoTimestamp;
}
```

### 1.7 Response, Execution Result, History & Cookies

```ts
export interface RequestTiming {
  dnsLookupMs?: number;
  tcpConnectMs?: number;
  tlsHandshakeMs?: number;
  firstByteMs?: number;
  contentDownloadMs?: number;
  totalMs: number;
}

export interface RedirectHop {
  status: number;
  fromUrl: string;
  toUrl: string;
  durationMs: number;
}

export interface ResponseCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: IsoTimestamp;
  maxAge?: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

export interface HttpResponse {
  status: number;
  statusText: string;
  httpVersion: string;
  headers: Array<{ name: string; value: string }>;
  cookies: ResponseCookie[];
  contentType: string;
  bodySizeBytes: number;
  wireSizeBytes?: number;
  isBinary: boolean;
  isTruncatedForDisplay: boolean;
  bodyText?: string; // UTF-8 decoded text (capped for webview transport if > display limit)
  bodyBase64Preview?: string; // Used for inline image/PDF preview
  suggestedFileName?: string; // Derived from Content-Disposition or URL
  timing: RequestTiming;
  redirects: RedirectHop[];
}

export interface AssertionResult {
  id: string;
  source: "declarative" | "script";
  label: string;
  passed: boolean;
  expected?: string;
  actual?: string;
  errorMessage?: string;
}

export interface ScriptLogEntry {
  timestamp: IsoTimestamp;
  phase: "pre" | "post" | "system";
  level: "log" | "info" | "warn" | "error";
  message: string;
}

export interface ExecutionResult {
  executionId: EntityId;
  requestId: EntityId;
  resolvedMethod: HttpMethod;
  resolvedUrl: string;
  sentHeaders: Array<{ name: string; value: string }>; // Secrets masked
  response?: HttpResponse;
  error?: {
    code: string;
    message: string;
    phase: "interpolate" | "preScript" | "auth" | "network" | "postScript";
    canceled?: boolean;
  };
  assertionResults: AssertionResult[];
  extractedVariables: Array<{
    name: string;
    scope: VariableScope;
    masked: boolean;
    valuePreview: string;
  }>;
  logs: ScriptLogEntry[];
  visualization?: {
    htmlTemplate: string;
    data: unknown;
  };
  executedAt: IsoTimestamp;
}

export interface HistoryEntry {
  id: EntityId;
  executedAt: IsoTimestamp;
  sourceCollectionId?: EntityId | null;
  sourceRequestId?: EntityId | null;
  requestSnapshot: HttpRequest;
  status?: number;
  statusText?: string;
  durationMs?: number;
  errorMessage?: string;
}

export interface StoredCookie {
  id: EntityId;
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: IsoTimestamp;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  hostOnly: boolean;
  updatedAt: IsoTimestamp;
}
```

### 1.8 Collection Runner Models

```ts
export interface CollectionRunConfig {
  runId: EntityId;
  targetKind: "collection" | "folder" | "all";
  targetId?: EntityId; // Omitted when targetKind === "all"
  environmentId?: EntityId | null;
  selectedRequestIds: EntityId[]; // Ordered list of requests not skipped
  iterations: number;
  delayMs: number;
  mode: "sequential" | "parallel";
  concurrency: number;
  stopOnFail: boolean;
  dataFilePath?: string;
}

export interface RequestRunSummary {
  iteration: number;
  collectionId: EntityId;
  collectionName: string;
  folderPath: string[];
  requestId: EntityId;
  requestName: string;
  method: HttpMethod;
  resolvedUrl: string;
  status?: number;
  durationMs: number;
  passedAssertions: number;
  failedAssertions: number;
  statusOutcome: "passed" | "failed" | "skipped" | "error";
  executionResult: ExecutionResult;
}

export interface CollectionRunReport {
  runId: EntityId;
  title: string;
  environmentName?: string;
  startedAt: IsoTimestamp;
  finishedAt: IsoTimestamp;
  totalDurationMs: number;
  canceled: boolean;
  totals: {
    requests: number;
    passed: number;
    failed: number;
    skipped: number;
    assertionsPassed: number;
    assertionsFailed: number;
  };
  entries: RequestRunSummary[];
}
```

---

## 2. On-Disk Storage Architecture

### 2.1 Global Storage Layout (Default)
Located under VS Code's `context.globalStorageUri`:

```text
<globalStorageUri>/
├── tupa.config.json               # Schema version & metadata
├── collections/
│   └── <collectionId>/
│       ├── collection.json
│       ├── folders/
│       │   └── <folderId>.json
│       └── requests/
│           └── <requestId>.json
├── environments/
│   └── <environmentId>.json
├── history.json                   # Bounded FIFO array of HistoryEntry
└── cookies.json                   # Persisted RFC 6265 cookie jar
```

### 2.2 Workspace Git-Friendly Storage Layout (`.tupa-http/`)
When `tupaHttp.storage.saveToWorkspace` is `true` (or `tupaHttp.storage.customLocation` is set):

```text
<workspaceRoot>/.tupa-http/
├── tupa.config.json               # { "schemaVersion": 1, "activeEnvironmentId"?: ... }
├── .gitignore                     # Auto-seeded suggestion ignoring local.env.json & *.local.json
├── collections/
│   └── <slug>-<shortId>/
│       ├── collection.json        # Collection metadata, shared settings, collection vars
│       ├── folders/
│       │   └── <slug>-<shortId>.json
│       └── requests/
│           └── <slug>-<shortId>.json   # One request per file -> minimal Git merge conflicts
└── environments/
    ├── <slug>-<shortId>.json      # Shared environments (Dev, Staging, Prod)
    ├── global.env.json            # Global shared environment
    └── local.env.json             # Local machine override environment (gitignored by default)
```

**Design guarantees:**
- **History and Cookies stay local:** `history.json` and `cookies.json` ALWAYS live in `globalStorageUri` (keyed by workspace hash if desired), never polluting the user's Git repository.
- **OAuth Tokens stay secret:** Cached OAuth 2.0 access/refresh tokens live in VS Code `SecretStorage`, never written to `.tupa-http/`.
- **Atomic Writes:** Every file write writes to `<target>.tmp.<pid>.<nonce>` in the same directory and performs an atomic `fs.rename` so sudden crashes never leave half-written JSON.
- **Deterministic Serialization:** Keys are written in stable canonical order with `tupaHttp.storage.jsonFileIndentSize` spaces and trailing newline `\n`.
- **Slug Collision Safety:** Filenames combine a human-readable sanitized slug with an 8-char suffix of the entity ID (e.g., `create-user-9f3a1c2b.json`) so Git diffs are easy to read while renames/duplicates never overwrite siblings.

---

## 3. Typed Extension Host <-> Webview Message Protocol (`src/shared/protocol.ts`)

All communication between Webviews and the Extension Host uses a strictly typed discriminated union over `vscode.postMessage` / `webview.onDidReceiveMessage`.

### 3.1 RPC Envelope Pattern

```ts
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
```

### 3.2 Webview -> Extension Host Commands (`WebviewToHostPayload`)

| `type` | Payload Fields | Purpose |
| --- | --- | --- |
| `webview/ready` | `{ panelType, entityId? }` | Handshake; host responds with initial hydrated panel state + settings + theme metadata |
| `request/send` | `{ request: HttpRequest, environmentId?: EntityId \| null }` | Executes request; returns `ExecutionResult` (full response kept in Host cache by `executionId`) |
| `request/cancel` | `{ executionId: EntityId }` | Aborts in-flight HTTP request |
| `request/save` | `{ request: HttpRequest }` | Persists request changes to collection (or prompts Save-to-Collection if ad-hoc) |
| `request/openNewFromUrl` | `{ url: string }` | Opens a new Request tab for a clicked URL in a response body |
| `request/pickFile` | `{ allowMultiple?: boolean, filters?: Record<string, string[]> }` | Opens native VS Code file dialog; returns chosen path(s) |
| `request/generateSnippet` | `{ request: HttpRequest, target: string, resolveVariables: boolean }` | Returns generated HTTP code snippet |
| `request/importCurl` | `{ curlText: string }` | Parses cURL string and returns hydrated `Partial<HttpRequest>` |
| `response/saveToFile` | `{ executionId: EntityId }` | Saves complete cached response buffer to disk via native Save Dialog |
| `response/openInEditor` | `{ executionId: EntityId }` | Opens complete formatted response in a VS Code text editor |
| `response/forceLoadFull` | `{ executionId: EntityId }` | Explicitly streams full response text even if above display limit |
| `response/generateTypes` | `{ executionId: EntityId, language: string, rootName?: string }` | Generates typed structs/interfaces from JSON response |
| `auth/oauthGenerateToken` | `{ ownerId: EntityId, config: Extract<AuthConfig, { type: "oauth2" }> }` | Runs OAuth 2.0 flow, stores token in `SecretStorage`, returns status/expiry |
| `auth/oauthClearToken` | `{ ownerId: EntityId }` | Evicts cached OAuth token from `SecretStorage` |
| `env/save` | `{ environment: Environment }` | Persists environment variable changes |
| `env/setActive` | `{ environmentId: EntityId \| null }` | Switches active environment |
| `env/linkDotEnv` | `{ environmentId: EntityId }` | Prompts for `.env` file and links it |
| `env/openQuickPick` | `{}` | Triggers VS Code QuickPick environment switcher |
| `settings/saveEntity` | `{ kind: "collection" \| "folder", entity: Collection \| Folder }` | Persists Collection or Folder settings |
| `runner/start` | `{ config: CollectionRunConfig }` | Starts Collection Runner execution |
| `runner/stop` | `{ runId: EntityId }` | Cancels active Collection Run |
| `runner/rerunSingle` | `{ runId: EntityId, requestId: EntityId, iteration: number }` | Re-executes one request inside an existing run |
| `runner/exportReport` | `{ runId: EntityId, format: "html" \| "json" \| "csv" \| "junit", filter?: "all" \| "failed" }` | Generates and saves runner report |
| `cookies/list` | `{}` | Returns all `StoredCookie[]` |
| `cookies/delete` | `{ cookieId?: EntityId, domain?: string, clearAll?: boolean }` | Deletes specified cookie(s) |
| `ui/copyToClipboard` | `{ text: string }` | Writes text to VS Code clipboard |
| `ui/updateLayout` | `{ layout: "horizontal" \| "vertical" }` | Updates split layout preference |

### 3.3 Extension Host -> Webview Events (`HostEventPayload`)

| `type` | Payload Fields | Purpose |
| --- | --- | --- |
| `state/settingsChanged` | `{ settings: ExtensionSettings }` | Live updates font size, indent, layout, custom methods, etc. |
| `state/environmentsChanged` | `{ environments: Environment[], activeEnvironmentId: EntityId \| null, resolvedPreviewMap: Record<string, { value: string; scope: VariableScope; secret: boolean }> }` | Updates autocomplete, hover previews, and open Env panels in real time |
| `state/entityUpdated` | `{ kind: "request" \| "collection" \| "folder", entity: unknown }` | Pushes external `.tupa-http/` reload or sidebar rename into open panels |
| `state/entityDeleted` | `{ kind: "request" \| "collection" \| "folder" \| "environment", id: EntityId }` | Notifies open panel when its backing entity was deleted |
| `runner/progress` | `{ runId: EntityId, completed: number, total: number, entry: RequestRunSummary }` | Streams live request completion rows to Collection Runner UI |
| `runner/finished` | `{ report: CollectionRunReport }` | Delivers final completed/canceled run report |
| `cookies/updated` | `{ cookies: StoredCookie[] }` | Keeps Cookie Manager view synchronized after HTTP executions |
| `command/triggerAction` | `{ action: "send" \| "save" \| "importCurl" \| "changeEnv" }` | Forwards VS Code keybinding commands to the focused Webview |
