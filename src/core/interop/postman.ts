import { SCHEMA_VERSION } from "../../shared/constants";
import {
  createDefaultInheritedSettings,
  createDefaultRequest,
  createEnvironmentVariable,
  createKeyValueItem,
  createMultipartField,
  generateId,
  type AuthConfig,
  type Collection,
  type Environment,
  type Folder,
  type HttpRequest,
  type KeyValueItem,
  type MultipartField,
  type OAuth2GrantType,
  type RequestBody,
  type RequestScripts,
} from "../../shared/models";
import { parseBulkHeaders } from "../http/headers";
import { splitUrlParts, syncPathParams, syncQueryParamsFromUrl } from "../http/url";

export interface ImportedCollectionResult {
  collection: Collection;
  folders: Folder[];
  requests: HttpRequest[];
  warnings: string[];
}

export interface PostmanAuthParam {
  key: string;
  value: unknown;
  type?: string;
}

export interface PostmanAuth {
  type: string;
  [scheme: string]: unknown;
}

export interface PostmanKeyValue {
  key: string;
  value?: string;
  disabled?: boolean;
  description?: string | { content?: string; type?: string };
  type?: string;
  src?: string | string[];
  contentType?: string;
}

export interface PostmanEvent {
  listen: "prerequest" | "test" | string;
  script?: {
    id?: string;
    type?: string;
    exec?: string[] | string;
  };
}

export interface PostmanUrlObject {
  raw: string;
  protocol?: string;
  host?: string[];
  port?: string;
  path?: string[];
  query?: PostmanKeyValue[];
  variable?: PostmanKeyValue[];
}

export interface PostmanBody {
  mode?: "raw" | "urlencoded" | "formdata" | "file" | "graphql" | string;
  raw?: string;
  urlencoded?: PostmanKeyValue[];
  formdata?: PostmanKeyValue[];
  file?: { src?: string };
  graphql?: { query?: string; variables?: string };
  options?: {
    raw?: { language?: string };
  };
  disabled?: boolean;
}

export interface PostmanRequestObject {
  method?: string;
  header?: PostmanKeyValue[] | string;
  body?: PostmanBody;
  url?: string | PostmanUrlObject;
  auth?: PostmanAuth;
  description?: string | { content?: string; type?: string };
}

export interface PostmanItem {
  name: string;
  description?: string | { content?: string; type?: string };
  item?: PostmanItem[];
  request?: PostmanRequestObject | string;
  auth?: PostmanAuth;
  event?: PostmanEvent[];
}

export interface PostmanCollectionV21 {
  info: {
    _postman_id: string;
    name: string;
    description?: string;
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
  };
  item: PostmanItem[];
  variable?: Array<{
    id?: string;
    key: string;
    value: string;
    type?: string;
    disabled?: boolean;
  }>;
  auth?: PostmanAuth;
  event?: PostmanEvent[];
}

export interface PostmanEnvironment {
  id: string;
  name: string;
  values: Array<{
    key: string;
    value: string;
    type: "default" | "secret";
    enabled: boolean;
  }>;
  _postman_variable_scope: "environment" | "globals";
  _postman_exported_at: string;
  _postman_exported_using: string;
}

export interface ExportPostmanEnvironmentOptions {
  stripSecrets?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readDescription(desc: unknown): string | undefined {
  if (typeof desc === "string") {
    return desc || undefined;
  }
  if (isRecord(desc) && typeof desc.content === "string") {
    return desc.content || undefined;
  }
  return undefined;
}

function readString(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return "";
}

/**
 * Extracts auth key-value pairs supporting both Postman v2.1 (`[{ key, value }]`)
 * and Postman v2.0 (`{ key: value }`) representations.
 */
function readPostmanAuthMap(auth: Record<string, unknown>, typeKey: string): Map<string, string> {
  const map = new Map<string, string>();
  const raw = auth[typeKey];

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (isRecord(entry) && typeof entry.key === "string") {
        map.set(entry.key, readString(entry.value));
      }
    }
  } else if (isRecord(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      map.set(k, readString(v));
    }
  }

  return map;
}

