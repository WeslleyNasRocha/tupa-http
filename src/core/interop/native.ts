import { SCHEMA_VERSION } from "../../shared/constants";
import {
  createDefaultInheritedSettings,
  createDefaultRequest,
  generateId,
  type Collection,
  type Environment,
  type EnvironmentVariable,
  type Folder,
  type HttpRequest,
  type IsoTimestamp,
} from "../../shared/models";

export const NATIVE_BUNDLE_FORMAT = "tupa-http-bundle" as const;

export interface NativeCollectionEntry {
  collection: Collection;
  folders: Folder[];
  requests: HttpRequest[];
}

export interface NativeTupaBundle {
  format: typeof NATIVE_BUNDLE_FORMAT;
  schemaVersion: 1;
  exportedAt: IsoTimestamp;
  collections: NativeCollectionEntry[];
  environments: Environment[];
}

export interface NativeExportInput {
  collections?: NativeCollectionEntry[];
  environments?: Environment[];
  collection?: Collection;
  folders?: Folder[];
  requests?: HttpRequest[];
  environment?: Environment;
}

export interface NativeExportOptions {
  stripSecrets?: boolean;
  indent?: number;
}

export interface NativeImportOptions {
  regenerateIds?: boolean;
}

export interface ImportedNativeBundle {
  collections: NativeCollectionEntry[];
  environments: Environment[];
  standaloneRequests: HttpRequest[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sanitizeVariables(
  variables: EnvironmentVariable[],
  stripSecrets: boolean,
): EnvironmentVariable[] {
  return variables.map((v) => {
    if (stripSecrets && v.secret) {
      const { encrypted: _encrypted, ...rest } = v;
      return {
        ...rest,
        value: "",
      };
    }
    return { ...v };
  });
}

function sanitizeEnvironment(env: Environment, stripSecrets: boolean): Environment {
  const cloned = deepClone(env);
  cloned.variables = sanitizeVariables(cloned.variables, stripSecrets);
  return cloned;
}

function sanitizeCollectionEntry(
  entry: NativeCollectionEntry,
  stripSecrets: boolean,
): NativeCollectionEntry {
  const clonedCollection = deepClone(entry.collection);
  clonedCollection.variables = sanitizeVariables(clonedCollection.variables, stripSecrets);
  return {
    collection: clonedCollection,
    folders: deepClone(entry.folders),
    requests: deepClone(entry.requests),
  };
}

/**
 * Exports one or more Tupã HTTP collections and/or environments into a canonical
 * native `NativeTupaBundle` object, with optional `stripSecrets` redaction.
 */
export function exportNativeBundle(
  input: NativeExportInput,
  options: NativeExportOptions = {},
): NativeTupaBundle {
  const stripSecrets = options.stripSecrets ?? false;

  const collections: NativeCollectionEntry[] = [];
  if (input.collections) {
    for (const entry of input.collections) {
      collections.push(sanitizeCollectionEntry(entry, stripSecrets));
    }
  }
  if (input.collection) {
    collections.push(
      sanitizeCollectionEntry(
        {
          collection: input.collection,
          folders: input.folders ?? [],
          requests: input.requests ?? [],
        },
        stripSecrets,
      ),
    );
  }

  const environments: Environment[] = [];
  if (input.environments) {
    for (const env of input.environments) {
      environments.push(sanitizeEnvironment(env, stripSecrets));
    }
  }
  if (input.environment) {
    environments.push(sanitizeEnvironment(input.environment, stripSecrets));
  }

  return {
    format: NATIVE_BUNDLE_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    collections,
    environments,
  };
}

/**
 * Exports a native Tupã HTTP bundle serialized as deterministic pretty JSON.
 */
export function exportNativeBundleJson(
  input: NativeExportInput,
  options: NativeExportOptions = {},
): string {
  const bundle = exportNativeBundle(input, options);
  const indent = options.indent ?? 2;
  return JSON.stringify(bundle, null, indent) + "\n";
}

function isCollectionLike(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.name === "string" &&
    isRecord(obj.settings) &&
    Array.isArray(obj.variables) &&
    !("parentFolderId" in obj)
  );
}

function isEnvironmentLike(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.name === "string" &&
    Array.isArray(obj.variables) &&
    (obj.kind === "named" || obj.kind === "global" || obj.kind === "local")
  );
}

function isRequestLike(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.method === "string" &&
    typeof obj.url === "string" &&
    Array.isArray(obj.headers) &&
    isRecord(obj.body)
  );
}

