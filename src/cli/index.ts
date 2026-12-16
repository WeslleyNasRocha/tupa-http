import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CookieJar } from "../core/cookies/cookieJar";
import {
  executeHttpRequest,
  type VariableMutationCallbacks,
} from "../core/http/executor";
import { parseCurlCommand } from "../core/interop/curl";
import { parseDotEnv } from "../core/interop/dotenv";
import { loadRunnerDataFile } from "../core/runner/dataFile";
import {
  exportCsvReport,
  exportHtmlReport,
  exportJsonReport,
  exportJunitXmlReport,
} from "../core/runner/reports";
import {
  computeReportTotals,
  resolveRunnerTargets,
  runCollection,
  type RunnerTargetEntry,
} from "../core/runner/runner";
import {
  GlobalStorageRepository,
  type RequestAncestry,
} from "../core/storage/globalRepository";
import {
  DEFAULT_WORKSPACE_RELATIVE_PATH,
  expandHomePath,
  WorkspaceStorageRepository,
} from "../core/storage/workspaceRepository";
import {
  buildVariableMap,
  collectSecretValues,
  interpolateString,
  redactSecrets,
} from "../core/variables/resolver";
import {
  DEFAULT_SETTINGS,
  LOCAL_ENV_ID,
  SCHEMA_VERSION,
} from "../shared/constants";
import {
  createEnvironmentVariable,
  generateId,
  type AuthConfig,
  type Collection,
  type CollectionRunConfig,
  type CollectionRunReport,
  type EntityId,
  type Environment,
  type EnvironmentVariable,
  type ExecutionResult,
  type ExtensionSettings,
  type Folder,
  type HttpRequest,
  type RequestRunSummary,
  type VariableScope,
} from "../shared/models";
import {
  CliArgError,
  formatCliHelp,
  parseCliArgs,
  type CurlCliOptions,
  type ReportFormat,
  type RunCliOptions,
  type VarOverride,
} from "./args";

export const CLI_VERSION = "0.1.0";

export interface CliIo {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  cwd?: string;
  env?: Record<string, string | undefined>;
}

class CliConfigError extends Error {
  readonly exitCode = 2 as const;

  constructor(message: string) {
    super(message);
    this.name = "CliConfigError";
  }
}

type StorageRepo = WorkspaceStorageRepository | GlobalStorageRepository;

interface DiscoveredStorage {
  storageDir: string;
  workspaceRoot: string;
  kind: "workspace" | "global";
}

interface ResolvedTarget {
  targetKind: CollectionRunConfig["targetKind"];
  targetId?: EntityId;
  selectedRequestIds?: EntityId[];
  displayTitle?: string;
}

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "cookie",
  "set-cookie",
]);

const SECRET_KEY_NAME_PATTERN = /(?:secret|token|password|passwd|api[_-]?key|private[_-]?key)/i;

async function pathStat(targetPath: string): Promise<Awaited<ReturnType<typeof fs.stat>> | null> {
  try {
    return await fs.stat(targetPath);
  } catch {
    return null;
  }
}

async function isDirectory(targetPath: string): Promise<boolean> {
  const st = await pathStat(targetPath);
  return st !== null && st.isDirectory();
}

async function isFile(targetPath: string): Promise<boolean> {
  const st = await pathStat(targetPath);
  return st !== null && st.isFile();
}

async function looksLikeWorkspaceStorageDir(dirPath: string): Promise<boolean> {
  if (path.basename(dirPath) === DEFAULT_WORKSPACE_RELATIVE_PATH) {
    return true;
  }
  if (await isFile(path.join(dirPath, ".gitignore"))) {
    return true;
  }
  if (
    (await isFile(path.join(dirPath, "environments", "global.env.json"))) ||
    (await isFile(path.join(dirPath, "environments", "local.env.json")))
  ) {
    return true;
  }
  return false;
}

async function hasAnyStorageStructure(dirPath: string): Promise<boolean> {
  if (await isDirectory(path.join(dirPath, "collections"))) return true;
  if (await isDirectory(path.join(dirPath, "environments"))) return true;
  if (await isFile(path.join(dirPath, "tupa.config.json"))) return true;
  return false;
}

