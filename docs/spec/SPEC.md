# Tupã HTTP (`tupa-http`) — Functional & Behavioral Specification

This document defines the complete observable behavior of every subsystem in **Tupã HTTP**. All requirements are framed around inputs, outputs, state transitions, and edge cases.

---

## 1. Core HTTP Request & Execution Engine

### 1.1 Supported HTTP Methods
- Built-in standard methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`.
- **Custom Methods:** Users may configure additional comma-separated HTTP method names via `tupaHttp.customMethods` (e.g., `SEARCH,PROPFIND,MKCOL,PURGE`). Custom methods are normalized to uppercase, trimmed, deduplicated, and appended to the method selector dropdown.
- Request bodies may be sent on **any** method (including `GET` and `DELETE`) when explicitly configured by the user.

### 1.2 URL Handling, Path Parameters & Query Parameters
- **Scheme Inference:** If a resolved URL lacks a scheme (e.g., `localhost:3000/api`), the engine defaults to `http://` (unless port is `443`, in which case `https://`).
- **Base URL Prepending:** When a request belongs to a folder or collection with a configured `baseUrl`, `baseUrl` is prepended **only** when the request URL is relative (does not start with `http://`, `https://`, or an interpolated variable that resolves to an absolute URL with scheme). Trailing/leading slashes between `baseUrl` and relative path are normalized cleanly to a single `/`.
- **Path Parameters:** Segments matching `:paramName` in the URL path (excluding port numbers like `:8080` and scheme colons `://`) are automatically detected and displayed in a dedicated **Path Parameters** section in the Query/Params tab.
  - Editing the URL path updates detected path parameters while preserving existing parameter values when names remain unchanged.
  - Path parameter values are URL-path-encoded during request execution unless already percent-encoded.
  - Path parameters must not collide with `{{variable}}` template placeholders.
- **Query Parameters:**
  - Query parameters are bidirectionally synchronized between the URL bar and the Query Parameters key-value table.
  - Each row supports `enabled: boolean`, `name`, and `value`. Disabled parameters are persisted in the saved request model but omitted from the URL and wire request.
  - Duplicate parameter names (e.g., `?tag=a&tag=b`) are preserved in exact row order.
  - Parameters with empty values or trailing `=` (e.g., `?flag=` vs `?flag`) must be preserved accurately without being stripped.
  - Special characters (`+`, `&`, `%`, non-ASCII UTF-8) are encoded safely; users also have an explicit per-row **URL Encode / URL Decode** action in the UI.
  - Drag-and-drop row reordering updates URL parameter order immediately.

### 1.3 Request Headers
- Each header row has `enabled: boolean`, `name`, and `value`, with drag-and-drop ordering.
- **Default Headers:** Configured via `tupaHttp.defaultHeaders` (default: `Accept: */*`, `User-Agent: TupaHTTP/1.0`). Default headers are automatically applied unless disabled or overridden by a collection/folder/request header with the same case-insensitive name.
- **Automatic `Content-Type`:** Controlled by `tupaHttp.autoContentType` (default: `true`). When enabled and no explicit `Content-Type` header is set on the request/folder/collection:
  - `json` -> `application/json`
  - `xml` -> `application/xml`
  - `text` -> `text/plain`
  - `formUrlEncoded` -> `application/x-www-form-urlencoded`
  - `multipart` -> `multipart/form-data; boundary=...` (generated dynamically)
  - `binary` -> `application/octet-stream` (or inferred MIME from filename if desired, fallback `application/octet-stream`)
  - `graphql` -> `application/json`
- **Header Case Preservation:** By default, header casing entered by the user is preserved on the wire (`HTTP/1.1`; note `HTTP/2` requires lowercase header names per RFC 9113).
- **Precedence & Overrides:** When merging headers (Default -> Collection -> Folder(s) outer-to-inner -> Request -> Auth-generated headers -> Pre-request script mutations), matching header names (compared case-insensitively) are overridden by the more specific scope unless multiple headers of the same name are explicitly defined at the same level.
- **Bulk / Raw Edit Mode:** Users can switch between structured key-value rows and a multi-line raw text editor (`Header-Name: Value` per line; lines prefixed with `//` or `#` represent disabled headers so disabled rows round-trip without loss).

### 1.4 Request Body Formats
1. **None:** No request payload is sent.
2. **JSON:**
   - Supports standard JSON and **JSONC** (comments `//` and `/* */` are stripped safely before transmission while preserved in the saved editor content; strings containing `//` such as URLs are never corrupted).
   - Live syntax diagnostics highlight invalid JSON (accounting for unquoted `{{variable}}` placeholders so template tokens do not trigger false errors).
   - One-click **Format / Prettify** (using `tupaHttp.editorIndentSize`) and **Convert JS Object to JSON** (converting unquoted keys / single quotes into strict JSON).
3. **XML:** Text editor with XML syntax highlighting and pretty-format action.
4. **Plain Text:** Raw UTF-8 text body (HTML, CSV, plain text, custom).
5. **Form URL-Encoded (`application/x-www-form-urlencoded`):**
   - Structured key-value table with enable/disable checkboxes and drag-and-drop reorder.
   - Utility action to paste/convert a raw query string (`a=1&b=2`) into structured rows.
   - Properly encodes `&`, `=`, `+`, and UTF-8 bytes per WHATWG `URLSearchParams` rules.
