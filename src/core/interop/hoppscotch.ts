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
  type EnvironmentVariable,
  type Folder,
  type HttpRequest,
  type KeyValueItem,
  type MultipartField,
  type OAuth2GrantType,
  type RequestBody,
} from "../../shared/models";
import { parseQueryStringToFormFields } from "../http/body";
import { syncPathParams, syncQueryParamsFromUrl } from "../http/url";
import type { ImportedCollectionResult } from "./postman";

export interface ImportedHoppscotchResult {
  collections: ImportedCollectionResult[];
  environments: Environment[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/**
 * Converts Hoppscotch `<<varName>>` template variables to Tupã `{{varName}}`.
 */
function normalizeHoppscotchTemplates(text: string): string {
  return text.replace(/<<\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*>>/g, "{{$1}}");
}

function mapHoppscotchAuth(
  rawAuth: unknown,
  defaultAuth: AuthConfig,
  warnings: string[],
): AuthConfig {
  if (!isRecord(rawAuth) || typeof rawAuth.authType !== "string") {
    return defaultAuth;
  }
  if (rawAuth.authActive === false) {
    return { type: "none" };
  }

  const authType = rawAuth.authType.toLowerCase();
  switch (authType) {
    case "inherit":
      return { type: "inherit" };
    case "none":
      return { type: "none" };
    case "basic":
      return {
        type: "basic",
        username: normalizeHoppscotchTemplates(readString(rawAuth.username)),
        password: normalizeHoppscotchTemplates(readString(rawAuth.password)),
      };
    case "bearer":
      return {
        type: "bearer",
        token: normalizeHoppscotchTemplates(readString(rawAuth.token)),
        prefix: "Bearer",
      };
    case "api-key": {
      const addToRaw = readString(rawAuth.addTo).toUpperCase();
      return {
        type: "apiKey",
        key: normalizeHoppscotchTemplates(readString(rawAuth.key)),
        value: normalizeHoppscotchTemplates(readString(rawAuth.value)),
        addTo: addToRaw === "QUERY_PARAMS" || addToRaw === "QUERY" ? "query" : "header",
      };
    }
    case "oauth-2": {
      const grantInfo = isRecord(rawAuth.grantTypeInfo) ? rawAuth.grantTypeInfo : rawAuth;
      const grantRaw = readString(grantInfo.grantType).toLowerCase();
      let grantType: OAuth2GrantType = "authorization_code";
      if (grantRaw.includes("client_credentials")) grantType = "client_credentials";
      else if (grantRaw.includes("password")) grantType = "password";
      else if (grantRaw.includes("implicit")) grantType = "implicit";

      return {
        type: "oauth2",
        grantType,
        authUrl: normalizeHoppscotchTemplates(readString(grantInfo.authEndpoint)) || undefined,
        tokenUrl: normalizeHoppscotchTemplates(readString(grantInfo.tokenEndpoint)),
        clientId: normalizeHoppscotchTemplates(readString(grantInfo.clientID ?? grantInfo.clientId)),
        clientSecret:
          normalizeHoppscotchTemplates(
            readString(grantInfo.clientSecret),
          ) || undefined,
        scope: normalizeHoppscotchTemplates(readString(grantInfo.scopes ?? grantInfo.scope)) || undefined,
        username: normalizeHoppscotchTemplates(readString(grantInfo.username)) || undefined,
        password: normalizeHoppscotchTemplates(readString(grantInfo.password)) || undefined,
        usePkce: grantInfo.isPKCE === true,
        pkceMethod: readString(grantInfo.codeVerifierMethod).toUpperCase() === "PLAIN" ? "plain" : "S256",
        clientAuth: "header",
        tokenPrefix: "Bearer",
      };
    }
    case "aws-signature":
      return {
        type: "awsSigV4",
        accessKey: normalizeHoppscotchTemplates(readString(rawAuth.accessKey)),
        secretKey: normalizeHoppscotchTemplates(readString(rawAuth.secretKey)),
        sessionToken: normalizeHoppscotchTemplates(readString(rawAuth.serviceToken)) || undefined,
        region: normalizeHoppscotchTemplates(readString(rawAuth.region)) || "us-east-1",
        service: normalizeHoppscotchTemplates(readString(rawAuth.serviceName)) || "execute-api",
        addAuthTo:
          readString(rawAuth.addTo).toUpperCase() === "QUERY_PARAMS" ? "query" : "header",
      };
    case "digest":
      return {
        type: "digest",
        username: normalizeHoppscotchTemplates(readString(rawAuth.username)),
        password: normalizeHoppscotchTemplates(readString(rawAuth.password)),
        realm: normalizeHoppscotchTemplates(readString(rawAuth.realm)) || undefined,
        algorithm: readString(rawAuth.algorithm).toUpperCase() === "SHA-256" ? "SHA-256" : "MD5",
      };
    default:
      warnings.push(`Unsupported Hoppscotch auth type "${rawAuth.authType}"; falling back to default.`);
      return defaultAuth;
  }
}

function mapHoppscotchKeyValues(rawList: unknown): KeyValueItem[] {
  if (!Array.isArray(rawList)) return [];
  const items: KeyValueItem[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const key = normalizeHoppscotchTemplates(readString(entry.key));
    const value = normalizeHoppscotchTemplates(readString(entry.value));
    if (!key && !value) continue;
    const item = createKeyValueItem(key, value, entry.active !== false);
    const desc = readString(entry.description);
    if (desc) item.description = desc;
    items.push(item);
  }
  return items;
}

function mapHoppscotchVariables(rawList: unknown): EnvironmentVariable[] {
  if (!Array.isArray(rawList)) return [];
  const vars: EnvironmentVariable[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const name = readString(entry.key).trim();
    if (!name) continue;
    const rawVal =
      entry.currentValue !== undefined && entry.currentValue !== ""
        ? entry.currentValue
        : entry.initialValue !== undefined
          ? entry.initialValue
          : entry.value;
    vars.push(
      createEnvironmentVariable(
        name,
        normalizeHoppscotchTemplates(readString(rawVal)),
        entry.active !== false,
        entry.secret === true,
      ),
    );
  }
  return vars;
}

function mapHoppscotchBody(rawBody: unknown): RequestBody {
  if (!isRecord(rawBody) || rawBody.contentType === null || rawBody.contentType === undefined) {
    return { type: "none" };
  }

  const contentType = readString(rawBody.contentType).toLowerCase();
  const payload = rawBody.body;

  if (contentType.includes("application/json") || contentType.includes("+json")) {
    return {
      type: "json",
      content: normalizeHoppscotchTemplates(
        typeof payload === "string" ? payload : JSON.stringify(payload ?? {}, null, 2),
      ),
    };
  }

  if (contentType.includes("xml")) {
    return {
      type: "xml",
      content: normalizeHoppscotchTemplates(readString(payload)),
    };
  }

  if (contentType.includes("application/x-www-form-urlencoded")) {
    if (typeof payload === "string") {
      return {
        type: "formUrlEncoded",
        fields: parseQueryStringToFormFields(normalizeHoppscotchTemplates(payload)),
      };
    }
    if (Array.isArray(payload)) {
      return {
        type: "formUrlEncoded",
        fields: mapHoppscotchKeyValues(payload),
      };
    }
    return { type: "formUrlEncoded", fields: [] };
  }

  if (contentType.includes("multipart/form-data")) {
    const fields: MultipartField[] = [];
    if (Array.isArray(payload)) {
      for (const entry of payload) {
        if (!isRecord(entry)) continue;
        const isFile = entry.isFile === true;
        const val = Array.isArray(entry.value)
          ? readString(entry.value[0])
          : normalizeHoppscotchTemplates(readString(entry.value));
        const ct = readString(entry.contentType) || undefined;
        fields.push(
          createMultipartField(
            isFile ? "file" : "text",
            normalizeHoppscotchTemplates(readString(entry.key)),
            val,
            entry.active !== false,
            ct,
          ),
        );
      }
    }
    return { type: "multipart", fields };
  }

  if (contentType.includes("octet-stream")) {
    return {
      type: "binary",
      filePath: readString(payload),
    };
  }

  if (typeof payload === "string" && payload !== "") {
    return {
      type: "text",
      content: normalizeHoppscotchTemplates(payload),
    };
  }

  return { type: "none" };
}

function isHoppscotchCollectionObj(obj: Record<string, unknown>): boolean {
  return Array.isArray(obj.folders) || Array.isArray(obj.requests);
}

function isHoppscotchEnvironmentObj(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.name === "string" &&
    Array.isArray(obj.variables) &&
    !Array.isArray(obj.folders) &&
    !Array.isArray(obj.requests)
  );
}

function importSingleHoppscotchCollection(
  rawCol: Record<string, unknown>,
  sortOrder: number,
): ImportedCollectionResult {
  const now = new Date().toISOString();
  const collectionId = generateId();
  const warnings: string[] = [];

  const settings = createDefaultInheritedSettings(
    mapHoppscotchAuth(rawCol.auth, { type: "none" }, warnings),
  );
  settings.headers = mapHoppscotchKeyValues(rawCol.headers);

  const collection: Collection = {
    schemaVersion: SCHEMA_VERSION,
    id: collectionId,
    name: readString(rawCol.name) || "Imported Hoppscotch Collection",
    sortOrder,
    settings,
    variables: mapHoppscotchVariables(rawCol.variables),
    docs: readString(rawCol.description) || undefined,
    createdAt: now,
    updatedAt: now,
  };

  const folders: Folder[] = [];
  const requests: HttpRequest[] = [];

  const visitRequests = (rawReqs: unknown[], folderId: string | null): void => {
    rawReqs.forEach((rawReq, idx) => {
      if (!isRecord(rawReq)) return;
      const endpoint = normalizeHoppscotchTemplates(
        readString(rawReq.endpoint ?? rawReq.url),
      );
      const method = (readString(rawReq.method) || "GET").toUpperCase();
      const explicitParams = mapHoppscotchKeyValues(rawReq.params);
      const queryParams =
        explicitParams.length > 0 ? explicitParams : syncQueryParamsFromUrl(endpoint, []);
      const pathParams = syncPathParams(endpoint, []);
      const headers = mapHoppscotchKeyValues(rawReq.headers);
      const auth = mapHoppscotchAuth(rawReq.auth, { type: "inherit" }, warnings);
      const body = mapHoppscotchBody(rawReq.body);
      const preScript = readString(rawReq.preRequestScript).trim();
      const postScript = readString(rawReq.testScript).trim();

      requests.push(
        createDefaultRequest({
          collectionId,
          folderId,
          name: readString(rawReq.name) || `${method} ${endpoint}`,
          sortOrder: (idx + 1) * 10,
          method,
          url: endpoint,
          queryParams,
          pathParams,
          headers,
          auth,
          body,
          scripts: {
            ...(preScript ? { preRequestScript: preScript } : {}),
            ...(postScript ? { postResponseScript: postScript } : {}),
          },
          docs: readString(rawReq.description) || undefined,
          createdAt: now,
          updatedAt: now,
        }),
      );
    });
  };

  const visitFolders = (rawFolders: unknown[], parentFolderId: string | null): void => {
    rawFolders.forEach((rawFolder, idx) => {
      if (!isRecord(rawFolder)) return;
      const folderId = generateId();
      const folderSettings = createDefaultInheritedSettings(
        mapHoppscotchAuth(rawFolder.auth, { type: "inherit" }, warnings),
      );
      folderSettings.headers = mapHoppscotchKeyValues(rawFolder.headers);

      folders.push({
        schemaVersion: SCHEMA_VERSION,
        id: folderId,
        collectionId,
        parentFolderId,
        name: readString(rawFolder.name) || "Folder",
        sortOrder: (idx + 1) * 10,
        settings: folderSettings,
        docs: readString(rawFolder.description) || undefined,
        createdAt: now,
        updatedAt: now,
      });

      if (Array.isArray(rawFolder.requests)) {
        visitRequests(rawFolder.requests, folderId);
      }
      if (Array.isArray(rawFolder.folders)) {
        visitFolders(rawFolder.folders, folderId);
      }
    });
  };

  if (Array.isArray(rawCol.requests)) {
    visitRequests(rawCol.requests, null);
  }
  if (Array.isArray(rawCol.folders)) {
    visitFolders(rawCol.folders, null);
  }

  return { collection, folders, requests, warnings };
}

function importSingleHoppscotchEnvironment(
  rawEnv: Record<string, unknown>,
  sortOrder: number,
): Environment {
  const now = new Date().toISOString();
  const name = readString(rawEnv.name) || "Imported Hoppscotch Environment";
  const isGlobal = name.toLowerCase() === "global" || name.toLowerCase() === "globals";

  return {
    schemaVersion: SCHEMA_VERSION,
    id: generateId(),
    name,
    kind: isGlobal ? "global" : "named",
    sortOrder,
    variables: mapHoppscotchVariables(rawEnv.variables),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Imports a Hoppscotch Collection or Environment JSON export (single object or array).
 */
export function importHoppscotchExport(
  input: string | Record<string, unknown> | unknown[],
): ImportedHoppscotchResult {
  const parsed: unknown = typeof input === "string" ? JSON.parse(input) : input;
  const items = Array.isArray(parsed) ? parsed : [parsed];

  const collections: ImportedCollectionResult[] = [];
  const environments: Environment[] = [];
  const warnings: string[] = [];

  items.forEach((item, idx) => {
    if (!isRecord(item)) {
      warnings.push(`Skipped non-object entry at index ${idx}.`);
      return;
    }

    if (isHoppscotchCollectionObj(item)) {
      const imported = importSingleHoppscotchCollection(item, collections.length * 10);
      collections.push(imported);
      warnings.push(...imported.warnings);
    } else if (isHoppscotchEnvironmentObj(item)) {
      environments.push(importSingleHoppscotchEnvironment(item, environments.length * 10));
    } else {
      warnings.push(`Unrecognized Hoppscotch entry at index ${idx}.`);
    }
  });

  if (collections.length === 0 && environments.length === 0) {
    throw new Error(
      "Invalid Hoppscotch export: no valid collections or environments found.",
    );
  }

  return { collections, environments, warnings };
}