function mapPostmanOAuthGrantType(raw: string): OAuth2GrantType {
  const lower = raw.toLowerCase().replace(/[\s-]+/g, "_");
  if (lower.includes("client_credentials")) return "client_credentials";
  if (lower.includes("password")) return "password";
  if (lower.includes("implicit")) return "implicit";
  return "authorization_code";
}

function importPostmanAuth(
  rawAuth: unknown,
  defaultAuth: AuthConfig,
): AuthConfig {
  if (!isRecord(rawAuth) || typeof rawAuth.type !== "string") {
    return defaultAuth;
  }

  const type = rawAuth.type.toLowerCase();
  switch (type) {
    case "noauth":
    case "none":
      return { type: "none" };

    case "basic": {
      const m = readPostmanAuthMap(rawAuth, "basic");
      return {
        type: "basic",
        username: m.get("username") ?? "",
        password: m.get("password") ?? "",
      };
    }

    case "bearer": {
      const m = readPostmanAuthMap(rawAuth, "bearer");
      const prefix = m.get("prefix");
      return {
        type: "bearer",
        token: m.get("token") ?? "",
        ...(prefix ? { prefix } : {}),
      };
    }

    case "apikey": {
      const m = readPostmanAuthMap(rawAuth, "apikey");
      const addTo = (m.get("in") ?? "header").toLowerCase() === "query" ? "query" : "header";
      return {
        type: "apiKey",
        key: m.get("key") ?? "",
        value: m.get("value") ?? "",
        addTo,
      };
    }

    case "oauth2": {
      const m = readPostmanAuthMap(rawAuth, "oauth2");
      const grantTypeRaw = m.get("grant_type") ?? "authorization_code";
      const usePkce =
        grantTypeRaw.toLowerCase().includes("pkce") ||
        m.get("usePkce") === "true" ||
        Boolean(m.get("challengeAlgorithm"));
      const pkceAlg = (m.get("challengeAlgorithm") ?? "").toUpperCase();
      const clientAuthRaw = (m.get("client_authentication") ?? "header").toLowerCase();
      const clientAuth: "header" | "body" = clientAuthRaw === "body" ? "body" : "header";

      return {
        type: "oauth2",
        grantType: mapPostmanOAuthGrantType(grantTypeRaw),
        authUrl: m.get("authUrl") || undefined,
        tokenUrl: m.get("accessTokenUrl") ?? m.get("tokenUrl") ?? "",
        callbackUrl: m.get("redirect_uri") || m.get("callbackUrl") || undefined,
        clientId: m.get("clientId") ?? "",
        clientSecret: m.get("clientSecret") || undefined,
        scope: m.get("scope") || undefined,
        state: m.get("state") || undefined,
        audience: m.get("audience") || undefined,
        resource: m.get("resource") || undefined,
        username: m.get("username") || undefined,
        password: m.get("password") || undefined,
        ...(usePkce
          ? {
              usePkce: true,
              pkceMethod: pkceAlg === "PLAIN" ? "plain" : "S256",
            }
          : {}),
        clientAuth,
        tokenPrefix: m.get("headerPrefix") || "Bearer",
      };
    }

    case "awsv4": {
      const m = readPostmanAuthMap(rawAuth, "awsv4");
      const addTo = (m.get("addAuthDataToQuery") ?? "").toLowerCase() === "true" ? "query" : "header";
      return {
        type: "awsSigV4",
        accessKey: m.get("accessKey") ?? "",
        secretKey: m.get("secretKey") ?? "",
        sessionToken: m.get("sessionToken") || undefined,
        region: m.get("region") || "us-east-1",
        service: m.get("service") || "execute-api",
        addAuthTo: addTo,
      };
    }

    case "digest": {
      const m = readPostmanAuthMap(rawAuth, "digest");
      const algRaw = (m.get("algorithm") ?? "").toUpperCase();
      return {
        type: "digest",
        username: m.get("username") ?? "",
        password: m.get("password") ?? "",
        realm: m.get("realm") || undefined,
        algorithm: algRaw === "SHA-256" ? "SHA-256" : "MD5",
      };
    }

    case "ntlm": {
      const m = readPostmanAuthMap(rawAuth, "ntlm");
      return {
        type: "ntlm",
        username: m.get("username") ?? "",
        password: m.get("password") ?? "",
        domain: m.get("domain") || undefined,
        workstation: m.get("workstation") || undefined,
      };
    }

    default:
      return defaultAuth;
  }
}

