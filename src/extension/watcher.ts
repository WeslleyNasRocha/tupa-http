import * as path from "node:path";
import * as vscode from "vscode";
import type { EntityId, Environment } from "../shared/models";
import type { TupaOutputLogger } from "./output";
import type { ExtensionStorageRepository } from "./storageAdapter";

export interface WorkspaceWatcherCallbacks {
  onWorkspaceReloaded: () => void;
  onLinkedEnvironmentReloaded: (env: Environment) => void;
}

/**
 * Watches `.tupa-http/**\/*.json` for external Git/filesystem changes (suppressing
 * self-writes via `workspaceRepo.isSelfWrite`) and watches any `.env` files linked
 * to Tupã HTTP environments so changes auto-reload cleanly.
 */
export class WorkspaceFileWatcher implements vscode.Disposable {
  private readonly repo: ExtensionStorageRepository;
  private readonly logger: TupaOutputLogger;
  private readonly callbacks: WorkspaceWatcherCallbacks;

  private workspaceWatcher: vscode.FileSystemWatcher | null = null;
  private workspaceReloadTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly envWatchers = new Map<string, vscode.FileSystemWatcher>();
  private readonly envReloadTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    repo: ExtensionStorageRepository,
    logger: TupaOutputLogger,
    callbacks: WorkspaceWatcherCallbacks,
  ) {
    this.repo = repo;
    this.logger = logger;
    this.callbacks = callbacks;
  }

  refreshWatchers(): void {
    this.setupWorkspaceWatcher();
    this.syncLinkedEnvWatchers();
  }

  private setupWorkspaceWatcher(): void {
    this.disposeWorkspaceWatcher();

    const wsRepo = this.repo.activeWorkspaceRepo;
    if (!wsRepo) return;

    const rootDir = wsRepo.storageRoot;
    const pattern = new vscode.RelativePattern(vscode.Uri.file(rootDir), "**/*.json");
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);

    const handleFsEvent = (uri: vscode.Uri): void => {
      const activeWsRepo = this.repo.activeWorkspaceRepo;
      if (!activeWsRepo) return;

      if (activeWsRepo.isSelfWrite(uri.fsPath)) {
        this.logger.verbose(`Suppressed self-write watcher event: ${uri.fsPath}`);
        return;
      }

      this.logger.verbose(`External change detected in workspace storage: ${uri.fsPath}`);
      if (this.workspaceReloadTimer) {
        clearTimeout(this.workspaceReloadTimer);
      }
      this.workspaceReloadTimer = setTimeout(() => {
        this.workspaceReloadTimer = null;
        void this.performWorkspaceReload();
      }, 220);
    };

    watcher.onDidCreate(handleFsEvent);
    watcher.onDidChange(handleFsEvent);
    watcher.onDidDelete(handleFsEvent);

    this.workspaceWatcher = watcher;
    this.logger.verbose(`Watching workspace storage JSON files under ${rootDir}`);
  }

  private async performWorkspaceReload(): Promise<void> {
    try {
      await this.repo.load();
      this.syncLinkedEnvWatchers();
      this.callbacks.onWorkspaceReloaded();
      this.logger.info("Reloaded Tupã HTTP workspace storage after external disk change.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to reload workspace storage after external edit: ${msg}`);
    }
  }

  syncLinkedEnvWatchers(): void {
    const desired = new Map<string, EntityId[]>();
    for (const env of this.repo.getEnvironments()) {
      if (!env.linkedEnvFilePath?.trim()) continue;
      const absPath = path.resolve(this.repo.resolveLinkedEnvPath(env.linkedEnvFilePath));
      const existing = desired.get(absPath);
      if (existing) {
        existing.push(env.id);
      } else {
        desired.set(absPath, [env.id]);
      }
    }

    // Remove stale watchers
    for (const [watchedPath, watcher] of this.envWatchers.entries()) {
      if (!desired.has(watchedPath)) {
        watcher.dispose();
        this.envWatchers.delete(watchedPath);
        const timer = this.envReloadTimers.get(watchedPath);
        if (timer) {
          clearTimeout(timer);
          this.envReloadTimers.delete(watchedPath);
        }
      }
    }

    // Add missing watchers
    for (const absPath of desired.keys()) {
      if (this.envWatchers.has(absPath)) continue;

      const dir = path.dirname(absPath);
      const base = path.basename(absPath);
      const pattern = new vscode.RelativePattern(vscode.Uri.file(dir), base);
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);

      const triggerReload = (): void => {
        const existingTimer = this.envReloadTimers.get(absPath);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          this.envReloadTimers.delete(absPath);
          void this.reloadEnvironmentsForFile(absPath);
        }, 220);
        this.envReloadTimers.set(absPath, timer);
      };

      watcher.onDidChange(triggerReload);
      watcher.onDidCreate(triggerReload);
      this.envWatchers.set(absPath, watcher);
      this.logger.verbose(`Watching linked .env file: ${absPath}`);
    }
  }

  private async reloadEnvironmentsForFile(absPath: string): Promise<void> {
    const normalizedTarget = path.resolve(absPath);
    const matching = this.repo
      .getEnvironments()
      .filter(
        (env) =>
          env.linkedEnvFilePath &&
          path.resolve(this.repo.resolveLinkedEnvPath(env.linkedEnvFilePath)) === normalizedTarget,
      );

    for (const env of matching) {
      try {
        const updated = await this.repo.reloadLinkedEnvFile(env.id);
        if (updated) {
          this.callbacks.onLinkedEnvironmentReloaded(updated);
          this.logger.info(
            `Auto-reloaded linked .env file "${env.linkedEnvFilePath}" into environment "${env.name}".`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Failed to auto-reload linked .env "${env.linkedEnvFilePath}": ${msg}`);
      }
    }
  }

  private disposeWorkspaceWatcher(): void {
    if (this.workspaceReloadTimer) {
      clearTimeout(this.workspaceReloadTimer);
      this.workspaceReloadTimer = null;
    }
    if (this.workspaceWatcher) {
      this.workspaceWatcher.dispose();
      this.workspaceWatcher = null;
    }
  }

  dispose(): void {
    this.disposeWorkspaceWatcher();
    for (const timer of this.envReloadTimers.values()) {
      clearTimeout(timer);
    }
    this.envReloadTimers.clear();
    for (const watcher of this.envWatchers.values()) {
      watcher.dispose();
    }
    this.envWatchers.clear();
  }
}
