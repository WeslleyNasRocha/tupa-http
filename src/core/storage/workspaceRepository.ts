import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  GLOBAL_ENV_ID,
  LOCAL_ENV_ID,
  SCHEMA_VERSION,
} from "../../shared/constants";
import {
  createDefaultInheritedSettings,
  createDefaultRequest,
  generateId,
  type Collection,
  type EntityId,
  type Environment,
  type Folder,
  type HttpRequest,
} from "../../shared/models";
import {
  atomicWriteJson,
  ensureDir,
  listJsonFiles,
  readJsonFile,
  removePathIfExists,
} from "./atomicFs";
import type { RequestAncestry } from "./globalRepository";
import {
  decryptEnvironmentSecrets,
  decryptVariables,
  encryptEnvironmentSecrets,
  encryptVariables,
  type SecretKeyInput,
} from "./secretCrypto";

export const DEFAULT_WORKSPACE_RELATIVE_PATH = ".tupa-http";
export const DEFAULT_SELF_WRITE_WINDOW_MS = 2000;

const DEFAULT_GITIGNORE_LINES = [
  "# Tupã HTTP local-only files (auto-seeded; safe to customize)",
  "local.env.json",
  "*.local.json",
  "history.json",
  "cookies.json",
] as const;

const REQUIRED_GITIGNORE_ENTRIES = ["local.env.json", "history.json"] as const;

interface WorkspaceConfigFile {
  schemaVersion: 1;
  activeEnvironmentId?: EntityId | null;
}

export interface WorkspaceStorageLocationOptions {
  workspacePath?: string;
  workspaceRelativePath?: string;
  customLocation?: string;
  homeDir?: string;
  env?: Record<string, string | undefined>;
}

export interface WorkspaceStorageOptions extends WorkspaceStorageLocationOptions {
  jsonFileIndentSize?: number;
  freezeModifiedTimestamps?: boolean;
  activeEnvironmentPersistence?: "workspaceState" | "file";
  selfWriteWindowMs?: number;
  secretKey?: SecretKeyInput;
}

export interface StorageSnapshot {
  schemaVersion: 1;
  collections: Collection[];
  folders: Folder[];
  requests: HttpRequest[];
  environments: Environment[];
  activeEnvironmentId: EntityId | null;
}

export interface MigrationSnapshotInput {
  collections?: readonly Collection[];
  folders?: readonly Folder[];
  requests?: readonly HttpRequest[];
  environments?: readonly Environment[];
  activeEnvironmentId?: EntityId | null;
}

export interface MigrateSnapshotOptions {
  overwriteExisting?: boolean;
}

/**
 * Expands leading `~`, `$HOME`, `${HOME}`, and `%USERPROFILE%` tokens in a filesystem path.
 */
export function expandHomePath(
  inputPath: string,
  options?: { homeDir?: string; env?: Record<string, string | undefined> },
): string {
  const trimmed = inputPath.trim();
  const env = options?.env ?? process.env;
  const home = options?.homeDir ?? env.HOME ?? env.USERPROFILE ?? os.homedir();

  let expanded = trimmed;
  if (expanded === "~" || expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = home + expanded.slice(1);
  }
  expanded = expanded.replace(/\$\{HOME\}/g, home);
  expanded = expanded.replace(/\$HOME(?=$|[\\/])/g, home);
  expanded = expanded.replace(/%USERPROFILE%/gi, home);

  return expanded;
}

/**
 * Resolves the absolute workspace storage root from `customLocation` (with `$HOME`/`~` expansion)
 * or `workspacePath` + `workspaceRelativePath` (default `.tupa-http`).
 */
export function resolveWorkspaceStorageRoot(
  options: WorkspaceStorageLocationOptions,
): string {
  const homeOpts = { homeDir: options.homeDir, env: options.env };

  if (options.customLocation && options.customLocation.trim().length > 0) {
    const expandedCustom = expandHomePath(options.customLocation, homeOpts);
    if (path.isAbsolute(expandedCustom)) {
      return path.resolve(expandedCustom);
    }
    if (options.workspacePath && options.workspacePath.trim().length > 0) {
      const expandedWorkspace = expandHomePath(options.workspacePath, homeOpts);
      return path.resolve(expandedWorkspace, expandedCustom);
    }
    return path.resolve(expandedCustom);
  }

  if (!options.workspacePath || options.workspacePath.trim().length === 0) {
    throw new Error(
      "WorkspaceStorageRepository requires either workspacePath or customLocation.",
    );
  }

  const expandedWorkspace = expandHomePath(options.workspacePath, homeOpts);
  const relRaw = options.workspaceRelativePath?.trim() || DEFAULT_WORKSPACE_RELATIVE_PATH;
  const expandedRel = expandHomePath(relRaw, homeOpts);

  if (path.isAbsolute(expandedRel)) {
    return path.resolve(expandedRel);
  }
  return path.resolve(expandedWorkspace, expandedRel);
}

/**
 * Produces a deterministic ASCII kebab-case slug safe for cross-platform filenames.
 */
export function slugifyName(name: string, fallback = "item"): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");

  return normalized.length > 0 ? normalized : fallback;
}

/**
 * Extracts a deterministic 8-character lowercase alphanumeric short ID from an entity ID.
 */
export function extractShortId(id: string): string {
  const cleaned = id.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (cleaned.length === 0) {
    return "00000000";
  }
  return cleaned.slice(0, 8);
}

/**
 * Builds `<slug>_<shortId><extension>` filename for Git-friendly storage.
 */
export function buildSlugIdFilename(
  name: string,
  id: string,
  extension = ".json",
  fallback = "item",
): string {
  return `${slugifyName(name, fallback)}_${extractShortId(id)}${extension}`;
}

/**
 * Recursively canonicalizes plain objects by sorting keys lexicographically and omitting
 * `undefined` properties for clean, deterministic Git diffs.
 */
