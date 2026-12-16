# Tupã HTTP (`tupa-http`) — VS Code Contributions, Commands & Settings

This document specifies all VS Code `package.json` contribution points for **Tupã HTTP**: metadata, activation events, Activity Bar views, commands (`tupa-http.*`), menus, context keys, keybindings, and configuration settings (`tupaHttp.*`).

---

## 1. Extension Manifest Identity & Activation

- **Extension Name (`name`):** `tupa-http`
- **Display Name (`displayName`):** `Tupã HTTP`
- **Description:** `Fast, local-first HTTP & API client for VS Code with collections, environments, scripting, assertions, and Git-friendly storage.`
- **Engine (`engines.vscode`):** `^1.90.0`
- **Main Entrypoint:** `./dist/extension.js`
- **Categories:** `["Testing", "Other", "Snippets"]`
- **Activation Strategy:** Lazy activation via implicit VS Code contributions (`onView:tupa-http.collections`, `onView:tupa-http.environments`, `onView:tupa-http.history`, `onCommand:tupa-http.*`, `onWebviewPanel:tupa-http.*`). Do NOT eagerly activate on `onStartupFinished` unless tab restoration is explicitly registered via `registerWebviewPanelSerializer`.

---

## 2. Views Containers & Views

### 2.1 `contributes.viewsContainers.activitybar`

```json
[
  {
    "id": "tupa-http",
    "title": "Tupã HTTP",
    "icon": "media/icons/tupa-activity.svg"
  }
]
```

### 2.2 `contributes.views["tupa-http"]`

| View ID | Type | Name | Description |
| --- | --- | --- | --- |
| `tupa-http.collections` | `tree` | `Collections` | Hierarchical tree of Collections, Nested Folders, and Requests |
| `tupa-http.environments` | `tree` | `Environments` | Global, Local, and Named environments with active indicator |
| `tupa-http.history` | `tree` | `History` | Reverse-chronological log of executed requests |

---

## 3. Context Keys

The extension sets these custom VS Code context keys via `vscode.commands.executeCommand("setContext", key, value)`:

| Context Key | Type | Meaning |
| --- | --- | --- |
| `tupaHttp.activePanel` | `"request" \| "environment" \| "settings" \| "runner" \| "cookies" \| null` | Identifies which Tupã HTTP Webview Panel currently has focus |
| `tupaHttp.workspaceStorageEnabled` | `boolean` | True when `.tupa-http/` workspace storage is active |
| `tupaHttp.externalReloadPending` | `boolean` | True when external disk edits are pending manual reload (if auto-reload disabled) |
| `tupaHttp.hasActiveEnvironment` | `boolean` | True when a named environment is currently active |

Tree item `contextValue` strings for targeted `view/item/context` menus:
- `collection`
- `folder`
- `request`
- `environment.named`
- `environment.named.active`
- `environment.global`
- `environment.local`
- `historyEntry`

---

## 4. Commands Catalog (`tupa-http.*`)

All user-facing commands use category `"Tupã HTTP"`.

### 4.1 Request & Execution Commands

| Command ID | Title | Icon | Behavior |
| --- | --- | --- | --- |
| `tupa-http.newRequest` | `New Request` | `$(add)` | Opens a new ad-hoc Request Editor Webview Panel (using `tupaHttp.defaultUrl` if set) |
| `tupa-http.newRequestInContainer` | `New Request Here` | `$(add)` | Creates a new request inside the selected Collection or Folder and opens it |
| `tupa-http.openRequest` | `Open Request` | — | Opens the selected request in the active Request Panel (reusing preview tab) |
| `tupa-http.openRequestInNewTab` | `Open Request in New Tab` | `$(go-to-file)` | Opens the selected request in a dedicated new Webview Panel tab |
| `tupa-http.runRequest` | `Run Request` | `$(play)` | Immediately executes the selected request and displays/opens its result |
| `tupa-http.runLastRequest` | `Run Last Request` | `$(debug-rerun)` | Re-runs the most recently executed request from Command Palette |
| `tupa-http.copyAsCurl` | `Copy as cURL` | `$(copy)` | Copies the selected request as a POSIX cURL command to clipboard |
| `tupa-http.importCurl` | `Import cURL` | `$(cloud-download)` | Prompts for a cURL command (pre-filling clipboard if it starts with `curl `) and opens a hydrated Request Panel |

