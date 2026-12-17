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
  type EnvironmentVariable,
  type Folder,
  type HttpRequest,
  type KeyValueItem,
  type MultipartField,
  type RequestBody,
} from "../../shared/models";
import { splitUrlParts, syncPathParams } from "../http/url";
import type { ImportedCollectionResult } from "./postman";
import { parseYaml, stringifyYaml } from "./yaml";

export interface OpenApiImportOptions {
  sourceUrl?: string;
}

export interface OpenApiResyncInput {
  collection: Collection;
  folders: Folder[];
  requests: HttpRequest[];
}

export interface OpenApiResyncOptions {
  removeDeletedEndpoints?: boolean;
  sourceUrl?: string;
}

export interface OpenApiResyncResult {
  collection: Collection;
  folders: Folder[];
  requests: HttpRequest[];
  added: string[];
  updated: string[];
  removed: string[];
  warnings: string[];
}

const HTTP_METHOD_KEYS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/**
 * Resolves a local JSON Pointer `$ref` (`#/components/schemas/User`) against the root document,
 * with cycle protection and OpenAPI 3.1 sibling property merging.
 */
function resolveRef(
  root: Record<string, unknown>,
  node: unknown,
  visited = new Set<string>(),
): unknown {
  if (!isRecord(node) || typeof node.$ref !== "string") {
    return node;
  }

  const ref = node.$ref;
  if (!ref.startsWith("#/")) {
    return node;
  }

  if (visited.has(ref)) {
    return {};
  }

  const pointerSegments = ref
    .slice(2)
    .split("/")
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));

  let current: unknown = root;
  for (const segment of pointerSegments) {
    if (isRecord(current) && segment in current) {
      current = current[segment];
    } else if (Array.isArray(current)) {
      const idx = Number(segment);
      if (Number.isInteger(idx) && idx >= 0 && idx < current.length) {
        current = current[idx];
      } else {
        return node;
      }
    } else {
      return node;
    }
  }

  const nextVisited = new Set(visited);
  nextVisited.add(ref);
  const resolvedTarget = resolveRef(root, current, nextVisited);

  // Preserve sibling overrides (OpenAPI 3.1 allows sibling description/summary/example alongside $ref)
  const siblingKeys = Object.keys(node).filter((k) => k !== "$ref");
  if (siblingKeys.length > 0 && isRecord(resolvedTarget)) {
    const merged: Record<string, unknown> = { ...resolvedTarget };
    for (const key of siblingKeys) {
      merged[key] = node[key];
    }
    return merged;
  }

  return resolvedTarget;
}

function normalizeSchemaType(rawType: unknown): string | undefined {
  if (typeof rawType === "string") return rawType;
  if (Array.isArray(rawType)) {
    const nonNull = rawType.find((t) => typeof t === "string" && t !== "null");
    if (typeof nonNull === "string") return nonNull;
    if (typeof rawType[0] === "string") return rawType[0];
  }
  return undefined;
}

function sampleForStringFormat(format?: string): string {
  switch (format) {
    case "email":
    case "idn-email":
      return "user@example.com";
    case "uuid":
      return "00000000-0000-4000-8000-000000000000";
    case "date":
      return "2025-01-01";
    case "date-time":
      return "2025-01-01T00:00:00Z";
    case "uri":
    case "url":
      return "https://example.com";
    case "hostname":
      return "example.com";
    case "ipv4":
      return "127.0.0.1";
    case "ipv6":
      return "::1";
    case "binary":
    case "byte":
      return "";
    default:
      return "string";
  }
}

/**
 * Generates a realistic sample JSON value from an OpenAPI / JSON Schema definition.
 */
function generateSchemaSkeleton(
  root: Record<string, unknown>,
  rawSchema: unknown,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  if (depth > 8 || !isRecord(rawSchema)) {
    return undefined;
  }

  let schemaObj: Record<string, unknown> = rawSchema;
  if (typeof rawSchema.$ref === "string") {
    const ref = rawSchema.$ref;
    if (visited.has(ref)) {
      return {};
    }
    const nextVisited = new Set(visited);
    nextVisited.add(ref);
    const resolved = resolveRef(root, rawSchema, visited);
    if (!isRecord(resolved)) return undefined;
    schemaObj = resolved;
    visited = nextVisited;
  }

  if (schemaObj.example !== undefined) {
    return schemaObj.example;
  }
  if (Array.isArray(schemaObj.examples) && schemaObj.examples.length > 0) {
    return schemaObj.examples[0];
  }
  if (schemaObj.default !== undefined) {
    return schemaObj.default;
  }
  if (schemaObj.const !== undefined) {
    return schemaObj.const;
  }
  if (Array.isArray(schemaObj.enum) && schemaObj.enum.length > 0) {
    return schemaObj.enum[0];
  }

  if (Array.isArray(schemaObj.allOf) && schemaObj.allOf.length > 0) {
    const merged: Record<string, unknown> = {};
    for (const part of schemaObj.allOf) {
      const generated = generateSchemaSkeleton(root, part, visited, depth + 1);
      if (isRecord(generated)) {
        Object.assign(merged, generated);
      }
    }
    return merged;
  }

  if (Array.isArray(schemaObj.oneOf) && schemaObj.oneOf.length > 0) {
    return generateSchemaSkeleton(root, schemaObj.oneOf[0], visited, depth + 1);
  }
  if (Array.isArray(schemaObj.anyOf) && schemaObj.anyOf.length > 0) {
    return generateSchemaSkeleton(root, schemaObj.anyOf[0], visited, depth + 1);
  }

  const schemaType =
    normalizeSchemaType(schemaObj.type) ??
    (isRecord(schemaObj.properties) ? "object" : schemaObj.items !== undefined ? "array" : undefined);

  switch (schemaType) {
    case "object": {
      const result: Record<string, unknown> = {};
      if (isRecord(schemaObj.properties)) {
        for (const [propName, propSchema] of Object.entries(schemaObj.properties)) {
          if (isRecord(propSchema) && propSchema.readOnly === true) {
            continue;
          }
          const val = generateSchemaSkeleton(root, propSchema, visited, depth + 1);
          result[propName] = val !== undefined ? val : null;
        }
      }
      return result;
    }
    case "array": {
      if (schemaObj.items !== undefined) {
        const item = generateSchemaSkeleton(root, schemaObj.items, visited, depth + 1);
        return item !== undefined ? [item] : [];
      }
      return [];
    }
    case "integer":
    case "number": {
      if (typeof schemaObj.minimum === "number") return schemaObj.minimum;
      return 0;
    }
    case "boolean":
      return false;
    case "string": {
      const format = typeof schemaObj.format === "string" ? schemaObj.format : undefined;
      return sampleForStringFormat(format);
    }
    case "null":
      return null;
    default:
      return {};
  }
}

