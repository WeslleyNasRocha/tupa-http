# Changelog

All notable changes to **Tupã HTTP (`tupa-http`)** are documented in this file.
Versioning and release notes are managed automatically with [Changesets](https://github.com/changesets/changesets).

## 0.1.1

### Patch Changes

- [`1be8efd`](https://github.com/WeslleyNasRocha/tupa-http/commit/1be8efdf883328fdbe96c0609bf1b8b7d343ba95) Thanks [@WeslleyNasRocha](https://github.com/WeslleyNasRocha)! - Fix OpenAPI import when the server URL uses `{{baseUrl}}`-style variables: the template is now kept as the collection Base URL (resolved from your environment) instead of creating a self-referencing `baseUrl` variable. The import now also warns when the spec has no server/host.

## 0.1.0

### Minor Changes

- Initial public release of **Tupã HTTP** — a fast, local-first HTTP & API client for VS Code and the terminal:
  - **HTTP/1.1, HTTP/2 & GraphQL Engine:** Standard and custom HTTP methods, relative `baseUrl` inheritance, `:pathParam` & bidirectional query param sync, JSON/JSONC (with comment stripping & formatting), XML, Text, Form URL-Encoded, Multipart file uploads, Binary, and a dedicated split GraphQL editor.
  - **Authentication (8 Schemes):** Inherit/None, Basic, Bearer, API Key, OAuth 2.0 (Auth Code + PKCE, Client Credentials, Password, Implicit, `SecretStorage` token cache & auto-refresh), AWS Signature v4 (header & presigned query), HTTP Digest (RFC 7616), and NTLM (Type 1/2/3).
  - **Collections, Environments & Cookies:** Nested folders with hierarchical inheritance, scoped variables with recursive `{{var}}` interpolation, dynamic system variables, chained pipe filters, `.env` live linking, optional AES-256-GCM encrypted secrets, and an RFC 6265 Cookie Jar + Cookie Manager.
  - **Testing, Scripting & Runner:** Zero-code declarative assertions (JSONPath, XML query, JSON Schema Draft-07/2019-09), variable extraction, conditional pre-request chaining, sandboxed async JavaScript `tupa` runtime, and Collection Runner (sequential/parallel, CSV/JSON data-driven runs, HTML/JSON/CSV/JUnit XML reports).
  - **Codegen & Ecosystem Interop:** 19 HTTP code snippet targets, 6-language JSON-to-Type generator, and import/export for cURL (`Ctrl/Cmd+U` & URL paste), Postman v2.0/v2.1, OpenAPI 3.0/3.1 & Swagger 2.0 (JSON/YAML + URL re-sync), Insomnia v4/v5, Hoppscotch, `.env`, and native JSON.
  - **Git-Friendly Storage, Networking & Companion CLI:** Opt-in one-file-per-request `.tupa-http/` workspace storage with live `FileSystemWatcher`, per-host mTLS (PEM/PFX), proxy exclusions, tab restoration, and the standalone `tupa` CLI (`dist/cli.js`).
