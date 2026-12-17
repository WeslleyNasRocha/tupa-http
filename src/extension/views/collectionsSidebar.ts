import * as vscode from "vscode";
import type { ExtensionStorageRepository } from "../storageAdapter";
import {
  type CollectionTreeNode,
  type CollectionsTreeProvider,
  type DragPayload,
} from "./collectionsTree";

interface SideRequest {
  id: string;
  name: string;
  method: string;
}

interface SideFolder {
  id: string;
  name: string;
  requests: SideRequest[];
  children: SideFolder[];
}

interface SideCollection {
  id: string;
  name: string;
  openapi: boolean;
  count: number;
  rootRequests: SideRequest[];
  folders: SideFolder[];
}

interface SideState {
  collections: SideCollection[];
  selectedId: string;
  envName: string;
  filter: string;
}

const SCRIPT = `
const vscode = acquireVsCodeApi();
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
const closed = {};
let state = { collections: [], selectedId: "", envName: "None", filter: "" };
let menuEl = null;

function qmatch(text) {
  const q = state.filter.trim().toLowerCase();
  return !q || text.toLowerCase().indexOf(q) !== -1;
}
function countOf(col) { return col.count; }
function walk(folders, path, visit) {
  folders.forEach(function (folder) {
    const next = path.concat(folder.name);
    visit(folder, next);
    walk(folder.children, next, visit);
  });
}
function colMatches(col) {
  if (qmatch(col.name)) return true;
  let hit = false;
  col.rootRequests.forEach(function (r) {
    if (qmatch(r.name + " " + r.method)) hit = true;
  });
  walk(col.folders, [], function (folder, path) {
    folder.requests.forEach(function (r) {
      if (qmatch(r.name + " " + r.method + " " + path.join(" "))) hit = true;
    });
  });
  return hit;
}
function guides(anc, isFirst, isLast) {
  const cols = anc.map(function (on) { return '<i class="g' + (on ? " v" : "") + '"></i>'; }).join("");
  const kind = (isLast ? "elbow" : "tee") + (isFirst ? " first" : "");
  return '<span class="guides">' + cols + '<i class="g ' + kind + '"></i></span>';
}
function twist(shut) {
  const d = shut ? "M4 2 L9 6 L4 10 Z" : "M2 4 L6 9 L10 4 Z";
  return '<svg class="twist" viewBox="0 0 12 12" aria-hidden="true"><path d="' + d + '" fill="currentColor"></path></svg>';
}
function methodEl(m) {
  return '<span class="method ' + m + '">' + m + "</span>";
}
function post(msg) { vscode.postMessage(msg); }

function treeHtml(col) {
  if (!col) return '<div class="empty">Pick a collection.</div>';
  const q = state.filter.trim();
  if (q) {
    const hits = [];
    col.rootRequests.forEach(function (r) {
      if (qmatch(r.name + " " + r.method)) hits.push(r);
    });
    walk(col.folders, [], function (folder, path) {
      folder.requests.forEach(function (r) {
        if (qmatch(r.name + " " + r.method + " " + path.join(" "))) hits.push(Object.assign({ path: path.join(" / ") }, r));
      });
    });
    if (!hits.length) return '<div class="empty">No request matches.</div>';
    return hits.map(function (r) {
      return '<button type="button" class="req two" data-open="' + esc(r.id) + '" data-kind="request" data-id="' + esc(r.id) + '" draggable="true">' + methodEl(esc(r.method)) + '<span class="meta"><span class="name">' + esc(r.name) + '</span>' + (r.path ? '<span class="sub">' + esc(r.path) + "</span>" : "") + "</span></button>";
    }).join("");
  }
  const html = [];
  function drawLevel(folders, requests, anc, path) {
    const total = folders.length + requests.length;
    folders.forEach(function (folder, i) {
      const next = path.concat(folder.name);
      const key = folder.id;
      const shut = closed[key];
      const isLast = i === total - 1 && requests.length === 0;
      html.push('<button type="button" class="folder" data-toggle="' + esc(key) + '" data-kind="folder" data-id="' + esc(folder.id) + '" draggable="true">' + guides(anc, i === 0 && anc.length === 0, isLast) + twist(!!shut) + '<span class="name">' + esc(folder.name) + "</span></button>");
      if (shut) return;
      drawLevel(folder.children, folder.requests, anc.concat(!isLast), next);
    });
    requests.forEach(function (req, ri) {
      const last = ri === requests.length - 1;
      html.push('<button type="button" class="req" data-open="' + esc(req.id) + '" data-kind="request" data-id="' + esc(req.id) + '" draggable="true">' + guides(anc, false, last) + methodEl(esc(req.method)) + '<span class="name">' + esc(req.name) + "</span></button>");
    });
  }
  drawLevel(col.folders, col.rootRequests, [], []);
  return html.join("") || '<div class="empty">No requests.<button type="button" id="new-req">New request</button></div>';
}

function render() {
  const cols = state.collections.filter(colMatches);
  const selected = state.collections.filter(function (c) { return c.id === state.selectedId; })[0] || cols[0];
  const rail = cols.map(function (c) {
    const on = selected && c.id === selected.id ? " on" : "";
    return '<button type="button" class="row' + on + '" data-select="' + esc(c.id) + '" data-kind="collection" data-id="' + esc(c.id) + '"><span class="name">' + esc(c.name) + "</span>" + (c.openapi ? '<span class="mark">API</span>' : "") + '<span class="count">' + countOf(c) + "</span></button>";
  }).join("") || '<div class="empty">No collections.<button type="button" id="new-col">New collection</button></div>';
  const options = state.collections.map(function (c) {
    return '<option value="' + esc(c.id) + '"' + (selected && c.id === selected.id ? " selected" : "") + ">" + esc(c.name) + "</option>";
  }).join("");
  document.getElementById("app").innerHTML =
    '<div class="head"><input class="search" id="q" placeholder="Find a request" value="' + state.filter.replace(/"/g, "&quot;") + '" />' +
    '<select class="narrow" id="pick">' + options + "</select>" +
    '<button class="env" type="button" id="env">Environment · ' + esc(state.envName) + "</button></div>" +
    '<div class="body"><div class="rail">' + rail + '</div><div class="tree">' + treeHtml(selected) + "</div></div>";
  const q = document.getElementById("q");
  q.addEventListener("input", function () {
    state.filter = q.value;
    render();
    const again = document.getElementById("q");
    again.focus();
    again.setSelectionRange(again.value.length, again.value.length);
  });
  const env = document.getElementById("env");
  if (env) env.onclick = function () { post({ type: "env" }); };
  const pick = document.getElementById("pick");
  if (pick) pick.onchange = function () { post({ type: "select", id: pick.value }); };
  document.querySelectorAll("[data-select]").forEach(function (el) {
    el.onclick = function () { post({ type: "select", id: el.getAttribute("data-select") }); };
    el.oncontextmenu = menu;
    el.ondragover = allowDrop;
    el.ondrop = drop;
  });
  document.querySelectorAll("[data-toggle]").forEach(function (el) {
    el.onclick = function () {
      const id = el.getAttribute("data-toggle");
      closed[id] = !closed[id];
      render();
    };
    el.oncontextmenu = menu;
    el.ondragstart = dragStart;
    el.ondragover = allowDrop;
    el.ondrop = drop;
  });
  document.querySelectorAll("[data-open]").forEach(function (el) {
    el.onclick = function () { post({ type: "open", id: el.getAttribute("data-open") }); };
    el.oncontextmenu = menu;
    el.ondragstart = dragStart;
    el.ondragover = allowDrop;
    el.ondrop = drop;
  });
  const addCol = document.getElementById("new-col");
  if (addCol) addCol.onclick = function () { post({ type: "command", command: "tupa-http.newCollection" }); };
  const addReq = document.getElementById("new-req");
  if (addReq && selected) addReq.onclick = function () { post({ type: "menu", kind: "collection", id: selected.id, action: "newRequest" }); };
  hideMenu();
}
function dragStart(e) {
  e.dataTransfer.setData("text/plain", JSON.stringify({ kind: this.getAttribute("data-kind"), id: this.getAttribute("data-id") }));
}
function allowDrop(e) { e.preventDefault(); }
function drop(e) {
  e.preventDefault();
  let item;
  try { item = JSON.parse(e.dataTransfer.getData("text/plain")); } catch (err) { return; }
  post({ type: "move", item: item, targetKind: this.getAttribute("data-kind"), targetId: this.getAttribute("data-id") });
}
function menu(e) {
  e.preventDefault();
  hideMenu();
  const kind = this.getAttribute("data-kind");
  const id = this.getAttribute("data-id");
  const col = state.collections.filter(function (c) { return c.id === id; })[0];
  const items = kind === "request"
    ? [["open", "Open"], ["openTab", "Open in New Tab"], ["run", "Run"], ["curl", "Copy as cURL"], ["duplicate", "Duplicate"], ["rename", "Rename"], ["delete", "Delete"]]
    : [["newRequest", "New Request"], ["newFolder", "New Folder"], [kind === "folder" ? "runFolder" : "runCollection", "Run"], ["settings", "Settings"], ["duplicate", "Duplicate"], ["rename", "Rename"]].concat(kind === "collection" ? [["export", "Export"]].concat(col && col.openapi ? [["resync", "Re-sync OpenAPI"]] : []) : []).concat([["delete", "Delete"]]);
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.style.left = e.clientX + "px";
  menuEl.style.top = e.clientY + "px";
  items.forEach(function (pair) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = pair[1];
    if (pair[0] === "delete") b.className = "danger";
    b.onclick = function () { hideMenu(); post({ type: "menu", kind: kind, id: id, action: pair[0] }); };
    menuEl.appendChild(b);
  });
  document.body.appendChild(menuEl);
}
function hideMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
document.addEventListener("click", hideMenu);
window.addEventListener("message", function (event) {
  const msg = event.data;
  if (!msg || msg.type !== "state") return;
  const typing = document.activeElement && document.activeElement.id === "q" ? document.activeElement.value : null;
  state = msg.state;
  if (typing !== null) state.filter = typing;
  render();
});
post({ type: "ready" });
`;

