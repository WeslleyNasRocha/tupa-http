# Tupã HTTP (`tupa-http`) — UI & UX Specification

This document defines the complete user interface and interaction design for **Tupã HTTP** across VS Code native chrome (Activity Bar, Sidebar TreeViews, Status Bar, Command Palette, QuickPicks) and React-based Webview Panels.

---

## 1. Visual Design System & VS Code Theme Integration

### 1.1 Native Theme Adaptation
Tupã HTTP does not ship hard-coded light/dark color palettes. All Webview UI components MUST use VS Code's injected `--vscode-*` CSS custom properties so the extension automatically matches every Light, Dark, and High Contrast theme.

Core CSS tokens to bind in `src/webview/styles/theme.css`:

| UI Role | VS Code CSS Token |
| --- | --- |
| Primary panel background | `var(--vscode-editor-background)` |
| Secondary surface / toolbar / tab bar | `var(--vscode-sideBar-background)` or `var(--vscode-editorGroupHeader-tabsBackground)` |
| Elevated surface / popover / dropdown | `var(--vscode-editorWidget-background)` |
| Primary text | `var(--vscode-editor-foreground)` |
| Muted / secondary text | `var(--vscode-descriptionForeground)` |
| Hairline borders / dividers | `var(--vscode-panel-border)` / `var(--vscode-widget-border)` |
| Text input background & border | `var(--vscode-input-background)`, `var(--vscode-input-border)`, `var(--vscode-input-foreground)` |
| Input focus ring | `var(--vscode-focusBorder)` |
| Primary action button (Send, Run) | `var(--vscode-button-background)`, `var(--vscode-button-hoverBackground)`, `var(--vscode-button-foreground)` |
| Secondary button | `var(--vscode-button-secondaryBackground)`, `var(--vscode-button-secondaryHoverBackground)` |
| Checkbox / selection highlight | `var(--vscode-checkbox-background)`, `var(--vscode-checkbox-border)`, `var(--vscode-list-activeSelectionBackground)` |
| Hover row background | `var(--vscode-list-hoverBackground)` |
| Inline error / failed badge | `var(--vscode-testing-iconFailed)` / `var(--vscode-editorError-foreground)` |
| Inline success / passed badge | `var(--vscode-testing-iconPassed)` / `var(--vscode-charts-green)` |
| Warning / 4xx badge | `var(--vscode-editorWarning-foreground)` / `var(--vscode-charts-orange)` |
| Info / 3xx / variable badge | `var(--vscode-charts-blue)` / `var(--vscode-textLink-foreground)` |
| UI & Code Typography | `var(--vscode-font-family)`, `var(--vscode-editor-font-family)`, `var(--vscode-editor-font-size)` |

### 1.2 HTTP Method & Status Badges
Compact fixed-width monospace badges ensure vertical alignment in TreeViews, tabs, and runner tables:

| Method | Semantic Color Token | Short Label (compact contexts) |
| --- | --- | --- |
| `GET` | `var(--vscode-charts-green)` | `GET` |
| `POST` | `var(--vscode-charts-yellow)` / amber | `POST` |
| `PUT` | `var(--vscode-charts-blue)` | `PUT` |
| `PATCH` | `var(--vscode-charts-purple)` | `PATCH` |
| `DELETE` | `var(--vscode-charts-red)` | `DEL` |
| `HEAD` | `var(--vscode-charts-green)` (muted) | `HEAD` |
| `OPTIONS` | `var(--vscode-descriptionForeground)` | `OPT` |
| Custom | `var(--vscode-charts-lines)` | First 4 chars uppercase |

