<div align="center">

<img src="media/icons/tupa-logo.png" width="144" height="144" alt="Tupã HTTP Logo" />

# Tupã HTTP

**Lightning-fast, local-first HTTP & API client for VS Code and your terminal.**

*Zero mandatory accounts. Zero cloud lock-in. Zero telemetry. 100% open & Git-friendly.*

<p>
  <a href="https://github.com/WeslleyNasRocha/tupa-http/actions/workflows/ci.yml">
    <img src="https://github.com/WeslleyNasRocha/tupa-http/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/WeslleyNasRocha/tupa-http/releases">
    <img src="https://img.shields.io/github/v/release/WeslleyNasRocha/tupa-http?include_prereleases&label=release&color=00B4D8" alt="Release" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-F59E0B.svg" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/VS%20Code-%5E1.90.0-007ACC?logo=visualstudiocode&logoColor=white" alt="VS Code ^1.90.0" />
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript Strict" />
  <img src="https://img.shields.io/badge/Bun-1.4%2B-fbf0df?logo=bun&logoColor=000" alt="Bun" />
  <img src="https://img.shields.io/badge/telemetry-none-10B981" alt="Zero Telemetry" />
</p>

<p>
  <a href="#why-tupã-http">Why Tupã HTTP</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#companion-cli--cicd">Companion CLI</a> ·
  <a href="#git-friendly-workspace-sync">Git Sync</a> ·
  <a href="#scripting--testing">Scripting</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#development">Development</a>
</p>

</div>

---

## Why Tupã HTTP?

Named after **Tupã**, the Tupi-Guarani spirit of thunder and lightning, **Tupã HTTP** brings a complete, fast API workbench right inside VS Code without forcing cloud accounts, bloated Electron windows, or proprietary sync lock-in.

| Principle | What It Means for You |
| --- | --- |
| **Local-First & Private** | All collections, environments, cookies, and history stay on your machine. OAuth tokens and optional AES-256-GCM encryption keys live in VS Code `SecretStorage`. |
| **Git-Native Collaboration** | Toggle `tupaHttp.storage.saveToWorkspace` to store one clean, deterministic JSON file per request in `.tupa-http/`, with automatic `.gitignore` seeding for `local.env.json` and live reload on `git pull`. |
| **Scriptless First, Scriptable When Needed** | Build assertions, variable extractions, and conditional request chains without writing a line of code—or drop into the sandboxed async JavaScript `tupa` API for custom workflows. |
| **Same Engine in Editor & CI** | The standalone `tupa` CLI (`dist/cli.js`) runs the exact same collections, environments, scripts, and assertions headlessly in GitHub Actions, GitLab CI, or your terminal with HTML, JSON, CSV, and JUnit XML reports. |

---

## Features