async function discoverStorage(
  explicitDir: string | undefined,
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<DiscoveredStorage | null> {
  if (explicitDir !== undefined) {
    const expanded = expandHomePath(explicitDir, { env });
    const resolved = path.isAbsolute(expanded)
      ? path.resolve(expanded)
      : path.resolve(cwd, expanded);

    if (!(await isDirectory(resolved))) {
      throw new CliConfigError(`Storage directory not found: ${resolved}`);
    }

    const nestedWorkspace = path.join(resolved, DEFAULT_WORKSPACE_RELATIVE_PATH);
    if ((await isDirectory(nestedWorkspace)) && !(await hasAnyStorageStructure(resolved))) {
      return {
        storageDir: nestedWorkspace,
        workspaceRoot: resolved,
        kind: "workspace",
      };
    }

    if (await looksLikeWorkspaceStorageDir(resolved)) {
      return {
        storageDir: resolved,
        workspaceRoot:
          path.basename(resolved) === DEFAULT_WORKSPACE_RELATIVE_PATH
            ? path.dirname(resolved)
            : resolved,
        kind: "workspace",
      };
    }

    if (await hasAnyStorageStructure(resolved)) {
      return {
        storageDir: resolved,
        workspaceRoot: resolved,
        kind: "global",
      };
    }

    throw new CliConfigError(
      `No Tupã HTTP storage (.tupa-http, collections/, or tupa.config.json) found in: ${resolved}`,
    );
  }

  // Auto-detect `.tupa-http` walking upward from cwd
  let current = path.resolve(cwd);
  while (true) {
    const candidate = path.join(current, DEFAULT_WORKSPACE_RELATIVE_PATH);
    if (await isDirectory(candidate)) {
      return {
        storageDir: candidate,
        workspaceRoot: current,
        kind: "workspace",
      };
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
}

async function openStorageRepository(discovered: DiscoveredStorage): Promise<StorageRepo> {
  if (discovered.kind === "workspace") {
    const repo = new WorkspaceStorageRepository({
      customLocation: discovered.storageDir,
      activeEnvironmentPersistence: "file",
    });
    await repo.load();
    return repo;
  }

  const repo = new GlobalStorageRepository(discovered.storageDir);
  await repo.load();
  return repo;
}

async function hydrateLinkedDotEnv(
  environment: Environment,
  workspaceRoot: string,
  processEnv: Record<string, string | undefined>,
): Promise<Environment> {
  const linkedPath = environment.linkedEnvFilePath?.trim();
  if (!linkedPath) {
    return environment;
  }
  const expanded = expandHomePath(linkedPath, { env: processEnv });
  const resolved = path.isAbsolute(expanded)
    ? expanded
    : path.resolve(workspaceRoot, expanded);

  if (!(await isFile(resolved))) {
    return environment;
  }

  try {
    const raw = await fs.readFile(resolved, "utf8");
    const parsed = parseDotEnv(raw, processEnv);
    const merged: EnvironmentVariable[] = [];
    const inlineNames = new Set(
      environment.variables.filter((v) => v.enabled).map((v) => v.name.trim()),
    );

    for (const [k, v] of Object.entries(parsed)) {
      if (!inlineNames.has(k)) {
        merged.push(createEnvironmentVariable(k, v, true, false));
      }
    }
    merged.push(...environment.variables.map((v) => ({ ...v })));
    return {
      ...environment,
      variables: merged,
    };
  } catch {
    return environment;
  }
}

function upsertVariable(
  vars: EnvironmentVariable[],
  name: string,
  value: string,
  forceSecret?: boolean,
): void {
  const existing = vars.find((v) => v.name.trim() === name);
  if (existing) {
    existing.value = value;
    existing.enabled = true;
    if (forceSecret) {
      existing.secret = true;
    }
  } else {
    vars.push(createEnvironmentVariable(name, value, true, Boolean(forceSecret)));
  }
}

function removeVariable(vars: EnvironmentVariable[], name: string): void {
  const idx = vars.findIndex((v) => v.name.trim() === name);
  if (idx !== -1) {
    vars.splice(idx, 1);
  }
}

/**
 * In-memory read-only snapshot adapter over either `WorkspaceStorageRepository` or
 * `GlobalStorageRepository` that:
 * 1. Satisfies the full repository interface expected by `runCollection`.
 * 2. Applies CLI `--var` overrides without mutating files on disk.
 * 3. Supports live in-memory variable mutations from scripts & declarative extractions
 *    across sequential requests in the same run.
 */
class CliRuntimeRepository {
  private readonly collections = new Map<EntityId, Collection>();
  private readonly folders = new Map<EntityId, Folder>();
  private readonly requests = new Map<EntityId, HttpRequest>();
  private readonly environments = new Map<EntityId, Environment>();
  private activeEnvironmentId: EntityId | null;
  private activeCollectionId: EntityId | null = null;

  constructor(
    collections: Collection[],
    folders: Folder[],
    requests: HttpRequest[],
    environments: Environment[],
    activeEnvironmentId: EntityId | null,
  ) {
    for (const col of collections) {
      this.collections.set(col.id, structuredClone(col));
    }
    for (const folder of folders) {
      this.folders.set(folder.id, structuredClone(folder));
    }
    for (const req of requests) {
      this.requests.set(req.id, structuredClone(req));
    }
    for (const env of environments) {
      this.environments.set(env.id, structuredClone(env));
    }
    this.activeEnvironmentId = activeEnvironmentId;
  }

  static async fromRepo(
    repo: StorageRepo,
    workspaceRoot: string,
    processEnv: Record<string, string | undefined>,
    varOverrides: readonly VarOverride[],
    redactSecretsFlag: boolean,
  ): Promise<CliRuntimeRepository> {
    const collections = repo.getCollections().map((c) => structuredClone(c));
    const folders = repo.getFolders().map((f) => structuredClone(f));
    const requests = repo.getRequests().map((r) => structuredClone(r));
    const rawEnvs = repo.getEnvironments().map((e) => structuredClone(e));

    const environments: Environment[] = [];
    for (const env of rawEnvs) {
      environments.push(await hydrateLinkedDotEnv(env, workspaceRoot, processEnv));
    }

    const runtime = new CliRuntimeRepository(
      collections,
      folders,
      requests,
      environments,
      repo.getActiveEnvironmentId(),
    );

    if (varOverrides.length > 0) {
      runtime.applyVarOverrides(varOverrides, redactSecretsFlag);
    }

    return runtime;
  }

  setActiveEnvironmentId(id: EntityId | null): void {
    this.activeEnvironmentId = id;
  }

  setActiveCollectionId(id: EntityId | null): void {
    this.activeCollectionId = id;
  }

  private knownSecretVariableNames(): Set<string> {
    const names = new Set<string>();
    for (const env of this.environments.values()) {
      for (const v of env.variables) {
        if (v.secret) names.add(v.name.trim());
      }
    }
    for (const col of this.collections.values()) {
      for (const v of col.variables) {
        if (v.secret) names.add(v.name.trim());
      }
    }
    return names;
  }

  applyVarOverrides(overrides: readonly VarOverride[], redactSecretsFlag: boolean): void {
    const knownSecrets = this.knownSecretVariableNames();
    let localEnv = this.getLocalEnvironment();
    if (!localEnv) {
      const now = new Date().toISOString();
      localEnv = {
        schemaVersion: SCHEMA_VERSION,
        id: LOCAL_ENV_ID,
        name: "Local",
        kind: "local",
        sortOrder: 1,
        variables: [],
        createdAt: now,
        updatedAt: now,
      };
      this.environments.set(localEnv.id, localEnv);
    }

    for (const { key, value } of overrides) {
      const isSecret =
        knownSecrets.has(key) || (redactSecretsFlag && SECRET_KEY_NAME_PATTERN.test(key));
      upsertVariable(localEnv.variables, key, value, isSecret);
      for (const col of this.collections.values()) {
        upsertVariable(col.variables, key, value, isSecret);
      }
    }
  }

  createVariableCallbacks(): VariableMutationCallbacks {
    return {
      setVariable: (name: string, value: string, scope: VariableScope) => {
        if (scope === "request") return;
        const target = this.resolveScopeVariables(scope);
        if (target) {
          upsertVariable(target, name, value);
        }
      },
      unsetVariable: (name: string, scope: VariableScope) => {
        if (scope === "request") return;
        const target = this.resolveScopeVariables(scope);
        if (target) {
          removeVariable(target, name);
        }
      },
    };
  }

  private resolveScopeVariables(scope: VariableScope): EnvironmentVariable[] | null {
    if (scope === "global") {
      return this.getGlobalEnvironment()?.variables ?? null;
    }
    if (scope === "local") {
      return this.getLocalEnvironment()?.variables ?? null;
    }
    if (scope === "active") {
      const active = this.getActiveEnvironment();
      if (active) return active.variables;
      return this.getLocalEnvironment()?.variables ?? null;
    }
    if (scope === "collection" && this.activeCollectionId) {
      return this.collections.get(this.activeCollectionId)?.variables ?? null;
    }
    return null;
  }

  getCollections(): Collection[] {
    return Array.from(this.collections.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
  }

  getCollection(id: EntityId): Collection | undefined {
    return this.collections.get(id);
  }

  getFolders(collectionId?: EntityId, parentFolderId?: EntityId | null): Folder[] {
    return Array.from(this.folders.values())
      .filter((f) => {
        if (collectionId !== undefined && f.collectionId !== collectionId) return false;
        if (parentFolderId !== undefined && f.parentFolderId !== parentFolderId) return false;
        return true;
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  getFolder(id: EntityId): Folder | undefined {
    return this.folders.get(id);
  }

  getRequests(collectionId?: EntityId, folderId?: EntityId | null): HttpRequest[] {
    return Array.from(this.requests.values())
      .filter((r) => {
        if (collectionId !== undefined && r.collectionId !== collectionId) return false;
        if (folderId !== undefined && r.folderId !== folderId) return false;
        return true;
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  getRequest(id: EntityId): HttpRequest | undefined {
    return this.requests.get(id);
  }

  getEnvironments(): Environment[] {
    const rank = (kind: Environment["kind"]): number =>
      kind === "global" ? 0 : kind === "local" ? 1 : 2;
    return Array.from(this.environments.values()).sort(
      (a, b) =>
        rank(a.kind) - rank(b.kind) ||
        a.sortOrder - b.sortOrder ||
        a.name.localeCompare(b.name),
    );
  }

  getEnvironment(id: EntityId): Environment | undefined {
    return this.environments.get(id);
  }

  getGlobalEnvironment(): Environment | null {
    return Array.from(this.environments.values()).find((e) => e.kind === "global") ?? null;
  }

  getLocalEnvironment(): Environment | null {
    return Array.from(this.environments.values()).find((e) => e.kind === "local") ?? null;
  }

  getActiveEnvironmentId(): EntityId | null {
    return this.activeEnvironmentId;
  }

  getActiveEnvironment(): Environment | null {
    if (!this.activeEnvironmentId) return null;
    return this.environments.get(this.activeEnvironmentId) ?? null;
  }

  getAncestryForRequest(
    request: Pick<HttpRequest, "collectionId" | "folderId">,
  ): RequestAncestry {
    const collection = request.collectionId
      ? (this.collections.get(request.collectionId) ?? null)
      : null;
    const chain: Folder[] = [];
    const seen = new Set<EntityId>();
    let currentId: EntityId | null = request.folderId;
    while (currentId && !seen.has(currentId)) {
      seen.add(currentId);
      const folder = this.folders.get(currentId);
      if (!folder) break;
      chain.unshift(folder);
      currentId = folder.parentFolderId;
    }
    return { collection, foldersOuterToInner: chain };
  }

  findRequestByIdOrName(idOrName: string): HttpRequest | undefined {
    const byId = this.requests.get(idOrName);
    if (byId) return byId;
    const lower = idOrName.trim().toLowerCase();
    for (const req of this.requests.values()) {
      if (req.name.trim().toLowerCase() === lower) {
        return req;
      }
    }
    return undefined;
  }

  getOrderedRequestsForCollection(collectionId: EntityId): Array<{
    request: HttpRequest;
    folderPath: string[];
  }> {
    const out: Array<{ request: HttpRequest; folderPath: string[] }> = [];
    const visit = (parentFolderId: EntityId | null, folderPath: string[]): void => {
      for (const req of this.getRequests(collectionId, parentFolderId)) {
        out.push({ request: req, folderPath });
      }
      for (const folder of this.getFolders(collectionId, parentFolderId)) {
        visit(folder.id, [...folderPath, folder.name]);
      }
    };
    visit(null, []);
    return out;
  }

  getOrderedRequestsForFolder(folderId: EntityId): Array<{
    request: HttpRequest;
    folderPath: string[];
  }> {
    const rootFolder = this.folders.get(folderId);
    if (!rootFolder) return [];
    const out: Array<{ request: HttpRequest; folderPath: string[] }> = [];
    const visit = (currentFolderId: EntityId, folderPath: string[]): void => {
      for (const req of this.getRequests(rootFolder.collectionId, currentFolderId)) {
        out.push({ request: req, folderPath });
      }
      for (const child of this.getFolders(rootFolder.collectionId, currentFolderId)) {
        visit(child.id, [...folderPath, child.name]);
      }
    };
    visit(rootFolder.id, [rootFolder.name]);
    return out;
  }

  asGlobalStorage(): GlobalStorageRepository {
    return this as unknown as GlobalStorageRepository;
  }
}

function matchByIdOrName<T extends { id: EntityId; name: string }>(
  items: readonly T[],
  query: string,
): T | undefined {
  const trimmed = query.trim();
  const byId = items.find((item) => item.id === trimmed);
  if (byId) return byId;
  const exact = items.find((item) => item.name.trim() === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return items.find((item) => item.name.trim().toLowerCase() === lower);
}

function resolveEnvironment(
  repo: CliRuntimeRepository,
  envQuery: string | undefined,
  fallbackCollection: Collection | null,
): Environment | null {
  if (envQuery !== undefined) {
    const envs = repo.getEnvironments();
    const matched = matchByIdOrName(envs, envQuery);
    if (!matched) {
      const available = envs
        .filter((e) => e.kind === "named")
        .map((e) => e.name)
        .join(", ");
      throw new CliConfigError(
        `Environment "${envQuery}" not found.${available ? ` Available environments: ${available}` : ""}`,
      );
    }
    return matched;
  }

  const active = repo.getActiveEnvironment();
  if (active) {
    return active;
  }

  if (fallbackCollection?.settings.defaultEnvironmentId) {
    return repo.getEnvironment(fallbackCollection.settings.defaultEnvironmentId) ?? null;
  }

  return null;
}

function resolveRunTarget(
  repo: CliRuntimeRepository,
  options: RunCliOptions,
): ResolvedTarget {
  if (options.all) {
    return { targetKind: "all", displayTitle: "All Collections" };
  }

  const rawTarget = (options.target ?? "").trim();
  if (!rawTarget) {
    throw new CliArgError(
      'Missing target for "run". Specify a collection/folder/request or pass --all.',
    );
  }

  // 1. Exact ID lookup across collections, folders, requests
  const colById = repo.getCollection(rawTarget);
  if (colById) {
    return { targetKind: "collection", targetId: colById.id, displayTitle: colById.name };
  }
  const folderById = repo.getFolder(rawTarget);
  if (folderById) {
    const col = repo.getCollection(folderById.collectionId);
    return {
      targetKind: "folder",
      targetId: folderById.id,
      displayTitle: col ? `${col.name} / ${folderById.name}` : folderById.name,
    };
  }
  const reqById = repo.getRequest(rawTarget);
  if (reqById && reqById.collectionId) {
    const col = repo.getCollection(reqById.collectionId);
    return {
      targetKind: "collection",
      targetId: reqById.collectionId,
      selectedRequestIds: [reqById.id],
      displayTitle: col ? `${col.name} / ${reqById.name}` : reqById.name,
    };
  }

  // 2. Slash path lookup: Collection/Folder, Collection/Folder/SubFolder, Collection/Request, Collection/Folder/Request
  if (rawTarget.includes("/")) {
    const segments = rawTarget
      .split("/")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    if (segments.length >= 2) {
      const col = matchByIdOrName(repo.getCollections(), segments[0] ?? "");
      if (col) {
        let currentFolderId: EntityId | null = null;
        let pathBroken = false;

        for (let i = 1; i < segments.length - 1; i++) {
          const seg = segments[i] ?? "";
          const childFolders = repo.getFolders(col.id, currentFolderId);
          const matchedFolder = matchByIdOrName(childFolders, seg);
          if (!matchedFolder) {
            pathBroken = true;
            break;
          }
          currentFolderId = matchedFolder.id;
        }

        if (!pathBroken) {
          const lastSeg = segments[segments.length - 1] ?? "";
          const matchedFolder = matchByIdOrName(
            repo.getFolders(col.id, currentFolderId),
            lastSeg,
          );
          if (matchedFolder) {
            return {
              targetKind: "folder",
              targetId: matchedFolder.id,
              displayTitle: `${col.name} / ${segments.slice(1).join(" / ")}`,
            };
          }

          const matchedReq = matchByIdOrName(
            repo.getRequests(col.id, currentFolderId),
            lastSeg,
          );
          if (matchedReq) {
            return {
              targetKind: "collection",
              targetId: col.id,
              selectedRequestIds: [matchedReq.id],
              displayTitle: `${col.name} / ${segments.slice(1).join(" / ")}`,
            };
          }

          // Fallback for 2-segment `Collection/Name`: search any folder or request inside collection
          if (segments.length === 2) {
            const anyFolder = matchByIdOrName(repo.getFolders(col.id), lastSeg);
            if (anyFolder) {
              return {
                targetKind: "folder",
                targetId: anyFolder.id,
                displayTitle: `${col.name} / ${anyFolder.name}`,
              };
            }
            const anyReq = matchByIdOrName(repo.getRequests(col.id), lastSeg);
            if (anyReq) {
              return {
                targetKind: "collection",
                targetId: col.id,
                selectedRequestIds: [anyReq.id],
                displayTitle: `${col.name} / ${anyReq.name}`,
              };
            }
          }
        }
      }
    }
  }

  // 3. Plain name lookup: Collection -> Folder -> Request
  const colByName = matchByIdOrName(repo.getCollections(), rawTarget);
  if (colByName) {
    return { targetKind: "collection", targetId: colByName.id, displayTitle: colByName.name };
  }

  const folderByName = matchByIdOrName(repo.getFolders(), rawTarget);
  if (folderByName) {
    const col = repo.getCollection(folderByName.collectionId);
    return {
      targetKind: "folder",
      targetId: folderByName.id,
      displayTitle: col ? `${col.name} / ${folderByName.name}` : folderByName.name,
    };
  }

  const reqByName = matchByIdOrName(repo.getRequests(), rawTarget);
  if (reqByName && reqByName.collectionId) {
    const col = repo.getCollection(reqByName.collectionId);
    return {
      targetKind: "collection",
      targetId: reqByName.collectionId,
      selectedRequestIds: [reqByName.id],
      displayTitle: col ? `${col.name} / ${reqByName.name}` : reqByName.name,
    };
  }

  const availableCols = repo
    .getCollections()
    .map((c) => c.name)
    .join(", ");
  throw new CliConfigError(
    `Target "${rawTarget}" not found.${availableCols ? ` Available collections: ${availableCols}` : " Workspace has no collections."}`,
  );
}

function shouldSkipTarget(
  entry: RunnerTargetEntry,
  repo: CliRuntimeRepository,
  skipPatterns: readonly string[],
): boolean {
  if (skipPatterns.length === 0) return false;
  const lowerPatterns = new Set(skipPatterns.map((s) => s.trim().toLowerCase()));

  if (lowerPatterns.has(entry.request.id.toLowerCase())) return true;
  if (lowerPatterns.has(entry.request.name.trim().toLowerCase())) return true;
  if (lowerPatterns.has(entry.collection.id.toLowerCase())) return true;
  if (lowerPatterns.has(entry.collection.name.trim().toLowerCase())) return true;

  for (const folderName of entry.folderPath) {
    if (lowerPatterns.has(folderName.trim().toLowerCase())) return true;
  }

  const ancestry = repo.getAncestryForRequest(entry.request);
  for (const folder of ancestry.foldersOuterToInner) {
    if (lowerPatterns.has(folder.id.toLowerCase())) return true;
    if (lowerPatterns.has(folder.name.trim().toLowerCase())) return true;
  }

  const relPath = [...entry.folderPath, entry.request.name].join("/").toLowerCase();
  const fullPath = [entry.collection.name, ...entry.folderPath, entry.request.name]
    .join("/")
    .toLowerCase();
  if (lowerPatterns.has(relPath) || lowerPatterns.has(fullPath)) return true;

  return false;
}

function collectAuthSecretValues(
  auth: AuthConfig | undefined,
  resolve: (tpl: string) => string,
  out: Set<string>,
): void {
  if (!auth) return;
  const add = (raw?: string): void => {
    if (!raw) return;
    if (raw.length > 0) out.add(raw);
    const resolved = resolve(raw);
    if (resolved.length > 0) out.add(resolved);
  };
  switch (auth.type) {
    case "basic":
      add(auth.password);
      break;
    case "bearer":
      add(auth.token);
      break;
    case "apiKey":
      add(auth.value);
      break;
    case "awsSigV4":
      add(auth.secretKey);
      add(auth.sessionToken);
      break;
    case "digest":
    case "ntlm":
      add(auth.password);
      break;
    case "oauth2":
      add(auth.clientSecret);
      add(auth.password);
      break;
    case "inherit":
    case "none":
      break;
  }
}

function collectAllRunSecrets(
  repo: CliRuntimeRepository,
  activeEnv: Environment | null,
  targets: readonly RunnerTargetEntry[],
  extraVars: readonly VarOverride[],
  redactSecretsFlag: boolean,
): string[] {
  const secrets = new Set<string>();
  const globalEnv = repo.getGlobalEnvironment();
  const localEnv = repo.getLocalEnvironment();

  const seenCollections = new Set<EntityId>();
  const targetCollections: Collection[] = [];
  for (const t of targets) {
    if (!seenCollections.has(t.collection.id)) {
      seenCollections.add(t.collection.id);
      targetCollections.push(t.collection);
    }
  }

  const baseVarMap = buildVariableMap({
    localEnv,
    activeEnv,
    globalEnv,
  });
  for (const s of collectSecretValues(baseVarMap)) {
    secrets.add(s);
  }

  const baseResolve = (tpl: string): string => interpolateString(tpl, baseVarMap).value;

  for (const col of targetCollections) {
    const colVarMap = buildVariableMap({
      collectionVars: col.variables,
      localEnv,
      activeEnv,
      globalEnv,
    });
    for (const s of collectSecretValues(colVarMap)) {
      secrets.add(s);
    }
    const colResolve = (tpl: string): string => interpolateString(tpl, colVarMap).value;
    collectAuthSecretValues(col.settings.auth, colResolve, secrets);
  }

  for (const t of targets) {
    const ancestry = repo.getAncestryForRequest(t.request);
    const varMap = buildVariableMap({
      collectionVars: ancestry.collection?.variables,
      localEnv,
      activeEnv,
      globalEnv,
    });
    const resolve = (tpl: string): string => interpolateString(tpl, varMap).value;
    for (const f of ancestry.foldersOuterToInner) {
      collectAuthSecretValues(f.settings.auth, resolve, secrets);
    }
    collectAuthSecretValues(t.request.auth, resolve, secrets);
  }

  if (redactSecretsFlag) {
    for (const v of extraVars) {
      if (v.value.length > 0 && SECRET_KEY_NAME_PATTERN.test(v.key)) {
        secrets.add(v.value);
      }
    }
  }

  // Also include raw secret variable values from all envs in case a script set/used them
  for (const env of [globalEnv, localEnv, activeEnv]) {
    if (!env) continue;
    for (const v of env.variables) {
      if (v.enabled && v.secret && v.value.length > 0) {
        secrets.add(v.value);
        const resolved = baseResolve(v.value);
        if (resolved.length > 0) secrets.add(resolved);
      }
    }
  }

  return Array.from(secrets)
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length);
}

function redactExecutionResult(
  result: ExecutionResult,
  secrets: readonly string[],
  redactSensitiveHeaders: boolean,
): ExecutionResult {
  const mask = (text: string): string => redactSecrets(text, secrets);
  const maskHeaders = (
    headers: Array<{ name: string; value: string }>,
  ): Array<{ name: string; value: string }> =>
    headers.map((h) => ({
      name: h.name,
      value:
        redactSensitiveHeaders && SENSITIVE_HEADER_NAMES.has(h.name.toLowerCase())
          ? "••••••••"
          : mask(h.value),
    }));

  const cloned = structuredClone(result);
  cloned.resolvedUrl = mask(cloned.resolvedUrl);
  cloned.sentHeaders = maskHeaders(cloned.sentHeaders);

  if (cloned.error) {
    cloned.error.message = mask(cloned.error.message);
  }

  if (cloned.response) {
    cloned.response.headers = maskHeaders(cloned.response.headers);
    if (cloned.response.bodyText !== undefined) {
      cloned.response.bodyText = mask(cloned.response.bodyText);
    }
    cloned.response.cookies = cloned.response.cookies.map((c) => ({
      ...c,
      value: redactSensitiveHeaders ? "••••••••" : mask(c.value),
    }));
  }

  cloned.assertionResults = cloned.assertionResults.map((a) => ({
    ...a,
    label: mask(a.label),
    ...(a.expected !== undefined ? { expected: mask(a.expected) } : {}),
    ...(a.actual !== undefined ? { actual: mask(a.actual) } : {}),
    ...(a.errorMessage !== undefined ? { errorMessage: mask(a.errorMessage) } : {}),
  }));

  cloned.extractedVariables = cloned.extractedVariables.map((ext) => ({
    ...ext,
    valuePreview: ext.masked ? "••••••••" : mask(ext.valuePreview),
  }));

  cloned.logs = cloned.logs.map((log) => ({
    ...log,
    message: mask(log.message),
  }));

  return cloned;
}

function redactCollectionReport(
  report: CollectionRunReport,
  secrets: readonly string[],
  redactSensitiveHeaders: boolean,
): CollectionRunReport {
  const mask = (text: string): string => redactSecrets(text, secrets);
  return {
    ...report,
    entries: report.entries.map((entry) => ({
      ...entry,
      resolvedUrl: mask(entry.resolvedUrl),
      executionResult: redactExecutionResult(
        entry.executionResult,
        secrets,
        redactSensitiveHeaders,
      ),
    })),
  };
}

function formatDuration(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function formatOutcomeBadge(outcome: RequestRunSummary["statusOutcome"]): string {
  switch (outcome) {
    case "passed":
      return "PASS";
    case "failed":
      return "FAIL";
    case "error":
      return "ERR ";
    case "skipped":
      return "SKIP";
  }
}

function formatRunSummaryOutput(
  report: CollectionRunReport,
  options: { debug: boolean; writtenReports: string[] },
): string {
  const lines: string[] = [];
  lines.push(`Tupã HTTP Runner — ${report.title}`);
  if (report.environmentName) {
    lines.push(`Environment: ${report.environmentName}`);
  }
  lines.push("");

  if (report.entries.length === 0) {
    lines.push("No requests executed.");
  } else {
    const showIteration = report.entries.some((e) => e.iteration > 1);
    const headers = [
      "STATUS",
      ...(showIteration ? ["ITER"] : []),
      "METHOD",
      "REQUEST",
      "HTTP",
      "TIME",
      "TESTS",
      "URL",
    ];

    const rows = report.entries.map((entry) => {
      const displayName =
        entry.folderPath.length > 0
          ? `${entry.folderPath.join(" / ")} / ${entry.requestName}`
          : entry.requestName;
      const totalTests = entry.passedAssertions + entry.failedAssertions;
      const testsLabel = totalTests > 0 ? `${entry.passedAssertions}/${totalTests}` : "-";
      const statusLabel =
        entry.status !== undefined
          ? String(entry.status)
          : entry.statusOutcome === "skipped"
            ? "SKIP"
            : "ERR";

      return {
        entry,
        cols: [
          formatOutcomeBadge(entry.statusOutcome),
          ...(showIteration ? [`#${entry.iteration}`] : []),
          entry.method,
          displayName,
          statusLabel,
          formatDuration(entry.durationMs),
          testsLabel,
          entry.resolvedUrl,
        ],
      };
    });

    const widths = headers.map((h, idx) =>
      Math.max(h.length, ...rows.map((r) => (r.cols[idx] ?? "").length)),
    );
    // Keep URL column uncapped without padding trailing spaces
    const formatRow = (cols: string[]): string =>
      cols
        .map((c, idx) => (idx === cols.length - 1 ? c : c.padEnd(widths[idx] ?? 0)))
        .join("  ");

    lines.push(formatRow(headers));
    lines.push(
      widths
        .map((w, idx) => "-".repeat(idx === widths.length - 1 ? Math.min(w, 40) : w))
        .join("  "),
    );

    for (const { entry, cols } of rows) {
      lines.push(formatRow(cols));

      if (entry.executionResult.error) {
        lines.push(
          `    Error [${entry.executionResult.error.code}]: ${entry.executionResult.error.message}`,
        );
      }

      const failedAssertions = entry.executionResult.assertionResults.filter((a) => !a.passed);
      for (const a of failedAssertions) {
        const detail =
          a.errorMessage ?? `expected ${a.expected ?? ""} but got ${a.actual ?? ""}`;
        lines.push(`    Assertion failed: ${a.label} (${detail})`);
      }

      if (options.debug) {
        if (entry.executionResult.sentHeaders.length > 0) {
          lines.push("    Request Headers:");
          for (const h of entry.executionResult.sentHeaders) {
            lines.push(`      ${h.name}: ${h.value}`);
          }
        }
        if (entry.executionResult.response) {
          lines.push("    Response Headers:");
          for (const h of entry.executionResult.response.headers) {
            lines.push(`      ${h.name}: ${h.value}`);
          }
          const body = entry.executionResult.response.bodyText;
          if (body !== undefined && body.length > 0) {
            const snippet = body.length > 2048 ? `${body.slice(0, 2048)}\n... [truncated]` : body;
            lines.push("    Response Body:");
            for (const bodyLine of snippet.split("\n")) {
              lines.push(`      ${bodyLine}`);
            }
          }
        }
        if (entry.executionResult.logs.length > 0) {
          lines.push("    Logs:");
          for (const log of entry.executionResult.logs) {
            lines.push(`      [${log.phase}/${log.level}] ${log.message}`);
          }
        }
      }
    }
  }

  lines.push("");
  lines.push(
    `Summary: ${report.totals.passed} passed, ${report.totals.failed} failed, ${report.totals.skipped} skipped (${report.totals.requests} total) | Assertions: ${report.totals.assertionsPassed} passed, ${report.totals.assertionsFailed} failed | Duration: ${formatDuration(report.totalDurationMs)}`,
  );

  if (options.writtenReports.length > 0) {
    lines.push("Reports:");
    for (const filePath of options.writtenReports) {
      lines.push(`  - ${filePath}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

async function writeReports(
  report: CollectionRunReport,
  formats: readonly ReportFormat[],
  reportDir: string,
): Promise<string[]> {
  if (formats.length === 0) return [];
  await fs.mkdir(reportDir, { recursive: true });
  const written: string[] = [];

  for (const format of formats) {
    let filename: string;
    let content: string;
    switch (format) {
      case "html":
        filename = "report.html";
        content = exportHtmlReport(report);
        break;
      case "json":
        filename = "report.json";
        content = exportJsonReport(report);
        break;
      case "csv":
        filename = "report.csv";
        content = exportCsvReport(report);
        break;
      case "junit":
        filename = "junit.xml";
        content = exportJunitXmlReport(report);
        break;
    }
    const targetPath = path.join(reportDir, filename);
    await fs.writeFile(targetPath, content, "utf8");
    written.push(targetPath);
  }

  return written;
}

function isCiEnvironment(env: Record<string, string | undefined>): boolean {
  const val = (env.CI ?? "").trim().toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}

function buildCliSettings(options: {
  timeoutMs?: number;
  insecure: boolean;
  debug: boolean;
}): ExtensionSettings {
  return {
    ...DEFAULT_SETTINGS,
    requestTimeoutMs: options.timeoutMs ?? DEFAULT_SETTINGS.requestTimeoutMs,
    rejectUnauthorized: !options.insecure,
    loggingLevel: options.debug ? "verbose" : "basic",
  };
}

async function resolveDataFilePath(
  rawDataFile: string,
  cwd: string,
  workspaceRoot: string,
  env: Record<string, string | undefined>,
): Promise<string> {
  const expanded = expandHomePath(rawDataFile, { env });
  const candidates = path.isAbsolute(expanded)
    ? [path.resolve(expanded)]
    : [path.resolve(cwd, expanded), path.resolve(workspaceRoot, expanded)];

  for (const candidate of candidates) {
    if (await isFile(candidate)) {
      // Validate format upfront so invalid data files exit with code 2
      try {
        await loadRunnerDataFile(candidate, workspaceRoot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new CliConfigError(`Invalid data file "${candidate}": ${msg}`);
      }
      return candidate;
    }
  }

  throw new CliConfigError(`Data file not found: ${rawDataFile}`);
}

async function handleRunCommand(
  options: RunCliOptions,
  io: Required<CliIo>,
): Promise<number> {
  const discovered = await discoverStorage(options.dir, io.cwd, io.env);
  if (!discovered) {
    throw new CliConfigError(
      `Could not find a ${DEFAULT_WORKSPACE_RELATIVE_PATH} directory in "${io.cwd}" or any parent directory. Use --dir <path> to specify one.`,
    );
  }

  const redactAll = options.redactSecrets ?? isCiEnvironment(io.env);
  const rawRepo = await openStorageRepository(discovered);
  const runtimeRepo = await CliRuntimeRepository.fromRepo(
    rawRepo,
    discovered.workspaceRoot,
    io.env,
    options.vars,
    redactAll,
  );

  const resolvedTarget = resolveRunTarget(runtimeRepo, options);

  // Determine collection for fallback default environment if any
  const fallbackCollection =
    resolvedTarget.targetKind === "collection" && resolvedTarget.targetId
      ? (runtimeRepo.getCollection(resolvedTarget.targetId) ?? null)
      : resolvedTarget.targetKind === "folder" && resolvedTarget.targetId
        ? (runtimeRepo.getCollection(
            runtimeRepo.getFolder(resolvedTarget.targetId)?.collectionId ?? "",
          ) ?? null)
        : null;

  const activeEnv = resolveEnvironment(runtimeRepo, options.env, fallbackCollection);
  runtimeRepo.setActiveEnvironmentId(activeEnv?.id ?? null);
  runtimeRepo.setActiveCollectionId(fallbackCollection?.id ?? null);

  let resolvedDataFile: string | undefined;
  if (options.dataFile !== undefined) {
    resolvedDataFile = await resolveDataFilePath(
      options.dataFile,
      io.cwd,
      discovered.workspaceRoot,
      io.env,
    );
  }

  // Resolve target requests & apply `--skip`
  const { title, targets: initialTargets } = resolveRunnerTargets(
    runtimeRepo.asGlobalStorage(),
    resolvedTarget.targetKind,
    resolvedTarget.targetId,
  );

  const preselected = resolvedTarget.selectedRequestIds
    ? initialTargets.filter((t) => resolvedTarget.selectedRequestIds!.includes(t.request.id))
    : initialTargets;

  const filteredTargets =
    options.skip.length > 0
      ? preselected.filter((t) => !shouldSkipTarget(t, runtimeRepo, options.skip))
      : preselected;

  const skippedTargets =
    options.skip.length > 0
      ? preselected.filter((t) => shouldSkipTarget(t, runtimeRepo, options.skip))
      : [];

  const settings = buildCliSettings({
    timeoutMs: options.timeoutMs,
    insecure: options.insecure,
    debug: options.debug,
  });

  const runId = generateId();
  let report: CollectionRunReport;

  if (filteredTargets.length === 0) {
    const now = new Date().toISOString();
    const skippedEntries: RequestRunSummary[] = skippedTargets.map((t) => ({
      iteration: 1,
      collectionId: t.collection.id,
      collectionName: t.collection.name,
      folderPath: t.folderPath,
      requestId: t.request.id,
      requestName: t.request.name,
      method: t.request.method,
      resolvedUrl: t.request.url,
      durationMs: 0,
      passedAssertions: 0,
      failedAssertions: 0,
      statusOutcome: "skipped",
      executionResult: {
        executionId: generateId(),
        requestId: t.request.id,
        resolvedMethod: t.request.method,
        resolvedUrl: t.request.url,
        sentHeaders: [],
        assertionResults: [],
        extractedVariables: [],
        logs: [],
        executedAt: now,
      },
    }));

    report = {
      runId,
      title: resolvedTarget.displayTitle ?? title,
      ...(activeEnv ? { environmentName: activeEnv.name } : {}),
      startedAt: now,
      finishedAt: now,
      totalDurationMs: 0,
      canceled: false,
      totals: computeReportTotals(skippedEntries),
      entries: skippedEntries,
    };
  } else {
    const config: CollectionRunConfig = {
      runId,
      targetKind: resolvedTarget.targetKind,
      ...(resolvedTarget.targetId !== undefined ? { targetId: resolvedTarget.targetId } : {}),
      environmentId: activeEnv ? activeEnv.id : null,
      selectedRequestIds: filteredTargets.map((t) => t.request.id),
      iterations: options.iterations,
      delayMs: options.delayMs,
      mode: options.mode,
      concurrency: options.concurrency,
      stopOnFail: options.stopOnFail,
      ...(resolvedDataFile !== undefined ? { dataFilePath: resolvedDataFile } : {}),
    };

    const cookieJar = new CookieJar();
    const rawReport = await runCollection({
      config,
      repo: runtimeRepo.asGlobalStorage(),
      settings,
      cookieJar,
      workspaceRoot: discovered.workspaceRoot,
      variableCallbacks: runtimeRepo.createVariableCallbacks(),
    });

    if (resolvedTarget.displayTitle) {
      rawReport.title = resolvedTarget.displayTitle;
    }

    if (skippedTargets.length > 0) {
      const now = rawReport.finishedAt;
      const skippedEntries: RequestRunSummary[] = skippedTargets.map((t) => ({
        iteration: 1,
        collectionId: t.collection.id,
        collectionName: t.collection.name,
        folderPath: t.folderPath,
        requestId: t.request.id,
        requestName: t.request.name,
        method: t.request.method,
        resolvedUrl: t.request.url,
        durationMs: 0,
        passedAssertions: 0,
        failedAssertions: 0,
        statusOutcome: "skipped",
        executionResult: {
          executionId: generateId(),
          requestId: t.request.id,
          resolvedMethod: t.request.method,
          resolvedUrl: t.request.url,
          sentHeaders: [],
          assertionResults: [],
          extractedVariables: [],
          logs: [],
          executedAt: now,
        },
      }));
      rawReport.entries.push(...skippedEntries);
      rawReport.totals = computeReportTotals(rawReport.entries);
    }

    report = rawReport;
  }

  const secretValues = collectAllRunSecrets(
    runtimeRepo,
    activeEnv,
    preselected,
    options.vars,
    redactAll,
  );

  // Always redact `secret: true` variable values in stdout; when `--redact-secrets` is active,
  // also redact sensitive headers and all report exports.
  const stdoutReport = redactCollectionReport(report, secretValues, redactAll);
  const exportReport = redactAll
    ? stdoutReport
    : redactCollectionReport(report, secretValues, false);

  const reportDirResolved = path.isAbsolute(options.reportDir)
    ? options.reportDir
    : path.resolve(io.cwd, options.reportDir);

  const writtenReports = await writeReports(exportReport, options.reports, reportDirResolved);

  io.stdout(
    formatRunSummaryOutput(stdoutReport, {
      debug: options.debug,
      writtenReports,
    }),
  );

  const hasFailures =
    report.canceled || report.totals.failed > 0 || report.totals.assertionsFailed > 0;
  return hasFailures ? 1 : 0;
}

function formatResponseBodyForTerminal(bodyText: string, contentType: string): string {
  const lower = contentType.toLowerCase();
  const trimmed = bodyText.trim();
  if (
    lower.includes("json") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[")
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return bodyText;
    }
  }
  return bodyText;
}

async function handleCurlCommand(
  options: CurlCliOptions,
  io: Required<CliIo>,
): Promise<number> {
  let parsed: ReturnType<typeof parseCurlCommand>;
  try {
    parsed = parseCurlCommand(options.curlCommand);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CliArgError(`Invalid cURL command: ${msg}`);
  }

  if (!parsed.url || parsed.url.trim().length === 0) {
    throw new CliArgError("Invalid cURL command: missing URL.");
  }

  const redactAll = options.redactSecrets ?? isCiEnvironment(io.env);
  let workspaceRoot = io.cwd;
  let globalEnv: Environment | null = null;
  let localEnv: Environment | null = null;
  let activeEnv: Environment | null = null;

  if (options.dir !== undefined || options.env !== undefined) {
    const discovered = await discoverStorage(options.dir, io.cwd, io.env);
    if (!discovered) {
      throw new CliConfigError(
        `--env "${options.env}" requires a ${DEFAULT_WORKSPACE_RELATIVE_PATH} workspace or --dir <path>.`,
      );
    }
    workspaceRoot = discovered.workspaceRoot;
    const rawRepo = await openStorageRepository(discovered);
    const runtimeRepo = await CliRuntimeRepository.fromRepo(
      rawRepo,
      discovered.workspaceRoot,
      io.env,
      options.vars,
      redactAll,
    );
    activeEnv = resolveEnvironment(runtimeRepo, options.env, null);
    localEnv = runtimeRepo.getLocalEnvironment();
    globalEnv = runtimeRepo.getGlobalEnvironment();
  }

  const requestVars: Record<string, string> = {};
  for (const { key, value } of options.vars) {
    requestVars[key] = value;
  }

  const settings = buildCliSettings({
    timeoutMs: options.timeoutMs ?? parsed.options?.timeoutMs,
    insecure: options.insecure || Boolean(parsed.insecure),
    debug: options.debug,
  });

  const executed = await executeHttpRequest({
    request: parsed,
    globalEnv,
    localEnv,
    activeEnv,
    requestVars,
    settings,
    workspaceRoot,
    cookieJar: new CookieJar(),
  });

  const secretsSet = new Set<string>();
  const varMap = buildVariableMap({
    requestVars,
    localEnv,
    activeEnv,
    globalEnv,
  });
  for (const s of collectSecretValues(varMap)) {
    secretsSet.add(s);
  }
  collectAuthSecretValues(
    parsed.auth,
    (tpl) => interpolateString(tpl, varMap).value,
    secretsSet,
  );
  if (redactAll) {
    for (const v of options.vars) {
      if (v.value.length > 0 && SECRET_KEY_NAME_PATTERN.test(v.key)) {
        secretsSet.add(v.value);
      }
    }
  }
  const secretValues = Array.from(secretsSet).sort((a, b) => b.length - a.length);
  const result = redactExecutionResult(executed.result, secretValues, redactAll);

  if (result.error) {
    io.stderr(
      `ERROR [${result.error.code}] ${result.resolvedMethod} ${result.resolvedUrl}: ${result.error.message}\n`,
    );
    return 1;
  }

  const resp = result.response;
  if (!resp) {
    io.stderr(`ERROR: No HTTP response received for ${result.resolvedMethod} ${result.resolvedUrl}\n`);
    return 1;
  }

  const lines: string[] = [];
  lines.push(
    `${result.resolvedMethod} ${result.resolvedUrl} -> ${resp.status} ${resp.statusText} (${formatDuration(resp.timing.totalMs)}, ${formatBytes(resp.bodySizeBytes)})`,
  );

  if (options.debug) {
    if (result.sentHeaders.length > 0) {
      lines.push("");
      lines.push("> Request Headers:");
      for (const h of result.sentHeaders) {
        lines.push(`> ${h.name}: ${h.value}`);
      }
    }
    if (resp.headers.length > 0) {
      lines.push("");
      lines.push("< Response Headers:");
      for (const h of resp.headers) {
        lines.push(`< ${h.name}: ${h.value}`);
      }
    }
  }

  if (resp.bodyText !== undefined && resp.bodyText.length > 0) {
    lines.push("");
    lines.push(formatResponseBodyForTerminal(resp.bodyText, resp.contentType));
  }

  io.stdout(`${lines.join("\n")}\n`);
  return 0;
}

/**
 * Main programmatic CLI entrypoint.
 * Returns deterministic exit codes:
 * - `0`: all executed requests/assertions passed (or help/version)
 * - `1`: one or more requests failed or assertion failed
 * - `2`: invalid CLI arguments, missing target/collection/env/file, or config error
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo = {},
): Promise<number> {
  const resolvedIo: Required<CliIo> = {
    stdout: io.stdout ?? ((chunk) => process.stdout.write(chunk)),
    stderr: io.stderr ?? ((chunk) => process.stderr.write(chunk)),
    cwd: io.cwd ?? process.cwd(),
    env: io.env ?? process.env,
  };

  try {
    const parsed = parseCliArgs(argv);

    if (parsed.command === "help") {
      resolvedIo.stdout(`${formatCliHelp(parsed.topic)}\n`);
      return 0;
    }

    if (parsed.command === "version") {
      resolvedIo.stdout(`tupa-http ${CLI_VERSION}\n`);
      return 0;
    }

    if (parsed.command === "run") {
      return await handleRunCommand(parsed, resolvedIo);
    }

    return await handleCurlCommand(parsed, resolvedIo);
  } catch (err) {
    if (err instanceof CliArgError || err instanceof CliConfigError) {
      resolvedIo.stderr(`Error: ${err.message}\n`);
      return 2;
    }
    const message = err instanceof Error ? err.message : String(err);
    resolvedIo.stderr(`Fatal error: ${message}\n`);
    return 1;
  }
}

function isDirectEntrypoint(): boolean {
  if (typeof require !== "undefined" && typeof module !== "undefined") {
    try {
      const req = require as NodeRequire;
      if (req.main === module) {
        return true;
      }
    } catch {
      // ignore
    }
  }

  const entry = process.argv[1];
  if (!entry) return false;
  if (typeof __filename === "string") {
    return path.resolve(__filename) === path.resolve(entry);
  }
  return false;
}

if (isDirectEntrypoint()) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err) => {
      process.stderr.write(
        `Fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    },
  );
}
