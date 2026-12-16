import * as fs from "node:fs/promises";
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
  type HistoryEntry,
  type HttpRequest,
  type StoredCookie,
} from "../../shared/models";
import {
  atomicWriteJson,
  ensureDir,
  listJsonFiles,
  readJsonFile,
  removePathIfExists,
} from "./atomicFs";

interface TupaConfigFile {
  schemaVersion: 1;
  activeEnvironmentId: EntityId | null;
}

export interface RequestAncestry {
  collection: Collection | null;
  foldersOuterToInner: Folder[];
}

export class GlobalStorageRepository {
  private readonly rootDir: string;
  private collections = new Map<EntityId, Collection>();
  private folders = new Map<EntityId, Folder>();
  private requests = new Map<EntityId, HttpRequest>();
  private environments = new Map<EntityId, Environment>();
  private history: HistoryEntry[] = [];
  private cookies: StoredCookie[] = [];
  private activeEnvironmentId: EntityId | null = null;
  private loaded = false;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
  }

  get storageRoot(): string {
    return this.rootDir;
  }

  private get configPath(): string {
    return path.join(this.rootDir, "tupa.config.json");
  }

  private get collectionsDir(): string {
    return path.join(this.rootDir, "collections");
  }

  private get environmentsDir(): string {
    return path.join(this.rootDir, "environments");
  }

  private get historyPath(): string {
    return path.join(this.rootDir, "history.json");
  }

  private get cookiesPath(): string {
    return path.join(this.rootDir, "cookies.json");
  }

  private collectionDir(collectionId: EntityId): string {
    return path.join(this.collectionsDir, collectionId);
  }

  private collectionFile(collectionId: EntityId): string {
    return path.join(this.collectionDir(collectionId), "collection.json");
  }

  private folderFile(collectionId: EntityId, folderId: EntityId): string {
    return path.join(this.collectionDir(collectionId), "folders", `${folderId}.json`);
  }

  private requestFile(collectionId: EntityId, requestId: EntityId): string {
    return path.join(this.collectionDir(collectionId), "requests", `${requestId}.json`);
  }

  private environmentFile(envId: EntityId): string {
    return path.join(this.environmentsDir, `${envId}.json`);
  }

  async load(): Promise<void> {
    await ensureDir(this.collectionsDir);
    await ensureDir(this.environmentsDir);

    this.collections.clear();
    this.folders.clear();
    this.requests.clear();
    this.environments.clear();
    this.history = [];

    // 1. Config
    const cfg = await readJsonFile<TupaConfigFile>(this.configPath);
    if (cfg && cfg.schemaVersion === SCHEMA_VERSION) {
      this.activeEnvironmentId = cfg.activeEnvironmentId ?? null;
    } else {
      this.activeEnvironmentId = null;
      await this.persistConfig();
    }

    // 2. Collections, Folders, Requests
    let colEntries: Array<{ name: string; isDirectory: () => boolean }> = [];
    try {
      colEntries = await fs.readdir(this.collectionsDir, { withFileTypes: true });
    } catch {
      colEntries = [];
    }

    for (const entry of colEntries) {
      if (!entry.isDirectory()) continue;
      const colDir = path.join(this.collectionsDir, entry.name);
      const col = await readJsonFile<Collection>(path.join(colDir, "collection.json"));
      if (!col || !col.id) continue;
      this.collections.set(col.id, col);

      const folderFiles = await listJsonFiles(path.join(colDir, "folders"));
      for (const fPath of folderFiles) {
        const folder = await readJsonFile<Folder>(fPath);
        if (folder && folder.id) {
          this.folders.set(folder.id, folder);
        }
      }

      const reqFiles = await listJsonFiles(path.join(colDir, "requests"));
      for (const rPath of reqFiles) {
        const req = await readJsonFile<HttpRequest>(rPath);
        if (req && req.id) {
          this.requests.set(req.id, req);
        }
      }
    }

    // 3. Environments
    const envFiles = await listJsonFiles(this.environmentsDir);
    for (const ePath of envFiles) {
      const env = await readJsonFile<Environment>(ePath);
      if (env && env.id) {
        this.environments.set(env.id, env);
      }
    }

    // Ensure built-in Global and Local environments exist
    await this.ensureSpecialEnvironments();

    // Validate activeEnvironmentId still points to an existing named environment
    if (this.activeEnvironmentId) {
      const active = this.environments.get(this.activeEnvironmentId);
      if (!active || active.kind !== "named") {
        this.activeEnvironmentId = null;
        await this.persistConfig();
      }
    }

    // 4. History
    const hist = await readJsonFile<HistoryEntry[]>(this.historyPath);
    this.history = Array.isArray(hist) ? hist : [];

    // 5. Cookies
    const storedCookies = await readJsonFile<StoredCookie[]>(this.cookiesPath);
    this.cookies = Array.isArray(storedCookies) ? storedCookies : [];

    this.loaded = true;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      await this.load();
    }
  }

  private async ensureSpecialEnvironments(): Promise<void> {
    const now = new Date().toISOString();
    const hasGlobal = Array.from(this.environments.values()).some((e) => e.kind === "global");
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
      this.environments.set(globalEnv.id, globalEnv);
      await atomicWriteJson(this.environmentFile(globalEnv.id), globalEnv);
    }

    const hasLocal = Array.from(this.environments.values()).some((e) => e.kind === "local");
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
      this.environments.set(localEnv.id, localEnv);
      await atomicWriteJson(this.environmentFile(localEnv.id), localEnv);
    }
  }

  private async persistConfig(): Promise<void> {
    const cfg: TupaConfigFile = {
      schemaVersion: SCHEMA_VERSION,
      activeEnvironmentId: this.activeEnvironmentId,
    };
    await atomicWriteJson(this.configPath, cfg);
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
    this.collections.set(col.id, col);
    await atomicWriteJson(this.collectionFile(col.id), col);
    return col;
  }

  async saveCollection(collection: Collection): Promise<Collection> {
    await this.ensureLoaded();
    const updated: Collection = {
      ...collection,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    this.collections.set(updated.id, updated);
    await atomicWriteJson(this.collectionFile(updated.id), updated);
    return updated;
  }

  async deleteCollection(collectionId: EntityId): Promise<void> {
    await this.ensureLoaded();
    this.collections.delete(collectionId);
    for (const [fId, folder] of this.folders.entries()) {
      if (folder.collectionId === collectionId) {
        this.folders.delete(fId);
      }
    }
    for (const [rId, req] of this.requests.entries()) {
      if (req.collectionId === collectionId) {
        this.requests.delete(rId);
      }
    }
    await removePathIfExists(this.collectionDir(collectionId));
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
    this.collections.set(newColId, newCol);
    await atomicWriteJson(this.collectionFile(newColId), newCol);

    // Clone all folders with fresh IDs preserving parent relationships
    const origFolders = Array.from(this.folders.values()).filter(
      (f) => f.collectionId === collectionId,
    );
    const folderIdMap = new Map<EntityId, EntityId>();
    for (const f of origFolders) {
      folderIdMap.set(f.id, generateId());
    }
    for (const f of origFolders) {
      const clonedFolderId = folderIdMap.get(f.id)!;
      const cloned: Folder = {
        ...structuredClone(f),
        id: clonedFolderId,
        collectionId: newColId,
        parentFolderId: f.parentFolderId ? (folderIdMap.get(f.parentFolderId) ?? null) : null,
        createdAt: now,
        updatedAt: now,
      };
      this.folders.set(cloned.id, cloned);
      await atomicWriteJson(this.folderFile(newColId, cloned.id), cloned);
    }

    // Clone all requests with fresh IDs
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
      this.requests.set(cloned.id, cloned);
      await atomicWriteJson(this.requestFile(newColId, cloned.id), cloned);
    }

    return newCol;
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
    this.folders.set(folder.id, folder);
    await atomicWriteJson(this.folderFile(collectionId, folder.id), folder);
    return folder;
  }

  async saveFolder(folder: Folder): Promise<Folder> {
    await this.ensureLoaded();
    const updated: Folder = {
      ...folder,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    this.folders.set(updated.id, updated);
    await atomicWriteJson(this.folderFile(updated.collectionId, updated.id), updated);
    return updated;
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
        this.folders.delete(fId);
        await removePathIfExists(this.folderFile(f.collectionId, fId));
      }
    }

    for (const [rId, req] of this.requests.entries()) {
      if (req.folderId && toDeleteFolders.has(req.folderId)) {
        this.requests.delete(rId);
        deletedRequestIds.push(rId);
        if (req.collectionId) {
          await removePathIfExists(this.requestFile(req.collectionId, rId));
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
      if (!f) continue;
      const newId = idMap.get(id)!;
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
      this.folders.set(newId, cloned);
      await atomicWriteJson(this.folderFile(cloned.collectionId, newId), cloned);
      if (isRoot) clonedRoot = cloned;
    }

    for (const req of Array.from(this.requests.values())) {
      if (req.folderId && subtreeIds.has(req.folderId)) {
        const clonedReq: HttpRequest = {
          ...structuredClone(req),
          id: generateId(),
          folderId: idMap.get(req.folderId) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        this.requests.set(clonedReq.id, clonedReq);
        if (clonedReq.collectionId) {
          await atomicWriteJson(
            this.requestFile(clonedReq.collectionId, clonedReq.id),
            clonedReq,
          );
        }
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

    // Prevent moving a folder inside itself or its descendants
    const descendants = this.getDescendantFolderIds(folderId);
    if (targetParentFolderId && descendants.has(targetParentFolderId)) {
      return null;
    }

    const oldCollectionId = folder.collectionId;
    const updated: Folder = {
      ...folder,
      collectionId: targetCollectionId,
      parentFolderId: targetParentFolderId,
      sortOrder: newSortOrder ?? folder.sortOrder,
      updatedAt: new Date().toISOString(),
    };
    this.folders.set(folderId, updated);
    await atomicWriteJson(this.folderFile(targetCollectionId, folderId), updated);
    if (oldCollectionId !== targetCollectionId) {
      await removePathIfExists(this.folderFile(oldCollectionId, folderId));
      // Migrate descendant folders & requests to new collection directory
      for (const descId of descendants) {
        if (descId === folderId) continue;
        const desc = this.folders.get(descId);
        if (!desc) continue;
        const movedDesc: Folder = {
          ...desc,
          collectionId: targetCollectionId,
          updatedAt: new Date().toISOString(),
        };
        this.folders.set(descId, movedDesc);
        await atomicWriteJson(this.folderFile(targetCollectionId, descId), movedDesc);
        await removePathIfExists(this.folderFile(oldCollectionId, descId));
      }
      for (const req of Array.from(this.requests.values())) {
        if (req.folderId && descendants.has(req.folderId)) {
          const movedReq: HttpRequest = {
            ...req,
            collectionId: targetCollectionId,
            updatedAt: new Date().toISOString(),
          };
          this.requests.set(movedReq.id, movedReq);
          await atomicWriteJson(
            this.requestFile(targetCollectionId, movedReq.id),
            movedReq,
          );
          await removePathIfExists(this.requestFile(oldCollectionId, movedReq.id));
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
    this.requests.set(req.id, req);
    await atomicWriteJson(this.requestFile(collectionId, req.id), req);
    return req;
  }

  async saveRequest(request: HttpRequest): Promise<HttpRequest> {
    await this.ensureLoaded();
    const collectionId = request.collectionId;
    if (!collectionId) {
      throw new Error("Cannot persist a request without a collectionId.");
    }
    const existing = this.requests.get(request.id);
    const updated: HttpRequest = {
      ...request,
      collectionId,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    this.requests.set(updated.id, updated);
    await atomicWriteJson(this.requestFile(collectionId, updated.id), updated);

    if (existing?.collectionId && existing.collectionId !== collectionId) {
      await removePathIfExists(this.requestFile(existing.collectionId, updated.id));
    }
    return updated;
  }

  async deleteRequest(requestId: EntityId): Promise<void> {
    await this.ensureLoaded();
    const req = this.requests.get(requestId);
    if (!req) return;
    this.requests.delete(requestId);
    if (req.collectionId) {
      await removePathIfExists(this.requestFile(req.collectionId, requestId));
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
    this.requests.set(cloned.id, cloned);
    await atomicWriteJson(this.requestFile(orig.collectionId, cloned.id), cloned);
    return cloned;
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
    const updated: HttpRequest = {
      ...orig,
      collectionId: targetCollectionId,
      folderId: targetFolderId,
      sortOrder: newSortOrder ?? orig.sortOrder,
      updatedAt: new Date().toISOString(),
    };
    return this.saveRequest(updated);
  }

  async resetSortOrder(): Promise<void> {
    await this.ensureLoaded();
    const cols = this.getCollections();
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i]!;
      col.sortOrder = (i + 1) * 10;
      await this.saveCollection(col);
      await this.resetContainerSortOrder(col.id, null);
    }
  }

  private async resetContainerSortOrder(
    collectionId: EntityId,
    parentFolderId: EntityId | null,
  ): Promise<void> {
    const folders = this.getFolders(collectionId, parentFolderId);
    for (let i = 0; i < folders.length; i++) {
      const f = folders[i]!;
      f.sortOrder = (i + 1) * 10;
      await this.saveFolder(f);
      await this.resetContainerSortOrder(collectionId, f.id);
    }
    const reqs = this.getRequests(collectionId, parentFolderId);
    for (let i = 0; i < reqs.length; i++) {
      const r = reqs[i]!;
      r.sortOrder = (i + 1) * 10;
      await this.saveRequest(r);
    }
  }

  // ---- Inheritance Ancestry ----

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

  getAncestryForRequest(request: Pick<HttpRequest, "collectionId" | "folderId">): RequestAncestry {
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
    await this.persistConfig();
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
    this.environments.set(env.id, env);
    await atomicWriteJson(this.environmentFile(env.id), env);
    return env;
  }

  async saveEnvironment(environment: Environment): Promise<Environment> {
    await this.ensureLoaded();
    const updated: Environment = {
      ...environment,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    this.environments.set(updated.id, updated);
    await atomicWriteJson(this.environmentFile(updated.id), updated);
    return updated;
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
    this.environments.set(cloned.id, cloned);
    await atomicWriteJson(this.environmentFile(cloned.id), cloned);
    return cloned;
  }

  async deleteEnvironment(environmentId: EntityId): Promise<void> {
    await this.ensureLoaded();
    const env = this.environments.get(environmentId);
    if (!env || env.kind !== "named") return;
    this.environments.delete(environmentId);
    if (this.activeEnvironmentId === environmentId) {
      this.activeEnvironmentId = null;
      await this.persistConfig();
    }
    await removePathIfExists(this.environmentFile(environmentId));
  }

  // ---- History ----

  getHistory(): HistoryEntry[] {
    return [...this.history];
  }

  getHistoryEntry(id: EntityId): HistoryEntry | undefined {
    return this.history.find((h) => h.id === id);
  }

  async addHistoryEntry(entry: HistoryEntry, maxEntries = 200): Promise<void> {
    await this.ensureLoaded();
    this.history.unshift(entry);
    const limit = Math.max(10, Math.min(maxEntries, 1000));
    if (this.history.length > limit) {
      this.history = this.history.slice(0, limit);
    }
    await atomicWriteJson(this.historyPath, this.history);
  }

  async deleteHistoryEntry(id: EntityId): Promise<void> {
    await this.ensureLoaded();
    this.history = this.history.filter((h) => h.id !== id);
    await atomicWriteJson(this.historyPath, this.history);
  }

  async clearHistory(): Promise<void> {
    await this.ensureLoaded();
    this.history = [];
    await atomicWriteJson(this.historyPath, this.history);
  }

  // ---- Cookies ----

  getCookies(): StoredCookie[] {
    return this.cookies.map((c) => ({ ...c }));
  }

  async saveCookies(cookies: StoredCookie[]): Promise<void> {
    await this.ensureLoaded();
    this.cookies = cookies.map((c) => ({ ...c }));
    await atomicWriteJson(this.cookiesPath, this.cookies);
  }

  // ---- Request Lookup & Ordered Traversal Helpers ----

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
}