6. **Multipart Form-Data (`multipart/form-data`):**
   - Structured table supporting two row types: **Text Field** and **File Upload** (selecting one or multiple local files via VS Code file picker).
   - Supports optional **per-field `Content-Type`** (e.g., sending a JSON metadata part with `application/json` alongside a binary file part).
   - Relative file paths are resolved against the active workspace folder (supporting WSL/Remote SSH paths cleanly); missing files produce a clear pre-flight error naming the unresolved path.
7. **Binary File:** Uploads raw bytes from a selected local file path directly as the request body.
8. **GraphQL:**
   - Split input area: **Query / Mutation** editor (with GraphQL syntax highlighting and Format action) and **Variables** JSON editor.
   - Serialized on the wire as `{"query": "...", "variables": { ... }}` (omitting `variables` or sending `{}` cleanly when empty, never double-quoting an empty object).
   - Both Query and Variables support `{{variable}}` interpolation.

### 1.5 Protocol, Redirects, Timeouts & Cancellation
- **HTTP Version:** Supports `HTTP/1.1` (default) and `HTTP/2` via `tupaHttp.httpVersion` (with graceful ALPN fallback to HTTP/1.1 if server does not advertise `h2`).
- **Redirects:** Controlled by `tupaHttp.followRedirects` (default: `true`, max 10 redirects with loop detection). Redirect method preservation follows RFC 9110 semantics (`301`/`302`/`303` switch `POST` to `GET`; `307`/`308` preserve method and body). All redirect hops are recorded in the execution log/timeline.
- **Timeouts:** Configurable via `tupaHttp.requestTimeoutMs` (default: `0` = no timeout; collection/request settings may override). Exceeding the timeout aborts the socket and returns a clear timeout error with elapsed duration.
- **Cancellation:** Every in-flight request is backed by an `AbortController`. Clicking **Cancel** immediately aborts the underlying socket/request, resets UI loading state, and marks the run as canceled without throwing an unhandled error.
- **Localhost Resolution:** Handles IPv4/IPv6 dual-stack resolution (`127.0.0.1` and `::1`) cleanly so `localhost` requests do not fail unnecessarily when a local dev server binds only to IPv4 or only to IPv6.

---

## 2. Response Processing & Viewer Semantics

### 2.1 Response Metadata & Timing
Every completed response displays:
- **HTTP Status Code & Reason Phrase** (e.g., `200 OK`, `404 Not Found`), color-coded by class (`2xx` success, `3xx` info/redirect, `4xx` warning, `5xx` error).
- **Duration:** Total round-trip time in milliseconds (formatted as `ms` or `s` when >= 1000ms), plus a timing breakdown tooltip when available (DNS lookup, TCP connect, TLS handshake, TTFB / Waiting, Content Download).
- **Size:** Formatted payload size (`B`, `KB`, `MB`), showing both uncompressed body size and wire transfer size if compressed (`gzip`, `deflate`, `br`, `zstd` automatically decompressed).

### 2.2 Response Body Rendering & Views
- **Automatic Content Detection:** Inspects `Content-Type` header first, falling back to content sniffing (e.g., valid JSON or XML served as `text/plain` is still formatted and highlighted appropriately; vendor types like `application/vnd.api+json` or `application/vnd.custom+xml` are recognized as JSON/XML).
- **Large Numbers in JSON:** Formatting must preserve raw numeric precision for 64-bit integers and floats ending in `.0` where feasible (avoiding silent truncation of large IDs in display).
- **Display Modes:**
  - **Pretty:** Syntax-highlighted, formatted JSON/XML/HTML/CSS/JS/Text with line numbers, code folding, **Expand All / Collapse All** buttons for JSON, and toggleable word wrap.
  - **Raw:** Unformatted raw text bytes as received.
  - **Preview:**
    - `text/html`: Rendered inside a sandboxed preview frame (scripts disabled by default with explicit user toggle if needed, remapped relative assets safely). Remembers user's last choice between Preview and Raw HTML.
    - `image/*` (PNG, JPEG, GIF, WebP, SVG, BMP, ICO): Inline image preview with dimensions and zoom/fit controls.
    - `application/pdf`: Embedded PDF viewer or direct Save/Open action.
    - Audio/Video: Inline HTML5 media player when supported, plus Save action.
    - Binary/Octet-Stream: Displays file metadata, hex/text preview snippet, and prominent **Save to File** button.
  - **Visualize:** Renders custom HTML/table/chart output produced by post-response script `tupa.visualize(html, data)` inside a strictly sandboxed iframe.
- **Response Size Display Limit:** Controlled by `tupaHttp.responseDisplayLimitMb` (default: `2` MB; options `1, 2, 5, 10, 20, 30`).
  - If the response exceeds the display limit, the UI displays a non-blocking banner showing total size with buttons to **Save to File**, **Open in VS Code Editor**, or **Force Render**.
  - **Important Edge Case:** Assertions, variable extractions, and post-response scripts always run against the **complete** in-memory response buffer regardless of the UI display limit.
