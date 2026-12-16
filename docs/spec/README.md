# Tupã HTTP (`tupa-http`) — Functional & Architecture Specification

> **Product:** Tupã HTTP (`tupa-http`)  
> **Type:** Open, Local-First HTTP & API Client Extension for VS Code  
> **Specification Version:** 1.0.0  
> **Status:** Authoritative Specification for Implementation

---

## 1. Vision & Product Principles

**Tupã HTTP** is a fast, lightweight, privacy-first HTTP and API testing client built natively for Visual Studio Code and VS Code-compatible editors. Every capability in this specification is designed to be **100% local, unrestricted, and open**—with zero mandatory accounts, zero cloud lock-in, and zero telemetry.

Core design principles:

1. **Local-First & Privacy-First:** All requests, collections, environments, history, and cookies stay on the developer's machine. Team collaboration happens through ordinary Git repositories (`.tupa-http/`), not proprietary hosted backends.
2. **VS Code Native Ergonomics:** Uses standard VS Code Activity Bar containers, TreeViews, Webview Panels, Status Bar items, QuickPicks, and `--vscode-*` theme tokens so the UI adapts seamlessly to every light, dark, and high-contrast theme.
3. **Scriptless First, Scriptable When Needed:** Common workflows—variable interpolation, assertions, response extraction, and request chaining—work through clean declarative UI controls, while an inline JavaScript scripting sandbox handles arbitrary custom logic.
4. **Git-Friendly Persistence:** Workspace storage splits collections into deterministic, indented JSON files (one file per request) with optional local-only environment files so pull requests have clean diffs and minimal merge conflicts.
5. **Fast Startup & Low Overhead:** Lazy activation on view/command invocation, compact bundled assets, and strict TypeScript typing across Extension Host, shared domain models, and Webview UI.

---

## 2. Specification Scope

This directory (`docs/spec/`) is the engineering specification for **Tupã HTTP**:

- **Behavioral Contracts:** Every document defines user workflows, data schemas, RPC messages, edge cases, and acceptance criteria across Extension Host, Core Engine, Webview UI, and CLI.
- **Standards-Based:** Builds on standard public protocols and specifications (HTTP/1.1 RFC 9110–9112, HTTP/2 RFC 9113, RFC 6265 Cookies, OAuth 2.0 RFC 6749/7636, OpenAPI 3.x, JSON Schema, VS Code Extension API).
- **Open & Local-First:** No feature gates, account walls, analytics hooks, or telemetry exist in `tupa-http`.

---

## 3. Target Architecture & Technology Stack

| Layer | Technology Choice | Notes |
| --- | --- | --- |
| **Language** | TypeScript (`strict: true`) | Shared domain types across Extension Host, Webviews, and CLI; `noUncheckedIndexedAccess: true` enabled |
| **Package Manager & Test Runner** | **Bun** (`bun install`, `bun test`, `bun run`) | Fast dependency installation, script execution, and unit/integration testing |
| **Extension Host Bundler** | **esbuild** | Bundles `src/extension/extension.ts` into a single CommonJS entrypoint (`dist/extension.js`) targeting Node 20+ for VS Code Extension Host |
| **Webview UI Framework** | **React 19** + **Vite** | Compiles Webview applications (`src/webview/`) into deterministic static bundles (`dist/webview/`) loaded via `webview.asWebviewUri` with strict CSP nonces |
| **HTTP Transport** | Node.js built-in `http`/`https`/`http2` + `undici` (or clean transport wrapper) | Single, unified HTTP engine supporting HTTP/1.1, HTTP/2, mTLS client certificates, proxies, manual redirect tracking, abort/cancellation, and timing metrics |
| **Persistence** | Local JSON files (atomic temp-file + rename writes) | Default: VS Code `context.globalStorageUri`; Opt-in: `.tupa-http/` inside workspace folder or custom path |
| **Secret Storage** | VS Code `ExtensionContext.secrets` (`SecretStorage`) | Used for OAuth token caches and local encryption keys for secret environment variables |
| **Target VS Code Engine** | `vscode ^1.90.0` | Compatible with VS Code and VS Code-based editors |