function convertOpenApiPathToTupa(openApiPath: string): string {
  // Convert `/users/{userId}/posts/{postId}` -> `/users/:userId/posts/:postId`
  return openApiPath.replace(/\{([A-Za-z_][A-Za-z0-9_-]*)\}/g, ":$1");
}

function convertTupaPathToOpenApi(tupaPath: string): string {
  // Convert `/users/:userId/posts/:postId` -> `/users/{userId}/posts/{postId}`
  return tupaPath
    .split("/")
    .map((seg) => {
      const match = seg.match(/^:([A-Za-z_][A-Za-z0-9_-]*)$/);
      return match && match[1] ? `{${match[1]}}` : seg;
    })
    .join("/");
}

function mapSecuritySchemeToAuth(
  root: Record<string, unknown>,
  rawScheme: unknown,
): AuthConfig | null {
  const scheme = resolveRef(root, rawScheme);
  if (!isRecord(scheme) || typeof scheme.type !== "string") {
    return null;
  }

  const type = scheme.type.toLowerCase();
  if (type === "basic") {
    // Swagger 2.0 `type: basic`
    return {
      type: "basic",
      username: "{{username}}",
      password: "{{password}}",
    };
  }

  if (type === "http") {
    const httpScheme = readString(scheme.scheme).toLowerCase();
    if (httpScheme === "basic") {
      return {
        type: "basic",
        username: "{{username}}",
        password: "{{password}}",
      };
    }
    if (httpScheme === "bearer") {
      return {
        type: "bearer",
        token: "{{bearerToken}}",
        prefix: "Bearer",
      };
    }
    if (httpScheme === "digest") {
      return {
        type: "digest",
        username: "{{username}}",
        password: "{{password}}",
      };
    }
  }

  if (type === "apikey") {
    const keyName = readString(scheme.name) || "X-API-Key";
    const addTo: "header" | "query" =
      readString(scheme.in).toLowerCase() === "query" ? "query" : "header";
    return {
      type: "apiKey",
      key: keyName,
      value: "{{apiKey}}",
      addTo,
    };
  }

  if (type === "oauth2") {
    // OpenAPI 3.x `flows`
    if (isRecord(scheme.flows)) {
      const flows = scheme.flows;
      const pickFlow = (
        key: string,
        grantType: "authorization_code" | "client_credentials" | "password" | "implicit",
      ): AuthConfig | null => {
        const flow = flows[key];
        if (!isRecord(flow)) return null;
        const scopes = isRecord(flow.scopes) ? Object.keys(flow.scopes).join(" ") : undefined;
        return {
          type: "oauth2",
          grantType,
          authUrl: readString(flow.authorizationUrl) || undefined,
          tokenUrl: readString(flow.tokenUrl),
          clientId: "{{clientId}}",
          clientSecret: "{{clientSecret}}",
          ...(scopes ? { scope: scopes } : {}),
          clientAuth: "header",
          tokenPrefix: "Bearer",
        };
      };

      return (
        pickFlow("authorizationCode", "authorization_code") ??
        pickFlow("clientCredentials", "client_credentials") ??
        pickFlow("password", "password") ??
        pickFlow("implicit", "implicit")
      );
    }

    // Swagger 2.0 `flow`
    const flowStr = readString(scheme.flow).toLowerCase();
    const grantType =
      flowStr === "application"
        ? "client_credentials"
        : flowStr === "password"
          ? "password"
          : flowStr === "implicit"
            ? "implicit"
            : "authorization_code";
    const scopes = isRecord(scheme.scopes) ? Object.keys(scheme.scopes).join(" ") : undefined;
    return {
      type: "oauth2",
      grantType,
      authUrl: readString(scheme.authorizationUrl) || undefined,
      tokenUrl: readString(scheme.tokenUrl),
      clientId: "{{clientId}}",
      clientSecret: "{{clientSecret}}",
      ...(scopes ? { scope: scopes } : {}),
      clientAuth: "header",
      tokenPrefix: "Bearer",
    };
  }

  return null;
}

function resolveSecurityRequirement(
  root: Record<string, unknown>,
  securityArray: unknown,
  schemesMap: Record<string, unknown>,
): AuthConfig | undefined {
  if (!Array.isArray(securityArray)) {
    return undefined;
  }
  if (securityArray.length === 0) {
    return { type: "none" };
  }
  for (const requirement of securityArray) {
    if (!isRecord(requirement)) continue;
    const schemeNames = Object.keys(requirement);
    for (const schemeName of schemeNames) {
      const rawScheme = schemesMap[schemeName];
      if (!rawScheme) continue;
      const mapped = mapSecuritySchemeToAuth(root, rawScheme);
      if (mapped) {
        if (mapped.type === "oauth2") {
          const reqScopes = requirement[schemeName];
          if (Array.isArray(reqScopes) && reqScopes.length > 0) {
            return {
              ...mapped,
              scope: reqScopes.map(readString).filter(Boolean).join(" "),
            };
          }
        }
        return mapped;
      }
    }
  }
  return undefined;
}