export function canonicalizeJsonValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const prop = record[key];
      if (prop !== undefined) {
        sorted[key] = canonicalizeJsonValue(prop);
      }
    }
    return sorted as T;
  }
  return value;
}

function isGitignorePatternPresent(lines: readonly string[], entry: string): boolean {
  const normalizedEntry = entry.trim();
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (
      trimmed === normalizedEntry ||
      trimmed === `/${normalizedEntry}` ||
      (normalizedEntry === "local.env.json" &&
        (trimmed === "environments/local.env.json" ||
          trimmed === "/environments/local.env.json"))
    ) {
      return true;
    }
  }
  return false;
}

export class WorkspaceStorageRepository {
  private readonly rootDir: string;
  private readonly indentSize: number;
  private readonly freezeModifiedTimestamps: boolean;
  private readonly activeEnvironmentPersistence: "workspaceState" | "file";
  private readonly selfWriteWindowMs: number;
  private readonly secretKey: SecretKeyInput | undefined;

  private collections = new Map<EntityId, Collection>();
  private folders = new Map<EntityId, Folder>();
  private requests = new Map<EntityId, HttpRequest>();
  private environments = new Map<EntityId, Environment>();

  private collectionDirs = new Map<EntityId, string>();
  private folderPaths = new Map<EntityId, string>();
  private requestPaths = new Map<EntityId, string>();
  private environmentPaths = new Map<EntityId, string>();

  private activeEnvironmentId: EntityId | null = null;
  private loaded = false;
  private readonly selfWrites = new Map<string, number>();

  constructor(options: WorkspaceStorageOptions) {
    this.rootDir = resolveWorkspaceStorageRoot(options);
    const indent = options.jsonFileIndentSize ?? 2;
    this.indentSize = Number.isInteger(indent) && indent > 0 ? indent : 2;
    this.freezeModifiedTimestamps = options.freezeModifiedTimestamps ?? false;
    this.activeEnvironmentPersistence =
      options.activeEnvironmentPersistence ?? "workspaceState";
    this.selfWriteWindowMs =
      options.selfWriteWindowMs !== undefined && options.selfWriteWindowMs >= 0
        ? options.selfWriteWindowMs
        : DEFAULT_SELF_WRITE_WINDOW_MS;
    this.secretKey = options.secretKey;
  }

  get storageRoot(): string {
    return this.rootDir;
  }

  get configFilePath(): string {
    return path.join(this.rootDir, "tupa.config.json");
  }

  get gitignoreFilePath(): string {
    return path.join(this.rootDir, ".gitignore");
  }

  private get collectionsDir(): string {
    return path.join(this.rootDir, "collections");
  }

  private get environmentsDir(): string {
    return path.join(this.rootDir, "environments");
  }

  private computeCollectionDir(collection: Pick<Collection, "id" | "name">): string {
    return path.join(
      this.collectionsDir,
      buildSlugIdFilename(collection.name, collection.id, "", "collection"),
    );
  }

  private resolveCollectionDir(collectionId: EntityId): string {
    const tracked = this.collectionDirs.get(collectionId);
    if (tracked) return tracked;
    const col = this.collections.get(collectionId);
    if (col) {
      return this.computeCollectionDir(col);
    }
    return path.join(
      this.collectionsDir,
      buildSlugIdFilename("collection", collectionId, "", "collection"),
    );
  }

  private collectionFileForDir(collectionDir: string): string {
    return path.join(collectionDir, "collection.json");
  }

  private computeFolderFile(folder: Pick<Folder, "id" | "collectionId" | "name">): string {
    return path.join(
      this.resolveCollectionDir(folder.collectionId),
      "folders",
      buildSlugIdFilename(folder.name, folder.id, ".json", "folder"),
    );
  }

  private computeRequestFile(
    collectionId: EntityId,
    request: Pick<HttpRequest, "id" | "name">,
  ): string {
    return path.join(
      this.resolveCollectionDir(collectionId),
      "requests",
      buildSlugIdFilename(request.name, request.id, ".json", "request"),
    );
  }

  private computeEnvironmentFile(
    environment: Pick<Environment, "id" | "name" | "kind">,
  ): string {
    if (environment.kind === "global") {
      return path.join(this.environmentsDir, "global.env.json");
    }
    if (environment.kind === "local") {
      return path.join(this.environmentsDir, "local.env.json");
    }
    return path.join(
      this.environmentsDir,
      buildSlugIdFilename(environment.name, environment.id, ".env.json", "environment"),
    );
  }

  // ---- Self-Write Tracking ----

  private markSelfWrite(targetPath: string, now = Date.now()): void {
    const normalized = path.resolve(targetPath);
    this.selfWrites.set(normalized, now + this.selfWriteWindowMs);
  }

  /**
   * Returns `true` if `filePath` was written/deleted by this repository within the
   * configured self-write window, allowing a VS Code FileSystemWatcher to suppress echo reloads.
   */
  isSelfWrite(filePath: string, now = Date.now()): boolean {
    for (const [trackedPath, expiresAt] of this.selfWrites.entries()) {
      if (expiresAt < now) {
        this.selfWrites.delete(trackedPath);
      }
    }
    const normalized = path.resolve(filePath);
    const expiresAt = this.selfWrites.get(normalized);
    return expiresAt !== undefined && expiresAt >= now;
  }

  /**
   * Clears tracked self-write timestamps.
   */
  clearSelfWrites(): void {
    this.selfWrites.clear();
  }

  /**
   * Convenience helper for FileSystemWatcher handlers: ignores self-writes and
   * reloads all entities from disk on external changes (e.g. `git pull`).
   * Returns `true` if an external reload occurred, `false` if suppressed as a self-write.
   */
  async reloadIfExternal(filePath: string, now = Date.now()): Promise<boolean> {
    if (this.isSelfWrite(filePath, now)) {
      return false;
    }
    await this.loadAll();
    return true;
  }