### 4.2 Collection & Folder Commands

| Command ID | Title | Icon | Behavior |
| --- | --- | --- | --- |
| `tupa-http.newCollection` | `New Collection` | `$(new-folder)` | Prompts for name and creates a new Collection |
| `tupa-http.newFolder` | `New Folder` | `$(new-folder)` | Prompts for name and creates a Folder/Subfolder inside target Collection/Folder |
| `tupa-http.openCollectionSettings` | `Open Settings` | `$(gear)` | Opens the Collection/Folder Settings Webview Panel |
| `tupa-http.runCollection` | `Run Collection` | `$(run-all)` | Opens the Collection Runner Panel pre-targeted to the selected Collection or Folder |
| `tupa-http.runAllCollections` | `Run All Collections` | `$(run-all)` | Opens the Collection Runner Panel targeting all collections |
| `tupa-http.renameItem` | `Rename` | `$(edit)` | Renames a Collection, Folder, Request, or Environment |
| `tupa-http.duplicateItem` | `Duplicate` | `$(files)` | Deep-clones a Collection, Folder, Request, Environment, or History Entry with fresh IDs |
| `tupa-http.deleteItem` | `Delete` | `$(trash)` | Deletes selected item (with confirmation unless `tupaHttp.deleteWithoutPrompt` is true) |
| `tupa-http.filterCollections` | `Filter Collections` | `$(filter)` | Prompts/toggles filter query across the Collections TreeView |
| `tupa-http.resetSortOrder` | `Reset Collection Sort Numbers` | — | Re-indexes `sortOrder` values cleanly (`10, 20, 30...`) across collections, folders, and requests |

### 4.3 Environment Commands

| Command ID | Title | Icon | Behavior |
| --- | --- | --- | --- |
| `tupa-http.newEnvironment` | `New Environment` | `$(add)` | Creates a new named Environment and opens the Environment Editor |
| `tupa-http.openEnvironment` | `Edit Environment` | — | Opens the selected Environment in the Environment Editor Panel |
| `tupa-http.changeEnvironment` | `Change Active Environment` | `$(globe)` | Opens a QuickPick listing all environments + `None` to switch active environment |
| `tupa-http.setActiveEnvironment` | `Set as Active Environment` | `$(check)` | Sets the context-menu target environment as active |
| `tupa-http.deactivateEnvironment` | `Deactivate Environment` | `$(close)` | Clears the active named environment |
| `tupa-http.linkDotEnv` | `Link .env File` | `$(file-symlink-file)` | Links a workspace `.env` file to the selected Environment |

### 4.4 History & Cookie Commands

| Command ID | Title | Icon | Behavior |
| --- | --- | --- | --- |
| `tupa-http.saveHistoryToCollection` | `Save to Collection...` | `$(save-as)` | Promotes a History entry into a chosen Collection/Folder |
| `tupa-http.clearHistory` | `Clear All History` | `$(clear-all)` | Clears all stored History entries (confirm unless `deleteWithoutPrompt`) |
| `tupa-http.openCookieManager` | `Open Cookie Manager` | `$(database)` | Opens the Cookie Manager Webview Panel |

### 4.5 Import, Export, Storage & Diagnostics Commands