function extractBaseUrlAndVariables(
  spec: Record<string, unknown>,
  isSwagger2: boolean,
): { baseUrlValue: string; serverVars: EnvironmentVariable[] } {
  const serverVars: EnvironmentVariable[] = [];

  if (isSwagger2) {
    const schemes = Array.isArray(spec.schemes) ? spec.schemes.map(readString) : [];
    const scheme = schemes.includes("https") ? "https" : schemes[0] || "https";
    const host = readString(spec.host).trim();
    const basePath = readString(spec.basePath).trim();
    let baseUrlValue = "";
    if (host) {
      const cleanBasePath = basePath && basePath !== "/" ? `/${basePath.replace(/^\/+|\/+$/g, "")}` : "";
      baseUrlValue = `${scheme}://${host.replace(/\/+$/, "")}${cleanBasePath}`;
    } else if (basePath && basePath !== "/") {
      baseUrlValue = basePath.replace(/\/+$/, "");
    }
    return { baseUrlValue, serverVars };
  }

  const servers = Array.isArray(spec.servers) ? spec.servers : [];
  const firstServer = servers.find(isRecord);
  if (!firstServer) {
    return { baseUrlValue: "", serverVars };
  }

  let url = readString(firstServer.url).trim();
  if (isRecord(firstServer.variables)) {
    for (const [varName, rawVarDef] of Object.entries(firstServer.variables)) {
      if (!isRecord(rawVarDef)) continue;
      const defaultVal = readString(rawVarDef.default);
      serverVars.push(createEnvironmentVariable(varName, defaultVal, true, false));
      url = url.replace(new RegExp(`\\{${varName}\\}`, "g"), defaultVal);
    }
  }

  return {
    baseUrlValue: url.replace(/\/+$/, ""),
    serverVars,
  };
}

