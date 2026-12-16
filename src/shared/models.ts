import { SCHEMA_VERSION } from "./constants";

export type EntityId = string;
export type IsoTimestamp = string;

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
  value: string;
  contentType?: string;
  enabled: boolean;
}

export type RequestBody =
  | { type: "none" }
  | { type: "json"; content: string }
  | { type: "xml"; content: string }
  | { type: "text"; content: string }
  | { type: "formUrlEncoded"; fields: KeyValueItem[] }
  | { type: "multipart"; fields: MultipartField[] }
  | { type: "binary"; filePath: string; fileName?: string }
  | { type: "graphql"; query: string; variables: string };

export type OAuth2GrantType =
  | "authorization_code"
  | "client_credentials"
  | "password"
  | "implicit";

export type AuthConfig =
  | { type: "inherit" }
  | { type: "none" }
  | { type: "basic"; username: string; password: string }
  | { type: "bearer"; token: string; prefix?: string }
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
      tokenPrefix?: string;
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
  property?: string;
  operator: AssertionOperator;
  expected: string;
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
  expression: string;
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

export interface HttpRequest {
  schemaVersion: 1;
  id: EntityId;
  collectionId: EntityId | null;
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

export interface EnvironmentVariable {
  id: EntityId;
  name: string;
  value: string;
  enabled: boolean;
  secret: boolean;
  encrypted?: boolean;
}

export type EnvironmentKind = "named" | "global" | "local";

export interface Environment {
  schemaVersion: 1;
  id: EntityId;
  name: string;
  kind: EnvironmentKind;
  sortOrder: number;
  linkedEnvFilePath?: string;
  variables: EnvironmentVariable[];
  createdAt: IsoTimestamp;
  updatedAt?: IsoTimestamp;
}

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
  bodyText?: string;
  bodyBase64Preview?: string;
  suggestedFileName?: string;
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
  sentHeaders: Array<{ name: string; value: string }>;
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

export interface CollectionRunConfig {
  runId: EntityId;
  targetKind: "collection" | "folder" | "all";
  targetId?: EntityId;
  environmentId?: EntityId | null;
  selectedRequestIds: EntityId[];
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

export interface ExtensionSettings {
  defaultUrl: string;
  customMethods: string[];
  defaultHeaders: Array<{ name: string; value: string }>;
  autoContentType: boolean;
  httpVersion: "HTTP/1.1" | "HTTP/2";
  followRedirects: boolean;
  requestTimeoutMs: number;
  saveRequestOnSend: boolean;
  deleteWithoutPrompt: boolean;
  requestLayout: "horizontal" | "vertical";
  editorFontSize: number;
  editorIndentSize: 2 | 4;
  editorVariableHighlight: boolean;
  testValueColumnWidth: number;
  responseDisplayLimitMb: number;
  htmlReportResponseLimitKb: number;
  localOverridesActive: boolean;
  sidebarLayout: "standard" | "compact";
  includeCollectionRunsInHistory: boolean;
  historyMaxEntries: number;
  rejectUnauthorized: boolean;
  loggingLevel: "basic" | "verbose";
}

export interface ResolvedVariablePreview {
  value: string;
  scope: VariableScope;
  secret: boolean;
}

export interface InheritedHeaderPreview {
  name: string;
  value: string;
  source: string;
  overridden: boolean;
}

export interface InheritedAuthSummary {
  authType: AuthConfig["type"];
  sourceLabel: string;
  sourceKind?: "collection" | "folder";
  sourceId?: EntityId;
}

export function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function createDefaultInheritedSettings(
  defaultAuth: AuthConfig = { type: "inherit" },
): InheritedSettings {
  return {
    baseUrl: "",
    auth: defaultAuth,
    headers: [],
    assertions: [],
    extractions: [],
    scripts: {},
  };
}

export function createKeyValueItem(
  name = "",
  value = "",
  enabled = true,
): KeyValueItem {
  return {
    id: generateId(),
    name,
    value,
    enabled,
  };
}

export function createMultipartField(
  kind: "text" | "file" = "text",
  name = "",
  value = "",
  enabled = true,
  contentType?: string,
): MultipartField {
  return {
    id: generateId(),
    kind,
    name,
    value,
    enabled,
    ...(contentType ? { contentType } : {}),
  };
}

export function createEnvironmentVariable(
  name = "",
  value = "",
  enabled = true,
  secret = false,
): EnvironmentVariable {
  return {
    id: generateId(),
    name,
    value,
    enabled,
    secret,
  };
}

export function createDefaultRequest(
  overrides: Partial<HttpRequest> = {},
): HttpRequest {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    id: overrides.id ?? generateId(),
    collectionId: overrides.collectionId ?? null,
    folderId: overrides.folderId ?? null,
    name: overrides.name ?? "New Request",
    sortOrder: overrides.sortOrder ?? 10,
    method: overrides.method ?? "GET",
    url: overrides.url ?? "",
    queryParams: overrides.queryParams ?? [],
    pathParams: overrides.pathParams ?? [],
    headers: overrides.headers ?? [],
    auth: overrides.auth ?? (overrides.collectionId ? { type: "inherit" } : { type: "none" }),
    body: overrides.body ?? { type: "none" },
    assertions: overrides.assertions ?? [],
    extractions: overrides.extractions ?? [],
    scripts: overrides.scripts ?? {},
    docs: overrides.docs,
    options: overrides.options,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}