### HTTP/1.1, HTTP/2 & GraphQL Engine
- **Full Method & URL Control:** `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, plus custom methods (`tupaHttp.customMethods`), relative `baseUrl` inheritance, `:pathParam` extraction & substitution, and bidirectional query parameter sync (preserving duplicates, empty values, and disabled rows).
- **Rich Payload Editors:** JSON & JSONC (automatic comment stripping + formatter), XML, Text, `application/x-www-form-urlencoded`, `multipart/form-data` (local file uploads + per-field `Content-Type`), raw Binary uploads, and a dedicated **GraphQL** split Query + Variables editor.
- **Native Response Viewer:** Color-coded status, timing breakdown, and size metrics; collapsible JSON tree with Expand/Collapse All, search, and JSONPath filtering; XML/HTML (strictly sandboxed iframe), Image, and Binary hex views; `Content-Disposition` save-to-file, Open in Editor, and clickable URLs.
- **Enterprise Networking:** HTTP/2 with ALPN fallback, per-host **mTLS** client certificates (PEM & PFX/PKCS12), VS Code `http.proxy` integration with `excludeProxyHosts` wildcard matching, multi-hop redirect tracking, configurable timeouts, `AbortController` cancellation, gzip/deflate/brotli decompression, and dual-stack `localhost` handling.

### Collections, Environments & Variables
- **Hierarchical Inheritance:** Unlimited nested folders with `Collection → Folder → Request` inheritance for `baseUrl`, `auth`, `headers`, `assertions`, `scripts`, `chainedRequests`, and Markdown **Docs**.
- **Scoped Variables & Interpolation:** `Request > Collection > Local / Active > Global > OS Env` resolution with recursive `{{var}}` expansion, cycle detection, falsy-value safety (`0`, `false`, `""`), `.env` live file linking, secret masking, and optional **AES-256-GCM** at-rest encryption.
- **RFC 6265 Cookie Jar:** Automatic `Set-Cookie` capture, domain/path/Secure/expiry matching, dotted cookie names, per-request `clearCookiesBeforeSend`, and a dedicated **Cookie Manager** panel.

### Automation, Codegen & Ecosystem Interop
- **Zero-Code Assertions & Extractions:** 9 assertion targets (`status`, `responseTime`, `contentLength`, `bodyText`, `jsonQuery`, `xmlQuery`, `header`, `cookie`, `jsonSchema` Draft-07/2019-09), 22 operators, and `Set Variable` extractions (`always`, `ifPresent`, `setNull`).
- **Collection Runner:** Run a single collection, folder, or all collections sequentially (with delay) or in parallel (configurable concurrency), with iterations, CSV/JSON data-driven runs, skip rules, Stop on Fail, live streaming, inline single re-run, and **HTML / JSON / CSV / JUnit XML** report export.
- **Code Snippets & Type Generation:** Instant code snippets across **19 targets** and JSON-to-Type generation across **6 languages**.
- **Seamless Import & Export:** Paste a `curl` command straight into the URL bar (`Ctrl/Cmd+U`), or import/export **Postman v2.0/v2.1**, **OpenAPI 3.0/3.1 & Swagger 2.0** (JSON/YAML + URL re-sync), **Insomnia v4/v5**, **Hoppscotch**, **`.env`**, and native Tupã JSON bundles.

<details>
<summary><strong>Authentication Schemes (8 Supported)</strong></summary>

| Scheme | Capabilities |
| --- | --- |
| **Inherit / None** | Walks `Request → Folder → Collection`; explicit `None` stops inheritance |
| **Basic** | UTF-8 Base64 encoding, empty-password support |
| **Bearer** | Configurable prefix (`Bearer`, `Token`, or empty) |
| **API Key** | Inject into custom Header or Query Parameter |
| **OAuth 2.0** | Authorization Code (+ PKCE `S256`/`plain`), Client Credentials, Password, Implicit, custom Audience/Resource/params, `SecretStorage` token cache, per-environment isolation, automatic refresh |
| **AWS Signature v4** | Canonical Header signing & Presigned Query signing with optional `X-Amz-Security-Token` |
| **HTTP Digest** | RFC 7616 (`MD5`, `MD5-sess`, `SHA-256`, `SHA-256-sess`, `qop=auth`, `qop=auth-int`, legacy RFC 2617) |
| **NTLM** | Full Type 1 → Type 2 → Type 3 NTLMv2 challenge-response handshake |

</details>

<details>
<summary><strong>Code Snippet Targets (19) & JSON-to-Type Languages (6)</strong></summary>

- **HTTP Snippets (19):** `cURL`, `cURL (Windows)`, `HTTPie`, `PowerShell`, `JavaScript (fetch)`, `JavaScript (axios)`, `Node.js (http)`, `Python (requests)`, `Python (http.client)`, `Python (httpx)`, `Go (net/http)`, `C# (HttpClient)`, `Java (HttpClient)`, `PHP (cURL)`, `PHP (Guzzle)`, `Ruby (Net::HTTP)`, `Swift (URLSession)`, `Kotlin (OkHttp)`, `Dart (http)`.
- **JSON-to-Type (6):** `TypeScript`, `Go`, `Rust`, `Swift`, `Kotlin`, `Dart` (nested types, heterogeneous array merging, optional/nullable inference, keyword sanitization).

</details>

<details>
<summary><strong>Dynamic Variables & Value Pipe Filters</strong></summary>

- **Dynamic Variables:** `{{$uuid}}`, `{{$guid}}`, `{{$timestamp}}`, `{{$timestampMs}}`, `{{$isoDate}}` (+ offset modifiers), `{{$date}}`, `{{$randomInt}}`, `{{$randomString}}`, `{{$randomEmail}}`, `{{$randomBool}}`, `{{$randomName}}`, `{{$randomEnum ...}}`, `{{$env.VAR}}`, `{{$requestName}}`, `{{$collectionName}}`.
- **Chained Pipe Filters:** `{{token | trim | btoa}}` — supports `lower`, `upper`, `trim`, `removeSpaces`, `removeQuotes`, `replace`, `substring`, `slice`, `split`, `join`, `format`, `btoa`, `atob`, `urlEncode`, `urlDecode`, `hash`, `hmac`, `parseJson`, `stringify`, `prop`, `first`, `last`, `at`, `length`, `unique`, `map`, `filter`, `abs`, `add`, `subtract`, `multiply`, `readFile`.

</details>