function importPostmanEvents(rawEvents: unknown): RequestScripts {
  if (!Array.isArray(rawEvents)) {
    return {};
  }

  let preRequestScript: string | undefined;
  let postResponseScript: string | undefined;

  for (const ev of rawEvents) {
    if (!isRecord(ev) || typeof ev.listen !== "string") continue;
    const scriptObj = isRecord(ev.script) ? ev.script : undefined;
    if (!scriptObj) continue;

    let code = "";
    if (Array.isArray(scriptObj.exec)) {
      code = scriptObj.exec.map((l) => readString(l)).join("\n").trim();
    } else if (typeof scriptObj.exec === "string") {
      code = scriptObj.exec.trim();
    }

    if (!code) continue;

    if (ev.listen === "prerequest") {
      preRequestScript = preRequestScript ? `${preRequestScript}\n${code}` : code;
    } else if (ev.listen === "test") {
      postResponseScript = postResponseScript ? `${postResponseScript}\n${code}` : code;
    }
  }

  return {
    ...(preRequestScript ? { preRequestScript } : {}),
    ...(postResponseScript ? { postResponseScript } : {}),
  };
}

function buildUrlFromPostmanObject(urlObj: Record<string, unknown>): string {
  if (typeof urlObj.raw === "string" && urlObj.raw.trim() !== "") {
    return urlObj.raw;
  }

  const protocol = typeof urlObj.protocol === "string" ? urlObj.protocol.replace(/:$/, "") : "";
  const host = Array.isArray(urlObj.host)
    ? urlObj.host.map(readString).join(".")
    : typeof urlObj.host === "string"
      ? urlObj.host
      : "";
  const port = typeof urlObj.port === "string" && urlObj.port ? `:${urlObj.port}` : "";
  const pathStr = Array.isArray(urlObj.path)
    ? urlObj.path.map(readString).join("/")
    : typeof urlObj.path === "string"
      ? urlObj.path.replace(/^\/+/, "")
      : "";

  let base = "";
  if (protocol && host) {
    base = `${protocol}://${host}${port}`;
  } else if (host) {
    base = `${host}${port}`;
  }

  if (pathStr) {
    base = base ? `${base}/${pathStr}` : `/${pathStr}`;
  }

  if (Array.isArray(urlObj.query) && urlObj.query.length > 0) {
    const enabledPairs: string[] = [];
    for (const q of urlObj.query) {
      if (!isRecord(q) || q.disabled === true) continue;
      const k = readString(q.key);
      const v = readString(q.value);
      if (k || v) {
        enabledPairs.push(`${k}=${v}`);
      }
    }
    if (enabledPairs.length > 0) {
      base += `?${enabledPairs.join("&")}`;
    }
  }

  return base;
}

function importPostmanHeaders(rawHeader: unknown): KeyValueItem[] {
  if (typeof rawHeader === "string") {
    return parseBulkHeaders(rawHeader);
  }
  if (!Array.isArray(rawHeader)) {
    return [];
  }

  const headers: KeyValueItem[] = [];
  for (const h of rawHeader) {
    if (!isRecord(h)) continue;
    const key = readString(h.key);
    const value = readString(h.value);
    if (!key && !value) continue;
    const item = createKeyValueItem(key, value, h.disabled !== true);
    const desc = readDescription(h.description);
    if (desc) item.description = desc;
    headers.push(item);
  }
  return headers;
}

