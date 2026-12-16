---
"tupa-http": patch
---

Fix OpenAPI import when the server URL uses `{{baseUrl}}`-style variables: the template is now kept as the collection Base URL (resolved from your environment) instead of creating a self-referencing `baseUrl` variable. The import now also warns when the spec has no server/host.