| Command ID | Title | Icon | Behavior |
| --- | --- | --- | --- |
| `tupa-http.importData` | `Import (Postman, OpenAPI, Insomnia, Hoppscotch, cURL, .env, JSON)` | `$(cloud-upload)` | Opens QuickPick for import source (File(s) or URL) and format auto-detection |
| `tupa-http.exportCollection` | `Export Collection...` | `$(export)` | Exports Collection to Native Tupã JSON, Postman v2.1, or OpenAPI 3.0 |
| `tupa-http.exportEnvironment` | `Export Environment...` | `$(export)` | Exports Environment to Native JSON or Postman Env JSON (with strip-secrets option) |
| `tupa-http.syncOpenApiCollection` | `Re-Sync from OpenAPI URL` | `$(sync)` | Re-fetches linked OpenAPI URL and merges endpoint updates |
| `tupa-http.reloadData` | `Reload Data from Disk` | `$(refresh)` | Reloads all collections and environments from storage and refreshes views |
| `tupa-http.selectWorkspaceFolder` | `Select Multi-Root Workspace Folder` | `$(root-folder)` | Selects which workspace folder hosts `.tupa-http/` in multi-root workspaces |
| `tupa-http.openSettings` | `Open Tupã HTTP Settings` | `$(settings-gear)` | Opens VS Code Settings filtered to `@ext:tupa-http` / `tupaHttp` |
| `tupa-http.showLogs` | `Show Output Logs` | `$(output)` | Reveals the `Tupã HTTP` Output Channel |
| `tupa-http.dnsTest` | `Run DNS Test` | — | Prompts for hostname (default `localhost`) and logs IPv4/IPv6 DNS resolution diagnostics |
| `tupa-http.showDebugInfo` | `Show Debug Info` | — | Prints version, storage path, counts, and proxy status to Output Channel & notification |

---

## 5. Menus Specification

### 5.1 `view/title` Menus
- **`tupa-http.collections`:**
  - `navigation@1`: `tupa-http.newRequest`
  - `navigation@2`: `tupa-http.newCollection`
  - `navigation@3`: `tupa-http.reloadData`
  - `overflow@1`: `tupa-http.importData`
  - `overflow@2`: `tupa-http.importCurl`
  - `overflow@3`: `tupa-http.runAllCollections`
  - `overflow@4`: `tupa-http.openCookieManager`
  - `overflow@5`: `tupa-http.openSettings`
  - `overflow@6`: `tupa-http.showLogs`
- **`tupa-http.environments`:**
  - `navigation@1`: `tupa-http.newEnvironment`
  - `navigation@2`: `tupa-http.changeEnvironment`
  - `overflow@1`: `tupa-http.importData`
- **`tupa-http.history`:**
  - `navigation@1`: `tupa-http.clearHistory`

### 5.2 `view/item/context` Menus
- **`collection`:** Inline: `newRequestInContainer`, `runCollection`. Context menu: `newRequestInContainer`, `newFolder`, `runCollection`, `openCollectionSettings`, `duplicateItem`, `renameItem`, `exportCollection`, `syncOpenApiCollection` (when collection has OpenAPI sync URL), `deleteItem`.
- **`folder`:** Inline: `newRequestInContainer`, `runCollection`. Context menu: `newRequestInContainer`, `newFolder`, `runCollection`, `openCollectionSettings`, `duplicateItem`, `renameItem`, `deleteItem`.
- **`request`:** Inline: `runRequest`, `openRequestInNewTab`. Context menu: `openRequest`, `openRequestInNewTab`, `runRequest`, `copyAsCurl`, `duplicateItem`, `renameItem`, `deleteItem`.
- **`environment.named` / `environment.named.active`:** Inline: `setActiveEnvironment` (or `deactivateEnvironment` when active). Context menu: `openEnvironment`, `setActiveEnvironment` / `deactivateEnvironment`, `linkDotEnv`, `duplicateItem`, `renameItem`, `exportEnvironment`, `deleteItem`.
- **`environment.global` / `environment.local`:** Context menu: `openEnvironment`, `linkDotEnv`, `exportEnvironment`.
- **`historyEntry`:** Inline: `saveHistoryToCollection`. Context menu: `openRequest`, `openRequestInNewTab`, `saveHistoryToCollection`, `duplicateItem`, `copyAsCurl`, `deleteItem`.