function importPostmanBody(rawBody: unknown, headers: KeyValueItem[]): RequestBody {
  if (!isRecord(rawBody) || rawBody.disabled === true) {
    return { type: "none" };
  }

  const mode = typeof rawBody.mode === "string" ? rawBody.mode.toLowerCase() : "";
  const contentType = headers
    .find((h) => h.enabled && h.name.toLowerCase() === "content-type")
    ?.value.toLowerCase() ?? "";

  switch (mode) {
    case "raw": {
      const content = readString(rawBody.raw);
      const lang =
        isRecord(rawBody.options) &&
        isRecord(rawBody.options.raw) &&
        typeof rawBody.options.raw.language === "string"
          ? rawBody.options.raw.language.toLowerCase()
          : "";

      if (lang === "json" || contentType.includes("json")) {
        return { type: "json", content };
      }
      if (lang === "xml" || contentType.includes("xml")) {
        return { type: "xml", content };
      }
      if (!lang && !contentType) {
        const trimmed = content.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          try {
            JSON.parse(trimmed);
            return { type: "json", content };
          } catch {
            // keep as text
          }
        }
      }
      return { type: "text", content };
    }

    case "urlencoded": {
      const rawFields = Array.isArray(rawBody.urlencoded) ? rawBody.urlencoded : [];
      const fields: KeyValueItem[] = [];
      for (const f of rawFields) {
        if (!isRecord(f)) continue;
        const item = createKeyValueItem(
          readString(f.key),
          readString(f.value),
          f.disabled !== true,
        );
        const desc = readDescription(f.description);
        if (desc) item.description = desc;
        fields.push(item);
      }
      return { type: "formUrlEncoded", fields };
    }

    case "formdata": {
      const rawFields = Array.isArray(rawBody.formdata) ? rawBody.formdata : [];
      const fields: MultipartField[] = [];
      for (const f of rawFields) {
        if (!isRecord(f)) continue;
        const isFile = f.type === "file";
        const src = Array.isArray(f.src)
          ? readString(f.src[0])
          : typeof f.src === "string"
            ? f.src
            : "";
        const val = isFile ? src : readString(f.value);
        const ct = typeof f.contentType === "string" && f.contentType ? f.contentType : undefined;
        fields.push(
          createMultipartField(
            isFile ? "file" : "text",
            readString(f.key),
            val,
            f.disabled !== true,
            ct,
          ),
        );
      }
      return { type: "multipart", fields };
    }

    case "file": {
      const fileObj = isRecord(rawBody.file) ? rawBody.file : {};
      const filePath = readString(fileObj.src);
      const parts = filePath.split(/[\\/]/);
      const fileName = parts[parts.length - 1] || undefined;
      return {
        type: "binary",
        filePath,
        ...(fileName ? { fileName } : {}),
      };
    }

    case "graphql": {
      const gql = isRecord(rawBody.graphql) ? rawBody.graphql : {};
      return {
        type: "graphql",
        query: readString(gql.query),
        variables: readString(gql.variables),
      };
    }

    default:
      return { type: "none" };
  }
}

/**
 * Imports a Postman v2.0 or v2.1 Collection JSON into Tupã HTTP models.
 */