  /**
   * Returns the tracked on-disk file path for a loaded/saved entity.
   */
  getEntityFilePath(
    kind: "collection" | "folder" | "request" | "environment",
    id: EntityId,
  ): string | undefined {
    switch (kind) {
      case "collection": {
        const dir = this.collectionDirs.get(id);
        return dir ? this.collectionFileForDir(dir) : undefined;
      }
      case "folder":
        return this.folderPaths.get(id);
      case "request":
        return this.requestPaths.get(id);
      case "environment":
        return this.environmentPaths.get(id);
    }
  }

  // ---- Atomic Disk Helpers ----

  private async writeCanonicalJson(filePath: string, data: unknown): Promise<void> {
    this.markSelfWrite(filePath);
    await atomicWriteJson(filePath, canonicalizeJsonValue(data), this.indentSize);
    this.markSelfWrite(filePath);
  }

  private async removeTrackedPath(targetPath: string): Promise<void> {
    this.markSelfWrite(targetPath);
    await removePathIfExists(targetPath);
    this.markSelfWrite(targetPath);
  }

  private async atomicWriteText(filePath: string, content: string): Promise<void> {
    const dir = path.dirname(filePath);
    await ensureDir(dir);
    const nonce = crypto.randomBytes(6).toString("hex");
    const tempPath = `${filePath}.tmp.${process.pid}.${nonce}`;
    this.markSelfWrite(filePath);
    try {
      await fs.writeFile(tempPath, content, "utf8");
      await fs.rename(tempPath, filePath);
      this.markSelfWrite(filePath);
    } catch (err) {
      try {
        await fs.unlink(tempPath);
      } catch {
        // best-effort cleanup
      }
      throw err;
    }
  }

  private resolveUpdatedAt(
    existingUpdatedAt: string | undefined,
    incomingUpdatedAt: string | undefined,
    now: string,
  ): string | undefined {
    if (this.freezeModifiedTimestamps) {
      return existingUpdatedAt ?? incomingUpdatedAt;
    }
    return now;
  }

  private prepareEnvironmentForDisk(env: Environment): Environment {
    if (this.secretKey === undefined) {
      return env;
    }
    return encryptEnvironmentSecrets(env, this.secretKey);
  }

  private hydrateEnvironmentFromDisk(env: Environment): Environment {
    if (this.secretKey === undefined) {
      return env;
    }
    return decryptEnvironmentSecrets(env, this.secretKey);
  }

  private prepareCollectionForDisk(col: Collection): Collection {
    if (this.secretKey === undefined) {
      return col;
    }
    return {
      ...col,
      variables: encryptVariables(col.variables, this.secretKey),
    };
  }

  private hydrateCollectionFromDisk(col: Collection): Collection {
    if (this.secretKey === undefined) {
      return col;
    }
    return {
      ...col,
      variables: decryptVariables(col.variables, this.secretKey),
    };
  }

  private async seedGitignore(): Promise<void> {
    const gitignorePath = this.gitignoreFilePath;
    let existing: string | null = null;
    try {
      existing = await fs.readFile(gitignorePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw err;
      }
    }

    if (existing === null) {
      const initialContent = `${DEFAULT_GITIGNORE_LINES.join("\n")}\n`;
      await this.atomicWriteText(gitignorePath, initialContent);
      return;
    }

    const lines = existing.split(/\r?\n/);
    const missing = REQUIRED_GITIGNORE_ENTRIES.filter(
      (entry) => !isGitignorePatternPresent(lines, entry),
    );
    if (missing.length === 0) {
      return;
    }

    const needsLeadingNewline = existing.length > 0 && !existing.endsWith("\n");
    const suffix = `${needsLeadingNewline ? "\n" : ""}${missing.join("\n")}\n`;
    await this.atomicWriteText(gitignorePath, existing + suffix);
  }

  private async persistConfig(): Promise<void> {
    const cfg: WorkspaceConfigFile =
      this.activeEnvironmentPersistence === "file"
        ? {
            schemaVersion: SCHEMA_VERSION,
            activeEnvironmentId: this.activeEnvironmentId,
          }
        : {
            schemaVersion: SCHEMA_VERSION,
          };
    await this.writeCanonicalJson(this.configFilePath, cfg);
  }

  // ---- Load & Snapshot Lifecycle ----

  async load(): Promise<void> {
    await this.loadAll();
  }

  async loadAll(): Promise<StorageSnapshot> {
    await ensureDir(this.collectionsDir);
    await ensureDir(this.environmentsDir);
    await this.seedGitignore();

    const prevActiveEnvId = this.activeEnvironmentId;

    this.collections.clear();
    this.folders.clear();
    this.requests.clear();
    this.environments.clear();
    this.collectionDirs.clear();
    this.folderPaths.clear();
    this.requestPaths.clear();
    this.environmentPaths.clear();

    // 1. Config
    const cfg = await readJsonFile<WorkspaceConfigFile>(this.configFilePath);
    if (cfg && cfg.schemaVersion === SCHEMA_VERSION) {
      if (this.activeEnvironmentPersistence === "file") {
        this.activeEnvironmentId = cfg.activeEnvironmentId ?? null;
      } else {
        this.activeEnvironmentId = prevActiveEnvId;
      }
    } else {
      this.activeEnvironmentId =
        this.activeEnvironmentPersistence === "file" ? null : prevActiveEnvId;
      await this.persistConfig();
    }

    // 2. Collections, Folders, Requests
    let colEntries: Array<{ name: string; isDirectory: () => boolean }> = [];
    try {
      colEntries = await fs.readdir(this.collectionsDir, { withFileTypes: true });
    } catch {
      colEntries = [];
    }
    colEntries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of colEntries) {
      if (!entry.isDirectory()) continue;
      const colDir = path.join(this.collectionsDir, entry.name);
      const colRaw = await readJsonFile<Collection>(this.collectionFileForDir(colDir));
      if (!colRaw || !colRaw.id) continue;

      const col = this.hydrateCollectionFromDisk(colRaw);
      this.collections.set(col.id, col);
      this.collectionDirs.set(col.id, colDir);

      const folderFiles = (await listJsonFiles(path.join(colDir, "folders"))).sort();
      for (const fPath of folderFiles) {
        const folder = await readJsonFile<Folder>(fPath);
        if (folder && folder.id) {
          this.folders.set(folder.id, folder);
          this.folderPaths.set(folder.id, fPath);
        }
      }

      const reqFiles = (await listJsonFiles(path.join(colDir, "requests"))).sort();
      for (const rPath of reqFiles) {
        const req = await readJsonFile<HttpRequest>(rPath);
        if (req && req.id) {
          this.requests.set(req.id, req);
          this.requestPaths.set(req.id, rPath);
        }
      }
    }