- **Response Productivity Actions:**
  - **Search & Filter:** In-body text/regex search plus a **JSONPath / Query Filter** bar (e.g., `$.items[*].name`) that filters the displayed JSON live without mutating the stored response.
  - **Clickable URLs:** HTTP/HTTPS URLs inside JSON/text responses can be clicked (e.g., `Cmd/Ctrl+Click`) to open a new Tupã HTTP request tab pre-populated with that URL.
  - **Copy Response:** Copies full response body to clipboard.
  - **Save Response to File:** Opens VS Code Save Dialog, automatically proposing a filename from the `Content-Disposition` header if present, or inferred from URL path + MIME extension.
  - **Open in VS Code Editor:** Opens the formatted response in a native VS Code untitled document with the matching language mode.
  - **Generate Types:** Opens a modal/editor generating strongly typed data structures from a JSON response (Section 10.2).

### 2.3 Response Headers, Cookies & Timeline
- **Headers Tab:** Displays all response headers as a searchable table (preserving duplicate headers such as multiple `Set-Cookie` lines) with copy-value and copy-all actions.
- **Cookies Tab:** Displays parsed `Set-Cookie` entries from the response (Name, Value, Domain, Path, Expires/Max-Age, HttpOnly, Secure, SameSite).
- **Test Results Tab:** Displays declarative assertion results, script `tupa.test()` results, variable assignments made during post-processing, and captured `console.log` / `tupa.log` output.
- **Timeline / Console Tab:** Displays resolved URL, effective request headers, redirect chain, TLS certificate summary (if mTLS), and error diagnostics.

---

## 3. Authentication Subsystem

Every request, folder, and collection has an `auth` configuration. All auth fields support `{{variable}}` interpolation.

### 3.1 Auth Inheritance
- **Inherit (`inherit`):** Default for requests inside folders/collections and nested subfolders. Walks up the hierarchy (`Request -> Parent Folder(s) -> Collection`) until a concrete auth scheme (including explicit `none`) is found.
- **None (`none`):** Explicitly sends no authentication headers (stopping inheritance).

### 3.2 Supported Authentication Schemes
1. **Basic Auth:**
   - Fields: `username`, `password` (masked input with reveal toggle; empty password is valid and encodes `username:`).
   - Behavior: Sets `Authorization: Basic <base64(username:password)>`.
2. **Bearer Token:**
   - Fields: `token` (multi-line textarea to comfortably view JWTs), `prefix` (default: `Bearer`; configurable e.g., `Token`, `JWT`, or empty string for raw token).
   - Behavior: Sets `Authorization: <prefix> <token>` (or `<token>` if prefix is empty).
3. **API Key:**
   - Fields: `key`, `value`, `addTo` (`header` | `query`).
   - Behavior: Injects either header `key: value` or query parameter `key=value`.
4. **OAuth 2.0:**
   - Grant Types:
     - `authorization_code` (with optional **PKCE** S256/plain, `state` supporting dynamic variables, local loopback callback listener or VS Code URI handler).
     - `client_credentials`
     - `password` (Resource Owner Password Credentials, including optional `resource` parameter).
     - `implicit`
   - Configurable Fields: `authUrl`, `tokenUrl`, `callbackUrl`, `clientId`, `clientSecret`, `scope` (omitted when empty), `audience`, `resource`, `origin` (optional `Origin` header for SPA token endpoints), `clientAuth` (`header` Basic vs `body`), `tokenPrefix` (default: `Bearer`), `customParams` (additional query/body params on auth/token calls), `autoRefresh` (boolean).
   - **Token Storage & Per-Environment Isolation:** Generated access/refresh tokens and expiry timestamps are stored locally in VS Code `SecretStorage` (never written into Git-tracked collection JSON files). When `tupaHttp.saveTokenPerEnvironment` is `true`, tokens are keyed by `(authOwnerId, activeEnvironmentId)`.
   - **Auto-Refresh:** Before executing a request, if `autoRefresh` is enabled and the cached token is expired (or within a 30-second skew window), the engine automatically refreshes it via `refresh_token` or re-runs `client_credentials`. Token exchange requests and errors are logged to the Tupã HTTP Output channel for debugging.
5. **AWS Signature v4:**
   - Fields: `accessKey`, `secretKey`, `sessionToken` (optional), `region` (default `us-east-1`), `service` (default `execute-api`), `addAuthTo` (`header` | `query`).
   - Behavior: Computes canonical request, string-to-sign, and HMAC-SHA256 signature over the final resolved URL, headers, and payload hash (`x-amz-date`, `x-amz-content-sha256`, `Authorization`).
6. **Digest Auth:**
   - Fields: `username`, `password`, optional `realm`, `nonce`, `algorithm` (`MD5`, `SHA-256`), `qop`.
   - Behavior: Performs challenge-response handshake on `401 Unauthorized` with `WWW-Authenticate: Digest ...` and retries with computed digest header.
7. **NTLM Auth:**
   - Fields: `username`, `password`, `domain`, `workstation`.
   - Behavior: Performs Type 1 / Type 2 / Type 3 NTLM HTTP negotiation over a keep-alive connection.

---

## 4. Collections, Nested Folders, Inheritance & History

### 4.1 Collections & Nested Folders
- Unlimited collections, unlimited nested folder depth, and unlimited requests per collection.
- Every collection, folder, and request has a stable unique ID (UUIDv4 or ULID) and an explicit numeric `sortOrder` preserved across reloads and Git merges.
- **Operations:** Create, Rename, Duplicate (generating fresh unique IDs for all cloned folders and requests), Move via drag-and-drop, Delete (with confirmation prompt unless `tupaHttp.deleteWithoutPrompt` is `true`), Run (single request, folder, or full collection), Open Settings, Export.
- **Reset Sort Order:** Command `tupa-http.resetSortOrder` normalizes sparse/colliding `sortOrder` values cleanly.