export function importPostmanCollection(
  input: string | Record<string, unknown>,
): ImportedCollectionResult {
  const parsed: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (!isRecord(parsed)) {
    throw new Error("Invalid Postman collection: expected a JSON object.");
  }

  const info = isRecord(parsed.info) ? parsed.info : {};
  const now = new Date().toISOString();
  const collectionId = generateId();
  const warnings: string[] = [];

  const collectionSettings = createDefaultInheritedSettings(
    importPostmanAuth(parsed.auth, { type: "none" }),
  );
  collectionSettings.scripts = importPostmanEvents(parsed.event);

  const variables = Array.isArray(parsed.variable)
    ? parsed.variable
        .filter(isRecord)
        .map((v) => {
          const name = readString(v.key ?? v.id);
          const value = readString(v.value);
          const enabled = v.disabled !== true && v.enabled !== false;
          const secret = v.type === "secret";
          return createEnvironmentVariable(name, value, enabled, secret);
        })
        .filter((v) => v.name !== "")
    : [];

  const collection: Collection = {
    schemaVersion: SCHEMA_VERSION,
    id: collectionId,
    name: readString(info.name) || "Imported Postman Collection",
    sortOrder: 0,
    settings: collectionSettings,
    variables,
    docs: readDescription(info.description),
    createdAt: now,
    updatedAt: now,
  };

  const folders: Folder[] = [];
  const requests: HttpRequest[] = [];

  const visitItems = (items: unknown[], parentFolderId: string | null): void => {
    items.forEach((rawItem, idx) => {
      if (!isRecord(rawItem)) return;
      const sortOrder = (idx + 1) * 10;
      const itemName = readString(rawItem.name) || "Untitled";

      // Folder item: has child `item` array and no `request`
      if (Array.isArray(rawItem.item) && !("request" in rawItem)) {
        const folderId = generateId();
        const folderSettings = createDefaultInheritedSettings(
          importPostmanAuth(rawItem.auth, { type: "inherit" }),
        );
        folderSettings.scripts = importPostmanEvents(rawItem.event);

        folders.push({
          schemaVersion: SCHEMA_VERSION,
          id: folderId,
          collectionId,
          parentFolderId,
          name: itemName,
          sortOrder,
          settings: folderSettings,
          docs: readDescription(rawItem.description),
          createdAt: now,
          updatedAt: now,
        });

        visitItems(rawItem.item, folderId);
        return;
      }

      // Request item
      const rawReq = rawItem.request;
      let url = "";
      let method = "GET";
      let headers: KeyValueItem[] = [];
      let queryParams: KeyValueItem[] = [];
      let pathParams: KeyValueItem[] = [];
      let body: RequestBody = { type: "none" };
      let auth: AuthConfig = { type: "inherit" };
      let docs = readDescription(rawItem.description);

      if (typeof rawReq === "string") {
        url = rawReq;
        queryParams = syncQueryParamsFromUrl(url, []);
        pathParams = syncPathParams(url, []);
      } else if (isRecord(rawReq)) {
        method = (readString(rawReq.method) || "GET").toUpperCase();
        headers = importPostmanHeaders(rawReq.header);
        auth = importPostmanAuth(rawReq.auth ?? rawItem.auth, { type: "inherit" });
        body = importPostmanBody(rawReq.body, headers);
        docs = readDescription(rawReq.description) ?? docs;

        if (typeof rawReq.url === "string") {
          url = rawReq.url;
          queryParams = syncQueryParamsFromUrl(url, []);
          pathParams = syncPathParams(url, []);
        } else if (isRecord(rawReq.url)) {
          url = buildUrlFromPostmanObject(rawReq.url);

          if (Array.isArray(rawReq.url.query)) {
            queryParams = rawReq.url.query.filter(isRecord).map((q) => {
              const item = createKeyValueItem(
                readString(q.key),
                readString(q.value),
                q.disabled !== true,
              );
              const desc = readDescription(q.description);
              if (desc) item.description = desc;
              return item;
            });
          } else {
            queryParams = syncQueryParamsFromUrl(url, []);
          }

          const explicitPathParams: KeyValueItem[] = Array.isArray(rawReq.url.variable)
            ? rawReq.url.variable.filter(isRecord).map((p) => {
                const item = createKeyValueItem(
                  readString(p.key),
                  readString(p.value),
                  p.disabled !== true,
                );
                const desc = readDescription(p.description);
                if (desc) item.description = desc;
                return item;
              })
            : [];

          pathParams = syncPathParams(url, explicitPathParams);
        }
      } else {
        warnings.push(`Skipped item "${itemName}" with missing request object.`);
        return;
      }

      const scripts = importPostmanEvents(rawItem.event);

      requests.push(
        createDefaultRequest({
          collectionId,
          folderId: parentFolderId,
          name: itemName,
          sortOrder,
          method,
          url,
          queryParams,
          pathParams,
          headers,
          auth,
          body,
          scripts,
          docs,
          createdAt: now,
          updatedAt: now,
        }),
      );
    });
  };

  if (Array.isArray(parsed.item)) {
    visitItems(parsed.item, null);
  }

  return { collection, folders, requests, warnings };
}

/**
 * Imports a Postman Environment or Globals JSON into a Tupã HTTP `Environment`.
 */