<details>
<summary><strong>Keyboard Shortcuts</strong></summary>

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + Enter` | Send active request |
| `Ctrl/Cmd + S` | Save active request / environment |
| `Ctrl/Cmd + E` | Switch active environment |
| `Ctrl/Cmd + U` | Import cURL command |
| `Ctrl/Cmd + Shift + R` | Re-run last request |

</details>

---

## Quick Start

### Option 1: Install from a Release `.vsix`
1. Download `tupa-http-<version>.vsix` from [Releases](https://github.com/WeslleyNasRocha/tupa-http/releases).
2. Install it into VS Code:
   ```bash
   code --install-extension tupa-http-0.1.0.vsix
   ```
3. Click the **Tupã HTTP** icon in the Activity Bar and hit **New Request**.

### Option 2: Run from Source (Extension Development Host)
```bash
git clone https://github.com/WeslleyNasRocha/tupa-http.git
cd tupa-http
bun install
bun run build
code --extensionDevelopmentPath="$PWD"
```

---

## Companion CLI & CI/CD

Tupã HTTP ships a standalone Node.js CLI (`dist/cli.js` / `tupa`) powered by the exact same core engine—ideal for terminal workflows and CI pipelines.

```bash
# Run a collection against staging and generate CI reports
node dist/cli.js run "Orders API" \
  --env staging \
  --data ./fixtures/orders.csv \
  --iterations 2 \
  --concurrent 4 \
  --report junit,html,json,csv \
  --report-dir ./tupa-reports \
  --redact-secrets

# Run a single folder or request
node dist/cli.js run "Orders API/Checkout" --env prod --stop-on-fail

# Run all collections in .tupa-http/
node dist/cli.js run --all --env ci --var apiVersion=v2

# Execute a one-off cURL command directly
node dist/cli.js curl -X POST https://httpbin.org/post -H "Content-Type: application/json" -d '{"hello":"tupa"}'
```

**Deterministic Exit Codes:**
- `0` — All executed requests and assertions passed
- `1` — One or more requests or assertions failed
- `2` — Invalid CLI arguments, missing collection/environment/file, or configuration error

---

## Git-Friendly Workspace Sync

Enable `"tupaHttp.storage.saveToWorkspace": true` in VS Code settings to store collections in your repository with clean, reviewable diffs (one file per request):

```text
.tupa-http/
├── .gitignore                          # Auto-seeded to ignore local.env.json & history.json
├── collections/
│   └── orders-api_a1b2c3d4/
│       ├── collection.json
│       ├── folders/
│       │   └── checkout_e5f6g7h8.json
│       └── requests/
│           ├── create-order_1a2b3c4d.json
│           └── get-order_5e6f7a8b.json
└── environments/
    ├── global.env.json
    ├── local.env.json                  # Gitignored automatically
    └── staging_9c0d1e2f.env.json       # Supports optional AES-256-GCM encrypted secrets
```

External edits (such as `git pull` or branch switches) are picked up automatically by the workspace `FileSystemWatcher` while ignoring self-writes.

---

## Scripting & Testing

Use declarative assertions in the **Tests** tab for zero-code checks, or write async pre-request and post-response JavaScript using the sandboxed `tupa` runtime:

```js
// Post-response script
tupa.test("returns created order with ID", () => {
  expect(tupa.response.status).to.equal(201);
  const data = tupa.response.json();
  expect(data.id).to.be.a("string");
  tupa.env.set("orderId", data.id, "local");
});

// Render a custom HTML summary in the sandboxed Visualize tab
tupa.visualize(`<h3>Order ${tupa.response.json().id} created</h3>`);
```

---

## Architecture

```mermaid
flowchart TB
  subgraph VSCode["VS Code Extension Host (Node.js · esbuild)"]
    EXT["extension.ts · Commands · TreeViews · Status Bar · FileSystemWatcher"]
    CORE["src/core/ (Pure TypeScript Engine)\nHTTP/1.1 & HTTP/2 · Auth · Variables · Cookies · Assertions\nSandbox Scripting · Runner · Codegen · Interop · Storage"]
    EXT --> CORE
  end

  subgraph Webview["Sandboxed Webviews (React 19 · Vite · CSP Nonce)"]
    UI["RequestPanel · EnvironmentPanel · SettingsPanel\nRunnerPanel · CookiePanel"]
  end

  subgraph CLI["Standalone CLI (dist/cli.js)"]
    TUPA["tupa run / tupa curl · CI Reports"]
  end

  subgraph Disk["Local & Workspace Storage"]
    STORE["globalStorageUri  |  .tupa-http/ (Git-Friendly JSON)"]
  end

  UI <-->|"Typed postMessage RPC (src/shared/protocol.ts)"| EXT
  TUPA --> CORE
  CORE --> STORE
```

> **Security boundary:** Webviews never perform network I/O, touch the filesystem, or evaluate response HTML in the main DOM. All networking, secret decryption, and script sandboxing execute strictly inside the Extension Host behind typed RPC contracts.

---

## Development

**Prerequisites:** [Bun](https://bun.sh) `>= 1.4` and Node.js `>= 20`.

```bash
# Install dependencies
bun install

# Strict TypeScript check (Extension Host + Webviews)
bun run typecheck

# Build dist/extension.js, dist/cli.js, and dist/webview/
bun run build

# Watch mode for extension & CLI
bun run watch

# Run the full unit + live local-server integration test suite
bun test

# Package a standalone .vsix archive
bun run package:vsix
```

For detailed design documentation, see [docs/spec/README.md](docs/spec/README.md).

---

## License

[MIT](LICENSE) © 2026 Tupã HTTP Contributors
