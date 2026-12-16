import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { parseDotEnv } from "../core/interop/index";
import { GlobalStorageRepository, type RequestAncestry } from "../core/storage/globalRepository";
import { generateMasterKey } from "../core/storage/secretCrypto";
import {
  resolveWorkspaceStorageRoot,
  WorkspaceStorageRepository,
} from "../core/storage/workspaceRepository";
import {
  createEnvironmentVariable,
  type Collection,
  type EntityId,
  type Environment,
  type Folder,
  type HistoryEntry,
  type HttpRequest,
  type StoredCookie,
} from "../shared/models";
import type { ExtendedExtensionSettings } from "./settings";

const WORKSPACE_STATE_ACTIVE_ENV_KEY = "tupaHttp.activeEnvironmentId";
const SECRET_STORAGE_MASTER_KEY = "tupaHttp.storage.masterKey";

export function resolveSelectedWorkspaceFolder(
  preferredName?: string,
): vscode.WorkspaceFolder | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return undefined;
  const trimmed = preferredName?.trim();
  if (trimmed) {
    const matched = folders.find((f) => f.name === trimmed);
    if (matched) return matched;
  }
  return folders[0];
}

export interface StorageReconfigureResult {
  modeChanged: boolean;
  isWorkspaceMode: boolean;
  storageRoot: string;
  offeredMigration?: boolean;
}

/**
 * Unified Extension Host storage facade that seamlessly switches between
 * `GlobalStorageRepository` and Git-friendly `WorkspaceStorageRepository`
 * while keeping local-only History and Cookies in global storage and
 * persisting active environment ID cleanly in `workspaceState` by default.
 */