export function importPostmanEnvironment(
  input: string | Record<string, unknown>,
): Environment {
  const parsed: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (!isRecord(parsed)) {
    throw new Error("Invalid Postman environment: expected a JSON object.");
  }

  const now = new Date().toISOString();
  const scope = readString(parsed._postman_variable_scope).toLowerCase();
  const kind = scope === "globals" ? "global" : "named";

  const rawValues = Array.isArray(parsed.values) ? parsed.values : [];
  const variables = rawValues
    .filter(isRecord)
    .map((v) =>
      createEnvironmentVariable(
        readString(v.key),
        readString(v.value),
        v.enabled !== false,
        v.type === "secret",
      ),
    )
    .filter((v) => v.name !== "");

  return {
    schemaVersion: SCHEMA_VERSION,
    id: generateId(),
    name: readString(parsed.name) || (kind === "global" ? "Globals" : "Imported Environment"),
    kind,
    sortOrder: 0,
    variables,
    createdAt: now,
    updatedAt: now,
  };
}

function exportPostmanAuth(auth: AuthConfig): PostmanAuth | undefined {
  switch (auth.type) {
    case "inherit":
      return undefined;
    case "none":
      return { type: "noauth" };
    case "basic":
      return {
        type: "basic",
        basic: [
          { key: "username", value: auth.username, type: "string" },
          { key: "password", value: auth.password, type: "string" },
        ],
      };
    case "bearer":
      return {
        type: "bearer",
        bearer: [
          { key: "token", value: auth.token, type: "string" },
          ...(auth.prefix ? [{ key: "prefix", value: auth.prefix, type: "string" }] : []),
        ],
      };
    case "apiKey":
      return {
        type: "apikey",
        apikey: [
          { key: "key", value: auth.key, type: "string" },
          { key: "value", value: auth.value, type: "string" },
          { key: "in", value: auth.addTo, type: "string" },
        ],
      };
    case "oauth2": {
      const params: PostmanAuthParam[] = [
        {
          key: "grant_type",
          value: auth.usePkce && auth.grantType === "authorization_code"
            ? "authorization_code_with_pkce"
            : auth.grantType,
          type: "string",
        },
        { key: "accessTokenUrl", value: auth.tokenUrl, type: "string" },
        { key: "clientId", value: auth.clientId, type: "string" },
        { key: "client_authentication", value: auth.clientAuth, type: "string" },
      ];
      if (auth.authUrl) params.push({ key: "authUrl", value: auth.authUrl, type: "string" });
      if (auth.callbackUrl) params.push({ key: "redirect_uri", value: auth.callbackUrl, type: "string" });
      if (auth.clientSecret) params.push({ key: "clientSecret", value: auth.clientSecret, type: "string" });
      if (auth.scope) params.push({ key: "scope", value: auth.scope, type: "string" });
      if (auth.state) params.push({ key: "state", value: auth.state, type: "string" });
      if (auth.audience) params.push({ key: "audience", value: auth.audience, type: "string" });
      if (auth.resource) params.push({ key: "resource", value: auth.resource, type: "string" });
      if (auth.username) params.push({ key: "username", value: auth.username, type: "string" });
      if (auth.password) params.push({ key: "password", value: auth.password, type: "string" });
      if (auth.pkceMethod) params.push({ key: "challengeAlgorithm", value: auth.pkceMethod, type: "string" });
      if (auth.tokenPrefix) params.push({ key: "headerPrefix", value: auth.tokenPrefix, type: "string" });
      return { type: "oauth2", oauth2: params };
    }
    case "awsSigV4": {
      const params: PostmanAuthParam[] = [
        { key: "accessKey", value: auth.accessKey, type: "string" },
        { key: "secretKey", value: auth.secretKey, type: "string" },
        { key: "region", value: auth.region, type: "string" },
        { key: "service", value: auth.service, type: "string" },
      ];
      if (auth.sessionToken) {
        params.push({ key: "sessionToken", value: auth.sessionToken, type: "string" });
      }
      if (auth.addAuthTo === "query") {
        params.push({ key: "addAuthDataToQuery", value: "true", type: "boolean" });
      }
      return { type: "awsv4", awsv4: params };
    }
    case "digest": {
      const params: PostmanAuthParam[] = [
        { key: "username", value: auth.username, type: "string" },
        { key: "password", value: auth.password, type: "string" },
      ];
      if (auth.realm) params.push({ key: "realm", value: auth.realm, type: "string" });
      if (auth.algorithm) params.push({ key: "algorithm", value: auth.algorithm, type: "string" });
      return { type: "digest", digest: params };
    }
    case "ntlm": {
      const params: PostmanAuthParam[] = [
        { key: "username", value: auth.username, type: "string" },
        { key: "password", value: auth.password, type: "string" },
      ];
      if (auth.domain) params.push({ key: "domain", value: auth.domain, type: "string" });
      if (auth.workstation) params.push({ key: "workstation", value: auth.workstation, type: "string" });
      return { type: "ntlm", ntlm: params };
    }
  }
}