function sidebarHtml(nonce: string, cspSource: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; container-type: inline-size; color: var(--vscode-editor-foreground); background: var(--vscode-sideBar-background); font: 13px/1.4 var(--vscode-font-family); }
  button, input, select { font: inherit; color: inherit; }
  button { cursor: pointer; }
  :focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .head { padding: 8px; display: flex; flex-direction: column; gap: 6px; border-bottom: 1px solid var(--vscode-panel-border, transparent); }
  .search, .narrow { height: 28px; border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); padding: 0 8px; }
  .narrow { display: none; }
  .search { font-family: var(--vscode-editor-font-family); font-size: 12px; }
  .env { height: 24px; border: 0; background: transparent; color: var(--vscode-descriptionForeground); text-align: left; padding: 0 2px; font-size: 11px; }
  .body { flex: 1; min-height: 0; display: flex; }
  .rail, .tree { min-height: 0; overflow: auto; }
  .rail { width: 42%; min-width: 120px; border-right: 1px solid var(--vscode-panel-border, transparent); }
  .tree { flex: 1; display: flex; flex-direction: column; }
  .row, .req, .folder, .back { width: 100%; display: flex; align-items: center; gap: 6px; border: 0; border-radius: 0; background: transparent; text-align: left; padding: 3px 8px; min-height: 24px; color: var(--vscode-editor-foreground); }
  .row:hover, .req:hover, .folder:hover { background: var(--vscode-list-hoverBackground); }
  .row.on { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground, inherit); }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .count { margin-left: auto; color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family); font-size: 11px; }
  .mark { color: var(--vscode-textLink-foreground); font-size: 10px; }
  .method { font-family: var(--vscode-editor-font-family); font-size: 10px; font-weight: 700; width: 42px; flex-shrink: 0; }
  .GET { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green)); }
  .POST { color: var(--vscode-charts-blue, var(--vscode-textLink-foreground)); }
  .PUT, .PATCH { color: var(--vscode-editorWarning-foreground, var(--vscode-charts-orange)); }
  .DELETE { color: var(--vscode-testing-iconFailed, var(--vscode-editorError-foreground)); }
  .twist { width: 12px; height: 12px; flex-shrink: 0; }
  .guides { display: flex; align-self: stretch; flex-shrink: 0; }
  .g { width: 14px; position: relative; }
  .g.v::before, .g.tee::before, .g.elbow::before, .g.tee::after, .g.elbow::after { content: ""; position: absolute; background: var(--vscode-tree-indentGuidesStroke, rgba(128,128,128,0.45)); }
  .g.v::before, .g.tee::before { left: 6px; top: 0; bottom: 0; width: 1px; }
  .g.elbow::before { left: 6px; top: 0; height: 50%; width: 1px; }
  .g.tee::after, .g.elbow::after { left: 6px; top: 50%; width: 8px; height: 1px; }
  .g.first.tee::before { top: 50%; }
  .g.first.elbow::before { display: none; }
  .sub, .meta { min-width: 0; }
  .req.two { align-items: flex-start; }
  .req.two .meta { display: flex; flex-direction: column; }
  .sub { color: var(--vscode-descriptionForeground); font-size: 11px; font-family: var(--vscode-editor-font-family); }
  .empty { padding: 12px 8px; color: var(--vscode-descriptionForeground); }
  .empty button, .menu button { margin-top: 8px; height: 26px; padding: 0 8px; border-radius: 3px; border: 1px solid var(--vscode-panel-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .menu { position: fixed; z-index: 5; min-width: 160px; padding: 4px; background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border)); display: flex; flex-direction: column; }
  .menu button { margin: 0; border: 0; background: transparent; text-align: left; height: 24px; color: var(--vscode-menu-foreground, inherit); }
  .menu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); }
  .menu button.danger { color: var(--vscode-errorForeground, var(--vscode-testing-iconFailed)); }
  @container (max-width: 320px) {
    .rail { display: none; }
    .narrow { display: block; }
  }