### 5.3 `commandPalette` Visibility
Context-only commands (`newRequestInContainer`, `openRequest`, `openRequestInNewTab`, `renameItem`, `duplicateItem`, `deleteItem`, `setActiveEnvironment`, `deactivateEnvironment`, `saveHistoryToCollection`) set `"when": "false"` in `commandPalette` so the Command Palette stays clean and focused on global actions.

---

## 6. Keybindings (`contributes.keybindings`)

```json
[
  {
    "command": "workbench.view.extension.tupa-http",
    "key": "ctrl+shift+r",
    "mac": "cmd+shift+r"
  },
  {
    "command": "tupa-http.importCurl",
    "key": "ctrl+u",
    "mac": "cmd+u",
    "when": "tupaHttp.activePanel == 'request' || tupaHttp.activePanel == 'environment'"
  },
  {
    "command": "tupa-http.changeEnvironment",
    "key": "ctrl+e",
    "mac": "cmd+e",
    "when": "tupaHttp.activePanel == 'request' || tupaHttp.activePanel == 'environment' || tupaHttp.activePanel == 'runner'"
  }
]
```

*(In-panel shortcuts like `Ctrl/Cmd+Enter` to Send, `Ctrl/Cmd+S` to Save, `Ctrl/Cmd+F` for response search, and `Escape` to exit fullscreen are handled inside the React Webview keydown handler without hijacking native VS Code global commands.)*

---

## 7. Configuration Settings (`contributes.configuration` — `tupaHttp.*`)