function exportPostmanEvents(scripts: RequestScripts): PostmanEvent[] | undefined {
  const events: PostmanEvent[] = [];
  if (scripts.preRequestScript?.trim()) {
    events.push({
      listen: "prerequest",
      script: {
        type: "text/javascript",
        exec: scripts.preRequestScript.split(/\r?\n/),
      },
    });
  }
  if (scripts.postResponseScript?.trim()) {
    events.push({
      listen: "test",
      script: {
        type: "text/javascript",
        exec: scripts.postResponseScript.split(/\r?\n/),
      },
    });
  }
  return events.length > 0 ? events : undefined;
}

function exportPostmanUrl(req: HttpRequest): PostmanUrlObject {
  const raw = req.url;
  const { base } = splitUrlParts(raw);
  const urlObj: PostmanUrlObject = { raw };

  const schemeMatch = base.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/);
  if (schemeMatch && schemeMatch[1] !== undefined && schemeMatch[2] !== undefined) {
    urlObj.protocol = schemeMatch[1];
    const rest = schemeMatch[2];
    const slashIdx = rest.indexOf("/");
    const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const pathPart = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);

    const portMatch = authority.match(/^(.*):(\d+)$/);
    if (portMatch && portMatch[1] && portMatch[2]) {
      urlObj.host = portMatch[1].split(".");
      urlObj.port = portMatch[2];
    } else if (authority) {
      urlObj.host = authority.split(".");
    }

    if (pathPart) {
      urlObj.path = pathPart.split("/");
    }
  } else if (base) {
    urlObj.path = base.replace(/^\/+/, "").split("/").filter(Boolean);
  }

  if (req.queryParams.length > 0) {
    urlObj.query = req.queryParams.map((q) => ({
      key: q.name,
      value: q.value,
      ...(q.enabled ? {} : { disabled: true }),
      ...(q.description && q.description !== "no-equals" ? { description: q.description } : {}),
    }));
  }

  if (req.pathParams.length > 0) {
    urlObj.variable = req.pathParams.map((p) => ({
      key: p.name,
      value: p.value,
      ...(p.enabled ? {} : { disabled: true }),
      ...(p.description ? { description: p.description } : {}),
    }));
  }

  return urlObj;
}

function exportPostmanBody(body: RequestBody): PostmanBody | undefined {
  switch (body.type) {
    case "none":
      return undefined;
    case "json":
      return {
        mode: "raw",
        raw: body.content,
        options: { raw: { language: "json" } },
      };
    case "xml":
      return {
        mode: "raw",
        raw: body.content,
        options: { raw: { language: "xml" } },
      };
    case "text":
      return {
        mode: "raw",
        raw: body.content,
        options: { raw: { language: "text" } },
      };
    case "formUrlEncoded":
      return {
        mode: "urlencoded",
        urlencoded: body.fields.map((f) => ({
          key: f.name,
          value: f.value,
          type: "text",
          ...(f.enabled ? {} : { disabled: true }),
          ...(f.description ? { description: f.description } : {}),
        })),
      };
    case "multipart":
      return {
        mode: "formdata",
        formdata: body.fields.map((f) =>
          f.kind === "file"
            ? {
                key: f.name,
                type: "file",
                src: f.value,
                ...(f.contentType ? { contentType: f.contentType } : {}),
                ...(f.enabled ? {} : { disabled: true }),
              }
            : {
                key: f.name,
                value: f.value,
                type: "text",
                ...(f.contentType ? { contentType: f.contentType } : {}),
                ...(f.enabled ? {} : { disabled: true }),
              },
        ),
      };
    case "binary":
      return {
        mode: "file",
        file: { src: body.filePath },
      };
    case "graphql":
      return {
        mode: "graphql",
        graphql: {
          query: body.query,
          variables: body.variables,
        },
      };
  }
}