function normalizeCollection(raw: Record<string, unknown>): Collection {
  const now = new Date().toISOString();
  const base = deepClone(raw) as unknown as Partial<Collection>;
  return {
    schemaVersion: SCHEMA_VERSION,
    id: typeof base.id === "string" && base.id ? base.id : generateId(),
    name: typeof base.name === "string" && base.name ? base.name : "Imported Collection",
    sortOrder: typeof base.sortOrder === "number" ? base.sortOrder : 0,
    settings: base.settings ?? createDefaultInheritedSettings({ type: "none" }),
    variables: Array.isArray(base.variables) ? base.variables : [],
    ...(base.docs ? { docs: base.docs } : {}),
    ...(base.sourceSync ? { sourceSync: base.sourceSync } : {}),
    createdAt: typeof base.createdAt === "string" ? base.createdAt : now,
    updatedAt: typeof base.updatedAt === "string" ? base.updatedAt : now,
  };
}

function normalizeFolder(raw: Record<string, unknown>, collectionId: string): Folder {
  const now = new Date().toISOString();
  const base = deepClone(raw) as unknown as Partial<Folder>;
  return {
    schemaVersion: SCHEMA_VERSION,
    id: typeof base.id === "string" && base.id ? base.id : generateId(),
    collectionId:
      typeof base.collectionId === "string" && base.collectionId
        ? base.collectionId
        : collectionId,
    parentFolderId: typeof base.parentFolderId === "string" ? base.parentFolderId : null,
    name: typeof base.name === "string" && base.name ? base.name : "Folder",
    sortOrder: typeof base.sortOrder === "number" ? base.sortOrder : 10,
    settings: base.settings ?? createDefaultInheritedSettings({ type: "inherit" }),
    ...(base.docs ? { docs: base.docs } : {}),
    createdAt: typeof base.createdAt === "string" ? base.createdAt : now,
    updatedAt: typeof base.updatedAt === "string" ? base.updatedAt : now,
  };
}

function normalizeRequest(
  raw: Record<string, unknown>,
  fallbackCollectionId: string | null,
): HttpRequest {
  const base = deepClone(raw) as unknown as Partial<HttpRequest>;
  return createDefaultRequest({
    ...base,
    collectionId:
      base.collectionId !== undefined ? base.collectionId : fallbackCollectionId,
    folderId: base.folderId ?? null,
  });
}

function normalizeEnvironment(raw: Record<string, unknown>): Environment {
  const now = new Date().toISOString();
  const base = deepClone(raw) as unknown as Partial<Environment>;
  const kind =
    base.kind === "global" || base.kind === "local" || base.kind === "named"
      ? base.kind
      : "named";
  return {
    schemaVersion: SCHEMA_VERSION,
    id: typeof base.id === "string" && base.id ? base.id : generateId(),
    name: typeof base.name === "string" && base.name ? base.name : "Imported Environment",
    kind,
    sortOrder: typeof base.sortOrder === "number" ? base.sortOrder : 0,
    ...(base.linkedEnvFilePath ? { linkedEnvFilePath: base.linkedEnvFilePath } : {}),
    variables: Array.isArray(base.variables) ? base.variables : [],
    createdAt: typeof base.createdAt === "string" ? base.createdAt : now,
    updatedAt: typeof base.updatedAt === "string" ? base.updatedAt : now,
  };
}

function regenerateCollectionEntryIds(entry: NativeCollectionEntry): NativeCollectionEntry {
  const newCollectionId = generateId();
  const folderIdMap = new Map<string, string>();
  const requestIdMap = new Map<string, string>();

  for (const folder of entry.folders) {
    folderIdMap.set(folder.id, generateId());
  }
  for (const req of entry.requests) {
    requestIdMap.set(req.id, generateId());
  }

  const remapChainedRequests = (scripts: HttpRequest["scripts"]): HttpRequest["scripts"] => {
    if (!scripts.chainedRequests) return scripts;
    return {
      ...scripts,
      chainedRequests: scripts.chainedRequests.map((rule) => ({
        ...rule,
        id: generateId(),
        targetRequestId: requestIdMap.get(rule.targetRequestId) ?? rule.targetRequestId,
      })),
    };
  };

  const collection: Collection = {
    ...entry.collection,
    id: newCollectionId,
    variables: entry.collection.variables.map((v) => ({ ...v, id: generateId() })),
    settings: {
      ...entry.collection.settings,
      scripts: remapChainedRequests(entry.collection.settings.scripts),
    },
  };

  const folders: Folder[] = entry.folders.map((folder) => ({
    ...folder,
    id: folderIdMap.get(folder.id) ?? generateId(),
    collectionId: newCollectionId,
    parentFolderId: folder.parentFolderId
      ? (folderIdMap.get(folder.parentFolderId) ?? null)
      : null,
    settings: {
      ...folder.settings,
      scripts: remapChainedRequests(folder.settings.scripts),
    },
  }));

  const requests: HttpRequest[] = entry.requests.map((req) => ({
    ...req,
    id: requestIdMap.get(req.id) ?? generateId(),
    collectionId: newCollectionId,
    folderId: req.folderId ? (folderIdMap.get(req.folderId) ?? null) : null,
    scripts: remapChainedRequests(req.scripts),
  }));

  return { collection, folders, requests };
}