    // 3. Environments
    const envFiles = (await listJsonFiles(this.environmentsDir)).sort();
    for (const ePath of envFiles) {
      const envRaw = await readJsonFile<Environment>(ePath);
      if (envRaw && envRaw.id) {
        const env = this.hydrateEnvironmentFromDisk(envRaw);
        this.environments.set(env.id, env);
        this.environmentPaths.set(env.id, ePath);
      }
    }

    await this.ensureSpecialEnvironments();

    if (this.activeEnvironmentId) {
      const active = this.environments.get(this.activeEnvironmentId);
      if (!active || active.kind !== "named") {
        this.activeEnvironmentId = null;
        if (this.activeEnvironmentPersistence === "file") {
          await this.persistConfig();
        }
      }
    }

    this.loaded = true;
    return this.exportSnapshot();
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      await this.loadAll();
    }
  }

  private async ensureSpecialEnvironments(): Promise<void> {
    const now = new Date().toISOString();

    const hasGlobal = Array.from(this.environments.values()).some(
      (e) => e.kind === "global",
    );
    if (!hasGlobal) {
      const globalEnv: Environment = {
        schemaVersion: SCHEMA_VERSION,
        id: GLOBAL_ENV_ID,
        name: "Global",
        kind: "global",
        sortOrder: 0,
        variables: [],
        createdAt: now,
        updatedAt: now,
      };
      const filePath = this.computeEnvironmentFile(globalEnv);
      this.environments.set(globalEnv.id, globalEnv);
      this.environmentPaths.set(globalEnv.id, filePath);
      await this.writeCanonicalJson(filePath, this.prepareEnvironmentForDisk(globalEnv));
    }

    const hasLocal = Array.from(this.environments.values()).some(
      (e) => e.kind === "local",
    );
    if (!hasLocal) {
      const localEnv: Environment = {
        schemaVersion: SCHEMA_VERSION,
        id: LOCAL_ENV_ID,
        name: "Local",
        kind: "local",
        sortOrder: 1,
        variables: [],
        createdAt: now,
        updatedAt: now,
      };
      const filePath = this.computeEnvironmentFile(localEnv);
      this.environments.set(localEnv.id, localEnv);
      this.environmentPaths.set(localEnv.id, filePath);
      await this.writeCanonicalJson(filePath, this.prepareEnvironmentForDisk(localEnv));
    }
  }

  exportSnapshot(): StorageSnapshot {
    return {
      schemaVersion: SCHEMA_VERSION,
      collections: this.getCollections().map((c) => structuredClone(c)),
      folders: this.getFolders().map((f) => structuredClone(f)),
      requests: this.getRequests().map((r) => structuredClone(r)),
      environments: this.getEnvironments().map((e) => structuredClone(e)),
      activeEnvironmentId: this.activeEnvironmentId,
    };
  }

  /**
   * Migrates a snapshot (e.g. from GlobalStorageRepository) into the `.tupa-http/` workspace layout,
   * preserving original IDs and timestamps.
   */
  async migrateFromGlobalSnapshot(
    snapshot: MigrationSnapshotInput,
    options: MigrateSnapshotOptions = {},
  ): Promise<StorageSnapshot> {
    await this.ensureLoaded();
    const overwriteExisting = options.overwriteExisting ?? true;

    // 1. Collections
    for (const col of snapshot.collections ?? []) {
      if (!overwriteExisting && this.collections.has(col.id)) continue;
      const cloned: Collection = {
        ...structuredClone(col),
        schemaVersion: SCHEMA_VERSION,
      };
      await this.persistCollectionExact(cloned);
    }

    // 2. Folders
    for (const folder of snapshot.folders ?? []) {
      if (!overwriteExisting && this.folders.has(folder.id)) continue;
      const cloned: Folder = {
        ...structuredClone(folder),
        schemaVersion: SCHEMA_VERSION,
      };
      await this.persistFolderExact(cloned);
    }

    // 3. Requests (only collection-owned requests)
    for (const req of snapshot.requests ?? []) {
      if (!req.collectionId) continue;
      if (!overwriteExisting && this.requests.has(req.id)) continue;
      const cloned: HttpRequest = {
        ...structuredClone(req),
        schemaVersion: SCHEMA_VERSION,
      };
      await this.persistRequestExact(cloned);
    }

    // 4. Environments
    for (const env of snapshot.environments ?? []) {
      if (env.kind === "global" || env.kind === "local") {
        const existingSpecial = Array.from(this.environments.values()).find(
          (e) => e.kind === env.kind,
        );
        if (existingSpecial && existingSpecial.id !== env.id) {
          if (!overwriteExisting && existingSpecial.variables.length > 0) {
            continue;
          }
          this.environments.delete(existingSpecial.id);
          this.environmentPaths.delete(existingSpecial.id);
        } else if (!overwriteExisting && existingSpecial && existingSpecial.variables.length > 0) {
          continue;
        }
      } else if (!overwriteExisting && this.environments.has(env.id)) {
        continue;
      }

      const cloned: Environment = {
        ...structuredClone(env),
        schemaVersion: SCHEMA_VERSION,
      };
      await this.persistEnvironmentExact(cloned);
    }

    // 5. Active environment
    if (snapshot.activeEnvironmentId !== undefined) {
      if (snapshot.activeEnvironmentId === null) {
        this.activeEnvironmentId = null;
        if (this.activeEnvironmentPersistence === "file") {
          await this.persistConfig();
        }
      } else {
        const targetEnv = this.environments.get(snapshot.activeEnvironmentId);
        if (targetEnv && targetEnv.kind === "named") {
          this.activeEnvironmentId = targetEnv.id;
          if (this.activeEnvironmentPersistence === "file") {
            await this.persistConfig();
          }
        }
      }
    }

    return this.exportSnapshot();
  }

  // ---- Internal Persistence Primitives ----

  private async persistCollectionExact(col: Collection): Promise<Collection> {
    const oldDir = this.collectionDirs.get(col.id);
    const newDir = this.computeCollectionDir(col);

    if (oldDir && oldDir !== newDir) {
      await this.relocateCollectionDir(col.id, oldDir, newDir);
    }

    const diskPayload = this.prepareCollectionForDisk(col);
    const inMemory = this.hydrateCollectionFromDisk(diskPayload);
    const colFile = this.collectionFileForDir(newDir);

    this.collections.set(inMemory.id, inMemory);
    this.collectionDirs.set(inMemory.id, newDir);
    await this.writeCanonicalJson(colFile, diskPayload);
    return inMemory;
  }

  private async relocateCollectionDir(
    collectionId: EntityId,
    oldDir: string,
    newDir: string,
  ): Promise<void> {
    await ensureDir(path.dirname(newDir));
    this.markSelfWrite(oldDir);
    this.markSelfWrite(newDir);
    this.markSelfWrite(this.collectionFileForDir(oldDir));
    this.markSelfWrite(this.collectionFileForDir(newDir));

    for (const [fId, fPath] of this.folderPaths.entries()) {
      const folder = this.folders.get(fId);
      if (folder?.collectionId === collectionId) {
        this.markSelfWrite(fPath);
      }
    }
    for (const [rId, rPath] of this.requestPaths.entries()) {
      const req = this.requests.get(rId);
      if (req?.collectionId === collectionId) {
        this.markSelfWrite(rPath);
      }
    }

    try {
      await fs.rename(oldDir, newDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw err;
      }
    }

    this.collectionDirs.set(collectionId, newDir);

    for (const [fId, fPath] of this.folderPaths.entries()) {
      const folder = this.folders.get(fId);
      if (folder?.collectionId === collectionId) {
        const rel = path.relative(oldDir, fPath);
        const updatedPath = path.join(newDir, rel);
        this.folderPaths.set(fId, updatedPath);
        this.markSelfWrite(updatedPath);
      }
    }

    for (const [rId, rPath] of this.requestPaths.entries()) {
      const req = this.requests.get(rId);
      if (req?.collectionId === collectionId) {
        const rel = path.relative(oldDir, rPath);
        const updatedPath = path.join(newDir, rel);
        this.requestPaths.set(rId, updatedPath);
        this.markSelfWrite(updatedPath);
      }
    }
  }

  private async persistFolderExact(folder: Folder): Promise<Folder> {
    const prevPath = this.folderPaths.get(folder.id);
    const nextPath = this.computeFolderFile(folder);

    this.folders.set(folder.id, folder);
    this.folderPaths.set(folder.id, nextPath);
    await this.writeCanonicalJson(nextPath, folder);

    if (prevPath && prevPath !== nextPath) {
      await this.removeTrackedPath(prevPath);
    }
    return folder;
  }

  private async persistRequestExact(request: HttpRequest): Promise<HttpRequest> {
    const collectionId = request.collectionId;
    if (!collectionId) {
      throw new Error("Cannot persist a request without a collectionId.");
    }
    const prevPath = this.requestPaths.get(request.id);
    const nextPath = this.computeRequestFile(collectionId, request);

    this.requests.set(request.id, request);
    this.requestPaths.set(request.id, nextPath);
    await this.writeCanonicalJson(nextPath, request);

    if (prevPath && prevPath !== nextPath) {
      await this.removeTrackedPath(prevPath);
    }
    return request;
  }

  private async persistEnvironmentExact(env: Environment): Promise<Environment> {
    const prevPath = this.environmentPaths.get(env.id);
    const nextPath = this.computeEnvironmentFile(env);

    const diskPayload = this.prepareEnvironmentForDisk(env);
    const inMemory = this.hydrateEnvironmentFromDisk(diskPayload);

    this.environments.set(inMemory.id, inMemory);
    this.environmentPaths.set(inMemory.id, nextPath);
    await this.writeCanonicalJson(nextPath, diskPayload);

    if (prevPath && prevPath !== nextPath) {
      await this.removeTrackedPath(prevPath);
    }
    return inMemory;
  }

  // ---- Collections ----

  getCollections(): Collection[] {
    return Array.from(this.collections.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
  }

  getCollection(id: EntityId): Collection | undefined {
    return this.collections.get(id);
  }

  async createCollection(name: string): Promise<Collection> {
    await this.ensureLoaded();
    const now = new Date().toISOString();
    const maxOrder = this.getCollections().reduce((m, c) => Math.max(m, c.sortOrder), 0);
    const col: Collection = {
      schemaVersion: SCHEMA_VERSION,
      id: generateId(),
      name: name.trim() || "Untitled Collection",
      sortOrder: maxOrder + 10,
      settings: createDefaultInheritedSettings({ type: "none" }),
      variables: [],
      createdAt: now,
      updatedAt: now,
    };
    return this.persistCollectionExact(col);
  }

  async saveCollection(collection: Collection): Promise<Collection> {
    await this.ensureLoaded();
    const existing = this.collections.get(collection.id);
    const nextUpdatedAt = this.resolveUpdatedAt(
      existing?.updatedAt,
      collection.updatedAt,
      new Date().toISOString(),
    );
    const updated: Collection = {
      ...collection,
      schemaVersion: SCHEMA_VERSION,
      ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
    };
    if (nextUpdatedAt === undefined) {
      delete updated.updatedAt;
    }
    return this.persistCollectionExact(updated);
  }

  async deleteCollection(collectionId: EntityId): Promise<void> {
    await this.ensureLoaded();
    const colDir = this.resolveCollectionDir(collectionId);
    this.collections.delete(collectionId);
    this.collectionDirs.delete(collectionId);

    for (const [fId, folder] of this.folders.entries()) {
      if (folder.collectionId === collectionId) {
        this.folders.delete(fId);
        const fPath = this.folderPaths.get(fId);
        if (fPath) {
          this.markSelfWrite(fPath);
          this.folderPaths.delete(fId);
        }
      }
    }
    for (const [rId, req] of this.requests.entries()) {
      if (req.collectionId === collectionId) {
        this.requests.delete(rId);
        const rPath = this.requestPaths.get(rId);
        if (rPath) {
          this.markSelfWrite(rPath);
          this.requestPaths.delete(rId);
        }
      }
    }

    this.markSelfWrite(this.collectionFileForDir(colDir));
    await this.removeTrackedPath(colDir);
  }

  async duplicateCollection(collectionId: EntityId): Promise<Collection | null> {
    await this.ensureLoaded();
    const orig = this.collections.get(collectionId);
    if (!orig) return null;

    const now = new Date().toISOString();
    const newColId = generateId();
    const newCol: Collection = {
      ...structuredClone(orig),
      id: newColId,
      name: `${orig.name} (Copy)`,
      sortOrder: orig.sortOrder + 5,
      createdAt: now,
      updatedAt: now,
    };
    await this.persistCollectionExact(newCol);

    const origFolders = Array.from(this.folders.values()).filter(
      (f) => f.collectionId === collectionId,
    );
    const folderIdMap = new Map<EntityId, EntityId>();
    for (const f of origFolders) {
      folderIdMap.set(f.id, generateId());
    }
    for (const f of origFolders) {
      const clonedFolderId = folderIdMap.get(f.id);
      if (!clonedFolderId) continue;
      const cloned: Folder = {
        ...structuredClone(f),
        id: clonedFolderId,
        collectionId: newColId,
        parentFolderId: f.parentFolderId ? (folderIdMap.get(f.parentFolderId) ?? null) : null,
        createdAt: now,
        updatedAt: now,
      };
      await this.persistFolderExact(cloned);
    }

    const origReqs = Array.from(this.requests.values()).filter(
      (r) => r.collectionId === collectionId,
    );
    for (const r of origReqs) {
      const cloned: HttpRequest = {
        ...structuredClone(r),
        id: generateId(),
        collectionId: newColId,
        folderId: r.folderId ? (folderIdMap.get(r.folderId) ?? null) : null,
        createdAt: now,
        updatedAt: now,
      };
      await this.persistRequestExact(cloned);
    }

    return this.collections.get(newColId) ?? newCol;
  }

  // ---- Folders ----

  getFolders(collectionId?: EntityId, parentFolderId?: EntityId | null): Folder[] {
    return Array.from(this.folders.values())
      .filter((f) => {
        if (collectionId !== undefined && f.collectionId !== collectionId) return false;
        if (parentFolderId !== undefined && f.parentFolderId !== parentFolderId) return false;
        return true;
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  getFolder(folderId: EntityId): Folder | undefined {
    return this.folders.get(folderId);
  }

  async createFolder(
    collectionId: EntityId,
    name: string,
    parentFolderId: EntityId | null = null,
  ): Promise<Folder> {
    await this.ensureLoaded();
    const now = new Date().toISOString();
    const siblings = this.getFolders(collectionId, parentFolderId);
    const maxOrder = siblings.reduce((m, f) => Math.max(m, f.sortOrder), 0);
    const folder: Folder = {
      schemaVersion: SCHEMA_VERSION,
      id: generateId(),
      collectionId,
      parentFolderId,
      name: name.trim() || "New Folder",
      sortOrder: maxOrder + 10,
      settings: createDefaultInheritedSettings({ type: "inherit" }),
      createdAt: now,
      updatedAt: now,
    };
    return this.persistFolderExact(folder);
  }

  async saveFolder(folder: Folder): Promise<Folder> {
    await this.ensureLoaded();
    const existing = this.folders.get(folder.id);
    const nextUpdatedAt = this.resolveUpdatedAt(
      existing?.updatedAt,
      folder.updatedAt,
      new Date().toISOString(),
    );
    const updated: Folder = {
      ...folder,
      schemaVersion: SCHEMA_VERSION,
      ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
    };
    if (nextUpdatedAt === undefined) {
      delete updated.updatedAt;
    }
    return this.persistFolderExact(updated);
  }

  private getDescendantFolderIds(rootFolderId: EntityId): Set<EntityId> {
    const ids = new Set<EntityId>([rootFolderId]);
    let added = true;
    while (added) {
      added = false;
      for (const f of this.folders.values()) {
        if (f.parentFolderId && ids.has(f.parentFolderId) && !ids.has(f.id)) {
          ids.add(f.id);
          added = true;
        }
      }
    }
    return ids;
  }

  async deleteFolder(folderId: EntityId): Promise<EntityId[]> {
    await this.ensureLoaded();
    const target = this.folders.get(folderId);
    if (!target) return [];

    const toDeleteFolders = this.getDescendantFolderIds(folderId);
    const deletedRequestIds: EntityId[] = [];

    for (const fId of toDeleteFolders) {
      const f = this.folders.get(fId);
      if (f) {
        const fPath = this.folderPaths.get(fId) ?? this.computeFolderFile(f);
        this.folders.delete(fId);
        this.folderPaths.delete(fId);
        await this.removeTrackedPath(fPath);
      }
    }

    for (const [rId, req] of this.requests.entries()) {
      if (req.folderId && toDeleteFolders.has(req.folderId)) {
        const rPath =
          this.requestPaths.get(rId) ??
          (req.collectionId ? this.computeRequestFile(req.collectionId, req) : undefined);
        this.requests.delete(rId);
        this.requestPaths.delete(rId);
        deletedRequestIds.push(rId);
        if (rPath) {
          await this.removeTrackedPath(rPath);
        }
      }
    }

    return deletedRequestIds;
  }

  async duplicateFolder(folderId: EntityId): Promise<Folder | null> {
    await this.ensureLoaded();
    const orig = this.folders.get(folderId);
    if (!orig) return null;

    const now = new Date().toISOString();
    const subtreeIds = this.getDescendantFolderIds(folderId);
    const idMap = new Map<EntityId, EntityId>();
    for (const id of subtreeIds) {
      idMap.set(id, generateId());
    }

    let clonedRoot: Folder | null = null;
    for (const id of subtreeIds) {
      const f = this.folders.get(id);
      const newId = idMap.get(id);
      if (!f || !newId) continue;
      const isRoot = id === folderId;
      const cloned: Folder = {
        ...structuredClone(f),
        id: newId,
        name: isRoot ? `${f.name} (Copy)` : f.name,
        parentFolderId: isRoot
          ? f.parentFolderId
          : f.parentFolderId
            ? (idMap.get(f.parentFolderId) ?? null)
            : null,
        sortOrder: isRoot ? f.sortOrder + 5 : f.sortOrder,
        createdAt: now,
        updatedAt: now,
      };
      await this.persistFolderExact(cloned);
      if (isRoot) clonedRoot = cloned;
    }

    for (const req of Array.from(this.requests.values())) {
      if (req.folderId && subtreeIds.has(req.folderId) && req.collectionId) {
        const clonedReq: HttpRequest = {
          ...structuredClone(req),
          id: generateId(),
          folderId: idMap.get(req.folderId) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        await this.persistRequestExact(clonedReq);
      }
    }

    return clonedRoot;
  }

  async moveFolder(
    folderId: EntityId,
    targetCollectionId: EntityId,
    targetParentFolderId: EntityId | null,
    newSortOrder?: number,
  ): Promise<Folder | null> {
    await this.ensureLoaded();
    const folder = this.folders.get(folderId);
    if (!folder) return null;

    const descendants = this.getDescendantFolderIds(folderId);
    if (targetParentFolderId && descendants.has(targetParentFolderId)) {
      return null;
    }

    const oldCollectionId = folder.collectionId;
    const updated = await this.saveFolder({
      ...folder,
      collectionId: targetCollectionId,
      parentFolderId: targetParentFolderId,
      sortOrder: newSortOrder ?? folder.sortOrder,
    });

    if (oldCollectionId !== targetCollectionId) {
      for (const descId of descendants) {
        if (descId === folderId) continue;
        const desc = this.folders.get(descId);
        if (!desc) continue;
        await this.saveFolder({
          ...desc,
          collectionId: targetCollectionId,
        });
      }
      for (const req of Array.from(this.requests.values())) {
        if (req.folderId && descendants.has(req.folderId)) {
          await this.saveRequest({
            ...req,
            collectionId: targetCollectionId,
          });
        }
      }
    }

    return updated;
  }

  // ---- Requests ----

  getRequests(collectionId?: EntityId, folderId?: EntityId | null): HttpRequest[] {
    return Array.from(this.requests.values())
      .filter((r) => {
        if (collectionId !== undefined && r.collectionId !== collectionId) return false;
        if (folderId !== undefined && r.folderId !== folderId) return false;
        return true;
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  getRequest(requestId: EntityId): HttpRequest | undefined {
    return this.requests.get(requestId);
  }

  async createRequest(
    collectionId: EntityId,
    folderId: EntityId | null,
    overrides: Partial<HttpRequest> = {},
  ): Promise<HttpRequest> {
    await this.ensureLoaded();
    const siblings = this.getRequests(collectionId, folderId);
    const maxOrder = siblings.reduce((m, r) => Math.max(m, r.sortOrder), 0);
    const req = createDefaultRequest({
      ...overrides,
      collectionId,
      folderId,
      sortOrder: overrides.sortOrder ?? maxOrder + 10,
      auth: overrides.auth ?? { type: "inherit" },
    });
    return this.persistRequestExact(req);
  }

  async saveRequest(request: HttpRequest): Promise<HttpRequest> {
    await this.ensureLoaded();
    const collectionId = request.collectionId;
    if (!collectionId) {
      throw new Error("Cannot persist a request without a collectionId.");
    }
    const existing = this.requests.get(request.id);
    const nextUpdatedAt = this.resolveUpdatedAt(
      existing?.updatedAt,
      request.updatedAt,
      new Date().toISOString(),
    );
    const updated: HttpRequest = {
      ...request,
      collectionId,
      schemaVersion: SCHEMA_VERSION,
      ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
    };
    if (nextUpdatedAt === undefined) {
      delete updated.updatedAt;
    }
    return this.persistRequestExact(updated);
  }

  async deleteRequest(requestId: EntityId): Promise<void> {
    await this.ensureLoaded();
    const req = this.requests.get(requestId);
    if (!req) return;
    const filePath =
      this.requestPaths.get(requestId) ??
      (req.collectionId ? this.computeRequestFile(req.collectionId, req) : undefined);
    this.requests.delete(requestId);
    this.requestPaths.delete(requestId);
    if (filePath) {
      await this.removeTrackedPath(filePath);
    }
  }

  async duplicateRequest(requestId: EntityId): Promise<HttpRequest | null> {
    await this.ensureLoaded();
    const orig = this.requests.get(requestId);
    if (!orig || !orig.collectionId) return null;
    const now = new Date().toISOString();
    const cloned: HttpRequest = {
      ...structuredClone(orig),
      id: generateId(),
      name: `${orig.name} (Copy)`,
      sortOrder: orig.sortOrder + 5,
      createdAt: now,
      updatedAt: now,
    };
    return this.persistRequestExact(cloned);
  }

  async moveRequest(
    requestId: EntityId,
    targetCollectionId: EntityId,
    targetFolderId: EntityId | null,
    newSortOrder?: number,
  ): Promise<HttpRequest | null> {
    await this.ensureLoaded();
    const orig = this.requests.get(requestId);
    if (!orig) return null;
    return this.saveRequest({
      ...orig,
      collectionId: targetCollectionId,
      folderId: targetFolderId,
      sortOrder: newSortOrder ?? orig.sortOrder,
    });
  }

  async resetSortOrder(): Promise<void> {
    await this.ensureLoaded();
    const cols = this.getCollections();
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (!col) continue;
      await this.saveCollection({ ...col, sortOrder: (i + 1) * 10 });
      await this.resetContainerSortOrder(col.id, null);
    }
  }

  private async resetContainerSortOrder(
    collectionId: EntityId,
    parentFolderId: EntityId | null,
  ): Promise<void> {
    const folders = this.getFolders(collectionId, parentFolderId);
    for (let i = 0; i < folders.length; i++) {
      const f = folders[i];
      if (!f) continue;
      await this.saveFolder({ ...f, sortOrder: (i + 1) * 10 });
      await this.resetContainerSortOrder(collectionId, f.id);
    }
    const reqs = this.getRequests(collectionId, parentFolderId);
    for (let i = 0; i < reqs.length; i++) {
      const r = reqs[i];
      if (!r) continue;
      await this.saveRequest({ ...r, sortOrder: (i + 1) * 10 });
    }
  }

  // ---- Inheritance Ancestry & Traversal ----

  getAncestryForFolder(folderId: EntityId): RequestAncestry {
    const folder = this.folders.get(folderId);
    if (!folder) {
      return { collection: null, foldersOuterToInner: [] };
    }
    const collection = this.collections.get(folder.collectionId) ?? null;
    const chain: Folder[] = [];
    const seen = new Set<EntityId>();
    let currentId: EntityId | null = folder.parentFolderId;
    while (currentId && !seen.has(currentId)) {
      seen.add(currentId);
      const parent = this.folders.get(currentId);
      if (!parent) break;
      chain.unshift(parent);
      currentId = parent.parentFolderId;
    }
    return { collection, foldersOuterToInner: chain };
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

  // ---- Environments ----

  getEnvironments(): Environment[] {
    const orderRank = (kind: Environment["kind"]): number =>
      kind === "global" ? 0 : kind === "local" ? 1 : 2;
    return Array.from(this.environments.values()).sort(
      (a, b) =>
        orderRank(a.kind) - orderRank(b.kind) ||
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

  async setActiveEnvironment(environmentId: EntityId | null): Promise<void> {
    await this.ensureLoaded();
    if (environmentId !== null) {
      const env = this.environments.get(environmentId);
      if (!env || env.kind !== "named") {
        throw new Error(`Named environment not found: ${environmentId}`);
      }
    }
    this.activeEnvironmentId = environmentId;
    if (this.activeEnvironmentPersistence === "file") {
      await this.persistConfig();
    }
  }

  async createEnvironment(name: string): Promise<Environment> {
    await this.ensureLoaded();
    const now = new Date().toISOString();
    const named = this.getEnvironments().filter((e) => e.kind === "named");
    const maxOrder = named.reduce((m, e) => Math.max(m, e.sortOrder), 0);
    const env: Environment = {
      schemaVersion: SCHEMA_VERSION,
      id: generateId(),
      name: name.trim() || "New Environment",
      kind: "named",
      sortOrder: maxOrder + 10,
      variables: [],
      createdAt: now,
      updatedAt: now,
    };
    return this.persistEnvironmentExact(env);
  }

  async saveEnvironment(environment: Environment): Promise<Environment> {
    await this.ensureLoaded();
    const existing = this.environments.get(environment.id);
    const nextUpdatedAt = this.resolveUpdatedAt(
      existing?.updatedAt,
      environment.updatedAt,
      new Date().toISOString(),
    );
    const updated: Environment = {
      ...environment,
      schemaVersion: SCHEMA_VERSION,
      ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
    };
    if (nextUpdatedAt === undefined) {
      delete updated.updatedAt;
    }
    return this.persistEnvironmentExact(updated);
  }

  async duplicateEnvironment(environmentId: EntityId): Promise<Environment | null> {
    await this.ensureLoaded();
    const orig = this.environments.get(environmentId);
    if (!orig) return null;
    const now = new Date().toISOString();
    const cloned: Environment = {
      ...structuredClone(orig),
      id: generateId(),
      kind: "named",
      name: `${orig.name} (Copy)`,
      sortOrder: orig.sortOrder + 5,
      createdAt: now,
      updatedAt: now,
    };
    return this.persistEnvironmentExact(cloned);
  }

  async deleteEnvironment(environmentId: EntityId): Promise<void> {
    await this.ensureLoaded();
    const env = this.environments.get(environmentId);
    if (!env || env.kind !== "named") return;
    const filePath =
      this.environmentPaths.get(environmentId) ?? this.computeEnvironmentFile(env);
    this.environments.delete(environmentId);
    this.environmentPaths.delete(environmentId);
    if (this.activeEnvironmentId === environmentId) {
      this.activeEnvironmentId = null;
      if (this.activeEnvironmentPersistence === "file") {
        await this.persistConfig();
      }
    }
    await this.removeTrackedPath(filePath);
  }
}