### 1.3 Accessibility & High Contrast
- All interactive controls must support full keyboard navigation (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, arrow keys in dropdowns/tabs).
- Checkboxes, active tabs, and focusable rows MUST display visible contrast borders in Dark High Contrast and Light High Contrast themes.
- Undo/Redo (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`) must work reliably inside URL inputs, parameter tables, environment editors, and code editors across international keyboard layouts (e.g., German, Portuguese, CJK IME composition).

---

## 2. Activity Bar & Sidebar TreeViews

### 2.1 Activity Bar Container (`tupa-http`)
- **Icon:** Original minimalist monochrome SVG icon for Tupã HTTP (`media/icons/tupa-activity.svg`, 24x24 viewBox, `currentColor` stroke/fill—e.g., stylized geometric bolt/wave motif representing fast API requests).
- **Tooltip:** `Tupã HTTP (Ctrl+Shift+R / Cmd+Shift+R)`.

### 2.2 Sidebar Views
Inside the `tupa-http` Activity Bar container, render three clean, native VS Code TreeViews (users can drag, collapse, or resize them natively):

1. **Collections (`tupa-http.collections`)**
   - **Header Actions:** `+ New Request`, `+ New Collection`, `Filter`, `Import`, `Run All Collections`, `Reload` (highlighted if external `.tupa-http/` changes detected), `...` Overflow (Cookie Manager, Open Settings, Show Logs).
   - **Hierarchy:** `Collection -> Folder (nested) -> Request`.
   - **Item Display:** Method color badge + Request name; active open request is visually highlighted.
   - **Interactions:**
     - Single click on Request -> Opens in active Request Editor panel (reuses preview tab unless pinned).
     - `Cmd/Ctrl+Click` or context menu **Open in New Tab** -> Opens request in a separate Webview tab.
     - `Cmd/Ctrl+Click` on Collection/Folder -> Opens Collection/Folder Settings panel.
     - Drag-and-drop -> Reorder requests/folders within a parent or move across folders/collections.
     - Context Menu (Collection): `New Request`, `New Folder`, `Run Collection`, `Collection Settings`, `Duplicate`, `Rename`, `Export...`, `Delete`.
     - Context Menu (Folder): `New Request`, `New Subfolder`, `Run Folder`, `Folder Settings`, `Duplicate`, `Rename`, `Delete`.
     - Context Menu (Request): `Run Request`, `Open in New Tab`, `Duplicate`, `Rename`, `Copy as cURL`, `Delete`.

2. **Environments (`tupa-http.environments`)**
   - **Header Actions:** `+ New Environment`, `Import Environment`, `Link .env File`.
   - **Display:** Lists `Global` (with enabled indicator), `Local` (with local-only badge), and named environments (`Development`, `Staging`, `Production`, etc.) with a clear checkmark badge on the currently **Active** environment.
   - **Interactions:**
     - Click -> Opens Environment Editor Webview Panel.
     - Inline Action / Context Menu: `Set Active` (or `Deactivate`), `Duplicate`, `Rename`, `Link .env File`, `Export...`, `Delete`.

3. **History (`tupa-http.history`)**
   - **Header Actions:** `Filter History`, `Clear All History`.
   - **Display:** Reverse-chronological list showing Method badge, URL/endpoint summary, status badge, and relative timestamp (timestamp hidden when `tupaHttp.sidebar.layout` is `"compact"`).
   - **Context Menu:** `Open Request`, `Open in New Tab`, `Save to Collection...`, `Duplicate`, `Copy as cURL`, `Delete Entry`.

---

## 3. Request / Response Editor Webview Panel

### 3.1 Tab Identity & Layout
- **Panel Title:** Request name (truncated sensibly if long, prefixed with `● ` when dirty/unsaved).
- **Tab Icon:** Dynamic HTTP method icon matching the request's current method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, etc.).
- **Split-Pane Layout:**
  - Supports **Left / Right** (default) and **Top / Bottom** layouts via `tupaHttp.requestLayout` AND a live quick-toggle icon in the panel toolbar.
  - Draggable split-pane divider with smooth resize handle (minimum 240px width / 160px height per pane) and responsive auto-stacking on narrow viewports.
  - Supports VS Code **Floating Editor Windows** without breaking message routing or styling.
  - Supports tab state restoration on VS Code reload when `tupaHttp.restoreTabs` is `true`.

### 3.2 Top Request Bar
A single compact horizontal bar spanning the top of the panel:
1. **HTTP Method Dropdown:** Color-coded select showing standard + custom methods.
2. **URL Input:**
   - Monospace input supporting horizontal scrolling for long URLs.
   - Highlights `{{variable}}` tokens (blue/accent when resolved, warning underline when unresolved) and `:pathParam` tokens.
   - Typing `{{` opens a floating autocomplete list (filtered live as user types, keyboard navigable with Up/Down/Enter/Esc).
   - Hovering over `{{var}}` shows a clean tooltip with scope badge and resolved (or masked) value.
   - Down-arrow or focus shortcut displays **Recent Endpoints** autocomplete with a `Clear History` footer action.
   - Pasting a `curl ...` command directly into the URL input offers/triggers immediate cURL parsing into the request form.
   - Pressing `Enter` (main or numpad) sends the request.
3. **Send / Cancel Button:** Primary button (`Send` -> switches to `Cancel` with spinner while request is in flight).
4. **Save Button (`Ctrl/Cmd+S`):** Shows dirty indicator; for unsaved/ad-hoc requests, opens a quick "Save to Collection" modal/picker.
5. **Utility Strip:**
   - Active Environment pill (clickable to trigger QuickPick environment switcher).
   - Code Snippet `{}` toggle button (opens side/modal snippet drawer).
   - Layout orientation toggle (Horizontal / Vertical split).

### 3.3 Request Pane Tabs
Displays count/activity dots on non-empty tabs (e.g., `Query (3)`, `Headers (4)`, `Body •`, `Tests (5)`).
*Smart Default Tab:* Opening a `POST`, `PUT`, or `PATCH` request defaults focus to the **Body** tab if a body is present; otherwise defaults to **Query**.

1. **Query Tab**
   - **Query Parameters Table:** `[Drag Handle] [Checkbox] [Key] [Value] [Actions: Encode/Decode, Delete]`. Empty trailing row auto-adds a new row on edit.
   - **Path Parameters Section:** Automatically visible whenever `:param` segments exist in the URL; read-only param name + editable value input.
2. **Headers Tab**
   - Toggle button: `Table View` | `Bulk Raw Edit`.
   - Editable request headers table with autocomplete for common HTTP header names (`Accept`, `Authorization`, `Cache-Control`, `Content-Type`, `If-None-Match`, `X-Request-Id`, etc.).
   - Collapsible read-only **Inherited & Default Headers** accordion showing headers coming from `tupaHttp.defaultHeaders`, Collection, Folder, or Auth (with strikethrough if overridden by a request header).
3. **Auth Tab**
   - Scheme dropdown: `Inherit from Parent`, `None`, `Basic`, `Bearer`, `API Key`, `OAuth 2.0`, `AWS Signature v4`, `Digest`, `NTLM`.
   - When `Inherit from Parent` is selected, displays a read-only banner indicating which ancestor provides auth (e.g., `Inheriting Bearer Auth from Collection "Payments API"`) with a link to open its settings.
   - Password/secret inputs include a Show/Hide eye toggle.
   - OAuth 2.0 form includes a prominent **Generate Token** button, current token status badge (valid/expired + expiry countdown), **Clear Cached Token** button, and **Auto-Refresh** checkbox.
4. **Body Tab**
   - Radio/pill selector: `None`, `JSON`, `XML`, `Text`, `Form-Encoded`, `Multipart`, `Binary`, `GraphQL`.
   - **JSON / XML / Text:** Code editor with line numbers, bracket matching, variable highlighting (`tupaHttp.editorVariableHighlight`), inline syntax error gutter markers, and toolbar buttons (`Format`, `Convert JS to JSON` for JSON mode).
   - **Form-Encoded:** Key-value table + `Import Query String` helper button.
   - **Multipart:** Structured rows allowing type toggle (`Text` | `File`), Field Name, Value or File Picker button (displaying filename + clear button), optional per-field `Content-Type` input.
   - **Binary:** File picker showing selected file path, file size, MIME hint, and Clear button.
   - **GraphQL:** Vertical split with **Query** editor (with `Format Query` button) on top and **Variables (JSON)** editor below.
5. **Pre-Request Tab**
   - Checkbox: `Clear cookies before sending`.
   - **Chained Requests Builder:** Ordered list of `[Target Request Picker] [Condition Variable] [Operator] [Expected Value] [Stop on Fail] [Remove]`.
   - **Pre-Request Script Editor:** JavaScript editor with quick-insert snippet chips (`Set Env Variable`, `Set Header`, `Set Query Param`, `Run Request`, `Log`).
6. **Tests Tab**
   - Sub-tabs or stacked sections:
     - **Declarative Assertions & Extractions:** Table `[Drag] [Enabled] [Target] [Property/Query] [Operator] [Expected Value (resizable width via tupaHttp.testValueColumnWidth)] [Delete]`, plus a green-accented **Set Variable** extraction table `[Enabled] [Source] [Property/Query] [Target Variable Name] [Scope] [Option: Always / If Present / Set Null]`.
     - **Post-Response Script:** JavaScript editor with quick-insert snippet chips (`Assert Status 200`, `Assert JSON Field`, `Save Token to Env`, `Retry on Failure`, `Visualize HTML`).
7. **Docs Tab**
   - Split or toggleable `Edit (Markdown)` / `Preview` panel for documenting endpoint contracts, examples, and notes.

### 3.4 Response Pane
- **Summary Header Bar:**
  - Status badge (`200 OK`), Time (`142 ms`, hover for timing breakdown), Size (`4.8 KB`).
  - Action icons: `Copy Body`, `Save to File`, `Open in VS Code Editor`, `Generate Types` (for JSON), `Toggle Fullscreen` (`Escape` exits fullscreen).
- **Response Tabs:**
  - `Response`: Sub-controls for `Pretty` | `Raw` | `Preview` | `Visualize`, `Wrap Lines` toggle, `Collapse All` / `Expand All` (JSON), and inline **Search / JSONPath Filter** bar (`Cmd/Ctrl+F` inside pane).
  - `Headers (N)`: Copyable key-value table.
  - `Cookies (N)`: Table of `Set-Cookie` attributes.
  - `Tests (Passed/Total)`: Green/red summary banner, individual assertion cards showing assertion label, expected vs actual values, JSON Schema validation path errors, and collapsible **Script Console Output**.
  - `Timeline`: Resolved request URL, redirect hops, sent headers (secrets masked), TLS info, and error stack/hints if request failed.
- **Empty State:** Clean welcome card showing quick actions (`Send Request: Ctrl/Cmd+Enter`, `Import cURL: Ctrl/Cmd+U`, `Switch Environment: Ctrl/Cmd+E`) with non-selectable UI chrome labels.

---

## 4. Environment Editor Webview Panel

- **Header:** Environment name, Scope badge (`Active`, `Local`, `Global`), **Set Active** toggle button, **Auto-Save** indicator (`Saved` / `Saving...`), and **Filter Variables** search box.
- **Linked `.env` Banner (optional):** Shows linked file path, `Reload .env`, and `Unlink` buttons; linked variables appear in a dedicated section below inline variables with an `Overridden` indicator if redefined inline.
- **Variables Table:**
  - Columns: `[Drag Handle] [Enabled] [Variable Name] [Value (expandable multiline popover for long values)] [Secret Toggle + Reveal Eye] [Delete]`.
  - Secret rows can optionally toggle **Encrypt in File** when workspace storage is active.
  - Supports `Ctrl/Cmd+S` explicit save as well as debounced auto-save.
  - Open active Environment Editor automatically refreshes live when a post-response script or assertion updates a variable.

---

## 5. Collection & Folder Settings Webview Panel

Opened via context menu or `Cmd/Ctrl+Click` on a collection/folder in the Sidebar.

- **Tabs:**
  - `Options` (default): `Base URL` input (with note that it applies only to relative URLs), Request Timeout override (ms), Optional attached default Environment.
  - `Auth`: Shared authentication scheme inherited by child requests.
  - `Headers`: Shared headers merged into child requests.
  - `Pre-Request`: Shared chained requests and pre-request script.
  - `Tests`: Shared declarative assertions and post-response script.
  - `Variables` (Collection level): Key-value table of collection-scoped variables.
  - `Docs`: Markdown notes/documentation for the collection or folder.

---

## 6. Collection Runner Webview Panel

- **Header:** Target Collection/Folder title, total selected requests badge, Environment selector, **Run** / **Stop** primary button, **Export Report** dropdown (`HTML`, `JSON`, `CSV`, `JUnit XML`).
- **Configuration Area (Left or Top):**
  - Execution controls: `Iterations` (default `1`), `Delay (ms)` (default `0`), `Mode` (`Sequential` | `Parallel` with `Concurrency` number input), `Stop on Fail` checkbox.
  - Data File selector: `Choose JSON/CSV File` + preview row count + `Clear`.
  - Request Tree Checklist: Checkboxes per folder (**Skip Folder**) and per request (**Skip Request**), plus **Select All / Skip All** action buttons.
- **Results Area (Right or Bottom):**
  - Live progress bar (`Executed 12 / 25`) + aggregate summary pills (`Passed`, `Failed`, `Skipped`, `Assertions`, `Total Time`).
  - Filter dropdown: `All` | `Passed` | `Failed`.
  - Results list (consolidated table across iterations): Each row shows Iteration #, Method badge, Request Name (clickable to open request tab), Status Code, Time (ms), Assertion Pass/Fail count, and an inline **Re-run** button.
  - Clicking a row expands its response summary, headers, and detailed assertion failures / JSON Schema errors.

---

## 7. Cookie Manager Webview Panel

- **Header:** Search/filter input (filters by domain or cookie name) and **Clear All Cookies** button (with confirmation).
- **Body:** Accordion list grouped by domain (with cookie count badge and per-domain **Delete Domain Cookies** button).
- **Domain Table Columns:** `Name`, `Value` (truncated with copy button), `Path`, `Expires / Session`, `Flags` (`HttpOnly`, `Secure`, `SameSite`), `Delete`.

---

## 8. Status Bar Integration

- Positioned on the left/right of the VS Code Status Bar (priority balanced so it stays visible without crowding Git branch indicators).
- **Text:** `$(globe) Tupã: <Active Env Name>` (or `Tupã: No Env` when none active).
- **Tooltip:** Displays active environment name, active storage mode (`Global` or `.tupa-http/`), and shortcut hint (`Ctrl/Cmd+E`).
- **Click Action:** Invokes `tupa-http.changeEnvironment` (VS Code QuickPick listing all environments + `None` + `Open Environment Editor`).

---

## 9. Keyboard Shortcuts

All panel-specific shortcuts are scoped via `when` context keys so they NEVER override native VS Code shortcuts (`Ctrl/Cmd+P`, `Ctrl/Cmd+Shift+P`, `Ctrl/Cmd+W`, etc.):

| Action | Windows / Linux | macOS | Scope |
| --- | --- | --- | --- |
| Focus Tupã HTTP Sidebar | `Ctrl+Shift+R` | `Cmd+Shift+R` | Global (remappable) |
| Send Request | `Ctrl+Enter` | `Cmd+Enter` | Tupã Request Panel |
| Save Request / Environment | `Ctrl+S` | `Cmd+S` | Tupã Request / Env / Settings Panel |
| Import cURL | `Ctrl+U` | `Cmd+U` | Tupã Request / Env Panel |
| Change Active Environment | `Ctrl+E` | `Cmd+E` | Any Tupã Webview Panel |
| Search in Response Body | `Ctrl+F` | `Cmd+F` | Response Pane focused |
| Exit Response Fullscreen / Close Popover | `Escape` | `Escape` | Tupã Request Panel |