function processSinglePayload(
  rawItem: unknown,
  out: ImportedNativeBundle,
  regenerateIds: boolean,
): void {
  if (!isRecord(rawItem)) {
    out.warnings.push("Skipped non-object native import entry.");
    return;
  }

  // Case 1: Full NativeTupaBundle
  if (rawItem.format === NATIVE_BUNDLE_FORMAT) {
    if (Array.isArray(rawItem.collections)) {
      for (const rawEntry of rawItem.collections) {
        if (!isRecord(rawEntry) || !isRecord(rawEntry.collection)) continue;
        const col = normalizeCollection(rawEntry.collection);
        const folders = Array.isArray(rawEntry.folders)
          ? rawEntry.folders.filter(isRecord).map((f) => normalizeFolder(f, col.id))
          : [];
        const requests = Array.isArray(rawEntry.requests)
          ? rawEntry.requests.filter(isRecord).map((r) => normalizeRequest(r, col.id))
          : [];
        const entry: NativeCollectionEntry = { collection: col, folders, requests };
        out.collections.push(
          regenerateIds ? regenerateCollectionEntryIds(entry) : entry,
        );
      }
    }
    if (Array.isArray(rawItem.environments)) {
      for (const rawEnv of rawItem.environments) {
        if (!isRecord(rawEnv)) continue;
        const env = normalizeEnvironment(rawEnv);
        if (regenerateIds) {
          env.id = generateId();
          env.variables = env.variables.map((v) => ({ ...v, id: generateId() }));
        }
        out.environments.push(env);
      }
    }
    return;
  }

  // Case 2: Single `{ collection, folders?, requests? }` wrapper
  if (isRecord(rawItem.collection)) {
    const col = normalizeCollection(rawItem.collection);
    const folders = Array.isArray(rawItem.folders)
      ? rawItem.folders.filter(isRecord).map((f) => normalizeFolder(f, col.id))
      : [];
    const requests = Array.isArray(rawItem.requests)
      ? rawItem.requests.filter(isRecord).map((r) => normalizeRequest(r, col.id))
      : [];
    const entry: NativeCollectionEntry = { collection: col, folders, requests };
    out.collections.push(regenerateIds ? regenerateCollectionEntryIds(entry) : entry);
    return;
  }

  // Case 3: Standalone Environment
  if (isEnvironmentLike(rawItem)) {
    const env = normalizeEnvironment(rawItem);
    if (regenerateIds) {
      env.id = generateId();
      env.variables = env.variables.map((v) => ({ ...v, id: generateId() }));
    }
    out.environments.push(env);
    return;
  }

  // Case 4: Standalone Collection
  if (isCollectionLike(rawItem)) {
    const col = normalizeCollection(rawItem);
    const entry: NativeCollectionEntry = { collection: col, folders: [], requests: [] };
    out.collections.push(regenerateIds ? regenerateCollectionEntryIds(entry) : entry);
    return;
  }

  // Case 5: Standalone HttpRequest
  if (isRequestLike(rawItem)) {
    const req = normalizeRequest(rawItem, null);
    if (regenerateIds) {
      req.id = generateId();
    }
    out.standaloneRequests.push(req);
    return;
  }

  out.warnings.push("Skipped unrecognized native Tupã JSON payload.");
}

/**
 * Imports a single native Tupã HTTP JSON payload OR an array of payloads
 * (supporting bulk multi-file native JSON import of collections, environments, and requests).
 */
export function importNativeBundle(
  input: string | Record<string, unknown> | Array<string | Record<string, unknown>>,
  options: NativeImportOptions = {},
): ImportedNativeBundle {
  const regenerateIds = options.regenerateIds ?? false;
  const result: ImportedNativeBundle = {
    collections: [],
    environments: [],
    standaloneRequests: [],
    warnings: [],
  };

  const inputs = Array.isArray(input) ? input : [input];

  for (const item of inputs) {
    let parsed: unknown;
    if (typeof item === "string") {
      parsed = JSON.parse(item);
    } else {
      parsed = item;
    }

    if (Array.isArray(parsed)) {
      for (const sub of parsed) {
        processSinglePayload(sub, result, regenerateIds);
      }
    } else {
      processSinglePayload(parsed, result, regenerateIds);
    }
  }

  if (
    result.collections.length === 0 &&
    result.environments.length === 0 &&
    result.standaloneRequests.length === 0
  ) {
    throw new Error(
      "Invalid native Tupã HTTP import: no valid collections, environments, or requests found.",
    );
  }

  return result;
}