</style>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

export class CollectionsSidebarProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private selectedId = "";

  constructor(
    private readonly repo: ExtensionStorageRepository,
    private readonly tree: CollectionsTreeProvider,
  ) {}

  refresh(): void {
    this.postState();
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const nonce = Math.random().toString(36).slice(2);
    webviewView.webview.html = sidebarHtml(nonce, webviewView.webview.cspSource);
    webviewView.webview.onDidReceiveMessage((msg: SidebarMessage) => {
      void this.onMessage(msg);
    });
    this.postState();
  }

  private snapshot(): SideState {
    const collections = this.repo.getCollections().map((col) => this.packCollection(col.id, col.name, Boolean(col.sourceSync)));
    if (!collections.some((c) => c.id === this.selectedId)) {
      this.selectedId = collections[0]?.id ?? "";
    }
    return {
      collections,
      selectedId: this.selectedId,
      envName: this.repo.getActiveEnvironment()?.name ?? "None",
      filter: this.tree.currentFilter,
    };
  }

  private packCollection(id: string, name: string, openapi: boolean): SideCollection {
    const count = this.repo.getRequests(id).length;
    return {
      id,
      name,
      openapi,
      count,
      rootRequests: this.packRequests(id, null),
      folders: this.packFolders(id, null),
    };
  }

  private packFolders(collectionId: string, parentId: string | null): SideFolder[] {
    return this.repo.getFolders(collectionId, parentId).map((folder) => ({
      id: folder.id,
      name: folder.name,
      requests: this.packRequests(collectionId, folder.id),
      children: this.packFolders(collectionId, folder.id),
    }));
  }

  private packRequests(collectionId: string, folderId: string | null): SideRequest[] {
    return this.repo.getRequests(collectionId, folderId).map((req) => ({
      id: req.id,
      name: req.name,
      method: req.method,
    }));
  }

  private postState(): void {
    this.view?.webview.postMessage({ type: "state", state: this.snapshot() });
  }

  private node(kind: string, id: string): CollectionTreeNode | undefined {
    if (kind === "collection") {
      const collection = this.repo.getCollection(id);
      return collection ? { kind: "collection", collection } : undefined;
    }
    if (kind === "folder") {
      const folder = this.repo.getFolder(id);
      return folder ? { kind: "folder", folder } : undefined;
    }
    const request = this.repo.getRequest(id);
    return request ? { kind: "request", request } : undefined;
  }

  private async onMessage(msg: SidebarMessage): Promise<void> {
    if (msg.type === "ready") {
      this.postState();
      return;
    }
    if (msg.type === "select") {
      this.selectedId = msg.id;
      this.postState();
      return;
    }
    if (msg.type === "env") {
      await vscode.commands.executeCommand("tupa-http.environments.focus");
      return;
    }
    if (msg.type === "open") {
      const node = this.node("request", msg.id);
      if (node) await vscode.commands.executeCommand("tupa-http.openRequest", node);
      return;
    }
    if (msg.type === "command") {
      await vscode.commands.executeCommand(msg.command);
      return;
    }
    if (msg.type === "menu") {
      const node = this.node(msg.kind, msg.id);
      const command = MENU_COMMANDS[msg.action];
      if (node && command) await vscode.commands.executeCommand(command, node);
      return;
    }
    if (msg.type === "move") {
      const target = this.node(msg.targetKind, msg.targetId);
      if (!target) return;
      await this.tree.relocate(msg.item, target);
    }
  }
}

const MENU_COMMANDS: Record<string, string> = {
  open: "tupa-http.openRequest",
  openTab: "tupa-http.openRequestInNewTab",
  run: "tupa-http.runRequest",
  runCollection: "tupa-http.runCollection",
  runFolder: "tupa-http.runFolder",
  curl: "tupa-http.copyAsCurl",
  duplicate: "tupa-http.duplicateItem",
  rename: "tupa-http.renameItem",
  delete: "tupa-http.deleteItem",
  newRequest: "tupa-http.newRequestInContainer",
  newFolder: "tupa-http.newFolder",
  settings: "tupa-http.openCollectionSettings",
  export: "tupa-http.exportCollection",
  resync: "tupa-http.resyncOpenApi",
};

type SidebarMessage =
  | { type: "ready" }
  | { type: "select"; id: string }
  | { type: "env" }
  | { type: "open"; id: string }
  | { type: "command"; command: string }
  | { type: "menu"; kind: string; id: string; action: string }
  | { type: "move"; item: DragPayload; targetKind: string; targetId: string };