/**
 * Exports a Tupã HTTP Collection (with nested folders and requests) to Postman Collection v2.1 JSON.
 */
export function exportPostmanCollection(
  collection: Collection,
  folders: Folder[],
  requests: HttpRequest[],
): PostmanCollectionV21 {
  const buildChildren = (parentFolderId: string | null): PostmanItem[] => {
    const childFolders = folders
      .filter((f) => f.parentFolderId === parentFolderId)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    const childRequests = requests
      .filter((r) => r.folderId === parentFolderId)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    type SortableEntry = { sortOrder: number; item: PostmanItem };
    const combined: SortableEntry[] = [];

    for (const folder of childFolders) {
      const folderAuth = exportPostmanAuth(folder.settings.auth);
      const folderEvents = exportPostmanEvents(folder.settings.scripts);
      combined.push({
        sortOrder: folder.sortOrder,
        item: {
          name: folder.name,
          ...(folder.docs ? { description: folder.docs } : {}),
          ...(folderAuth ? { auth: folderAuth } : {}),
          ...(folderEvents ? { event: folderEvents } : {}),
          item: buildChildren(folder.id),
        },
      });
    }

    for (const req of childRequests) {
      const reqAuth = exportPostmanAuth(req.auth);
      const reqBody = exportPostmanBody(req.body);
      const reqEvents = exportPostmanEvents(req.scripts);
      combined.push({
        sortOrder: req.sortOrder,
        item: {
          name: req.name,
          ...(reqEvents ? { event: reqEvents } : {}),
          request: {
            method: req.method,
            ...(reqAuth ? { auth: reqAuth } : {}),
            header: req.headers.map((h) => ({
              key: h.name,
              value: h.value,
              ...(h.enabled ? {} : { disabled: true }),
              ...(h.description ? { description: h.description } : {}),
            })),
            ...(reqBody ? { body: reqBody } : {}),
            url: exportPostmanUrl(req),
            ...(req.docs ? { description: req.docs } : {}),
          },
        },
      });
    }

    combined.sort((a, b) => a.sortOrder - b.sortOrder);
    return combined.map((c) => c.item);
  };

  const collectionAuth = exportPostmanAuth(collection.settings.auth);
  const collectionEvents = exportPostmanEvents(collection.settings.scripts);

  return {
    info: {
      _postman_id: collection.id,
      name: collection.name,
      ...(collection.docs ? { description: collection.docs } : {}),
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    item: buildChildren(null),
    ...(collection.variables.length > 0
      ? {
          variable: collection.variables.map((v) => ({
            id: v.id,
            key: v.name,
            value: v.value,
            type: v.secret ? "secret" : "string",
            ...(v.enabled ? {} : { disabled: true }),
          })),
        }
      : {}),
    ...(collectionAuth ? { auth: collectionAuth } : {}),
    ...(collectionEvents ? { event: collectionEvents } : {}),
  };
}

/**
 * Exports a Tupã HTTP Environment to Postman Environment JSON, with optional secret stripping.
 */
export function exportPostmanEnvironment(
  env: Environment,
  options: ExportPostmanEnvironmentOptions = {},
): PostmanEnvironment {
  const stripSecrets = options.stripSecrets ?? false;

  return {
    id: env.id,
    name: env.name,
    values: env.variables.map((v) => ({
      key: v.name,
      value: stripSecrets && v.secret ? "" : v.value,
      type: v.secret ? "secret" : "default",
      enabled: v.enabled,
    })),
    _postman_variable_scope: env.kind === "global" ? "globals" : "environment",
    _postman_exported_at: new Date().toISOString(),
    _postman_exported_using: "Tupã HTTP",
  };
}
