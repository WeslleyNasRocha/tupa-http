# Tupã HTTP (`tupa-http`) — Delivery Milestones & Verification Roadmap

This document breaks the full **Tupã HTTP** specification into **4 incremental, shippable milestones**. Each milestone is independently buildable, testable, and verifiable before advancing to the next.

---

## Milestone 1 — MVP Core HTTP Client

**Goal:** Deliver a fast, polished, fully usable VS Code HTTP client supporting core HTTP execution, collections/folders with inheritance, environments & variable interpolation, basic auth schemes, history, and local global storage.

### Scope & Deliverables
1. **Project & Build Infrastructure**
   - Initialize Bun + TypeScript (`strict: true`) workspace.
   - `esbuild` pipeline producing `dist/extension.js` (Extension Host CJS bundle).
   - `Vite + React` pipeline producing `dist/webview/` assets loaded with strict VS Code Webview CSP nonces.
   - Original monochrome Activity Bar SVG icon (`media/icons/tupa-activity.svg`) and method badge assets.
2. **Shared Schemas & Message Protocol**
   - `src/shared/models.ts` (Request, Response, Collection, Folder, Environment, HistoryEntry, Settings).
   - `src/shared/protocol.ts` (typed RPC request/response + host event envelopes).
3. **Core HTTP/1.1 Engine (`src/core/http/`)**
   - Standard methods (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`) + `tupaHttp.customMethods`.
   - URL scheme inference, Base URL prepending (relative URLs only), `:pathParam` extraction & substitution, bidirectional Query Param sync (preserving duplicates, empty values, disabled rows, encode/decode).
   - Request Headers: default headers, automatic `Content-Type`, case preservation, hierarchical header merge, Bulk/Raw edit mode.
   - Request Bodies: `none`, `json` (including JSONC comment stripping & formatting), `xml`, `text`, `formUrlEncoded`, `multipart` (text + file uploads + per-field Content-Type), `binary`.
   - Redirect following (with hop tracking), timeout handling, in-flight `AbortController` cancellation, gzip/deflate/brotli decompression, dual-stack `localhost` handling.
4. **Core Auth (`src/core/auth/`)**
   - `inherit`, `none`, `basic` (including empty password), `bearer` (configurable prefix), `apiKey` (header/query).
5. **Environments & Variable Interpolation (`src/core/variables/`)**
   - Global, Local, Active Named, and Collection variables with defined precedence order.
   - Recursive `{{var}}` interpolation (cycle guard, falsy `"0"`/`false`/`""` preservation, literal `$` safety).
   - Core dynamic variables: `{{$uuid}}`/`{{$guid}}`, `{{$timestamp}}`, `{{$timestampMs}}`, `{{$isoDate}}`, `{{$date}}`, `{{$randomInt}}`, `{{$randomString}}`, `{{$randomEmail}}`, `{{$randomBool}}`, `{{$env.VAR}}`.
   - Secret masking in UI/logs.
6. **Local Global Storage & Sidebar TreeViews**
   - Atomic JSON persistence under `context.globalStorageUri`.
   - Activity Bar container `tupa-http` with **Collections**, **Environments**, and **History** TreeViews (create, rename, duplicate, drag-and-drop reorder/move, delete with confirmation, filter/search).
   - Status Bar Active Environment switcher (`tupa-http.changeEnvironment` + `Ctrl/Cmd+E`).
7. **Webview Panels (React + Vite)**
   - **Request / Response Panel:** Top bar with method/URL/`{{var}}` highlight & autocomplete/Send/Cancel/Save/dirty dot, Query/Headers/Auth/Body tabs, Response viewer (status/time/size, Pretty/Raw/Preview for JSON/XML/HTML/Image/Text/Binary, JSON fold expand/collapse, search & JSONPath filter, display limit banner, Copy, Save to File with `Content-Disposition`, Open in VS Code Editor, clickable URLs, Horizontal/Vertical split toggle).
   - **Environment Editor Panel:** Variable CRUD, drag-reorder, secret toggle/reveal, filter, auto-save + `Ctrl/Cmd+S`.
   - **Collection / Folder Settings Panel:** Base URL, Auth, Headers, Variables.

### Acceptance Criteria (Milestone 1)
- [ ] `bun run build` compiles Extension Host (`esbuild`) and Webviews (`vite`) with zero TypeScript or bundler errors.
- [ ] Opening the `Tupã HTTP` Activity Bar reveals Collections, Environments, and History TreeViews without activating on startup.
- [ ] Creating a Collection -> Nested Folder -> Request persists across VS Code reloads and inherits `baseUrl`, `auth`, and `headers` accurately.
- [ ] Sending `GET`, `POST` (JSON/JSONC, form-urlencoded, multipart with file, binary), `PUT`, `PATCH`, `DELETE` against a local test HTTP server returns accurate status, timing, headers, and formatted response body.
- [ ] Variables resolve in exact precedence order (`Collection > Local > Active > Global > OS`), including nested expansion and falsy values (`0`, `false`).
- [ ] Canceling a slow/hanging request aborts cleanly and resets UI state.
- [ ] Switching VS Code themes (Light, Dark, High Contrast) updates all Webview surfaces cleanly with readable contrast.

### Verification Checklist (Milestone 1)
- Unit tests (`bun test`): URL/query sync, path params, header merging, variable interpolation & cycle detection, JSONC stripping, storage atomic read/write.
- Integration tests (`bun test` against local `Bun.serve` / Node `http` test server): all HTTP methods, multipart file upload, redirects, timeout, abort, Basic/Bearer/API Key auth, gzip response decompression.
- Manual VS Code Extension Development Host smoke test (`F5`): end-to-end CRUD in sidebar, request execution, environment switching via Status Bar, save/dirty state, theme check.

---

## Milestone 2 — Testing, Scripting, Collection Runner & Cookie Jar

**Goal:** Turn Tupã HTTP into a complete automated API testing suite with zero-code assertions, sandboxed JS scripting, a full Collection Runner with CI-grade reports, and RFC 6265 cookie management.

### Scope & Deliverables
1. **Declarative Assertions & Variable Extraction (`src/core/assertions/`)**
   - Targets: `status`, `responseTime`, `contentLength`, `bodyText`, `jsonQuery` (dot/bracket, negative indices `[-1]`, wildcards `[*]`, predicates `[k=v]`), `xmlQuery` (XML-to-JSON incl. attributes), `header`, `cookie`, `jsonSchema` (Draft-07 & 2019-09).
   - All operators (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `notContains`, `startsWith`, `endsWith`, `matchesRegex`, `isJson`, `isType`, `exists`, `notExists`, `isNull`, `notNull`, `isEmail`, `isUrl`, `count`, `includes`, `matchesSchema`).
   - Declarative `Set Variable` extractions (`always`, `ifPresent`, `setNull`) writing to chosen scope and live-updating open Environment Editor panels.
   - Hierarchical assertion inheritance (`Collection -> Folder -> Request`) with override semantics.
2. **Pre-Request & Post-Response Scripting Sandbox (`src/core/scripting/`)**
   - Sandboxed async JavaScript execution with timeout guard and captured console logs.
   - Full `tupa` runtime API (`tupa.request`, `tupa.response`, `tupa.env`, `tupa.cookies`, `tupa.test`, global `expect`/`assert`/`atob`/`btoa`, `tupa.delay`, `tupa.runRequest`, `tupa.retryRequest`, `tupa.skipRequest`, `tupa.readFile`, `tupa.visualize`).
   - Pre-request failure aborts main request execution cleanly.
3. **Extended Dynamic Variables & Value Pipe Filters**
   - `{{$randomName}}`, `{{$randomEnum}}`, `{{$requestName}}`, `{{$collectionName}}`, date offset modifiers.
   - Full built-in pipe filter pipeline (`{{val | trim | btoa}}`, `hash`, `hmac`, `urlEncode`, `urlDecode`, `parseJson`, `stringify`, `prop`, `slice`, `split`, `join`, `replace`, `add`/`subtract`/`multiply`, `readFile`).
4. **RFC 6265 Cookie Jar & Cookie Manager (`src/core/cookies/`)**
   - Automatic `Set-Cookie` capture, domain/path/expiry/Secure matching, manual `Cookie` header merging, cookie names with dots, per-request `clearCookiesBeforeSend` toggle.
   - **Cookie Manager Webview Panel:** Grouped by domain, filterable, inspect attributes, delete single/domain/all.
5. **Collection Runner & Report Exporters (`src/core/runner/`)**
   - Run single Collection, Folder, or All Collections; multiple simultaneous runner tabs.
   - Sequential (with delay) and Parallel (configurable concurrency) modes.
   - Iterations, JSON & CSV data-driven variable files, Skip Request / Skip Folder / Skip All, Stop on Fail, live progress streaming, Stop button, inline Re-run single request.
   - Exporters: self-contained **HTML** (with `tupaHttp.htmlReportResponseLimitKb` & failed filter), **JSON**, **CSV**, and **JUnit XML**.

### Acceptance Criteria (Milestone 2)
- [ ] All declarative assertion targets and operators pass unit and live HTTP server tests, including JSON Schema validation errors and XML attribute queries.
- [ ] Variable extractions from JSON/XML/headers/cookies immediately update the target environment and refresh any open Environment Editor tab.
- [ ] Pre-request scripts can mutate headers, query params, body, and variables before transmission; throwing in a pre-request script prevents the HTTP call from firing.
- [ ] Post-response scripts can register `tupa.test()` assertions, call `tupa.retryRequest()`, and render HTML in the `Visualize` tab safely inside a sandboxed iframe.
- [ ] Collection Runner executes a multi-folder collection with CSV data file across 3 iterations in both sequential and parallel modes, honors `Skip Folder` and `Stop on Fail`, and produces valid HTML, JSON, CSV, and JUnit XML reports.
- [ ] Cookies set by `/login` are automatically attached to `/profile`, visible in Cookie Manager, and removable individually or globally.

### Verification Checklist (Milestone 2)
- Unit tests: JSONPath/array filter evaluator, XML-to-JSON query evaluator, JSON Schema validator, pipe filters, RFC 6265 cookie matching, script sandbox timeout & API mutations, HTML/JSON/CSV/JUnit report generators.
- Integration tests: multi-step auth flow (login -> cookie/token extraction -> authenticated request -> assertion pass/fail), data-driven runner test with CSV & JSON fixtures, parallel concurrency test.
- Manual UI check: Tests tab column resizing, Collection Runner live streaming + single re-run + report open in browser, Cookie Manager CRUD.

---

## Milestone 3 — GraphQL, Codegen, Advanced Auth & Ecosystem Interop

**Goal:** Achieve full developer ecosystem compatibility with GraphQL, code/type generation, OAuth 2.0 & enterprise auth schemes, Docs, and seamless import/export with cURL, Postman, OpenAPI, Insomnia, Hoppscotch, and `.env`.

### Scope & Deliverables
1. **First-Class GraphQL Body Editor**
   - Split Query + Variables editor with GraphQL syntax highlighting, query formatting, and clean JSON serialization (`{"query","variables"}`) with variable interpolation.
2. **Code Snippet Generator & JSON-to-Type Generator (`src/core/codegen/`)**
   - HTTP snippet generation for cURL, HTTPie, PowerShell, JS/TS (`fetch`, `axios`, Node), Python (`requests`, `http.client`, `httpx`), Go (`net/http`), C# (`HttpClient`), Java (`HttpClient`), PHP (`cURL`, `Guzzle`), Ruby, Swift, Kotlin, Dart—handling GraphQL, multipart files, and auth.
   - JSON-to-Type generator producing TypeScript, Go, Rust, Swift, Kotlin, and Dart types from response JSON.
3. **Advanced Authentication Schemes**
   - **OAuth 2.0:** Authorization Code (+ PKCE S256/plain + loopback/URI callback), Client Credentials, Password (+ resource), Implicit; custom Origin/Audience/Resource/params; token storage in VS Code `SecretStorage`; per-environment token isolation (`tupaHttp.saveTokenPerEnvironment`); automatic token refresh; Output Channel logging.
   - **AWS Signature v4** (header & query signing with optional session token).
   - **Digest Auth** (MD5 / SHA-256 challenge-response).
   - **NTLM Auth** (Type 1/2/3 handshake).
4. **Importers & Exporters (`src/core/interop/`)**
   - **Import:** cURL (including DevTools multiline/quoting + `Ctrl/Cmd+U` + URL paste + optional auto-run), Postman v2.0/v2.1 Collections & Environments/Globals, OpenAPI 3.0/3.1 & Swagger 2.0 (JSON/YAML/URL + URL re-sync), Insomnia v4/v5, Hoppscotch, `.env` import & live `.env` file linking (with nested `${VAR}` expansion and auto-reload), bulk multi-file native JSON import.
   - **Export:** Native Tupã JSON, Postman v2.1 Collection & Environment, OpenAPI 3.0 (JSON/YAML), and Environment export with strip-secrets option.
5. **Documentation Tab**
   - Markdown editor + sanitized rendered preview on Requests, Folders, and Collections, preserved across native and Postman import/export.

### Acceptance Criteria (Milestone 3)
- [ ] GraphQL requests format cleanly, interpolate variables in both query and JSON variables, and generate valid cURL/JS/Python code snippets.
- [ ] Importing complex real-world fixtures (Chrome cURL, Postman v2.1 nested collection with auth, OpenAPI 3.0 YAML spec, Insomnia v5 export, `.env` file with nested refs) produces valid runnable Tupã HTTP collections and environments without data loss.
- [ ] Exporting a collection to Postman v2.1 and OpenAPI 3.0 produces schema-valid output; exporting an environment with "Strip Secrets" selected blanks all `secret: true` values.
- [ ] OAuth 2.0 Client Credentials and Auth Code + PKCE flows store tokens exclusively in `SecretStorage`, auto-refresh expired tokens, and isolate tokens per environment when enabled.
- [ ] AWS SigV4 produces canonical signatures matching standard AWS test vectors.
- [ ] Code Snippet drawer and JSON-to-Type modal produce syntactically valid code for all supported target languages.

### Verification Checklist (Milestone 3)
- Unit tests: cURL parser edge cases (multiline, `$'...'`, `--ntlm`, `-F` files, `=` inside values), Postman/OpenAPI/Insomnia/Hoppscotch round-trip fixtures, AWS SigV4 official test vectors, Digest auth RFC test vectors, codegen snapshots, JSON-to-Type snapshots.
- Integration tests: mock OAuth2 token + refresh server, mock GraphQL endpoint, mock OpenAPI URL re-sync endpoint.
- Manual UI check: `Ctrl/Cmd+U` cURL import, Code Snippet drawer copy, Generate Types on JSON response, Markdown Docs preview XSS safety check.

---

## Milestone 4 — Git-Friendly `.tupa-http/` Sync, Advanced Networking & Companion CLI

**Goal:** Deliver team-ready Git workflow storage, enterprise TLS/proxy/chaining capabilities, workspace polish, and a standalone CLI runner sharing the exact same data format for terminal and CI/CD pipelines.

### Scope & Deliverables
1. **Git-Friendly `.tupa-http/` Workspace Storage & File Watcher**
   - Opt-in `tupaHttp.storage.saveToWorkspace` creating `.tupa-http/` with one-file-per-request layout, slug + shortId naming, seeded `.gitignore` for `local.env.json`, configurable `workspaceRelativePath`, `customLocation` (`$HOME` expansion), `jsonFileIndentSize`, and `freezeModifiedTimestamps`.
   - Multi-root workspace support (`tupaHttp.storage.multiRootWorkspaceName` + `tupa-http.selectWorkspaceFolder`).
   - `FileSystemWatcher` auto-reloading Sidebar TreeViews and open Webview panels on external Git edits while ignoring self-writes.
   - Active environment selection persisted in `workspaceState` by default to prevent noisy Git diffs.
2. **Optional At-Rest Secret Variable Encryption**
   - AES-256-GCM encryption for `secret: true, encrypted: true` environment variables backed by VS Code `SecretStorage` or user passphrase so workspace environment files can be committed safely.
3. **Advanced Networking & Diagnostics**
   - HTTP/2 (`tupaHttp.httpVersion: "HTTP/2"`) with ALPN fallback.
   - Per-host mTLS client certificates (`tupaHttp.network.certificates`: PEM cert/key and PFX/PKCS12 with passphrase, workspace/user fallback merge, Output channel audit log).
   - VS Code `http.proxy` integration + `tupaHttp.network.excludeProxyHosts` wildcard matching + `tupaHttp.network.rejectUnauthorized`.
   - `tupa-http.dnsTest` and `tupa-http.showDebugInfo` diagnostic commands.
4. **Declarative Conditional Request Chaining**
   - Ordered pre-request chains at Request, Folder, and Collection levels with condition operators (`*, =, !=, <, <=, >, >=, *=, ^=, $=`) and `stopOnFail`.
5. **Editor Lifecycle Polish**
   - `WebviewPanelSerializer` for `tupaHttp.restoreTabs` across VS Code reloads.
   - Verified compatibility with VS Code Floating Editor Windows.
6. **Companion `tupa` CLI Runner (`src/cli/`)**
   - Standalone CLI built from `src/core/` via Bun/esbuild supporting `tupa run` (request, folder, collection, `--all`), `tupa curl`, `--env`, `--var`, `--data`, `--iterations`, `--concurrent`, `--delay`, `--skip`, `--stop-on-fail`, `--report html,json,csv,junit`, `--redact-secrets`, `--debug`, and deterministic exit codes (`0`/`1`/`2`).

### Acceptance Criteria (Milestone 4)
- [ ] Enabling `saveToWorkspace` writes clean, deterministic one-file-per-request JSON inside `.tupa-http/`; editing one request touches only its single file and does not modify `local.env.json` or active env config.
- [ ] External edits to `.tupa-http/` files (e.g., simulated `git pull`) refresh the Sidebar and open Request/Environment panels within 500ms without losing unrelated state.
- [ ] Requests against a local TLS server requiring client certificates (mTLS) succeed with configured PEM and PFX certs and fail with a clear diagnostic error when certs are missing/invalid.
- [ ] Requests through a local HTTP proxy honor `http.proxy` and bypass it for hosts listed in `excludeProxyHosts`.
- [ ] Conditional pre-request chaining runs a login request only when `{{token}} == ""`, skips it when already populated, and aborts the main request if `stopOnFail` triggers.
- [ ] Running `tupa run "My Collection" --env staging --report junit,html` executes headlessly outside VS Code, generates valid reports, redacts secrets, and exits with `0` on pass and `1` on assertion failure.

### Verification Checklist (Milestone 4)
- Unit tests: `.tupa-http/` serializer/deserializer determinism, AES-256-GCM secret round-trip, proxy host exclusion matcher, chain condition evaluator, CLI argument parser.
- Integration tests: local HTTPS+mTLS server test, HTTP/2 server test, local proxy server test, file-watcher reload test, CLI subprocess end-to-end tests verifying stdout, report files, and exit codes.
- Final release check: VSIX packaging test (`vsce package`), clean install in fresh VS Code profile, full regression pass across Milestones 1–4.