/** Names of `{{var}}` placeholders referenced by a templated server URL (e.g. `{{baseUrl}}/v1`). */
function extractTemplatePlaceholders(text: string): string[] {
  const names: string[] = [];
  for (const m of text.matchAll(/\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g)) {
    const name = m[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function extractParameterSampleValue(
  root: Record<string, unknown>,
  param: Record<string, unknown>,
): string {
  if (param.example !== undefined) return readString(param.example);
  if (param.default !== undefined) return readString(param.default);
  if (isRecord(param.examples)) {
    const firstKey = Object.keys(param.examples)[0];
    if (firstKey) {
      const exObj = resolveRef(root, param.examples[firstKey]);
      if (isRecord(exObj) && exObj.value !== undefined) {
        return readString(exObj.value);
      }
    }
  }
  if (isRecord(param.schema)) {
    const resolvedSchema = resolveRef(root, param.schema);
    if (isRecord(resolvedSchema)) {
      if (resolvedSchema.example !== undefined) return readString(resolvedSchema.example);
      if (resolvedSchema.default !== undefined) return readString(resolvedSchema.default);
      if (Array.isArray(resolvedSchema.enum) && resolvedSchema.enum.length > 0) {
        return readString(resolvedSchema.enum[0]);
      }
    }
  }
  return "";
}

function buildBodyFromOpenApi3(
  root: Record<string, unknown>,
  rawRequestBody: unknown,
): { body: RequestBody; contentTypeHeader?: string } {
  const reqBody = resolveRef(root, rawRequestBody);
  if (!isRecord(reqBody) || !isRecord(reqBody.content)) {
    return { body: { type: "none" } };
  }

  const content = reqBody.content;
  const mediaTypes = Object.keys(content);
  if (mediaTypes.length === 0) {
    return { body: { type: "none" } };
  }

  // Pick preferred media type
  const preferred =
    mediaTypes.find((mt) => mt.toLowerCase().includes("application/json")) ??
    mediaTypes.find((mt) => mt.toLowerCase().includes("+json")) ??
    mediaTypes.find((mt) => mt.toLowerCase().includes("application/x-www-form-urlencoded")) ??
    mediaTypes.find((mt) => mt.toLowerCase().includes("multipart/form-data")) ??
    mediaTypes.find((mt) => mt.toLowerCase().includes("xml")) ??
    mediaTypes[0] ??
    "";

  const mediaObj = resolveRef(root, content[preferred]);
  if (!isRecord(mediaObj)) {
    return { body: { type: "none" } };
  }

  const lowerMt = preferred.toLowerCase();

  // Extract explicit example if available
  let explicitExample: unknown = mediaObj.example;
  if (explicitExample === undefined && isRecord(mediaObj.examples)) {
    const firstKey = Object.keys(mediaObj.examples)[0];
    if (firstKey) {
      const exEntry = resolveRef(root, mediaObj.examples[firstKey]);
      if (isRecord(exEntry) && exEntry.value !== undefined) {
        explicitExample = exEntry.value;
      }
    }
  }

  if (lowerMt.includes("application/x-www-form-urlencoded")) {
    const fields: KeyValueItem[] = [];
    const schema = resolveRef(root, mediaObj.schema);
    if (isRecord(schema) && isRecord(schema.properties)) {
      for (const [propName, propSchema] of Object.entries(schema.properties)) {
        const sample = generateSchemaSkeleton(root, propSchema);
        const val =
          sample === undefined || sample === null
            ? ""
            : typeof sample === "object"
              ? JSON.stringify(sample)
              : String(sample);
        fields.push(createKeyValueItem(propName, val, true));
      }
    } else if (isRecord(explicitExample)) {
      for (const [k, v] of Object.entries(explicitExample)) {
        fields.push(createKeyValueItem(k, readString(v), true));
      }
    }
    return { body: { type: "formUrlEncoded", fields }, contentTypeHeader: preferred };
  }

  if (lowerMt.includes("multipart/form-data")) {
    const fields: MultipartField[] = [];
    const schema = resolveRef(root, mediaObj.schema);
    if (isRecord(schema) && isRecord(schema.properties)) {
      for (const [propName, rawPropSchema] of Object.entries(schema.properties)) {
        const propSchema = resolveRef(root, rawPropSchema);
        const isBinary =
          isRecord(propSchema) &&
          (propSchema.format === "binary" || propSchema.format === "byte");
        if (isBinary) {
          fields.push(createMultipartField("file", propName, "", true));
        } else {
          const sample = generateSchemaSkeleton(root, propSchema);
          const val =
            sample === undefined || sample === null
              ? ""
              : typeof sample === "object"
                ? JSON.stringify(sample)
                : String(sample);
          fields.push(createMultipartField("text", propName, val, true));
        }
      }
    }
    return { body: { type: "multipart", fields } };
  }

  if (lowerMt.includes("json")) {
    const payload =
      explicitExample !== undefined
        ? explicitExample
        : generateSchemaSkeleton(root, mediaObj.schema) ?? {};
    const serialized =
      typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
    return { body: { type: "json", content: serialized }, contentTypeHeader: preferred };
  }

  if (lowerMt.includes("xml")) {
    const text =
      typeof explicitExample === "string"
        ? explicitExample
        : "<root></root>";
    return { body: { type: "xml", content: text }, contentTypeHeader: preferred };
  }

  if (lowerMt.includes("octet-stream")) {
    return { body: { type: "binary", filePath: "" }, contentTypeHeader: preferred };
  }

  const textVal =
    explicitExample !== undefined
      ? typeof explicitExample === "string"
        ? explicitExample
        : JSON.stringify(explicitExample, null, 2)
      : readString(generateSchemaSkeleton(root, mediaObj.schema));
  return { body: { type: "text", content: textVal }, contentTypeHeader: preferred };
}

/**
 * Imports an OpenAPI 3.0 / 3.1 or Swagger 2.0 specification (JSON, YAML, or parsed object)
 * into a Tupã HTTP Collection, tag-grouped Folders, and Requests.
 */
export function importOpenApiSpec(
  textOrObj: string | Record<string, unknown>,
  options: OpenApiImportOptions = {},
): ImportedCollectionResult {
  let rawSpec: unknown;
  if (typeof textOrObj === "string") {
    const trimmed = textOrObj.trim();
    if (!trimmed) {
      throw new Error("Empty OpenAPI specification.");
    }
    rawSpec = parseYaml(trimmed);
  } else {
    rawSpec = textOrObj;
  }

  if (!isRecord(rawSpec)) {
    throw new Error("Invalid OpenAPI specification: expected an object.");
  }

  const isOpenApi3 = typeof rawSpec.openapi === "string" && rawSpec.openapi.startsWith("3.");
  const isSwagger2 = rawSpec.swagger === "2.0";
  if (!isOpenApi3 && !isSwagger2) {
    throw new Error(
      "Unsupported specification: expected OpenAPI 3.x ('openapi') or Swagger 2.0 ('swagger: \"2.0\"').",
    );
  }

  const now = new Date().toISOString();
  const collectionId = generateId();
  const warnings: string[] = [];

  const info = isRecord(rawSpec.info) ? rawSpec.info : {};
  const title = readString(info.title) || "Imported OpenAPI Collection";
  const version = readString(info.version);
  const infoDesc = readString(info.description);
  const collectionDocs = [version ? `Version: ${version}` : "", infoDesc]
    .filter(Boolean)
    .join("\n\n") || undefined;

  const { baseUrlValue, serverVars } = extractBaseUrlAndVariables(rawSpec, isSwagger2);
  const variables: EnvironmentVariable[] = [];
  // A server URL that already uses `{{placeholders}}` (e.g. `{{baseUrl}}/v1`) must stay a
  // template: storing it as the value of `baseUrl` would make that variable reference itself.
  const templatedPlaceholders = baseUrlValue ? extractTemplatePlaceholders(baseUrlValue) : [];
  const isTemplatedBase = templatedPlaceholders.length > 0;
  if (baseUrlValue && !isTemplatedBase) {
    variables.push(createEnvironmentVariable("baseUrl", baseUrlValue, true, false));
  }
  for (const sv of serverVars) {
    if (sv.name !== "baseUrl" || isTemplatedBase) {
      variables.push(sv);
    }
  }
  if (isTemplatedBase) {
    // Do NOT create empty collection variables for the placeholders: collection scope outranks
    // environments, so an empty `baseUrl` here would shadow the user's environment value.
    warnings.push(
      `Server URL "${baseUrlValue}" uses variables (${templatedPlaceholders
        .map((n) => `{{${n}}}`)
        .join(", ")}). Define them in the active/global environment (or collection variables).`,
    );
  } else if (!baseUrlValue) {
    warnings.push(
      "No server/host found in the spec: relative request paths have no base URL. Set a Base URL in the collection settings or add a {{baseUrl}} variable.",
    );
  }

  const securitySchemes: Record<string, unknown> = isSwagger2
    ? isRecord(rawSpec.securityDefinitions)
      ? rawSpec.securityDefinitions
      : {}
    : isRecord(rawSpec.components) && isRecord(rawSpec.components.securitySchemes)
      ? rawSpec.components.securitySchemes
      : {};

  const collectionAuth =
    resolveSecurityRequirement(rawSpec, rawSpec.security, securitySchemes) ?? {
      type: "none",
    };

  const collectionSettings = createDefaultInheritedSettings(collectionAuth);
  if (baseUrlValue) {
    collectionSettings.baseUrl = isTemplatedBase ? baseUrlValue : "{{baseUrl}}";
  }

  const collection: Collection = {
    schemaVersion: SCHEMA_VERSION,
    id: collectionId,
    name: title,
    sortOrder: 0,
    settings: collectionSettings,
    variables,
    docs: collectionDocs,
    ...(options.sourceUrl
      ? {
          sourceSync: {
            kind: "openapi",
            url: options.sourceUrl,
            lastSyncedAt: now,
          },
        }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  // Create tag folders
  const folders: Folder[] = [];
  const folderByTagLower = new Map<string, Folder>();
  let folderSort = 10;

  const ensureTagFolder = (tagName: string, description?: string): Folder => {
    const key = tagName.trim().toLowerCase();
    const existing = folderByTagLower.get(key);
    if (existing) return existing;

    const folder: Folder = {
      schemaVersion: SCHEMA_VERSION,
      id: generateId(),
      collectionId,
      parentFolderId: null,
      name: tagName.trim(),
      sortOrder: folderSort,
      settings: createDefaultInheritedSettings({ type: "inherit" }),
      docs: description || undefined,
      createdAt: now,
      updatedAt: now,
    };
    folderSort += 10;
    folders.push(folder);
    folderByTagLower.set(key, folder);
    return folder;
  };

  if (Array.isArray(rawSpec.tags)) {
    for (const rawTag of rawSpec.tags) {
      if (!isRecord(rawTag)) continue;
      const name = readString(rawTag.name).trim();
      if (!name) continue;
      ensureTagFolder(name, readString(rawTag.description));
    }
  }

  const requests: HttpRequest[] = [];
  const pathsObj = isRecord(rawSpec.paths) ? rawSpec.paths : {};
  let reqSort = 10;

  for (const [openApiPath, rawPathItem] of Object.entries(pathsObj)) {
    const pathItem = resolveRef(rawSpec, rawPathItem);
    if (!isRecord(pathItem)) continue;

    const pathLevelParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    const tupaPath = convertOpenApiPathToTupa(openApiPath);

    for (const [methodKey, rawOperation] of Object.entries(pathItem)) {
      if (!HTTP_METHOD_KEYS.has(methodKey.toLowerCase())) continue;
      const operation = resolveRef(rawSpec, rawOperation);
      if (!isRecord(operation)) continue;

      const method = methodKey.toUpperCase();
      const opTags = Array.isArray(operation.tags)
        ? operation.tags.map(readString).filter(Boolean)
        : [];
      const folder = opTags[0] ? ensureTagFolder(opTags[0]) : null;

      // Merge path-level and operation-level parameters (operation overrides by name+in)
      const mergedParamsMap = new Map<string, Record<string, unknown>>();
      const addParams = (list: unknown[]): void => {
        for (const rawParam of list) {
          const param = resolveRef(rawSpec, rawParam);
          if (!isRecord(param)) continue;
          const pName = readString(param.name);
          const pIn = readString(param.in).toLowerCase();
          if (!pName || !pIn) continue;
          mergedParamsMap.set(`${pIn}:${pName}`, param);
        }
      };
      addParams(pathLevelParams);
      if (Array.isArray(operation.parameters)) {
        addParams(operation.parameters);
      }

      const pathParamsList: KeyValueItem[] = [];
      const queryParams: KeyValueItem[] = [];
      const headers: KeyValueItem[] = [];
      const cookies: string[] = [];
      const swaggerFormParams: Record<string, unknown>[] = [];
      let swaggerBodyParam: Record<string, unknown> | undefined;

      for (const param of mergedParamsMap.values()) {
        const pName = readString(param.name);
        const pIn = readString(param.in).toLowerCase();
        const sampleVal = extractParameterSampleValue(rawSpec, param);
        const desc = readString(param.description) || undefined;
        const required = param.required === true;

        switch (pIn) {
          case "path": {
            const item = createKeyValueItem(pName, sampleVal, true);
            if (desc) item.description = desc;
            pathParamsList.push(item);
            break;
          }
          case "query": {
            const item = createKeyValueItem(pName, sampleVal, required || sampleVal !== "");
            if (desc) item.description = desc;
            queryParams.push(item);
            break;
          }
          case "header": {
            const item = createKeyValueItem(pName, sampleVal, required || sampleVal !== "");
            if (desc) item.description = desc;
            headers.push(item);
            break;
          }
          case "cookie": {
            cookies.push(`${pName}=${sampleVal}`);
            break;
          }
          case "body": {
            swaggerBodyParam = param;
            break;
          }
          case "formdata": {
            swaggerFormParams.push(param);
            break;
          }
        }
      }

      if (cookies.length > 0) {
        headers.push(createKeyValueItem("Cookie", cookies.join("; "), true));
      }

      // Build request body
      let body: RequestBody = { type: "none" };
      let contentTypeHeader: string | undefined;

      if (isOpenApi3 && operation.requestBody !== undefined) {
        const built = buildBodyFromOpenApi3(rawSpec, operation.requestBody);
        body = built.body;
        contentTypeHeader = built.contentTypeHeader;
      } else if (isSwagger2) {
        const consumes = Array.isArray(operation.consumes)
          ? operation.consumes.map(readString)
          : Array.isArray(rawSpec.consumes)
            ? rawSpec.consumes.map(readString)
            : [];

        if (swaggerBodyParam) {
          const payload = generateSchemaSkeleton(rawSpec, swaggerBodyParam.schema) ?? {};
          const wantsXml =
            consumes.some((c) => c.includes("xml")) &&
            !consumes.some((c) => c.includes("json"));
          if (wantsXml) {
            body = { type: "xml", content: "<root></root>" };
            contentTypeHeader = "application/xml";
          } else {
            body = { type: "json", content: JSON.stringify(payload, null, 2) };
            contentTypeHeader = "application/json";
          }
        } else if (swaggerFormParams.length > 0) {
          const hasFile =
            swaggerFormParams.some((p) => p.type === "file") ||
            consumes.some((c) => c.includes("multipart/form-data"));
          if (hasFile) {
            body = {
              type: "multipart",
              fields: swaggerFormParams.map((p) =>
                createMultipartField(
                  p.type === "file" ? "file" : "text",
                  readString(p.name),
                  extractParameterSampleValue(rawSpec, p),
                  true,
                ),
              ),
            };
          } else {
            body = {
              type: "formUrlEncoded",
              fields: swaggerFormParams.map((p) =>
                createKeyValueItem(
                  readString(p.name),
                  extractParameterSampleValue(rawSpec, p),
                  true,
                ),
              ),
            };
          }
        }
      }

      if (
        contentTypeHeader &&
        !headers.some((h) => h.name.toLowerCase() === "content-type")
      ) {
        headers.push(createKeyValueItem("Content-Type", contentTypeHeader, true));
      }

      // Operation-level security override
      let auth: AuthConfig = { type: "inherit" };
      if ("security" in operation) {
        const opAuth = resolveSecurityRequirement(rawSpec, operation.security, securitySchemes);
        if (opAuth) {
          auth = opAuth;
        }
      }

      const name =
        readString(operation.summary).trim() ||
        readString(operation.operationId).trim() ||
        `${method} ${openApiPath}`;

      const opSummary = readString(operation.summary).trim();
      const opDesc = readString(operation.description).trim();
      const docs = [opSummary && opDesc ? opSummary : "", opDesc]
        .filter(Boolean)
        .join("\n\n") || undefined;

      const pathParams = syncPathParams(tupaPath, pathParamsList);

      requests.push(
        createDefaultRequest({
          collectionId,
          folderId: folder ? folder.id : null,
          name,
          sortOrder: reqSort,
          method,
          url: tupaPath,
          queryParams,
          pathParams,
          headers,
          auth,
          body,
          docs,
          createdAt: now,
          updatedAt: now,
        }),
      );
      reqSort += 10;
    }
  }

  return { collection, folders, requests, warnings };
}

function normalizeEndpointKey(method: string, url: string): string {
  const { base } = splitUrlParts(url);
  // Strip protocol+host or `{{baseUrl}}` prefix so relative & absolute representations match
  let pathOnly = base
    .replace(/^\{\{baseUrl\}\}/i, "")
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, "");
  pathOnly = pathOnly.replace(/\/+$/, "") || "/";
  if (!pathOnly.startsWith("/")) {
    pathOnly = `/${pathOnly}`;
  }
  return `${method.toUpperCase()} ${pathOnly}`;
}

function mergeKeyValueRowsPreservingUser(
  existingRows: KeyValueItem[],
  incomingRows: KeyValueItem[],
  caseInsensitive: boolean,
): KeyValueItem[] {
  const keyOf = (name: string): string =>
    caseInsensitive ? name.trim().toLowerCase() : name.trim();

  const existingByKey = new Map<string, KeyValueItem>();
  for (const row of existingRows) {
    existingByKey.set(keyOf(row.name), row);
  }

  const merged: KeyValueItem[] = [];
  const seenKeys = new Set<string>();

  // Preserve all existing user rows (keeping user-edited values, enabled state, IDs)
  for (const row of existingRows) {
    const k = keyOf(row.name);
    seenKeys.add(k);
    merged.push({ ...row });
  }

  // Append newly added rows from the updated OpenAPI spec
  for (const inc of incomingRows) {
    const k = keyOf(inc.name);
    if (!seenKeys.has(k)) {
      seenKeys.add(k);
      merged.push({ ...inc });
    }
  }

  return merged;
}

/**
 * Re-syncs an existing Tupã HTTP collection with a newly imported OpenAPI spec,
 * adding new endpoints and updating changed schemas/docs while preserving user-added
 * assertions, extractions, scripts, custom headers, and parameter values.
 */
export function mergeOpenApiResync(
  existing: OpenApiResyncInput,
  incoming: ImportedCollectionResult,
  options: OpenApiResyncOptions = {},
): OpenApiResyncResult {
  const now = new Date().toISOString();
  const collectionId = existing.collection.id;
  const warnings = [...incoming.warnings];

  // Merge collection variables (keep user values, add newly introduced ones)
  const existingVarNames = new Set(existing.collection.variables.map((v) => v.name));
  const mergedVariables = [
    ...existing.collection.variables,
    ...incoming.collection.variables.filter((v) => !existingVarNames.has(v.name)),
  ];

  const sourceUrl = options.sourceUrl ?? existing.collection.sourceSync?.url ?? incoming.collection.sourceSync?.url;
  const incomingBase = incoming.collection.settings.baseUrl?.trim();

  const mergedCollection: Collection = {
    ...existing.collection,
    settings: incomingBase
      ? { ...existing.collection.settings, baseUrl: incoming.collection.settings.baseUrl }
      : existing.collection.settings,
    docs: incoming.collection.docs ?? existing.collection.docs,
    variables: mergedVariables,
    ...(sourceUrl
      ? {
          sourceSync: {
            kind: "openapi",
            url: sourceUrl,
            lastSyncedAt: now,
          },
        }
      : {}),
    updatedAt: now,
  };

  // Merge folders by case-insensitive name, preserving existing folder IDs and settings
  const mergedFolders: Folder[] = existing.folders.map((f) => ({ ...f }));
  const existingFolderByKey = new Map<string, Folder>();
  for (const folder of mergedFolders) {
    existingFolderByKey.set(folder.name.trim().toLowerCase(), folder);
  }

  const incomingToMergedFolderId = new Map<string, string>();
  let maxFolderSort = mergedFolders.reduce((m, f) => Math.max(m, f.sortOrder), 0);

  for (const incFolder of incoming.folders) {
    const key = incFolder.name.trim().toLowerCase();
    const match = existingFolderByKey.get(key);
    if (match) {
      incomingToMergedFolderId.set(incFolder.id, match.id);
      if (incFolder.docs && !match.docs) {
        match.docs = incFolder.docs;
        match.updatedAt = now;
      }
    } else {
      maxFolderSort += 10;
      const newFolder: Folder = {
        ...incFolder,
        collectionId,
        sortOrder: maxFolderSort,
      };
      mergedFolders.push(newFolder);
      existingFolderByKey.set(key, newFolder);
      incomingToMergedFolderId.set(incFolder.id, newFolder.id);
    }
  }

  // Index existing requests by normalized `METHOD /path`
  const existingByEndpoint = new Map<string, HttpRequest>();
  for (const req of existing.requests) {
    existingByEndpoint.set(normalizeEndpointKey(req.method, req.url), req);
  }

  const matchedExistingIds = new Set<string>();
  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];

  const mergedRequests: HttpRequest[] = [];
  let maxReqSort = existing.requests.reduce((m, r) => Math.max(m, r.sortOrder), 0);

  for (const incReq of incoming.requests) {
    const endpointKey = normalizeEndpointKey(incReq.method, incReq.url);
    const prev = existingByEndpoint.get(endpointKey);
    const mappedFolderId = incReq.folderId
      ? (incomingToMergedFolderId.get(incReq.folderId) ?? null)
      : null;

    if (prev) {
      matchedExistingIds.add(prev.id);
      const mergedHeaders = mergeKeyValueRowsPreservingUser(prev.headers, incReq.headers, true);
      const mergedQueryParams = mergeKeyValueRowsPreservingUser(
        prev.queryParams,
        incReq.queryParams,
        false,
      );
      const mergedPathParams = mergeKeyValueRowsPreservingUser(
        prev.pathParams,
        incReq.pathParams,
        false,
      );

      const updatedReq: HttpRequest = {
        ...prev,
        collectionId,
        folderId: prev.folderId ?? mappedFolderId,
        name: incReq.name || prev.name,
        method: incReq.method,
        url: prev.url,
        headers: mergedHeaders,
        queryParams: mergedQueryParams,
        pathParams: mergedPathParams,
        // Update body from spec if spec defines one; otherwise preserve existing
        body: incReq.body.type !== "none" ? incReq.body : prev.body,
        docs: incReq.docs ?? prev.docs,
        // Strictly preserve user-added tests, extractions, scripts, options, and auth overrides
        assertions: prev.assertions,
        extractions: prev.extractions,
        scripts: prev.scripts,
        options: prev.options,
        auth: prev.auth,
        updatedAt: now,
      };
      mergedRequests.push(updatedReq);
      updated.push(endpointKey);
    } else {
      maxReqSort += 10;
      mergedRequests.push({
        ...incReq,
        collectionId,
        folderId: mappedFolderId,
        sortOrder: maxReqSort,
      });
      added.push(endpointKey);
    }
  }

  // Handle existing requests not present in the incoming spec
  for (const prev of existing.requests) {
    if (!matchedExistingIds.has(prev.id)) {
      const endpointKey = normalizeEndpointKey(prev.method, prev.url);
      removed.push(endpointKey);
      if (!options.removeDeletedEndpoints) {
        mergedRequests.push(prev);
      }
    }
  }

  return {
    collection: mergedCollection,
    folders: mergedFolders,
    requests: mergedRequests,
    added,
    updated,
    removed,
    warnings,
  };
}

function inferJsonSchemaFromValue(value: unknown): Record<string, unknown> {
  if (value === null) {
    return { type: "string", nullable: true };
  }
  if (Array.isArray(value)) {
    return {
      type: "array",
      items: value.length > 0 ? inferJsonSchemaFromValue(value[0]) : {},
    };
  }
  switch (typeof value) {
    case "string":
      return { type: "string", example: value };
    case "number":
      return Number.isInteger(value)
        ? { type: "integer", example: value }
        : { type: "number", example: value };
    case "boolean":
      return { type: "boolean", example: value };
    case "object": {
      const properties: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        properties[k] = inferJsonSchemaFromValue(v);
      }
      return {
        type: "object",
        properties,
      };
    }
    default:
      return {};
  }
}

function registerSecurityScheme(
  auth: AuthConfig,
  schemes: Record<string, Record<string, unknown>>,
): string | null {
  switch (auth.type) {
    case "basic": {
      const name = "basicAuth";
      schemes[name] = { type: "http", scheme: "basic" };
      return name;
    }
    case "bearer": {
      const name = "bearerAuth";
      schemes[name] = { type: "http", scheme: "bearer" };
      return name;
    }
    case "digest": {
      const name = "digestAuth";
      schemes[name] = { type: "http", scheme: "digest" };
      return name;
    }
    case "apiKey": {
      const name = "apiKeyAuth";
      schemes[name] = {
        type: "apiKey",
        name: auth.key || "X-API-Key",
        in: auth.addTo === "query" ? "query" : "header",
      };
      return name;
    }
    case "oauth2": {
      const name = "oauth2Auth";
      const flowKey =
        auth.grantType === "client_credentials"
          ? "clientCredentials"
          : auth.grantType === "password"
            ? "password"
            : auth.grantType === "implicit"
              ? "implicit"
              : "authorizationCode";
      const scopesObj: Record<string, string> = {};
      if (auth.scope) {
        for (const s of auth.scope.split(/\s+/).filter(Boolean)) {
          scopesObj[s] = "";
        }
      }
      schemes[name] = {
        type: "oauth2",
        flows: {
          [flowKey]: {
            ...(auth.authUrl ? { authorizationUrl: auth.authUrl } : {}),
            ...(auth.tokenUrl ? { tokenUrl: auth.tokenUrl } : {}),
            scopes: scopesObj,
          },
        },
      };
      return name;
    }
    default:
      return null;
  }
}

function resolveCollectionBaseUrl(collection: Collection, requests: HttpRequest[]): string {
  const baseSetting = (collection.settings.baseUrl ?? "").trim();
  const baseVar = collection.variables.find((v) => v.enabled && v.name === "baseUrl")?.value.trim();

  if (baseSetting && baseSetting !== "{{baseUrl}}") {
    return baseSetting;
  }
  if (baseVar) {
    return baseVar;
  }
  // Infer origin from first absolute request URL
  for (const req of requests) {
    const match = req.url.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]+)/);
    if (match && match[1]) {
      return match[1];
    }
  }
  return "";
}