### 3.1 Process & Trust Boundaries

```text
+-------------------------------------------------------------------+
| VS Code Extension Host (Node.js runtime, bundled with esbuild)    |
|                                                                   |
|  - Activation, Commands, Menus, Status Bar, TreeDataProviders     |
|  - Storage Engine (Global Storage & .tupa-http/ Workspace Sync)   |
|  - HTTP Transport Engine (TLS, Proxy, Cookies, Auth, Redirects)   |
|  - Variable Interpolation & Filter Pipeline                       |
|  - Declarative Assertion Engine & Script Sandbox Runner           |
|  - Collection Runner Orchestrator & Report Generators             |
|  - Importers / Exporters & Code/Type Generators                   |
+-------------------------------^-----------------------------------+
                                |
           Typed postMessage RPC (src/shared/protocol.ts)
                                |
+-------------------------------v-----------------------------------+
| VS Code Webview Panels (React + Vite, sandboxed iframe + CSP)     |
|                                                                   |
|  - Request / Response Editor Panel                                |
|  - Environment Editor Panel                                       |
|  - Collection / Folder Settings Panel                             |
|  - Collection Runner Panel                                        |
|  - Cookie Manager Panel                                           |
+-------------------------------------------------------------------+
```

**Security rule:** Webviews never perform network requests directly, never touch the filesystem directly, and never evaluate unsanitized response HTML in the main Webview DOM. All I/O, networking, secret decryption, and script execution occur in the Extension Host behind typed message contracts.

---

## 4. Proposed Repository Directory Layout

```text
tupa-http/
├── package.json                    # Extension manifest & Bun scripts
├── tsconfig.json                   # Base TypeScript strict config
├── tsconfig.extension.json         # Extension Host & Core TS config
├── tsconfig.webview.json           # React/Vite Webview TS config
├── esbuild.config.ts               # Extension Host & CLI bundler config
├── vite.config.ts                  # Webview React UI bundler config
├── docs/
│   └── spec/                       # Architecture & functional specification (this directory)
├── media/
│   └── icons/                      # Original Tupã HTTP SVG icons (Activity Bar, badges)
├── src/
│   ├── shared/                     # Zero-Node, pure TypeScript models & message protocol
│   │   ├── models.ts               # Request, Response, Collection, Env, Runner schemas
│   │   ├── protocol.ts             # Typed Webview <-> Host RPC envelopes
│   │   └── constants.ts            # Defaults, HTTP methods, status codes, enums
│   ├── core/                       # Pure business logic (reusable by Extension Host & CLI)
│   │   ├── http/                   # HTTP client, TLS/mTLS, proxy, redirect & timing tracker
│   │   ├── auth/                   # Basic, Bearer, API Key, OAuth2, AWS SigV4, Digest, NTLM
│   │   ├── variables/              # Scope resolution, recursive interpolation, dynamic vars, filters
│   │   ├── cookies/                # RFC 6265 cookie jar & serialization
│   │   ├── assertions/             # Declarative test engine, JSONPath, XML query, JSON Schema
│   │   ├── scripting/              # Pre/post inline script sandbox & `tupa` API runtime
│   │   ├── runner/                 # Collection Runner (sequential/parallel, data files, reports)
│   │   ├── storage/                # Global & `.tupa-http/` repository, atomic I/O, migrations
│   │   ├── codegen/                # HTTP code snippets & JSON-to-Type generators
│   │   └── interop/                # Importers/exporters (cURL, Postman, OpenAPI, Insomnia, .env)
│   ├── extension/                  # VS Code integration layer
│   │   ├── extension.ts            # activate() / deactivate() entrypoints
│   │   ├── commands/               # Command handlers for `tupa-http.*`
│   │   ├── views/                  # TreeDataProviders (Collections, Environments, History)
│   │   ├── panels/                 # WebviewPanel managers & lifecycle/state restoration
│   │   ├── statusBar.ts            # Active environment status bar controller
│   │   ├── settings.ts             # Typed reader/watcher for `tupaHttp.*` configuration
│   │   └── watcher.ts              # FileSystemWatcher for `.tupa-http/` external edits
│   ├── webview/                    # React + Vite frontend
│   │   ├── main.tsx                # Panel router bootstrapping React root by panel type
│   │   ├── hooks/                  # VS Code postMessage RPC hooks, keyboard shortcuts
│   │   ├── styles/                 # Base CSS using `--vscode-*` tokens
│   │   ├── components/             # Reusable tables, code editors, split panes, badges
│   │   └── panels/                 # RequestPanel, EnvironmentPanel, SettingsPanel, RunnerPanel, CookiePanel
│   └── cli/                        # Optional Milestone 4 CLI entrypoint (`tupa`)
│       └── index.ts
└── test/
    ├── unit/                       # Pure core unit tests (`bun test`)
    ├── integration/                # Local mock HTTP server end-to-end execution tests
    └── fixtures/                   # Sample collections, OpenAPI specs, Postman files, CSV/JSON data
```