### 4.2 Hierarchical Inheritance
Settings configured on a Collection or Folder propagate downward to descendant Folders and Requests:
1. **Base URL:** Nearest ancestor non-empty `baseUrl` wins; applied only to relative request URLs.
2. **Auth:** Nearest ancestor non-`inherit` auth wins.
3. **Headers:** Merged from Collection -> outer Folder -> inner Folder -> Request (inner overrides outer by case-insensitive header name).
4. **Pre-Request & Post-Response Scripts:** Executed outer-to-inner for Pre-Request (`Collection -> Folder -> Request`) and outer-to-inner or request-first? Standard deterministic order:
   - Pre-Request: `Collection -> Outer Folder -> Inner Folder -> Request`
   - Post-Response Assertions & Scripts: `Request -> Inner Folder -> Outer Folder -> Collection` (with request-level declarative assertions overriding identically targeted ancestor assertions if configured).
5. **Variables:** Collection-level variables apply to all requests within that collection.
6. **Docs:** Collections, folders, and requests each support a Markdown **Docs** field for human-readable endpoint documentation.

### 4.3 Dirty State & Save Semantics
- Requests opened from a Collection track an `isDirty` flag shown as an unsaved dot in the editor header and tab title.
- `tupaHttp.saveRequestOnSend` (default: `true`): When enabled, clicking **Send** persists edits to the collection request automatically. When disabled, users send ad-hoc tweaks without modifying the saved request and save explicitly with `Ctrl/Cmd+S`.
- Renaming a request updates open tab titles immediately and never reverts upon sending.

### 4.4 History (Activity)
- Every ad-hoc request execution is automatically logged to **History** with timestamp, method, resolved/raw URL, status code, duration, and full request snapshot so it can be reopened, re-run, duplicated, or promoted via **Save to Collection**.
- `tupaHttp.history.includeCollectionRuns` (default: `false`): When enabled, requests executed from collections are also recorded in History.
- History retention defaults to the latest 200 entries (configurable via `tupaHttp.history.maxEntries`), with one-click **Clear History**.

---

## 5. Environments, Variables & Interpolation Engine

### 5.1 Environment Types & Scope Precedence
Variables use `{{variableName}}` syntax across URLs, path params, query params, headers, auth fields, request bodies, GraphQL queries/variables, assertion expected values, and pre/post scripts.

When resolving `{{name}}`, lookup follows strict highest-to-lowest priority:

1. **Runtime / Request-Scoped Variables** (set ephemerally during a single execution or via `tupa.env.set(k, v, "request")`)
2. **Iteration Data File Variables** (active row from JSON/CSV during a Collection Runner iteration)
3. **Collection Variables** (defined on the request's parent collection)
4. **Local Environment (`Local`)** — an optional machine-local environment specifically intended to stay untracked in `.gitignore` so developers can override shared team variables with personal credentials/URLs
5. **Active Environment** (the currently selected named environment, e.g., `Development`, `Staging`, `Production`; or a collection-attached default environment if configured)
6. **Linked `.env` File** (if the Active, Local, or Global environment is linked to a `.env` file on disk; inline variables in that environment override keys from its linked `.env` file)
7. **Global Environment (`Global`)** — shared across all collections when enabled
8. **OS System Environment Variables** (opt-in via `{{$env.VAR_NAME}}` or fallback when enabled)

*Note:* A setting `tupaHttp.env.localOverridesActive` (default: `true`) allows toggling whether `Local` overrides `Active` or vice versa.

### 5.2 Interpolation Rules & Edge Cases
- **Multi-Level / Recursive Expansion:** If `baseUrl` is `https://{{host}}/v1` and `host` is `api.example.com`, `{{baseUrl}}/users` resolves to `https://api.example.com/v1/users`. Maximum recursion depth is 10 to prevent infinite cycles (`a -> {{b}}`, `b -> {{a}}` produces a diagnostic warning and leaves the unresolved token intact).
- **Falsy Values:** Values `"0"`, `0`, `false`, and `""` must interpolate cleanly (never treated as missing/undefined).
- **Special Characters:** Values containing `$&`, `$1`, `$$`, or regex metacharacters must be substituted literally without JavaScript `String.prototype.replace` backreference corruption.
- **Unresolved Variables:** Left intact as `{{missingVar}}` in the rendered string and flagged with a warning highlight in the UI and execution log.
- **JSON Data Types:** In JSON bodies, `"count": {{num}}` or `"obj": {{jsonVar}}` substitutes the variable value cleanly; object values from data files or variables are JSON-serialized when appropriate.
- **UI Assistance:**
  - Typing `{{` in URL, headers, params, or body triggers an autocomplete popup listing all in-scope variables (with scope badge and masked preview for secrets) and built-in dynamic variables.
  - Hovering over `{{varName}}` displays a popover with the resolved value (masked if marked secret) and declaring scope.

### 5.3 Built-In Dynamic (System) Variables
Dynamic variables use the `{{$...}}` prefix and evaluate fresh on each request execution:

| Token | Output / Behavior |
| --- | --- |
| `{{$uuid}}` / `{{$guid}}` | RFC 4122 UUID v4 |
| `{{$timestamp}}` | Current Unix timestamp in seconds |
| `{{$timestampMs}}` | Current Unix timestamp in milliseconds |
| `{{$isoDate}}` | Current UTC ISO-8601 timestamp (`YYYY-MM-DDTHH:mm:ss.sssZ`); supports offset modifiers e.g. `{{$isoDate +1d}}`, `{{$isoDate -2h}}` |
| `{{$date 'YYYY-MM-DD'}}` | Formatted date string with optional offset modifiers (`year`, `mon`, `day`, `hour`, `min`, `sec`) |
| `{{$randomInt}}` / `{{$randomInt 1 100}}` | Random integer (default `0..1000`, or inclusive `[min, max]`) |
| `{{$randomString}}` / `{{$randomString 16}}` | Random alphanumeric string of given length |
| `{{$randomEmail}}` | Random syntactically valid email address |
| `{{$randomName}}` | Random full name |
| `{{$randomBool}}` | `"true"` or `"false"` |
| `{{$randomEnum 'a' 'b' 'c'}}` | Random element from provided options (Unicode/emoji safe) |
| `{{$env.NAME}}` | Value of OS environment variable `NAME` |
| `{{$requestName}}` | Current request's display name |
| `{{$collectionName}}` | Parent collection's display name (empty if ad-hoc) |

### 5.4 Value Pipe Filters
Any variable expression supports chained transformation pipes: `{{token | trim | btoa}}` or `{{payload | hmac 'sha256' secretKey}}`.

Built-in filters:
- **String:** `lower`, `upper`, `trim`, `removeSpaces`, `removeQuotes`, `replace(search, repl)`, `substring(start, end)`, `slice(start, end)`, `split(sep)`, `join(sep)`, `format(...)`.
- **Encoding & Crypto:** `btoa` (Base64 encode), `atob` (Base64 decode), `urlEncode`, `urlDecode`, `hash(algo)` (`md5`, `sha1`, `sha256`, `sha512`), `hmac(algo, key)`.
- **Data & Collections:** `parseJson`, `stringify`, `prop(path)`, `first`, `last`, `at(index)`, `length`, `unique`, `map(prop)`, `filter(expr)`.
- **Numeric:** `abs`, `add(n)`, `subtract(n)`, `multiply(n)`.
- **Files:** `readFile` / `readFile('base64')` (reads workspace-relative or absolute file path into request/variable value).

### 5.5 Secret Variables & `.env` Linking
- Any environment variable may be flagged `secret: true`. Secret values are masked (`••••••••`) in tables, tooltips, logs, and reports, with a per-row reveal toggle in the Environment Editor.
- **Optional Local Encryption:** Secret variables in workspace `.tupa-http/` files may optionally be encrypted at rest (`encrypted: true`) using AES-256-GCM with a key stored in VS Code `SecretStorage` or user-provided passphrase, preventing plaintext secret leaks in Git commits.
- **`.env` File Linking:** An environment can link to a local `.env` file (supporting `KEY=VALUE`, quoted values, `#` comments, and nested `${VAR}` expansion). Linked variables reload automatically when the `.env` file changes on disk.
- **Active Environment Selection Persistence:** Controlled by `tupaHttp.activeEnvironmentPersistence`:
  - `workspaceState` (default): Saves active environment selection in VS Code local `workspaceState` so switching environments never creates Git diffs in `.tupa-http/`.
  - `file`: Persists active environment reference in `.tupa-http/tupa.config.json`.

---

## 6. Cookie Jar & Cookie Manager

- **RFC 6265 Compliance:** Automatically stores `Set-Cookie` headers from responses and attaches matching non-expired cookies (`Domain`, `Path`, `Secure`, `Max-Age`/`Expires`) to subsequent requests.
- **Explicit Cookie Header Merging:** If a user manually specifies a `Cookie` header on a request, manual cookie pairs override same-named jar cookies while preserving non-conflicting jar cookies (or replacing completely if cookie jar is disabled per request).
- **Cookie Names with Dots/Special Chars:** Cookie names containing `.` or `-` (e.g., `.AspNetCore.Session`) are handled safely in storage, UI, and assertions.
- **Per-Request Clear Cookies Option:** A checkbox in the Pre-Request tab allows clearing stored cookies for the target host (or all cookies) right before sending.
- **Cookie Manager UI:** Dedicated Webview Panel accessible from the Command Palette (`tupa-http.openCookieManager`) and Sidebar title menu. Lists all stored cookies grouped by domain, supports filtering, inspecting attributes, deleting individual cookies, deleting a domain's cookies, or clearing the entire jar.

---

## 7. Declarative (No-Code) Assertions & Response Extraction

Users can define zero-code test rules and variable extractions in the **Tests** tab on requests, folders, and collections.

### 7.1 Assertion Targets
- `status`: HTTP status code (numeric).
- `responseTime`: Total request duration in milliseconds (numeric).
- `contentLength`: Response body byte size (numeric).
- `bodyText`: Raw response body string.
- `jsonQuery`: Dot/bracket path or JSONPath expression against parsed JSON body (e.g., `$.user.id`, `data.items[0].name`, `items[-1].id` for negative indexing, `items[*].status` for wildcard projection, `items[role=admin].email` for predicate filtering, property names containing hyphens/dots via bracket notation `['x-id']`).
- `xmlQuery`: Converts XML response body (including XML attributes) to a deterministic JSON object and evaluates the same path query syntax.
- `header`: Case-insensitive lookup of response header value (e.g., `content-type`).
- `cookie`: Lookup of parsed response `Set-Cookie` value by name.
- `jsonSchema`: Validates JSON response body against an inline or workspace-referenced JSON Schema (supporting Draft-07 and Draft 2019-09 with standard formats like `email`, `uri`, `date-time`, `uuid`).

### 7.2 Assertion Operators
- Equality & Ordering: `eq` (`==`), `neq` (`!=`), `gt` (`>`), `gte` (`>=`), `lt` (`<`), `lte` (`<=`).
- String & Pattern: `contains`, `notContains`, `startsWith`, `endsWith`, `matchesRegex` (displays regex expression in failure details).
- Type & Existence: `isJson` (`true` / `false`), `isType` (`string`, `number`, `boolean`, `array`, `object`, `null`), `exists`, `notExists`, `isNull`, `notNull`, `isEmail`, `isUrl`.
- Collection: `count` (array length or string length), `includes` (array contains element).
- Expected values support `{{variable}}` interpolation (evaluated at runtime without overwriting the template stored in the test definition).

### 7.3 Declarative Variable Extraction (`Set Variable`)
Alongside assertions, users can add extraction rows that capture values from the response into an environment variable:
- **Source:** `jsonQuery`, `xmlQuery`, `header`, `cookie`, or `bodyText` (optional regex capture group).
- **Target Scope:** `activeEnv`, `localEnv`, `globalEnv`, `collection`, or `request`.
- **Modifiers:**
  - `setIfPresent`: Only updates the variable if the extracted value is non-null/non-empty.
  - `setNull`: Explicitly sets or clears the variable to `null`/empty.
  - Creates the variable automatically in the target environment if it does not yet exist.
  - Preserves falsy extracted values (`0`, `false`, `""`) accurately.

---

## 8. Pre-Request & Post-Response Scripting & Request Chaining

### 8.1 Declarative Request Chaining (Pre-Request Tab)
Before executing a request (or all requests in a folder/collection), users can chain one or more existing saved requests to run in sequence:
- **Conditional Execution:** Each chained request may optionally include a condition comparing an environment variable against a value using operators: `always (*)`, `=`, `!=`, `<`, `<=`, `>`, `>=`, `*=` (contains), `^=` (startsWith), `$=` (endsWith). Example: run `Login` only when `{{authToken}} == ""` or `{{tokenExpiry}} < {{$timestamp}}`.
- **Stop on Failure:** If a chained pre-request fails (network error or failed assertion), execution stops before firing the main request (configurable).
- Variables updated by chained requests are immediately visible to subsequent pre-requests and the main request.

### 8.2 Inline JavaScript Scripting Sandbox
Both **Pre-Request** and **Post-Response** tabs include a JavaScript code editor supporting `async`/`await` top-level execution.

- **Execution Lifecycle:**
  1. Resolve inherited & local Pre-Request scripts (`Collection -> Folder -> Request`).
  2. If any Pre-Request script throws an uncaught error, **abort** the HTTP request and report the script error clearly.
  3. Execute the HTTP request using any mutations made by Pre-Request scripts (updated headers, query params, URL, body, or variables).
  4. Evaluate Declarative Assertions & Variable Extractions.
  5. Execute Post-Response scripts (`Request -> Folder -> Collection`).
- **The `tupa` Runtime API:**
  - `tupa.request`: Read/mutate outgoing request before send:
    - `id`, `name`, `method`, `url`
    - `getHeader(name)`, `setHeader(name, value)`, `removeHeader(name)`
    - `getParam(name)`, `setParam(name, value)`, `removeParam(name)`
    - `body`, `setBody(data)`
  - `tupa.response` (Post-Response only):
    - `status`, `statusText`, `timeMs`, `sizeBytes`
    - `headers`, `getHeader(name)`
    - `cookies`, `getCookie(name)`
    - `text`, `json`, `buffer` (raw `Uint8Array` for binary inspection)
  - `tupa.env`:
    - `activeName`: Current active environment name
    - `get(name)`: Resolves variable using standard precedence
    - `set(name, value, scope?)`: Writes to `"active" | "local" | "global" | "collection" | "request"`
    - `unset(name, scope?)`
    - `interpolate(template)`: Evaluates a string containing `{{vars}}` and `{{$system}}` tokens
  - `tupa.cookies`:
    - `await getAll(url?)`, `await set(url, name, value)`, `await clear(url?, name?)`
  - `tupa.test(name, fnOrBoolean)`: Registers a named pass/fail test result (supports sync/async callbacks and assertion libraries).
  - Global helpers pre-injected: `expect` (Chai-compatible or built-in assertion helper), `assert` (Node `assert`), `atob`, `btoa`, `console.log` / `tupa.log` (captured into Test Results log stream).
  - Flow & Utility helpers:
    - `await tupa.delay(ms)`
    - `await tupa.runRequest(requestIdOrName)` — executes another saved request and returns its `ExecutionResult`
    - `await tupa.retryRequest()` — re-executes the current request (with loop-safety limit, e.g., max 10 retries)
    - `tupa.skipRequest(requestId?)` — skips the current request (in pre-script) or a future request during a Collection Run
    - `await tupa.readFile(relativeOrAbsolutePath, encoding?)`
    - `tupa.visualize(htmlTemplate, data)` — attaches visualization payload rendered in the Response `Visualize` tab
- **Safety & Isolation:** Scripts run inside a dedicated VM context with a configurable execution timeout (default: 30s) and captured stdout/console logs so runaway scripts cannot freeze the Extension Host.

---

## 9. Collection Runner & Reporting

### 9.1 Execution Controls
- Launchable for any **Collection**, any **Folder**, or **All Collections**.
- Multiple independent Collection Runner tabs may be open simultaneously.
- Configuration options:
  - **Request Selection:** Interactive checklist mirroring folder hierarchy, with **Select All / Skip All**, **Skip Folder**, and individual **Skip Request** toggles.
  - **Environment Override:** Run using the active environment or choose a specific environment for the run.
  - **Execution Mode:**
    - **Sequential** (default, deterministic `sortOrder` traversal; supports optional **Delay (ms)** between requests).
    - **Parallel** (configurable **Concurrency** count, e.g., `2..20` simultaneous requests).
  - **Iterations:** Integer >= 1.
  - **Data File (Data-Driven Testing):** Upload/select a `.json` (array of objects, supporting nested objects) or `.csv` (header row defines variable names) file. Each row runs one iteration with row fields bound at Iteration Data scope.
  - **Stop on Fail:** Immediately halts remaining requests/iterations upon the first network error or failed assertion.
- **Live Controls:** Real-time progress counter, live per-request pass/fail badges, **Stop Run** button, and **Re-run Single Request** inline button on any result row.

### 9.2 Reports & Export Formats
- **Summary Metrics:** Total requests, Passed, Failed, Skipped, Total Assertions Passed/Failed, Total Duration.
- **Filtering:** Filter results view by `All`, `Passed`, or `Failed`.
- **Export Formats:**
  1. **HTML Report:** Self-contained single-file HTML report with summary charts, filter dropdown (All / Failed), expandable request/response/assertion/schema-error details, and configurable response body truncation via `tupaHttp.htmlReportResponseLimitKb` (`-1` = failed requests only, `0` = omit bodies, or KB cap e.g. `100`).
  2. **JSON Report:** Structured machine-readable `CollectionRunReport` (with option to redact secret values/API keys).
  3. **CSV Report:** Flat tabular summary (Iteration, Folder, Request Name, Method, URL, Status, Duration ms, Passed Assertions, Failed Assertions, Result).
  4. **JUnit XML Report:** Standard `<testsuites>` / `<testsuite>` / `<testcase>` / `<failure>` format for CI/CD systems (GitHub Actions, GitLab CI, Jenkins, Azure DevOps).

---

## 10. Code Snippet Generator & Type Generator

### 10.1 HTTP Code Snippet Generator
Accessible from the Request Editor (`{}` button) using the currently resolved (or template-preserved, toggleable) request, including auth headers, query params, cookies, GraphQL payloads, and multipart file fields:
- **Shell:** `cURL` (POSIX & Windows), `HTTPie`, `PowerShell (Invoke-RestMethod)`
- **JavaScript / TypeScript:** `fetch`, `axios`, `Node.js fetch`
- **Python:** `requests`, `http.client`, `httpx`
- **Go:** `net/http`
- **C#:** `HttpClient`
- **Java:** `java.net.http.HttpClient`
- **PHP:** `cURL`, `Guzzle`
- **Ruby:** `Net::HTTP`
- **Swift:** `URLSession`
- **Kotlin:** `OkHttp`
- **Dart:** `http`

Includes syntax highlighting, one-click **Copy Snippet**, and **Open in Editor**.

### 10.2 JSON-to-Type Generator
From any valid JSON response body, users can generate strongly typed data definitions for:
- **TypeScript** (`interface` / `type`)
- **Go** (`struct` with `json:"..."` tags)
- **Rust** (`#[derive(Serialize, Deserialize)] struct`)
- **Swift** (`struct ... : Codable`)
- **Kotlin** (`data class`)
- **Dart** (`class` with `fromJson`/`toJson`)

---

## 11. Import & Export Interoperability

### 11.1 Importers
- **cURL Import:**
  - Triggered via Command Palette, `Ctrl/Cmd+U` inside a Tupã panel, or pasting a `curl ...` command into the URL bar.
  - Parses `-X/--request`, `-H/--header`, `-d/--data/--data-raw/--data-binary/--data-urlencode`, `-F/--form`, `-u/--user`, `--ntlm`, `-b/--cookie`, `-L/--location`, `-k/--insecure`, multiline `\` and `^` continuations, ANSI-C `$'...'` quoting, and browser DevTools "Copy as cURL" output.
  - Controlled by `tupaHttp.autoRunImportedCurl` (default: `false`).
- **Postman v2.0 / v2.1:**
  - Collections (preserving nested folders, descriptions, auth & inheritance, query/path params, disabled fields, body modes including files, basic `pm.test` / `pm.environment` script notes).
  - Postman Environments and Global Environments.
- **OpenAPI 3.0 / 3.1 & Swagger 2.0:**
  - Supports `.json`, `.yaml`, `.yml`, and **Import from URL**.
  - Generates collection folders grouped by tags, path/query parameters, `baseUrl` variable from `servers`, sample request bodies from component schemas, and auth definitions.
  - **URL Re-Sync:** Collections imported from an OpenAPI URL store the source URL and allow re-syncing to add new endpoints or update changed schemas while preserving user-added tests where possible.
- **Insomnia (v4 & v5):** Imports workspaces, folders, requests, and environments.
- **Hoppscotch:** Imports Hoppscotch collection JSON exports.
- **`.env` Files:** One-time import into a new/existing environment OR live link to the `.env` file.
- **Native Tupã HTTP JSON:** Single or **bulk multi-file import** of collections and environments (from local files or URL).

### 11.2 Exporters
- **Native Tupã HTTP JSON:** Full fidelity export of collection or environment.
- **Postman Collection v2.1 & Postman Environment JSON:** Preserves folders, descriptions, auth inheritance, variables, and query params.
- **OpenAPI 3.0 (JSON / YAML):** Synthesizes an OpenAPI specification from a Tupã HTTP collection (paths, methods, parameters, headers, example JSON schemas).
- **Environment Export Privacy Option:** Prompts whether to **strip secret variable values** (exporting empty values for `secret: true` entries) before writing the file.

---

## 12. Storage, Git-Friendly Workspace Sync & Multi-Root Workspaces

### 12.1 Storage Modes
1. **Global Storage (Default):** Stored inside VS Code's `context.globalStorageUri` so Tupã HTTP works immediately with or without an open workspace.
2. **Workspace Storage (Git-Friendly, Opt-In):** Enabled via `tupaHttp.storage.saveToWorkspace: true`.
   - Creates `.tupa-http/` at the workspace root (or at `tupaHttp.storage.workspaceRelativePath` if configured).
   - Uses a **one-file-per-request** layout (see `DATA_MODEL.md`) so two teammates editing different endpoints never encounter Git merge conflicts.
   - Supports `tupaHttp.storage.customLocation` (absolute path or `$HOME/...` expansion) for users who share one centralized Git repo across projects.
3. **Multi-Root Workspaces:** When multiple workspace folders are open, `tupaHttp.storage.multiRootWorkspaceName` selects which folder hosts `.tupa-http/`, changeable via command `tupa-http.selectWorkspaceFolder`.

### 12.2 Diff Cleanliness & External Reload
- Configurable JSON formatting indent (`tupaHttp.storage.jsonFileIndentSize`: `2` or `4`, default `2`).
- Deterministic object key ordering and multi-line body representation (`string[]` lines or normalized strings) to make `git diff` human-readable.
- Optional `tupaHttp.storage.freezeModifiedTimestamps` (default: `false`) omits volatile `updatedAt` mutations when content is unchanged or frozen, preventing noisy commits.
- A VS Code `FileSystemWatcher` monitors `.tupa-http/` and automatically reloads Sidebar TreeViews and open Webview panels when files change externally (e.g., after `git pull` or branch switch), ignoring self-originated writes.

---

## 13. Networking, Security, TLS/mTLS & Diagnostics

- **Proxy Support:** Honors VS Code's `http.proxy` and `http.proxyStrictSSL` settings automatically, plus `tupaHttp.network.excludeProxyHosts` (comma-separated hostnames/wildcards bypassing the proxy).
- **TLS Verification:** Configurable via `tupaHttp.network.rejectUnauthorized` (default: `true`); disabling allows testing against self-signed dev servers (including OAuth token calls and optional WSS).
- **Mutual TLS (mTLS) Client Certificates:** Configured via `tupaHttp.network.certificates` (array of `{ host, certPath, keyPath, pfxPath, passphrase }`). Matches hostname (exact or wildcard `*.internal.local`), supports workspace-relative or user-global paths, logs active certificate match/errors to Output channel, and merges user settings when workspace defines none.
- **Diagnostics:**
  - Dedicated VS Code Output Channel (`Tupã HTTP`) with configurable verbosity (`basic` | `verbose`), always masking secrets and authorization credentials unless explicitly in verbose debug mode.
  - `tupa-http.dnsTest` command tests DNS resolution (`dns.lookup` IPv4/IPv6) for `localhost` or a user-supplied hostname to diagnose local connectivity issues.
  - `tupa-http.showDebugInfo` displays extension version, active storage path, collection/environment counts, proxy state, and Node/VS Code version.

---

## 14. Companion CLI & CI/CD Runner (Milestone 4)

A standalone CLI binary (`tupa`) built from the shared `src/core/` package executes requests and collections directly against `.tupa-http/` without requiring VS Code:

- **Commands:**
  - `tupa run <collection|folder|request>` — runs target by ID or name (or `--all` for all collections).
  - `tupa curl <curl args...>` — executes a cURL command with formatted syntax-highlighted output.
- **Flags:**
  - `--dir <path>` (workspace `.tupa-http/` path, auto-discovered upward from CWD)
  - `--env <nameOrId>`
  - `--var key=value` (repeatable variable overrides)
  - `--data <path.json|path.csv>`
  - `--iterations <n>`
  - `--concurrent <n>`
  - `--delay <ms>`
  - `--skip <name1,name2>`
  - `--stop-on-fail`
  - `--report <html,json,csv,junit>` & `--report-dir <path>`
  - `--redact-secrets` (default `true` in CI)
  - `--debug`
- **Exit Codes:** `0` when all executed requests and assertions pass; `1` when any assertion or network error fails; `2` on invalid CLI arguments or missing target collection/request.