| Setting Key | Type | Default | Scope | Description |
| --- | --- | --- | --- | --- |
| `tupaHttp.defaultUrl` | `string` | `""` | `resource` | Optional default URL pre-populated when creating a new ad-hoc request. |
| `tupaHttp.customMethods` | `string` | `""` | `resource` | Comma-separated custom HTTP methods (e.g., `SEARCH,PURGE,PROPFIND`). |
| `tupaHttp.defaultHeaders` | `array<{name, value}>` | `[{"name":"Accept","value":"*/*"},{"name":"User-Agent","value":"TupaHTTP/1.0"}]` | `resource` | Default headers sent on every request unless disabled or overridden. |
| `tupaHttp.autoContentType` | `boolean` | `true` | `resource` | Automatically attach `Content-Type` header matching the selected body format when not explicitly specified. |
| `tupaHttp.httpVersion` | `"HTTP/1.1" \| "HTTP/2"` | `"HTTP/1.1"` | `resource` | Preferred HTTP protocol version. |
| `tupaHttp.followRedirects` | `boolean` | `true` | `resource` | Automatically follow 3xx HTTP redirects (up to 10 hops). |
| `tupaHttp.requestTimeoutMs` | `number` | `0` | `resource` | Default request timeout in milliseconds (`0` = no timeout). |
| `tupaHttp.saveRequestOnSend` | `boolean` | `true` | `resource` | Automatically save dirty collection requests when clicking Send; when false, save only via `Ctrl/Cmd+S`. |
| `tupaHttp.autoRunImportedCurl` | `boolean` | `false` | `resource` | Automatically execute requests immediately after cURL import. |
| `tupaHttp.restoreTabs` | `boolean` | `false` | `resource` | Restore open Tupã HTTP request panels when VS Code reloads. |
| `tupaHttp.deleteWithoutPrompt` | `boolean` | `false` | `resource` | Skip confirmation dialogs when deleting items or clearing history. |
| `tupaHttp.requestLayout` | `"horizontal" \| "vertical"` | `"horizontal"` | `resource` | Default split-pane orientation (`horizontal` = Left/Right, `vertical` = Top/Bottom). |
| `tupaHttp.editorFontSize` | `integer` | `0` | `resource` | Custom font size in px for Webview editors (`0` inherits VS Code `editor.fontSize`). |
| `tupaHttp.editorIndentSize` | `2 \| 4` | `2` | `resource` | Spaces per indent level when formatting JSON/XML/GraphQL in UI editors. |
| `tupaHttp.editorVariableHighlight` | `boolean` | `true` | `resource` | Highlight `{{variable}}` tokens inside request editors. |
| `tupaHttp.testValueColumnWidth` | `number` (`10..50`) | `30` | `resource` | Width percentage of the Expected Value column in declarative assertions table. |
| `tupaHttp.responseDisplayLimitMb` | `1 \| 2 \| 5 \| 10 \| 20 \| 30` | `2` | `resource` | Maximum response size rendered inline before showing the large-response banner (assertions always run on full response). |
| `tupaHttp.htmlReportResponseLimitKb` | `-1 \| 0 \| 100 \| 500 \| 1000 \| 2000 \| 5000` | `100` | `resource` | Max response body KB embedded per request in exported HTML reports (`0` = omit all, `-1` = failed requests only). |
| `tupaHttp.saveTokenPerEnvironment` | `boolean` | `false` | `resource` | Isolate cached OAuth 2.0 access/refresh tokens per active environment. |
| `tupaHttp.activeEnvironmentPersistence` | `"workspaceState" \| "file"` | `"workspaceState"` | `resource` | Store active environment selection in VS Code local memory (`workspaceState`, Git-clean) or `.tupa-http/tupa.config.json` (`file`). |
| `tupaHttp.env.localOverridesActive` | `boolean` | `true` | `resource` | Whether the Local environment takes precedence over the Active named environment. |
| `tupaHttp.sidebar.layout` | `"standard" \| "compact"` | `"standard"` | `resource` | `compact` hides timestamps/secondary descriptions in Sidebar views. |
| `tupaHttp.history.includeCollectionRuns` | `boolean` | `false` | `resource` | Record requests executed from Collections in the History view. |
| `tupaHttp.history.maxEntries` | `integer` (`10..1000`) | `200` | `resource` | Maximum number of History entries retained locally. |
| `tupaHttp.storage.saveToWorkspace` | `boolean` | `false` | `resource` | Store Collections and Environments inside `.tupa-http/` in the active workspace for Git version control. |
| `tupaHttp.storage.workspaceRelativePath` | `string` | `""` | `resource` | Optional subdirectory relative to workspace root where `.tupa-http/` is created. |
| `tupaHttp.storage.customLocation` | `string` | `""` | `resource` | Optional absolute path (supports `$HOME/...`) for centralized local/Git storage. |
| `tupaHttp.storage.multiRootWorkspaceName` | `string` | `""` | `window` | Name of the workspace folder hosting `.tupa-http/` in multi-root workspaces. |
| `tupaHttp.storage.jsonFileIndentSize` | `2 \| 4` | `2` | `resource` | JSON indentation spaces used when writing `.tupa-http/` files. |
| `tupaHttp.storage.freezeModifiedTimestamps` | `boolean` | `false` | `resource` | Avoid updating `updatedAt` timestamps on disk to reduce Git diff noise. |
| `tupaHttp.network.rejectUnauthorized` | `boolean` | `true` | `resource` | Verify TLS/SSL certificates (`false` permits self-signed development certificates). |
| `tupaHttp.network.excludeProxyHosts` | `string` | `""` | `resource` | Comma-separated hostnames/wildcards excluded from VS Code proxy settings. |
| `tupaHttp.network.certificates` | `array<{host, certPath?, keyPath?, pfxPath?, passphrase?}>` | `[]` | `resource` | Per-host mTLS client certificates (PEM cert/key or PFX/PKCS12). |
| `tupaHttp.logging.level` | `"basic" \| "verbose"` | `"basic"` | `resource` | Output Channel verbosity (`basic` logs requests/errors; `verbose` includes resolved headers, cookies, redirects, and certificate selection). |