---

## 5. Specification Index

| Document | Contents |
| --- | --- |
| [README.md](./README.md) | Vision, specification scope, target stack, architecture boundaries, directory layout, and index. |
| [SPEC.md](./SPEC.md) | Complete behavioral specification for every subsystem: HTTP engine, responses, auth, collections, environments, interpolation, cookies, assertions, scripting, runner, codegen, interop, storage, security, and CLI. |
| [UI_UX.md](./UI_UX.md) | Complete VS Code UI/UX specification: Activity Bar, Sidebar TreeViews, Request/Response Editor, Environment Editor, Collection Settings, Runner UI, Cookie Manager, Status Bar, shortcuts, and theme tokens. |
| [DATA_MODEL.md](./DATA_MODEL.md) | Authoritative TypeScript conceptual data schemas, global & `.tupa-http/` disk layouts, serialization rules, and typed Host <-> Webview message protocol. |
| [COMMANDS_AND_SETTINGS.md](./COMMANDS_AND_SETTINGS.md) | Complete VS Code `package.json` contribution spec: `tupa-http.*` commands, views, menus, context keys, keybindings, and `tupaHttp.*` settings. |
| [MILESTONES.md](./MILESTONES.md) | Phased 4-milestone implementation roadmap with explicit scope, deliverables, acceptance criteria, and verification checklists. |

---

## 6. How to Execute Implementation

Implementers should build strictly in milestone order ([MILESTONES.md](./MILESTONES.md)):

1. **Milestone 1 (MVP):** Establish the Bun + esbuild + React/Vite build pipeline, `src/shared` models, core HTTP engine, basic auth, collections/folders/environments/history, global storage, and the primary VS Code UI.
2. **Milestone 2 (Testing & Automation):** Add declarative assertions, variable extraction, pre/post scripting sandbox, Collection Runner with reports, and the RFC 6265 Cookie Jar + Cookie Manager.
3. **Milestone 3 (GraphQL, Codegen & Interop):** Add GraphQL support, code snippet & type generators, cURL/Postman/OpenAPI/Insomnia/Hoppscotch/`.env` importers & exporters, OAuth 2.0, AWS SigV4, Digest, NTLM, Docs, and response visualization.
4. **Milestone 4 (Git Sync, Enterprise Networking & CLI):** Add `.tupa-http/` per-request workspace sync, multi-root workspace support, encrypted secrets, HTTP/2, mTLS certificates, proxy exclusions, conditional request chaining, tab restoration, and the companion `tupa` CLI.