export class ExtensionStorageRepository {
  private readonly globalRepo: GlobalStorageRepository;
  private workspaceRepo: WorkspaceStorageRepository | null = null;
  private readonly context: vscode.ExtensionContext;
  private activePersistenceMode: "workspaceState" | "file" = "workspaceState";
  private selectedWorkspaceFolderPath: string | undefined;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.globalRepo = new GlobalStorageRepository(context.globalStorageUri.fsPath);
  }

  get isWorkspaceMode(): boolean {
    return this.workspaceRepo !== null;
  }

  get activeWorkspaceRepo(): WorkspaceStorageRepository | null {
    return this.workspaceRepo;
  }

  get activeWorkspaceFolderPath(): string | undefined {
    return this.selectedWorkspaceFolderPath;
  }

  get storageRoot(): string {
    return this.workspaceRepo ? this.workspaceRepo.storageRoot : this.globalRepo.storageRoot;
  }

  get globalStorageRoot(): string {
    return this.globalRepo.storageRoot;
  }

  asRunnerRepo(): GlobalStorageRepository {
    return this as unknown as GlobalStorageRepository;
  }

  private get primaryRepo(): GlobalStorageRepository | WorkspaceStorageRepository {
    return this.workspaceRepo ?? this.globalRepo;
  }

  async ensureMasterKey(createIfMissing: boolean): Promise<string | undefined> {
    const existing = await this.context.secrets.get(SECRET_STORAGE_MASTER_KEY);
    if (existing) return existing;
    if (!createIfMissing) return undefined;
    const generated = generateMasterKey();
    await this.context.secrets.store(SECRET_STORAGE_MASTER_KEY, generated);
    return generated;
  }

  async configure(settings: ExtendedExtensionSettings): Promise<StorageReconfigureResult> {
    const wasWorkspace = this.workspaceRepo !== null;
    const prevRoot = this.storageRoot;

    this.activePersistenceMode = settings.activeEnvironmentPersistence;
    await this.globalRepo.load();

    const wsFolder = resolveSelectedWorkspaceFolder(settings.storageMultiRootWorkspaceName);
    this.selectedWorkspaceFolderPath = wsFolder?.uri.fsPath;

    const wantsWorkspace =
      settings.storageSaveToWorkspace || settings.storageCustomLocation.length > 0;
    const canUseWorkspace =
      wantsWorkspace &&
      (Boolean(settings.storageCustomLocation) || Boolean(this.selectedWorkspaceFolderPath));

    if (canUseWorkspace) {
      const secretKey = await this.ensureMasterKey(settings.storageEncryptSecrets);
      const nextRoot = resolveWorkspaceStorageRoot({
        workspacePath: this.selectedWorkspaceFolderPath,
        workspaceRelativePath: settings.storageWorkspaceRelativePath || undefined,
        customLocation: settings.storageCustomLocation || undefined,
      });

      this.workspaceRepo = new WorkspaceStorageRepository({
        workspacePath: this.selectedWorkspaceFolderPath,
        workspaceRelativePath: settings.storageWorkspaceRelativePath || undefined,
        customLocation: settings.storageCustomLocation || undefined,
        jsonFileIndentSize: settings.storageJsonFileIndentSize,
        freezeModifiedTimestamps: settings.storageFreezeModifiedTimestamps,
        activeEnvironmentPersistence: settings.activeEnvironmentPersistence,
        ...(secretKey ? { secretKey } : {}),
      });
      await this.workspaceRepo.loadAll();

      // Hydrate active environment from workspaceState when configured
      if (this.activePersistenceMode === "workspaceState") {
        const storedActiveId = this.context.workspaceState.get<EntityId | null>(
          WORKSPACE_STATE_ACTIVE_ENV_KEY,
          null,
        );
        if (storedActiveId && this.workspaceRepo.getEnvironment(storedActiveId)?.kind === "named") {
          await this.workspaceRepo.setActiveEnvironment(storedActiveId);
        }
      }

      void vscode.commands.executeCommand("setContext", "tupaHttp.workspaceStorageEnabled", true);

      const offeredMigration =
        !wasWorkspace &&
        this.workspaceRepo.getCollections().length === 0 &&
        this.globalRepo.getCollections().length > 0;

      return {
        modeChanged: !wasWorkspace || prevRoot !== nextRoot,
        isWorkspaceMode: true,
        storageRoot: nextRoot,
        offeredMigration,
      };
    }

    this.workspaceRepo = null;
    void vscode.commands.executeCommand("setContext", "tupaHttp.workspaceStorageEnabled", false);

    return {
      modeChanged: wasWorkspace,
      isWorkspaceMode: false,
      storageRoot: this.globalRepo.storageRoot,
    };
  }

  async migrateGlobalToWorkspace(): Promise<void> {
    if (!this.workspaceRepo) return;
    await this.workspaceRepo.migrateFromGlobalSnapshot(
      {
        collections: this.globalRepo.getCollections(),
        folders: this.globalRepo.getFolders(),
        requests: this.globalRepo.getRequests(),
        environments: this.globalRepo.getEnvironments(),
        activeEnvironmentId: this.globalRepo.getActiveEnvironmentId(),
      },
      { overwriteExisting: false },
    );
    const activeId = this.workspaceRepo.getActiveEnvironmentId();
    if (this.activePersistenceMode === "workspaceState") {
      await this.context.workspaceState.update(WORKSPACE_STATE_ACTIVE_ENV_KEY, activeId);
    }
  }

  async load(): Promise<void> {
    await this.globalRepo.load();
    if (this.workspaceRepo) {
      await this.workspaceRepo.loadAll();
      if (this.activePersistenceMode === "workspaceState") {
        const storedActiveId = this.context.workspaceState.get<EntityId | null>(
          WORKSPACE_STATE_ACTIVE_ENV_KEY,
          null,
        );
        if (storedActiveId && this.workspaceRepo.getEnvironment(storedActiveId)?.kind === "named") {
          await this.workspaceRepo.setActiveEnvironment(storedActiveId);
        }
      }
    }
  }

  // ---- Collections ----

  getCollections(): Collection[] {
    return this.primaryRepo.getCollections();
  }

  getCollection(id: EntityId): Collection | undefined {
    return this.primaryRepo.getCollection(id);
  }

  createCollection(name: string): Promise<Collection> {
    return this.primaryRepo.createCollection(name);
  }

  saveCollection(collection: Collection): Promise<Collection> {
    return this.primaryRepo.saveCollection(collection);
  }

  deleteCollection(collectionId: EntityId): Promise<void> {
    return this.primaryRepo.deleteCollection(collectionId);
  }

  duplicateCollection(collectionId: EntityId): Promise<Collection | null> {
    return this.primaryRepo.duplicateCollection(collectionId);
  }

  // ---- Folders ----

  getFolders(collectionId?: EntityId, parentFolderId?: EntityId | null): Folder[] {
    return this.primaryRepo.getFolders(collectionId, parentFolderId);
  }

  getFolder(folderId: EntityId): Folder | undefined {
    return this.primaryRepo.getFolder(folderId);
  }

  createFolder(
    collectionId: EntityId,
    name: string,
    parentFolderId: EntityId | null = null,
  ): Promise<Folder> {
    return this.primaryRepo.createFolder(collectionId, name, parentFolderId);
  }

  saveFolder(folder: Folder): Promise<Folder> {
    return this.primaryRepo.saveFolder(folder);
  }

  deleteFolder(folderId: EntityId): Promise<EntityId[]> {
    return this.primaryRepo.deleteFolder(folderId);
  }

  duplicateFolder(folderId: EntityId): Promise<Folder | null> {
    return this.primaryRepo.duplicateFolder(folderId);
  }

  moveFolder(
    folderId: EntityId,
    targetCollectionId: EntityId,
    targetParentFolderId: EntityId | null,
    newSortOrder?: number,
  ): Promise<Folder | null> {
    return this.primaryRepo.moveFolder(
      folderId,
      targetCollectionId,
      targetParentFolderId,
      newSortOrder,
    );
  }

  // ---- Requests ----

  getRequests(collectionId?: EntityId, folderId?: EntityId | null): HttpRequest[] {
    return this.primaryRepo.getRequests(collectionId, folderId);
  }

  getRequest(requestId: EntityId): HttpRequest | undefined {
    return this.primaryRepo.getRequest(requestId);
  }

  createRequest(
    collectionId: EntityId,
    folderId: EntityId | null,
    overrides: Partial<HttpRequest> = {},
  ): Promise<HttpRequest> {
    return this.primaryRepo.createRequest(collectionId, folderId, overrides);
  }

  saveRequest(request: HttpRequest): Promise<HttpRequest> {
    return this.primaryRepo.saveRequest(request);
  }

  deleteRequest(requestId: EntityId): Promise<void> {
    return this.primaryRepo.deleteRequest(requestId);
  }

  duplicateRequest(requestId: EntityId): Promise<HttpRequest | null> {
    return this.primaryRepo.duplicateRequest(requestId);
  }

  moveRequest(
    requestId: EntityId,
    targetCollectionId: EntityId,
    targetFolderId: EntityId | null,
    newSortOrder?: number,
  ): Promise<HttpRequest | null> {
    return this.primaryRepo.moveRequest(
      requestId,
      targetCollectionId,
      targetFolderId,
      newSortOrder,
    );
  }

  resetSortOrder(): Promise<void> {
    return this.primaryRepo.resetSortOrder();
  }

  // ---- Ancestry & Ordering ----

  getAncestryForFolder(folderId: EntityId): RequestAncestry {
    return this.primaryRepo.getAncestryForFolder(folderId);
  }

  getAncestryForRequest(request: Pick<HttpRequest, "collectionId" | "folderId">): RequestAncestry {
    return this.primaryRepo.getAncestryForRequest(request);
  }

  findRequestByIdOrName(idOrName: string): HttpRequest | undefined {
    return this.primaryRepo.findRequestByIdOrName(idOrName);
  }

  getOrderedRequestsForCollection(
    collectionId: EntityId,
  ): Array<{ request: HttpRequest; folderPath: string[] }> {
    return this.primaryRepo.getOrderedRequestsForCollection(collectionId);
  }

  getOrderedRequestsForFolder(
    folderId: EntityId,
  ): Array<{ request: HttpRequest; folderPath: string[] }> {
    return this.primaryRepo.getOrderedRequestsForFolder(folderId);
  }

  // ---- Environments ----

  getEnvironments(): Environment[] {
    return this.primaryRepo.getEnvironments();
  }

  getEnvironment(id: EntityId): Environment | undefined {
    return this.primaryRepo.getEnvironment(id);
  }

  getGlobalEnvironment(): Environment | null {
    return this.primaryRepo.getGlobalEnvironment();
  }

  getLocalEnvironment(): Environment | null {
    return this.primaryRepo.getLocalEnvironment();
  }

  getActiveEnvironmentId(): EntityId | null {
    return this.primaryRepo.getActiveEnvironmentId();
  }

  getActiveEnvironment(): Environment | null {
    return this.primaryRepo.getActiveEnvironment();
  }

  async setActiveEnvironment(environmentId: EntityId | null): Promise<void> {
    await this.primaryRepo.setActiveEnvironment(environmentId);
    if (this.workspaceRepo && this.activePersistenceMode === "workspaceState") {
      await this.context.workspaceState.update(WORKSPACE_STATE_ACTIVE_ENV_KEY, environmentId);
    }
  }

  createEnvironment(name: string): Promise<Environment> {
    return this.primaryRepo.createEnvironment(name);
  }

  saveEnvironment(environment: Environment): Promise<Environment> {
    return this.primaryRepo.saveEnvironment(environment);
  }

  duplicateEnvironment(environmentId: EntityId): Promise<Environment | null> {
    return this.primaryRepo.duplicateEnvironment(environmentId);
  }

  async deleteEnvironment(environmentId: EntityId): Promise<void> {
    await this.primaryRepo.deleteEnvironment(environmentId);
    if (
      this.workspaceRepo &&
      this.activePersistenceMode === "workspaceState" &&
      this.context.workspaceState.get<EntityId | null>(WORKSPACE_STATE_ACTIVE_ENV_KEY) ===
        environmentId
    ) {
      await this.context.workspaceState.update(WORKSPACE_STATE_ACTIVE_ENV_KEY, null);
    }
  }

  // ---- Linked .env Helper ----

  resolveLinkedEnvPath(linkedPath: string): string {
    if (path.isAbsolute(linkedPath)) return linkedPath;
    const base =
      this.selectedWorkspaceFolderPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return base ? path.resolve(base, linkedPath) : path.resolve(linkedPath);
  }

  async reloadLinkedEnvFile(environmentId: EntityId): Promise<Environment | null> {
    const env = this.getEnvironment(environmentId);
    if (!env?.linkedEnvFilePath) return null;

    const absPath = this.resolveLinkedEnvPath(env.linkedEnvFilePath);
    const content = await fs.readFile(absPath, "utf8");
    const parsed = parseDotEnv(content);

    const existingByName = new Map(env.variables.map((v) => [v.name, v]));
    const updatedVars = env.variables.map((v) => {
      if (Object.prototype.hasOwnProperty.call(parsed, v.name)) {
        return { ...v, value: parsed[v.name] ?? "" };
      }
      return v;
    });

    for (const [key, val] of Object.entries(parsed)) {
      if (!existingByName.has(key)) {
        updatedVars.push(createEnvironmentVariable(key, val, true, false));
      }
    }

    return this.saveEnvironment({
      ...env,
      variables: updatedVars,
    });
  }

  // ---- History & Cookies (Always local-only in GlobalStorageRepository) ----

  getHistory(): HistoryEntry[] {
    return this.globalRepo.getHistory();
  }

  addHistoryEntry(entry: HistoryEntry, maxEntries = 200): Promise<void> {
    return this.globalRepo.addHistoryEntry(entry, maxEntries);
  }

  deleteHistoryEntry(id: EntityId): Promise<void> {
    return this.globalRepo.deleteHistoryEntry(id);
  }

  clearHistory(): Promise<void> {
    return this.globalRepo.clearHistory();
  }

  getCookies(): StoredCookie[] {
    return this.globalRepo.getCookies();
  }

  saveCookies(cookies: StoredCookie[]): Promise<void> {
    return this.globalRepo.saveCookies(cookies);
  }
}
