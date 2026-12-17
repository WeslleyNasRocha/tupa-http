import * as vscode from "vscode";
import {
  registerAllCommands,
  runChangeEnvironmentQuickPick,
  type CommandDependencies,
} from "./commands/registerCommands";
import { createVsCodeOAuth2TokenStore } from "./oauth2Flow";
import { TupaOutputLogger } from "./output";
import { WebviewPanelManager } from "./panels/panelManager";
import { SettingsManager, stripExtendedSettings } from "./settings";
import { EnvironmentStatusBar } from "./statusBar";
import { ExtensionStorageRepository } from "./storageAdapter";
import { CollectionsSidebarProvider } from "./views/collectionsSidebar";
import { CollectionsTreeProvider } from "./views/collectionsTree";
import { EnvironmentsTreeProvider } from "./views/environmentsTree";
import { HistoryTreeProvider } from "./views/historyTree";
import { WorkspaceFileWatcher } from "./watcher";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const logger = new TupaOutputLogger();
  const settingsManager = new SettingsManager();
  logger.setLevel(settingsManager.settings.loggingLevel);

  const repo = new ExtensionStorageRepository(context);
  const initStorage = await repo.configure(settingsManager.fullSettings);

  logger.info(
    `Tupã HTTP activated (mode: ${initStorage.isWorkspaceMode ? "workspace" : "global"}, storage: ${initStorage.storageRoot})`,
  );

  const oauth2TokenStore = createVsCodeOAuth2TokenStore(context.secrets);
  const statusBar = new EnvironmentStatusBar(repo);

  let panelManager!: WebviewPanelManager;
  let fileWatcher!: WorkspaceFileWatcher;

  const collectionsTree = new CollectionsTreeProvider(
    repo,
    context.extensionUri,
    () => {
      for (const col of repo.getCollections()) {
        panelManager.broadcastInheritanceForCollection(col.id);
      }
    },
  );
  const environmentsTree = new EnvironmentsTreeProvider(repo);
  const historyTree = new HistoryTreeProvider(
    repo,
    context.extensionUri,
    () => settingsManager.settings,
  );

  const depsRef: { current?: CommandDependencies } = {};

  panelManager = new WebviewPanelManager(
    context,
    repo,
    settingsManager,
    logger,
    oauth2TokenStore,
    {
      onCollectionsChanged: () => collectionsTree.refresh(),
      onEnvironmentsChanged: () => {
        environmentsTree.refresh();
        statusBar.refresh();
        collectionsTree.refresh();
      },
      onHistoryChanged: () => historyTree.refresh(),
      onChangeEnvironmentRequested: async () => {
        if (depsRef.current) {
          await runChangeEnvironmentQuickPick(depsRef.current);
        }
      },
      onLinkedEnvWatchersChanged: () => {
        fileWatcher.syncLinkedEnvWatchers();
      },
    },
  );

  fileWatcher = new WorkspaceFileWatcher(repo, logger, {
    onWorkspaceReloaded: () => {
      collectionsTree.refresh();
      environmentsTree.refresh();
      statusBar.refresh();
      panelManager.syncAllPanelsFromRepo();
    },
    onLinkedEnvironmentReloaded: (env) => {
      environmentsTree.refresh();
      statusBar.refresh();
      panelManager.notifyEntityUpdated("environment", env);
      panelManager.broadcastEnvironmentsChanged();
    },
  });
  fileWatcher.refreshWatchers();

  const reconfigureStorage = async (): Promise<void> => {
    const result = await repo.configure(settingsManager.fullSettings);
    fileWatcher.refreshWatchers();
    collectionsTree.refresh();
    environmentsTree.refresh();
    historyTree.refresh();
    statusBar.refresh();
    panelManager.syncAllPanelsFromRepo();

    if (result.modeChanged) {
      logger.info(
        `Switched storage mode -> ${result.isWorkspaceMode ? "workspace" : "global"} (${result.storageRoot})`,
      );
    }

    if (result.offeredMigration) {
      const choice = await vscode.window.showInformationMessage(
        `Workspace storage enabled at "${result.storageRoot}". Migrate existing Global collections and environments into this workspace?`,
        "Migrate",
        "Start Empty",
      );
      if (choice === "Migrate") {
        await repo.migrateGlobalToWorkspace();
        fileWatcher.refreshWatchers();
        collectionsTree.refresh();
        environmentsTree.refresh();
        statusBar.refresh();
        panelManager.syncAllPanelsFromRepo();
        void vscode.window.showInformationMessage(
          "Migrated Global collections and environments into workspace storage.",
        );
      }
    }
  };

  const deps: CommandDependencies = {
    context,
    repo,
    settingsManager,
    logger,
    statusBar,
    collectionsTree,
    environmentsTree,
    historyTree,
    panelManager,
    fileWatcher,
    reconfigureStorage,
  };
  depsRef.current = deps;

  // Register TreeViews
  const collectionsSidebar = new CollectionsSidebarProvider(repo, collectionsTree);
  collectionsTree.bindSidebar(() => collectionsSidebar.refresh());
  const collectionsView = vscode.window.registerWebviewViewProvider(
    "tupa-http.collections",
    collectionsSidebar,
    { webviewOptions: { retainContextWhenHidden: true } },
  );

  const environmentsView = vscode.window.createTreeView("tupa-http.environments", {
    treeDataProvider: environmentsTree,
  });

  const historyView = vscode.window.createTreeView("tupa-http.history", {
    treeDataProvider: historyTree,
  });

  // Register WebviewPanelSerializers for `tupaHttp.restoreTabs`
  const requestSerializer = vscode.window.registerWebviewPanelSerializer("tupa-http.request", {
    deserializeWebviewPanel: async (panel, state) => {
      await panelManager.restorePanel("request", panel, state);
    },
  });
  const envSerializer = vscode.window.registerWebviewPanelSerializer("tupa-http.environment", {
    deserializeWebviewPanel: async (panel, state) => {
      await panelManager.restorePanel("environment", panel, state);
    },
  });
  const settingsSerializer = vscode.window.registerWebviewPanelSerializer("tupa-http.settings", {
    deserializeWebviewPanel: async (panel, state) => {
      await panelManager.restorePanel("settings", panel, state);
    },
  });
  const cookiesSerializer = vscode.window.registerWebviewPanelSerializer("tupa-http.cookies", {
    deserializeWebviewPanel: async (panel, state) => {
      await panelManager.restorePanel("cookies", panel, state);
    },
  });

  // React to VS Code settings changes (including storage & workspace folder changes)
  let prevStorageKey = JSON.stringify([
    settingsManager.fullSettings.storageSaveToWorkspace,
    settingsManager.fullSettings.storageWorkspaceRelativePath,
    settingsManager.fullSettings.storageCustomLocation,
    settingsManager.fullSettings.storageMultiRootWorkspaceName,
    settingsManager.fullSettings.storageJsonFileIndentSize,
    settingsManager.fullSettings.storageFreezeModifiedTimestamps,
    settingsManager.fullSettings.storageEncryptSecrets,
    settingsManager.fullSettings.activeEnvironmentPersistence,
  ]);

  const settingsSub = settingsManager.onDidChange((nextFull) => {
    logger.setLevel(nextFull.loggingLevel);
    historyTree.refresh();
    panelManager.broadcastSettingsChanged(stripExtendedSettings(nextFull));
    panelManager.broadcastEnvironmentsChanged();

    const nextStorageKey = JSON.stringify([
      nextFull.storageSaveToWorkspace,
      nextFull.storageWorkspaceRelativePath,
      nextFull.storageCustomLocation,
      nextFull.storageMultiRootWorkspaceName,
      nextFull.storageJsonFileIndentSize,
      nextFull.storageFreezeModifiedTimestamps,
      nextFull.storageEncryptSecrets,
      nextFull.activeEnvironmentPersistence,
    ]);
    if (nextStorageKey !== prevStorageKey) {
      prevStorageKey = nextStorageKey;
      void reconfigureStorage();
    }
  });

  const wsFoldersSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    if (settingsManager.fullSettings.storageSaveToWorkspace) {
      void reconfigureStorage();
    }
  });

  // Set default context keys
  void vscode.commands.executeCommand("setContext", "tupaHttp.activePanel", null);
  void vscode.commands.executeCommand(
    "setContext",
    "tupaHttp.workspaceStorageEnabled",
    repo.isWorkspaceMode,
  );

  registerAllCommands(context, deps);

  context.subscriptions.push(
    logger,
    settingsManager,
    settingsSub,
    wsFoldersSub,
    statusBar,
    fileWatcher,
    collectionsTree,
    environmentsTree,
    historyTree,
    collectionsView,
    environmentsView,
    historyView,
    panelManager,
    requestSerializer,
    envSerializer,
    settingsSerializer,
    cookiesSerializer,
  );
}

export function deactivate(): void {
  // All resources cleaned up via context.subscriptions
}
