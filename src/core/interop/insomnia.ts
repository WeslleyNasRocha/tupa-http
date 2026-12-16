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
  type RequestScripts,
} from "../../shared/models";
import { syncPathParams, syncQueryParamsFromUrl } from "../http/url";
import type { ImportedCollectionResult } from "./postman";
import { parseYaml } from "./yaml";

export interface ImportedInsomniaResult {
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
 * Converts Insomnia template syntax `{{ _.varName }}` or `{{ varName }}` into `{{varName}}`.
 */
function normalizeInsomniaTemplates(text: string): string {
  return text.replace(/\{\{\s*(?:_\.)?([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g, "{{$1}}");
}

function mapInsomniaAuth(rawAuth: unknown, defaultAuth: AuthConfig): AuthConfig {
  if (!isRecord(rawAuth) || typeof rawAuth.type !== "string" || rawAuth.disabled === true) {
    return defaultAuth;
  }

  const type = rawAuth.type.toLowerCase();
  switch (type) {
    case "none":
      return { type: "none" };
    case "basic":
      return {
        type: "basic",
        username: normalizeInsomniaTemplates(readString(rawAuth.username)),
        password: normalizeInsomniaTemplates(readString(rawAuth.password)),
      };
    case "bearer": {
      const prefix = readString(rawAuth.prefix);
      return {
        type: "bearer",
        token: normalizeInsomniaTemplates(readString(rawAuth.token)),
        ...(prefix ? { prefix } : {}),
      };
    }
    case "apikey": {
      const addToRaw = readString(rawAuth.addTo).toLowerCase();
      return {
        type: "apiKey",
        key: normalizeInsomniaTemplates(readString(rawAuth.key)),
        value: normalizeInsomniaTemplates(readString(rawAuth.value)),
        addTo: addToRaw.includes("query") ? "query" : "header",
      };
    }
    case "oauth2": {
      const grantRaw = readString(rawAuth.grantType).toLowerCase();
      let grantType: OAuth2GrantType = "authorization_code";
      if (grantRaw.includes("client_credentials")) grantType = "client_credentials";
      else if (grantRaw.includes("password")) grantType = "password";
      else if (grantRaw.includes("implicit")) grantType = "implicit";

      const credLoc = readString(rawAuth.credentialsInBody).toLowerCase();
      const clientAuth: "header" | "body" =
        rawAuth.credentialsInBody === true || credLoc === "true" ? "body" : "header";

      return {
        type: "oauth2",
        grantType,
        authUrl: normalizeInsomniaTemplates(readString(rawAuth.authorizationUrl)) || undefined,
        tokenUrl: normalizeInsomniaTemplates(readString(rawAuth.accessTokenUrl)),
        callbackUrl: normalizeInsomniaTemplates(readString(rawAuth.redirectUrl)) || undefined,
        clientId: normalizeInsomniaTemplates(readString(rawAuth.clientId)),
        clientSecret: normalizeInsomniaTemplates(readString(rawAuth.clientSecret)) || undefined,
        scope: normalizeInsomniaTemplates(readString(rawAuth.scope)) || undefined,
        state: normalizeInsomniaTemplates(readString(rawAuth.state)) || undefined,
        audience: normalizeInsomniaTemplates(readString(rawAuth.audience)) || undefined,
        resource: normalizeInsomniaTemplates(readString(rawAuth.resource)) || undefined,
        username: normalizeInsomniaTemplates(readString(rawAuth.username)) || undefined,
        password: normalizeInsomniaTemplates(readString(rawAuth.password)) || undefined,
        usePkce: rawAuth.usePkce === true,
        pkceMethod: readString(rawAuth.pkceMethod).toUpperCase() === "PLAIN" ? "plain" : "S256",
        clientAuth,
        tokenPrefix: readString(rawAuth.tokenPrefix) || "Bearer",
      };
    }
    case "iam":
    case "aws":
      return {
        type: "awsSigV4",
        accessKey: normalizeInsomniaTemplates(readString(rawAuth.accessKeyId)),
        secretKey: normalizeInsomniaTemplates(readString(rawAuth.secretAccessKey)),
        sessionToken: normalizeInsomniaTemplates(readString(rawAuth.sessionToken)) || undefined,
        region: normalizeInsomniaTemplates(readString(rawAuth.region)) || "us-east-1",
        service: normalizeInsomniaTemplates(readString(rawAuth.service)) || "execute-api",
        addAuthTo: "header",
      };
    case "digest":
      return {
        type: "digest",
        username: normalizeInsomniaTemplates(readString(rawAuth.username)),
        password: normalizeInsomniaTemplates(readString(rawAuth.password)),
      };
    case "ntlm":
      return {
        type: "ntlm",
        username: normalizeInsomniaTemplates(readString(rawAuth.username)),
        password: normalizeInsomniaTemplates(readString(rawAuth.password)),
        domain: normalizeInsomniaTemplates(readString(rawAuth.domain)) || undefined,
      };
    default:
      return defaultAuth;
  }
}

function mapInsomniaBody(rawBody: unknown): RequestBody {
  if (!isRecord(rawBody)) {
    return { type: "none" };
  }

  const mime = readString(rawBody.mimeType).toLowerCase();

  if (mime.includes("graphql")) {
    const rawText = normalizeInsomniaTemplates(readString(rawBody.text));
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (isRecord(parsed)) {
        const query = readString(parsed.query);
        const vars =
          parsed.variables !== undefined && parsed.variables !== null
            ? typeof parsed.variables === "string"
              ? parsed.variables
              : JSON.stringify(parsed.variables, null, 2)
            : "";
        return { type: "graphql", query, variables: vars };
      }
    } catch {
      // Fallback to raw query text
    }
    return { type: "graphql", query: rawText, variables: "" };
  }

  if (mime.includes("application/json") || mime.includes("+json")) {
    return {
      type: "json",
      content: normalizeInsomniaTemplates(readString(rawBody.text)),
    };
  }

  if (mime.includes("xml")) {
    return {
      type: "xml",
      content: normalizeInsomniaTemplates(readString(rawBody.text)),
    };
  }

  if (mime.includes("application/x-www-form-urlencoded")) {
    const rawParams = Array.isArray(rawBody.params) ? rawBody.params : [];
    const fields: KeyValueItem[] = rawParams.filter(isRecord).map((p) => {
      const item = createKeyValueItem(
        normalizeInsomniaTemplates(readString(p.name)),
        normalizeInsomniaTemplates(readString(p.value)),
        p.disabled !== true,
      );
      const desc = readString(p.description);
      if (desc) item.description = desc;
      return item;
    });
    return { type: "formUrlEncoded", fields };
  }

  if (mime.includes("multipart/form-data")) {
    const rawParams = Array.isArray(rawBody.params) ? rawBody.params : [];
    const fields: MultipartField[] = rawParams.filter(isRecord).map((p) => {
      const isFile = p.type === "file" || typeof p.fileName === "string";
      const val = isFile
        ? readString(p.fileName || p.value)
        : normalizeInsomniaTemplates(readString(p.value));
      return createMultipartField(
        isFile ? "file" : "text",
        normalizeInsomniaTemplates(readString(p.name)),
        val,
        p.disabled !== true,
      );
    });
    return { type: "multipart", fields };
  }

  if (mime.includes("octet-stream") || (typeof rawBody.fileName === "string" && rawBody.fileName)) {
    const filePath = readString(rawBody.fileName);
    const segments = filePath.split(/[\\/]/);
    const fileName = segments[segments.length - 1] || undefined;
    return {
      type: "binary",
      filePath,
      ...(fileName ? { fileName } : {}),
    };
  }

  if (typeof rawBody.text === "string" && rawBody.text !== "") {
    return {
      type: "text",
      content: normalizeInsomniaTemplates(rawBody.text),
    };
  }

  return { type: "none" };
}

function mapInsomniaKeyValues(rawList: unknown): KeyValueItem[] {
  if (!Array.isArray(rawList)) return [];
  const items: KeyValueItem[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const name = normalizeInsomniaTemplates(readString(entry.name));
    const value = normalizeInsomniaTemplates(readString(entry.value));
    if (!name && !value) continue;
    const item = createKeyValueItem(name, value, entry.disabled !== true);
    const desc = readString(entry.description);
    if (desc) item.description = desc;
    items.push(item);
  }
  return items;
}

function flattenEnvData(
  data: unknown,
  prefix = "",
  out: EnvironmentVariable[] = [],
): EnvironmentVariable[] {
  if (!isRecord(data)) return out;
  for (const [k, v] of Object.entries(data)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) {
      out.push(createEnvironmentVariable(fullKey, "", true, false));
    } else if (isRecord(v)) {
      flattenEnvData(v, fullKey, out);
    } else if (Array.isArray(v)) {
      out.push(createEnvironmentVariable(fullKey, JSON.stringify(v), true, false));
    } else {
      out.push(
        createEnvironmentVariable(
          fullKey,
          normalizeInsomniaTemplates(String(v)),
          true,
          false,
        ),
      );
    }
  }
  return out;
}

function mapInsomniaScripts(rawScripts: unknown): RequestScripts {
  if (!isRecord(rawScripts)) return {};
  const pre = readString(rawScripts.preRequest).trim();
  const after = readString(rawScripts.afterResponse).trim();
  return {
    ...(pre ? { preRequestScript: pre } : {}),
    ...(after ? { postResponseScript: after } : {}),
  };
}

function importInsomniaV4(root: Record<string, unknown>): ImportedInsomniaResult {
  const resources = Array.isArray(root.resources) ? root.resources.filter(isRecord) : [];
  const now = new Date().toISOString();
  const warnings: string[] = [];

  const workspaces = resources.filter((r) => r._type === "workspace");
  const requestGroups = resources.filter((r) => r._type === "request_group");
  const requestResources = resources.filter((r) => r._type === "request");
  const envResources = resources.filter((r) => r._type === "environment");

  // Map original Insomnia IDs to Tupã IDs
  const workspaceToCollectionId = new Map<string, string>();
  const collectionsById = new Map<string, ImportedCollectionResult>();

  if (workspaces.length === 0) {
    // Fallback default collection if export omitted a workspace node
    const colId = generateId();
    collectionsById.set(colId, {
      collection: {
        schemaVersion: SCHEMA_VERSION,
        id: colId,
        name: "Imported Insomnia Collection",
        sortOrder: 0,
        settings: createDefaultInheritedSettings({ type: "none" }),
        variables: [],
        createdAt: now,
        updatedAt: now,
      },
      folders: [],
      requests: [],
      warnings: [],
    });
  } else {
    workspaces.forEach((ws, idx) => {
      const colId = generateId();
      const origId = readString(ws._id);
      if (origId) workspaceToCollectionId.set(origId, colId);
      collectionsById.set(colId, {
        collection: {
          schemaVersion: SCHEMA_VERSION,
          id: colId,
          name: readString(ws.name) || "Imported Insomnia Collection",
          sortOrder: idx * 10,
          settings: createDefaultInheritedSettings({ type: "none" }),
          variables: [],
          docs: readString(ws.description) || undefined,
          createdAt: now,
          updatedAt: now,
        },
        folders: [],
        requests: [],
        warnings: [],
      });
    });
  }

  const defaultCollectionId = Array.from(collectionsById.keys())[0] ?? generateId();

  // Build lookup of request_groups by original ID so we can resolve parent workspace
  const groupByOrigId = new Map<string, Record<string, unknown>>();
  for (const grp of requestGroups) {
    const id = readString(grp._id);
    if (id) groupByOrigId.set(id, grp);
  }

  const resolveCollectionIdForParent = (parentId: string): string => {
    const visited = new Set<string>();
    let curr = parentId;
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      const colId = workspaceToCollectionId.get(curr);
      if (colId) return colId;
      const grp = groupByOrigId.get(curr);
      if (!grp) break;
      curr = readString(grp.parentId);
    }
    return defaultCollectionId;
  };

  // Pre-assign folder IDs so parent references resolve regardless of resource ordering
  const groupOrigToFolderId = new Map<string, string>();
  for (const grp of requestGroups) {
    const origId = readString(grp._id);
    if (origId) {
      groupOrigToFolderId.set(origId, generateId());
    }
  }

  // Create folders
  const sortedGroups = requestGroups.slice().sort(
    (a, b) => Number(a.metaSortKey ?? 0) - Number(b.metaSortKey ?? 0),
  );
  sortedGroups.forEach((grp, idx) => {
    const origId = readString(grp._id);
    const parentId = readString(grp.parentId);
    const folderId = groupOrigToFolderId.get(origId) ?? generateId();
    const colId = resolveCollectionIdForParent(parentId);
    const parentFolderId = groupOrigToFolderId.get(parentId) ?? null;

    const settings = createDefaultInheritedSettings(
      mapInsomniaAuth(grp.authentication, { type: "inherit" }),
    );
    settings.headers = mapInsomniaKeyValues(grp.headers);
    settings.scripts = mapInsomniaScripts({
      preRequest: grp.preRequestScript,
      afterResponse: grp.afterResponseScript,
    });

    const target = collectionsById.get(colId);
    if (target) {
      target.folders.push({
        schemaVersion: SCHEMA_VERSION,
        id: folderId,
        collectionId: colId,
        parentFolderId,
        name: readString(grp.name) || "Folder",
        sortOrder: (idx + 1) * 10,
        settings,
        docs: readString(grp.description) || undefined,
        createdAt: now,
        updatedAt: now,
      });
    }
  });

  // Create requests
  const sortedRequests = requestResources.slice().sort(
    (a, b) => Number(a.metaSortKey ?? 0) - Number(b.metaSortKey ?? 0),
  );
  sortedRequests.forEach((req, idx) => {
    const parentId = readString(req.parentId);
    const colId = resolveCollectionIdForParent(parentId);
    const folderId = groupOrigToFolderId.get(parentId) ?? null;
    const url = normalizeInsomniaTemplates(readString(req.url));
    const method = (readString(req.method) || "GET").toUpperCase();

    const explicitQuery = mapInsomniaKeyValues(req.parameters);
    const queryParams =
      explicitQuery.length > 0 ? explicitQuery : syncQueryParamsFromUrl(url, []);

    const explicitPathParams = mapInsomniaKeyValues(req.pathParameters);
    const pathParams = syncPathParams(url, explicitPathParams);

    const headers = mapInsomniaKeyValues(req.headers);
    const auth = mapInsomniaAuth(req.authentication, { type: "inherit" });
    const body = mapInsomniaBody(req.body);
    const scripts = mapInsomniaScripts({
      preRequest: req.preRequestScript,
      afterResponse: req.afterResponseScript,
    });

    const target = collectionsById.get(colId);
    if (target) {
      target.requests.push(
        createDefaultRequest({
          collectionId: colId,
          folderId,
          name: readString(req.name) || `${method} ${url}`,
          sortOrder: (idx + 1) * 10,
          method,
          url,
          queryParams,
          pathParams,
          headers,
          auth,
          body,
          scripts,
          docs: readString(req.description) || undefined,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
  });

  // Process environments (base environment attaches vars to collection + creates Environment if non-empty, sub-environments become named Environments)
  const environments: Environment[] = [];
  envResources.forEach((envRes, idx) => {
    const parentId = readString(envRes.parentId);
    const vars = flattenEnvData(envRes.data);
    const isBase = workspaceToCollectionId.has(parentId);

    if (isBase) {
      const colId = workspaceToCollectionId.get(parentId);
      const target = colId ? collectionsById.get(colId) : undefined;
      if (target && vars.length > 0) {
        target.collection.variables.push(...vars);
      }
      if (vars.length > 0) {
        environments.push({
          schemaVersion: SCHEMA_VERSION,
          id: generateId(),
          name: readString(envRes.name) || "Base Environment",
          kind: "named",
          sortOrder: idx * 10,
          variables: vars.map((v) => ({ ...v, id: generateId() })),
          createdAt: now,
          updatedAt: now,
        });
      }
    } else {
      environments.push({
        schemaVersion: SCHEMA_VERSION,
        id: generateId(),
        name: readString(envRes.name) || "Insomnia Environment",
        kind: "named",
        sortOrder: idx * 10,
        variables: vars,
        createdAt: now,
        updatedAt: now,
      });
    }
  });

  return {
    collections: Array.from(collectionsById.values()),
    environments,
    warnings,
  };
}

function importInsomniaV5(root: Record<string, unknown>): ImportedInsomniaResult {
  const now = new Date().toISOString();
  const warnings: string[] = [];
  const docType = readString(root.type).toLowerCase();
  const meta = isRecord(root.meta) ? root.meta : {};

  // Standalone v5 Environment export
  if (docType.includes("environment.insomnia.rest")) {
    const envName = readString(root.name) || readString(meta.name) || "Insomnia Environment";
    const envs: Environment[] = [];
    const baseData = isRecord(root.data)
      ? root.data
      : isRecord(root.environments) && isRecord(root.environments.data)
        ? root.environments.data
        : undefined;
    if (baseData) {
      envs.push({
        schemaVersion: SCHEMA_VERSION,
        id: generateId(),
        name: envName,
        kind: "named",
        sortOrder: 0,
        variables: flattenEnvData(baseData),
        createdAt: now,
        updatedAt: now,
      });
    }
    return { collections: [], environments: envs, warnings };
  }

  const collectionId = generateId();
  const collectionName =
    readString(root.name) || readString(meta.name) || "Imported Insomnia Collection";
  const collectionDocs = readString(meta.description) || readString(root.description) || undefined;

  const collection: Collection = {
    schemaVersion: SCHEMA_VERSION,
    id: collectionId,
    name: collectionName,
    sortOrder: 0,
    settings: createDefaultInheritedSettings({ type: "none" }),
    variables: [],
    docs: collectionDocs,
    createdAt: now,
    updatedAt: now,
  };

  const folders: Folder[] = [];
  const requests: HttpRequest[] = [];

  const visitNodes = (nodes: unknown[], parentFolderId: string | null): void => {
    nodes.forEach((rawNode, idx) => {
      if (!isRecord(rawNode)) return;
      const sortOrder = (idx + 1) * 10;
      const nodeMeta = isRecord(rawNode.meta) ? rawNode.meta : {};
      const nodeName = readString(rawNode.name) || readString(nodeMeta.name) || "Untitled";
      const nodeDocs =
        readString(nodeMeta.description) || readString(rawNode.description) || undefined;

      // Folder node: has `children` array (and no `url`)
      if (Array.isArray(rawNode.children) && typeof rawNode.url !== "string") {
        const folderId = generateId();
        const settings = createDefaultInheritedSettings(
          mapInsomniaAuth(rawNode.authentication, { type: "inherit" }),
        );
        settings.headers = mapInsomniaKeyValues(rawNode.headers);
        settings.scripts = mapInsomniaScripts(rawNode.scripts);

        folders.push({
          schemaVersion: SCHEMA_VERSION,
          id: folderId,
          collectionId,
          parentFolderId,
          name: nodeName,
          sortOrder,
          settings,
          docs: nodeDocs,
          createdAt: now,
          updatedAt: now,
        });

        visitNodes(rawNode.children, folderId);
        return;
      }

      // Request node
      const url = normalizeInsomniaTemplates(readString(rawNode.url));
      const method = (readString(rawNode.method) || "GET").toUpperCase();
      const explicitQuery = mapInsomniaKeyValues(rawNode.parameters);
      const queryParams =
        explicitQuery.length > 0 ? explicitQuery : syncQueryParamsFromUrl(url, []);
      const explicitPath = mapInsomniaKeyValues(rawNode.pathParameters);
      const pathParams = syncPathParams(url, explicitPath);
      const headers = mapInsomniaKeyValues(rawNode.headers);
      const auth = mapInsomniaAuth(rawNode.authentication, { type: "inherit" });
      const body = mapInsomniaBody(rawNode.body);
      const scripts = mapInsomniaScripts(rawNode.scripts);

      requests.push(
        createDefaultRequest({
          collectionId,
          folderId: parentFolderId,
          name: nodeName,
          sortOrder,
          method,
          url,
          queryParams,
          pathParams,
          headers,
          auth,
          body,
          scripts,
          docs: nodeDocs,
          createdAt: now,
          updatedAt: now,
        }),
      );
    });
  };

  if (Array.isArray(root.collection)) {
    visitNodes(root.collection, null);
  }

  // Environments in Insomnia v5
  const environments: Environment[] = [];
  if (isRecord(root.environments)) {
    const envBlock = root.environments;
    const baseVars = flattenEnvData(envBlock.data);
    if (baseVars.length > 0) {
      collection.variables.push(...baseVars);
      environments.push({
        schemaVersion: SCHEMA_VERSION,
        id: generateId(),
        name: readString(envBlock.name) || "Base Environment",
        kind: "named",
        sortOrder: 0,
        variables: baseVars.map((v) => ({ ...v, id: generateId() })),
        createdAt: now,
        updatedAt: now,
      });
    }

    if (Array.isArray(envBlock.subEnvironments)) {
      envBlock.subEnvironments.filter(isRecord).forEach((sub, idx) => {
        environments.push({
          schemaVersion: SCHEMA_VERSION,
          id: generateId(),
          name: readString(sub.name) || `Environment ${idx + 1}`,
          kind: "named",
          sortOrder: (idx + 1) * 10,
          variables: flattenEnvData(sub.data),
          createdAt: now,
          updatedAt: now,
        });
      });
    }
  }

  return {
    collections: [{ collection, folders, requests, warnings }],
    environments,
    warnings,
  };
}

/**
 * Imports an Insomnia v4 (JSON) or Insomnia v5 (YAML or JSON) export into Tupã HTTP
 * collections, folders, requests, and environments.
 */
export function importInsomniaExport(
  jsonOrYaml: string | Record<string, unknown>,
): ImportedInsomniaResult {
  const parsed: unknown =
    typeof jsonOrYaml === "string" ? parseYaml(jsonOrYaml) : jsonOrYaml;

  if (!isRecord(parsed)) {
    throw new Error("Invalid Insomnia export: expected an object.");
  }

  if (parsed._type === "export" || Array.isArray(parsed.resources)) {
    return importInsomniaV4(parsed);
  }

  if (
    (typeof parsed.type === "string" && parsed.type.toLowerCase().includes("insomnia.rest")) ||
    Array.isArray(parsed.collection)
  ) {
    return importInsomniaV5(parsed);
  }

  throw new Error(
    "Unrecognized Insomnia export format: expected Insomnia v4 ('resources') or v5 ('collection.insomnia.rest/5.0').",
  );
}