function extractOpenApiPathForRequest(reqUrl: string, baseUrl: string): string {
  const { base } = splitUrlParts(reqUrl);
  let pathPart = base.trim();

  if (pathPart.startsWith("{{baseUrl}}")) {
    pathPart = pathPart.slice("{{baseUrl}}".length);
  } else if (baseUrl && pathPart.startsWith(baseUrl)) {
    pathPart = pathPart.slice(baseUrl.length);
  } else {
    const schemeMatch = pathPart.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*(.*)$/);
    if (schemeMatch) {
      pathPart = schemeMatch[1] ?? "";
    }
  }

  if (!pathPart.startsWith("/")) {
    pathPart = `/${pathPart}`;
  }

  return convertTupaPathToOpenApi(pathPart);
}

/**
 * Exports a Tupã HTTP Collection to an OpenAPI 3.0.3 specification in JSON or YAML format.
 */
export function exportOpenApiSpec(
  collection: Collection,
  folders: Folder[],
  requests: HttpRequest[],
  format: "json" | "yaml" = "json",
): string {
  const baseUrl = resolveCollectionBaseUrl(collection, requests);
  const folderMap = new Map<string, Folder>();
  for (const folder of folders) {
    folderMap.set(folder.id, folder);
  }

  const securitySchemes: Record<string, Record<string, unknown>> = {};
  const topSecurityName = registerSecurityScheme(collection.settings.auth, securitySchemes);

  const tags = folders
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((f) => ({
      name: f.name,
      ...(f.docs ? { description: f.docs } : {}),
    }));

  const paths: Record<string, Record<string, unknown>> = {};

  const sortedRequests = requests.slice().sort((a, b) => a.sortOrder - b.sortOrder);

  for (const req of sortedRequests) {
    const openApiPath = extractOpenApiPathForRequest(req.url, baseUrl);
    const methodLower = req.method.toLowerCase();
    if (!HTTP_METHOD_KEYS.has(methodLower)) continue;

    if (!paths[openApiPath]) {
      paths[openApiPath] = {};
    }

    const parameters: Array<Record<string, unknown>> = [];

    for (const pp of req.pathParams) {
      if (!pp.name) continue;
      parameters.push({
        name: pp.name,
        in: "path",
        required: true,
        ...(pp.description ? { description: pp.description } : {}),
        schema: { type: "string", ...(pp.value ? { example: pp.value } : {}) },
      });
    }

    for (const qp of req.queryParams) {
      if (!qp.name) continue;
      parameters.push({
        name: qp.name,
        in: "query",
        required: qp.enabled,
        ...(qp.description && qp.description !== "no-equals"
          ? { description: qp.description }
          : {}),
        schema: { type: "string", ...(qp.value ? { example: qp.value } : {}) },
      });
    }

    for (const h of req.headers) {
      const lower = h.name.trim().toLowerCase();
      if (!lower || lower === "content-type" || lower === "authorization") continue;
      parameters.push({
        name: h.name,
        in: "header",
        required: h.enabled,
        ...(h.description ? { description: h.description } : {}),
        schema: { type: "string", ...(h.value ? { example: h.value } : {}) },
      });
    }

    let requestBody: Record<string, unknown> | undefined;
    switch (req.body.type) {
      case "json": {
        let schema: Record<string, unknown> = { type: "object" };
        let example: unknown;
        try {
          const parsed: unknown = JSON.parse(req.body.content);
          schema = inferJsonSchemaFromValue(parsed);
          example = parsed;
        } catch {
          example = req.body.content;
        }
        requestBody = {
          content: {
            "application/json": {
              schema,
              ...(example !== undefined ? { example } : {}),
            },
          },
        };
        break;
      }
      case "xml": {
        requestBody = {
          content: {
            "application/xml": {
              schema: { type: "string" },
              example: req.body.content,
            },
          },
        };
        break;
      }
      case "text": {
        requestBody = {
          content: {
            "text/plain": {
              schema: { type: "string" },
              example: req.body.content,
            },
          },
        };
        break;
      }
      case "formUrlEncoded": {
        const properties: Record<string, unknown> = {};
        for (const f of req.body.fields) {
          if (!f.name) continue;
          properties[f.name] = { type: "string", ...(f.value ? { example: f.value } : {}) };
        }
        requestBody = {
          content: {
            "application/x-www-form-urlencoded": {
              schema: { type: "object", properties },
            },
          },
        };
        break;
      }
      case "multipart": {
        const properties: Record<string, unknown> = {};
        for (const f of req.body.fields) {
          if (!f.name) continue;
          properties[f.name] =
            f.kind === "file"
              ? { type: "string", format: "binary" }
              : { type: "string", ...(f.value ? { example: f.value } : {}) };
        }
        requestBody = {
          content: {
            "multipart/form-data": {
              schema: { type: "object", properties },
            },
          },
        };
        break;
      }
      case "binary": {
        requestBody = {
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        };
        break;
      }
      case "graphql": {
        requestBody = {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  query: { type: "string", example: req.body.query },
                  variables: { type: "object" },
                },
              },
            },
          },
        };
        break;
      }
      case "none":
        break;
    }

    const folder = req.folderId ? folderMap.get(req.folderId) : undefined;
    const operation: Record<string, unknown> = {
      summary: req.name,
      ...(req.docs ? { description: req.docs } : {}),
      ...(folder ? { tags: [folder.name] } : {}),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses: {
        "200": {
          description: "Successful response",
        },
      },
    };

    if (req.auth.type === "none") {
      operation.security = [];
    } else if (req.auth.type !== "inherit") {
      const schemeName = registerSecurityScheme(req.auth, securitySchemes);
      if (schemeName) {
        operation.security = [{ [schemeName]: [] }];
      }
    }

    const pathEntry = paths[openApiPath];
    if (pathEntry) {
      pathEntry[methodLower] = operation;
    }
  }

  const doc: Record<string, unknown> = {
    openapi: "3.0.3",
    info: {
      title: collection.name,
      version: "1.0.0",
      ...(collection.docs ? { description: collection.docs } : {}),
    },
    ...(baseUrl ? { servers: [{ url: baseUrl }] } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    paths,
    ...(Object.keys(securitySchemes).length > 0
      ? { components: { securitySchemes } }
      : {}),
    ...(topSecurityName ? { security: [{ [topSecurityName]: [] }] } : {}),
  };

  return format === "yaml" ? stringifyYaml(doc) : JSON.stringify(doc, null, 2);
}
