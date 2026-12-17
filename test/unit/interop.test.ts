import { describe, expect, test } from "bun:test";
import {
  createDefaultInheritedSettings,
  createDefaultRequest,
  createEnvironmentVariable,
  createKeyValueItem,
  createMultipartField,
  type Collection,
  type Environment,
  type Folder,
  type HttpRequest,
} from "../../src/shared/models";
import {
  detectImportFormat,
  exportNativeBundle,
  exportNativeBundleJson,
  exportOpenApiSpec,
  exportPostmanCollection,
  exportPostmanEnvironment,
  importDotEnvToEnvironment,
  importHoppscotchExport,
  importInsomniaExport,
  importNativeBundle,
  importOpenApiSpec,
  importPostmanCollection,
  importPostmanEnvironment,
  mergeOpenApiResync,
  NATIVE_BUNDLE_FORMAT,
  parseCurlCommand,
  parseDotEnv,
  parseDotEnvDetailed,
  parseYaml,
  stringifyYaml,
} from "../../src/core/interop";

describe("YAML parser and serializer (yaml.ts)", () => {
  test("parses nested mappings, sequences, same-indent sequences, comments, and scalars", () => {
    const doc = `
---
# Top-level comment
openapi: 3.0.3
info:
  title: "Pet Store: API" # inline comment
  version: '1.0.0'
  enabled: true
  retries: 3
  ratio: 0.75
  empty: null
tags:
- name: pets
  description: Pet endpoints
- name: users
  description: 'User''s endpoints'
paths:
  /pets/{id}:
    get:
      summary: Fetch pet
      parameters:
        - name: id
          in: path
          required: true
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Pet'
links:
  url: https://example.com/docs#section-1
`;
    const parsed = parseYaml(doc) as Record<string, unknown>;
    expect(parsed.openapi).toBe("3.0.3");
    const info = parsed.info as Record<string, unknown>;
    expect(info.title).toBe("Pet Store: API");
    expect(info.version).toBe("1.0.0");
    expect(info.enabled).toBe(true);
    expect(info.retries).toBe(3);
    expect(info.ratio).toBe(0.75);
    expect(info.empty).toBeNull();

    const tags = parsed.tags as Array<Record<string, unknown>>;
    expect(tags).toHaveLength(2);
    expect(tags[0]?.name).toBe("pets");
    expect(tags[1]?.description).toBe("User's endpoints");

    const paths = parsed.paths as Record<string, Record<string, Record<string, unknown>>>;
    const responses = paths["/pets/{id}"]?.get?.responses as Record<string, Record<string, unknown>>;
    expect(responses["200"]?.description).toBe("OK");

    const links = parsed.links as Record<string, unknown>;
    expect(links.url).toBe("https://example.com/docs#section-1");
  });

  test("parses block scalars (|, |-, >), flow collections, anchors, and merge keys", () => {
    const doc = `
defaults: &def
  timeout: 30
  headers: [Accept, Authorization]
service:
  <<: *def
  name: billing
  flowObj: { a: 1, b: "hello, world", nested: [true, false, null] }
  literal: |
    line 1
    line 2
  stripped: |-
    only line
  folded: >-
    first sentence
    second sentence
`;
    const parsed = parseYaml(doc) as Record<string, unknown>;
    const service = parsed.service as Record<string, unknown>;
    expect(service.timeout).toBe(30);
    expect(service.headers).toEqual(["Accept", "Authorization"]);
    expect(service.name).toBe("billing");
    expect(service.flowObj).toEqual({
      a: 1,
      b: "hello, world",
      nested: [true, false, null],
    });
    expect(service.literal).toBe("line 1\nline 2\n");
    expect(service.stripped).toBe("only line");
    expect(service.folded).toBe("first sentence second sentence");
  });

  test("stringifyYaml round-trips complex objects cleanly", () => {
    const original = {
      openapi: "3.0.3",
      info: {
        title: "Demo: Service",
        version: "1.0",
        description: "Line one\nLine two",
      },
      flags: {
        isBool: true,
        boolStr: "true",
        numStr: "200",
        emptyStr: "",
        nothing: null,
        emptyObj: {},
        emptyArr: [],
      },
      items: [
        { name: "alpha", count: 1 },
        { name: "beta", count: 2 },
      ],
    };

    const yamlText = stringifyYaml(original);
    const roundTripped = parseYaml(yamlText);
    expect(roundTripped).toEqual(original);
  });
});

describe("cURL importer (curl.ts)", () => {
  test("parses Chrome DevTools multiline POSIX cURL with ANSI-C $'...' quoting and cookies", () => {
    const cmd = `curl 'https://api.example.com/v1/users/:userId?include=roles&tag=a&tag=b' \\
  -X PATCH \\
  -H 'Content-Type: application/json' \\
  -H 'X-Signature: abc=def==' \\
  -A 'Mozilla/5.0 TestAgent' \\
  -b 'session=xyz123' \\
  -b 'theme=dark' \\
  -L -k -m 15 \\
  --compressed \\
  --data-raw $'{\\n  "name": "Tup\\u00e3",\\n  "bio": "it\\'s great"\\n}'`;

    const req = parseCurlCommand(cmd);
    expect(req.method).toBe("PATCH");
    expect(req.url).toBe("https://api.example.com/v1/users/:userId?include=roles&tag=a&tag=b");
    expect(req.pathParams.map((p) => p.name)).toEqual(["userId"]);
    expect(req.queryParams.map((q) => [q.name, q.value])).toEqual([
      ["include", "roles"],
      ["tag", "a"],
      ["tag", "b"],
    ]);
    expect(req.headers.find((h) => h.name === "X-Signature")?.value).toBe("abc=def==");
    expect(req.headers.find((h) => h.name === "User-Agent")?.value).toBe("Mozilla/5.0 TestAgent");
    expect(req.headers.find((h) => h.name === "Cookie")?.value).toBe("session=xyz123; theme=dark");
    expect(req.options?.followRedirects).toBe(true);
    expect(req.options?.timeoutMs).toBe(15000);
    expect(req.insecure).toBe(true);
    expect(req.body.type).toBe("json");
    if (req.body.type === "json") {
      const parsedBody = JSON.parse(req.body.content) as Record<string, string>;
      expect(parsedBody.name).toBe("Tupã");
      expect(parsedBody.bio).toBe("it's great");
    }
  });

  test("parses Windows CMD multiline ^ cURL from Chrome DevTools", () => {
    const cmd = `curl ^"https://api.example.com/items?foo=1^&bar=2^" ^
  -H ^"content-type: application/json^" ^
  --data-raw ^"^{^\\^"item^\\^":^\\^"book^\\^"^}^"`;

    const req = parseCurlCommand(cmd);
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api.example.com/items?foo=1&bar=2");
    expect(req.queryParams.map((q) => [q.name, q.value])).toEqual([
      ["foo", "1"],
      ["bar", "2"],
    ]);
    expect(req.body.type).toBe("json");
    if (req.body.type === "json") {
      expect(JSON.parse(req.body.content)).toEqual({ item: "book" });
    }
  });

  test("handles -G/--get with -d and --data-urlencode preserving '=' inside values", () => {
    const cmd = `curl -G https://api.example.com/search --data-urlencode "q=a=b+c" -d "page=2"`;
    const req = parseCurlCommand(cmd);
    expect(req.method).toBe("GET");
    expect(req.body).toEqual({ type: "none" });
    expect(req.queryParams.map((q) => [q.name, q.value])).toEqual([
      ["q", "a=b+c"],
      ["page", "2"],
    ]);
    expect(req.url).toBe("https://api.example.com/search?q=a=b+c&page=2");
  });

  test("handles -F/--form multipart fields with @file, ;type=, and '=' inside values", () => {
    const cmd = `curl https://api.example.com/upload \\
      -F 'avatar=@/tmp/photo.png;type=image/png' \\
      -F 'meta={"k":"v=1"};type=application/json' \\
      -F 'note=hello=world'`;

    const req = parseCurlCommand(cmd);
    expect(req.method).toBe("POST");
    expect(req.body.type).toBe("multipart");
    if (req.body.type === "multipart") {
      expect(req.body.fields).toHaveLength(3);
      expect(req.body.fields[0]).toMatchObject({
        kind: "file",
        name: "avatar",
        value: "/tmp/photo.png",
        contentType: "image/png",
      });
      expect(req.body.fields[1]).toMatchObject({
        kind: "text",
        name: "meta",
        value: '{"k":"v=1"}',
        contentType: "application/json",
      });
      expect(req.body.fields[2]).toMatchObject({
        kind: "text",
        name: "note",
        value: "hello=world",
      });
    }
  });

  test("handles -u Basic, --ntlm with domain, and --digest auth", () => {
    const basic = parseCurlCommand("curl -u alice:p@ss:word https://api.example.com/me");
    expect(basic.auth).toEqual({ type: "basic", username: "alice", password: "p@ss:word" });

    const ntlm = parseCurlCommand("curl --ntlm -u 'CORP\\jdoe:secret' https://intranet.local/api");
    expect(ntlm.auth).toEqual({
      type: "ntlm",
      domain: "CORP",
      username: "jdoe",
      password: "secret",
    });

    const digest = parseCurlCommand("curl --digest -u bob:pw https://api.example.com/secure");
    expect(digest.auth).toEqual({ type: "digest", username: "bob", password: "pw" });
  });

  test("auto-detects GraphQL, form-urlencoded, and binary bodies", () => {
    const gql = parseCurlCommand(
      `curl -H 'Content-Type: application/json' -d '{"query":"query GetUser($id: ID!) { user(id: $id) { name } }","variables":{"id":"42"}}' https://api.example.com/graphql`,
    );
    expect(gql.body.type).toBe("graphql");
    if (gql.body.type === "graphql") {
      expect(gql.body.query).toContain("query GetUser");
      expect(JSON.parse(gql.body.variables)).toEqual({ id: "42" });
    }

    const form = parseCurlCommand(
      `curl -d "grant_type=client_credentials" -d "scope=read=all" https://auth.example.com/token`,
    );
    expect(form.body.type).toBe("formUrlEncoded");
    if (form.body.type === "formUrlEncoded") {
      expect(form.body.fields.map((f) => [f.name, f.value])).toEqual([
        ["grant_type", "client_credentials"],
        ["scope", "read=all"],
      ]);
    }

    const bin = parseCurlCommand(
      `curl -X PUT --data-binary '@/var/data/archive.zip' https://storage.example.com/upload`,
    );
    expect(bin.body).toEqual({
      type: "binary",
      filePath: "/var/data/archive.zip",
      fileName: "archive.zip",
    });

    const jsonShorthand = parseCurlCommand(
      `curl --json '{"ok":true}' --header="X-Eq: a=b=c" https://api.example.com/hook`,
    );
    expect(jsonShorthand.method).toBe("POST");
    expect(jsonShorthand.headers.find((h) => h.name === "Content-Type")?.value).toBe(
      "application/json",
    );
    expect(jsonShorthand.headers.find((h) => h.name === "X-Eq")?.value).toBe("a=b=c");
    expect(jsonShorthand.body).toEqual({ type: "json", content: '{"ok":true}' });

    const xml = parseCurlCommand(
      `curl -XPOST -H 'Content-Type: application/xml' -d '<user><id>7</id></user>' https://api.example.com/xml`,
    );
    expect(xml.method).toBe("POST");
    expect(xml.body).toEqual({ type: "xml", content: "<user><id>7</id></user>" });

    const emptyPass = parseCurlCommand("curl -u onlyuser https://api.example.com/check");
    expect(emptyPass.auth).toEqual({ type: "basic", username: "onlyuser", password: "" });
  });
});

describe("Postman importer and exporter (postman.ts)", () => {
  test("imports Postman v2.0 collection with object-shaped auth and string URL", () => {
    const v20 = {
      info: {
        name: "Legacy v2.0 API",
        description: "Legacy docs",
        schema: "https://schema.getpostman.com/json/collection/v2.0.0/collection.json",
      },
      auth: {
        type: "basic",
        basic: { username: "admin", password: "secret" },
      },
      item: [
        {
          name: "Health Check",
          request: "https://legacy.example.com/health?verbose=1",
        },
      ],
    };

    const imported = importPostmanCollection(v20);
    expect(imported.collection.name).toBe("Legacy v2.0 API");
    expect(imported.collection.docs).toBe("Legacy docs");
    expect(imported.collection.settings.auth).toEqual({
      type: "basic",
      username: "admin",
      password: "secret",
    });
    expect(imported.requests).toHaveLength(1);
    expect(imported.requests[0]?.url).toBe("https://legacy.example.com/health?verbose=1");
    expect(imported.requests[0]?.queryParams[0]).toMatchObject({ name: "verbose", value: "1" });
  });

  test("imports and round-trips Postman v2.1 nested folders, auth, bodies, variables, and docs", () => {
    const v21 = {
      info: {
        _postman_id: "col-123",
        name: "Orders API",
        description: { content: "# Orders API\nFull docs", type: "text/markdown" },
        schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      },
      variable: [
        { key: "baseUrl", value: "https://orders.example.com" },
        { key: "apiSecret", value: "top-secret", type: "secret" },
      ],
      auth: {
        type: "bearer",
        bearer: [{ key: "token", value: "{{jwt}}", type: "string" }],
      },
      event: [
        { listen: "prerequest", script: { exec: ["console.log('col pre');"] } },
      ],
      item: [
        {
          name: "Admin",
          description: "Admin operations",
          auth: {
            type: "apikey",
            apikey: [
              { key: "key", value: "X-Admin-Key", type: "string" },
              { key: "value", value: "{{apiSecret}}", type: "string" },
              { key: "in", value: "header", type: "string" },
            ],
          },
          item: [
            {
              name: "Nested Subfolder",
              item: [
                {
                  name: "Get Order",
                  event: [{ listen: "test", script: { exec: ["tupa.test('ok', true);"] } }],
                  request: {
                    method: "POST",
                    description: "Create or fetch order",
                    header: [
                      { key: "X-Trace", value: "123" },
                      { key: "X-Disabled", value: "off", disabled: true },
                    ],
                    url: {
                      raw: "{{baseUrl}}/orders/:orderId?expand=items",
                      host: ["{{baseUrl}}"],
                      path: ["orders", ":orderId"],
                      query: [
                        { key: "expand", value: "items" },
                        { key: "debug", value: "1", disabled: true },
                      ],
                      variable: [{ key: "orderId", value: "ord-99" }],
                    },
                    body: {
                      mode: "graphql",
                      graphql: {
                        query: "query { order { id } }",
                        variables: '{"id": "ord-99"}',
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const imported = importPostmanCollection(v21);
    expect(imported.collection.name).toBe("Orders API");
    expect(imported.collection.docs).toBe("# Orders API\nFull docs");
    expect(imported.collection.variables).toHaveLength(2);
    expect(imported.collection.variables[1]?.secret).toBe(true);
    expect(imported.collection.settings.auth).toEqual({ type: "bearer", token: "{{jwt}}" });
    expect(imported.collection.settings.scripts.preRequestScript).toBe("console.log('col pre');");

    expect(imported.folders).toHaveLength(2);
    const adminFolder = imported.folders.find((f) => f.name === "Admin");
    const subFolder = imported.folders.find((f) => f.name === "Nested Subfolder");
    expect(adminFolder).toBeDefined();
    expect(subFolder).toBeDefined();
    expect(adminFolder?.parentFolderId).toBeNull();
    expect(subFolder?.parentFolderId).toBe(adminFolder!.id);
    expect(adminFolder?.settings.auth).toEqual({
      type: "apiKey",
      key: "X-Admin-Key",
      value: "{{apiSecret}}",
      addTo: "header",
    });

    expect(imported.requests).toHaveLength(1);
    const req = imported.requests[0]!;
    expect(req.folderId).toBe(subFolder!.id);
    expect(req.pathParams[0]).toMatchObject({ name: "orderId", value: "ord-99" });
    expect(req.queryParams).toHaveLength(2);
    expect(req.queryParams[1]?.enabled).toBe(false);
    expect(req.headers[1]?.enabled).toBe(false);
    expect(req.body).toEqual({
      type: "graphql",
      query: "query { order { id } }",
      variables: '{"id": "ord-99"}',
    });
    expect(req.scripts.postResponseScript).toBe("tupa.test('ok', true);");

    // Round-trip export -> re-import
    const exported = exportPostmanCollection(
      imported.collection,
      imported.folders,
      imported.requests,
    );
    expect(exported.info.schema).toBe(
      "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    );
    const reimported = importPostmanCollection(exported as unknown as Record<string, unknown>);
    expect(reimported.collection.name).toBe("Orders API");
    expect(reimported.folders.map((f) => f.name)).toEqual(["Admin", "Nested Subfolder"]);
    expect(reimported.requests[0]?.body).toEqual(req.body);
    expect(reimported.requests[0]?.docs).toBe("Create or fetch order");
  });

  test("imports Postman environments/globals and exports with stripSecrets", () => {
    const pmEnv = {
      id: "env-1",
      name: "Production",
      _postman_variable_scope: "environment",
      values: [
        { key: "host", value: "api.prod.local", enabled: true, type: "default" },
        { key: "apiKey", value: "super-secret-value", enabled: true, type: "secret" },
        { key: "disabledVar", value: "ignored", enabled: false, type: "default" },
      ],
    };

    const env = importPostmanEnvironment(pmEnv);
    expect(env.kind).toBe("named");
    expect(env.variables).toHaveLength(3);
    expect(env.variables[1]).toMatchObject({
      name: "apiKey",
      value: "super-secret-value",
      secret: true,
    });
    expect(env.variables[2]?.enabled).toBe(false);

    const exportedKept = exportPostmanEnvironment(env, { stripSecrets: false });
    expect(exportedKept.values.find((v) => v.key === "apiKey")?.value).toBe("super-secret-value");

    const exportedStripped = exportPostmanEnvironment(env, { stripSecrets: true });
    expect(exportedStripped.values.find((v) => v.key === "apiKey")?.value).toBe("");
    expect(exportedStripped.values.find((v) => v.key === "host")?.value).toBe("api.prod.local");
    // Original env was NOT mutated
    expect(env.variables[1]?.value).toBe("super-secret-value");

    const globals = importPostmanEnvironment({
      name: "My Globals",
      _postman_variable_scope: "globals",
      values: [{ key: "g", value: "1", enabled: true }],
    });
    expect(globals.kind).toBe("global");
  });

  test("round-trips Postman multipart, urlencoded, binary, and OAuth2/AWS/Digest/NTLM auth", () => {
    const col: Collection = {
      schemaVersion: 1,
      id: "col-rt",
      name: "Auth & Body Matrix",
      sortOrder: 0,
      settings: createDefaultInheritedSettings({
        type: "oauth2",
        grantType: "authorization_code",
        authUrl: "https://auth.local/authorize",
        tokenUrl: "https://auth.local/token",
        clientId: "cid",
        clientSecret: "csec",
        scope: "read write",
        usePkce: true,
        pkceMethod: "S256",
        clientAuth: "header",
        tokenPrefix: "Bearer",
      }),
      variables: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const requests: HttpRequest[] = [
      createDefaultRequest({
        collectionId: col.id,
        name: "Multipart Upload",
        sortOrder: 10,
        method: "POST",
        url: "https://api.local/upload",
        auth: {
          type: "awsSigV4",
          accessKey: "AKIA",
          secretKey: "SECRET",
          region: "us-west-2",
          service: "s3",
          addAuthTo: "header",
        },
        body: {
          type: "multipart",
          fields: [
            createMultipartField("file", "doc", "/tmp/report.pdf", true, "application/pdf"),
            createMultipartField("text", "title", "Q4 Report", true),
          ],
        },
      }),
      createDefaultRequest({
        collectionId: col.id,
        name: "Form Submit",
        sortOrder: 20,
        method: "POST",
        url: "https://api.local/form",
        auth: { type: "ntlm", username: "jdoe", password: "pw", domain: "CORP" },
        body: {
          type: "formUrlEncoded",
          fields: [createKeyValueItem("k1", "v1", true)],
        },
      }),
      createDefaultRequest({
        collectionId: col.id,
        name: "Binary Put",
        sortOrder: 30,
        method: "PUT",
        url: "https://api.local/bin",
        auth: { type: "digest", username: "bob", password: "pw", algorithm: "SHA-256" },
        body: { type: "binary", filePath: "/tmp/blob.bin", fileName: "blob.bin" },
      }),
    ];

    const exported = exportPostmanCollection(col, [], requests);
    const reimported = importPostmanCollection(exported as unknown as Record<string, unknown>);
    expect(reimported.collection.settings.auth).toMatchObject({
      type: "oauth2",
      grantType: "authorization_code",
      usePkce: true,
      pkceMethod: "S256",
    });
    expect(reimported.requests[0]?.auth).toMatchObject({ type: "awsSigV4", region: "us-west-2" });
    expect(reimported.requests[0]?.body.type).toBe("multipart");
    expect(reimported.requests[1]?.auth).toMatchObject({ type: "ntlm", domain: "CORP" });
    expect(reimported.requests[1]?.body.type).toBe("formUrlEncoded");
    expect(reimported.requests[2]?.auth).toMatchObject({ type: "digest", algorithm: "SHA-256" });
    expect(reimported.requests[2]?.body).toEqual({
      type: "binary",
      filePath: "/tmp/blob.bin",
      fileName: "blob.bin",
    });
  });
});

describe("OpenAPI & Swagger importer, resync, and exporter (openapi.ts)", () => {
  test("keeps templated server URLs ({{baseUrl}}) as a template instead of a self-referencing variable", () => {
    const spec = `
openapi: 3.0.3
info: { title: T, version: "1" }
servers:
  - url: "{{baseUrl}}/v1"
paths:
  /pets:
    get:
      summary: list
      responses: { "200": { description: ok } }
`;
    const res = importOpenApiSpec(spec);
    expect(res.collection.settings.baseUrl).toBe("{{baseUrl}}/v1");
    expect(res.collection.variables.find((v) => v.name === "baseUrl")).toBeUndefined();
    expect(res.warnings.join(" ")).toContain("{{baseUrl}}");
  });

  test("warns when the spec has no server/host", () => {
    const res = importOpenApiSpec(
      `openapi: 3.0.3\ninfo: { title: T, version: "1" }\npaths:\n  /a:\n    get:\n      responses: { "200": { description: ok } }\n`,
    );
    expect(res.collection.settings.baseUrl).toBe("");
    expect(res.warnings.join(" ")).toContain("No server");
  });

  const sampleOpenApiYaml = `
openapi: 3.0.3
info:
  title: Bookstore API
  version: 2.0.0
  description: Manage books and authors
servers:
  - url: https://{env}.books.example.com/v2
    variables:
      env:
        default: api
tags:
  - name: Books
    description: Book catalog operations
security:
  - bearerAuth: []
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
    apiKeyQuery:
      type: apiKey
      name: api_key
      in: query
  parameters:
    LimitParam:
      name: limit
      in: query
      required: true
      schema:
        type: integer
        default: 25
  schemas:
    Node:
      type: object
      properties:
        title:
          type: string
          example: Clean Code
        pages:
          type: integer
          minimum: 10
        child:
          $ref: '#/components/schemas/Node'
paths:
  /books/{bookId}:
    parameters:
      - name: bookId
        in: path
        required: true
        example: bk-42
        schema:
          type: string
    get:
      summary: Get book by ID
      tags:
        - Books
      parameters:
        - $ref: '#/components/parameters/LimitParam'
        - name: X-Request-Id
          in: header
          required: true
          schema:
            type: string
            format: uuid
      responses:
        '200':
          description: OK
    post:
      summary: Create book
      tags:
        - Books
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Node'
      responses:
        '201':
          description: Created
`;

  test("imports OpenAPI 3.0 YAML with $ref resolution, cycle safety, tags, params, body skeleton, and auth", () => {
    const res = importOpenApiSpec(sampleOpenApiYaml, {
      sourceUrl: "https://api.books.example.com/openapi.yaml",
    });

    expect(res.collection.name).toBe("Bookstore API");
    expect(res.collection.settings.baseUrl).toBe("{{baseUrl}}");
    expect(res.collection.variables.find((v) => v.name === "baseUrl")?.value).toBe(
      "https://api.books.example.com/v2",
    );
    expect(res.collection.settings.auth).toEqual({
      type: "bearer",
      token: "{{bearerToken}}",
      prefix: "Bearer",
    });
    expect(res.collection.sourceSync?.kind).toBe("openapi");
    expect(res.collection.sourceSync?.url).toBe("https://api.books.example.com/openapi.yaml");

    expect(res.folders).toHaveLength(1);
    expect(res.folders[0]?.name).toBe("Books");
    expect(res.folders[0]?.docs).toBe("Book catalog operations");

    expect(res.requests).toHaveLength(2);
    const getBook = res.requests.find((r) => r.method === "GET")!;
    expect(getBook.url).toBe("/books/:bookId");
    expect(getBook.pathParams[0]).toMatchObject({ name: "bookId", value: "bk-42" });
    expect(getBook.queryParams[0]).toMatchObject({ name: "limit", value: "25", enabled: true });
    expect(getBook.headers.find((h) => h.name === "X-Request-Id")).toBeDefined();
    expect(getBook.auth).toEqual({ type: "inherit" });

    const createBook = res.requests.find((r) => r.method === "POST")!;
    expect(createBook.auth).toEqual({ type: "none" });
    expect(createBook.body.type).toBe("json");
    if (createBook.body.type === "json") {
      const payload = JSON.parse(createBook.body.content) as Record<string, unknown>;
      expect(payload.title).toBe("Clean Code");
      expect(payload.pages).toBe(10);
      // Recursive $ref terminated safely
      expect(payload.child).toEqual({});
    }
  });

  test("imports Swagger 2.0 JSON spec with definitions, formData, and securityDefinitions", () => {
    const swagger2 = {
      swagger: "2.0",
      info: { title: "Swagger Petstore", version: "1.0" },
      host: "petstore.example.com",
      basePath: "/api/v1",
      schemes: ["https"],
      securityDefinitions: {
        api_key: { type: "apiKey", name: "X-API-Key", in: "header" },
      },
      security: [{ api_key: [] }],
      definitions: {
        Pet: {
          type: "object",
          properties: {
            name: { type: "string", example: "Rex" },
            email: { type: "string", format: "email" },
          },
        },
      },
      paths: {
        "/pets": {
          post: {
            summary: "Add Pet",
            parameters: [
              { name: "body", in: "body", schema: { $ref: "#/definitions/Pet" } },
            ],
          },
        },
        "/pets/{id}/upload": {
          post: {
            summary: "Upload Photo",
            consumes: ["multipart/form-data"],
            parameters: [
              { name: "id", in: "path", required: true, type: "string" },
              { name: "file", in: "formData", type: "file" },
              { name: "caption", in: "formData", type: "string", default: "cute" },
            ],
          },
        },
      },
    };

    const res = importOpenApiSpec(swagger2);
    expect(res.collection.variables.find((v) => v.name === "baseUrl")?.value).toBe(
      "https://petstore.example.com/api/v1",
    );
    expect(res.collection.settings.auth).toEqual({
      type: "apiKey",
      key: "X-API-Key",
      value: "{{apiKey}}",
      addTo: "header",
    });

    const addPet = res.requests.find((r) => r.name === "Add Pet")!;
    expect(addPet.body.type).toBe("json");
    if (addPet.body.type === "json") {
      expect(JSON.parse(addPet.body.content)).toEqual({
        name: "Rex",
        email: "user@example.com",
      });
    }

    const upload = res.requests.find((r) => r.name === "Upload Photo")!;
    expect(upload.url).toBe("/pets/:id/upload");
    expect(upload.body.type).toBe("multipart");
    if (upload.body.type === "multipart") {
      expect(upload.body.fields[0]).toMatchObject({ kind: "file", name: "file" });
      expect(upload.body.fields[1]).toMatchObject({ kind: "text", name: "caption", value: "cute" });
    }
  });

  test("mergeOpenApiResync preserves user tests, scripts, and custom headers while adding new endpoints", () => {
    const initial = importOpenApiSpec(sampleOpenApiYaml, {
      sourceUrl: "https://api.books.example.com/openapi.yaml",
    });

    // User customizes the GET /books/:bookId request
    const getBook = initial.requests.find((r) => r.method === "GET")!;
    getBook.assertions.push({
      id: "assert-1",
      enabled: true,
      target: "status",
      operator: "eq",
      expected: "200",
    });
    getBook.scripts.postResponseScript = "tupa.test('has title', true);";
    getBook.headers.push(createKeyValueItem("X-User-Custom", "keep-me", true));
    getBook.pathParams[0]!.value = "user-custom-id";

    // Updated OpenAPI spec adds a new DELETE endpoint and a new query param on GET
    const updatedSpec = {
      openapi: "3.0.3",
      info: { title: "Bookstore API", version: "2.1.0", description: "Updated description" },
      servers: [{ url: "https://api.books.example.com/v2" }],
      paths: {
        "/books/{bookId}": {
          get: {
            summary: "Get book by ID (v2.1)",
            tags: ["Books"],
            parameters: [
              { name: "bookId", in: "path", required: true, schema: { type: "string" } },
              { name: "format", in: "query", required: true, schema: { type: "string", default: "full" } },
            ],
          },
          delete: {
            summary: "Delete book",
            tags: ["Admin"],
          },
        },
      },
    };

    initial.collection.settings.baseUrl = "https://old.example";
    const incoming = importOpenApiSpec(updatedSpec);
    const merged = mergeOpenApiResync(
      {
        collection: initial.collection,
        folders: initial.folders,
        requests: initial.requests,
      },
      incoming,
    );

    expect(merged.added).toContain("DELETE /books/:bookId");
    expect(merged.updated).toContain("GET /books/:bookId");
    expect(merged.removed).toContain("POST /books/:bookId");
    expect(merged.folders.map((f) => f.name)).toContain("Admin");
    expect(merged.collection.settings.baseUrl).toBe("{{baseUrl}}");

    const mergedGet = merged.requests.find((r) => r.method === "GET" && r.url === "/books/:bookId")!;
    expect(mergedGet.id).toBe(getBook.id);
    expect(mergedGet.assertions).toHaveLength(1);
    expect(mergedGet.scripts.postResponseScript).toBe("tupa.test('has title', true);");
    expect(mergedGet.headers.find((h) => h.name === "X-User-Custom")?.value).toBe("keep-me");
    expect(mergedGet.pathParams.find((p) => p.name === "bookId")?.value).toBe("user-custom-id");
    expect(mergedGet.queryParams.find((q) => q.name === "format")?.value).toBe("full");
  });

  test("exportOpenApiSpec outputs valid OpenAPI 3.0 in JSON and YAML and round-trips", () => {
    const initial = importOpenApiSpec(sampleOpenApiYaml);
    const jsonOut = exportOpenApiSpec(
      initial.collection,
      initial.folders,
      initial.requests,
      "json",
    );
    const yamlOut = exportOpenApiSpec(
      initial.collection,
      initial.folders,
      initial.requests,
      "yaml",
    );

    const parsedJson = JSON.parse(jsonOut) as Record<string, unknown>;
    expect(parsedJson.openapi).toBe("3.0.3");
    const paths = parsedJson.paths as Record<string, unknown>;
    expect(paths["/books/{bookId}"]).toBeDefined();

    const reimportedFromYaml = importOpenApiSpec(yamlOut);
    expect(reimportedFromYaml.collection.name).toBe("Bookstore API");
    expect(reimportedFromYaml.requests).toHaveLength(2);
    expect(reimportedFromYaml.requests[0]?.url).toBe("/books/:bookId");
  });

  test("imports OpenAPI 3.1 nullable type arrays, allOf, $ref sibling overrides, and OAuth2", () => {
    const oas31 = {
      openapi: "3.1.0",
      info: { title: "Modern 3.1 API", version: "3.1" },
      servers: [{ url: "https://modern.example.com" }],
      components: {
        securitySchemes: {
          oauth: {
            type: "oauth2",
            flows: {
              clientCredentials: {
                tokenUrl: "https://modern.example.com/oauth/token",
                scopes: { "items:write": "Write items" },
              },
            },
          },
        },
        schemas: {
          Base: {
            type: "object",
            properties: {
              id: { type: "string", format: "uuid" },
            },
          },
          Item: {
            allOf: [
              { $ref: "#/components/schemas/Base" },
              {
                type: "object",
                properties: {
                  nickname: { type: ["string", "null"], examples: ["widget"] },
                },
              },
            ],
          },
        },
      },
      security: [{ oauth: ["items:write"] }],
      paths: {
        "/items": {
          post: {
            summary: "Create Item",
            requestBody: {
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/Item" },
                },
              },
            },
          },
        },
      },
    };

    const res = importOpenApiSpec(oas31);
    expect(res.collection.settings.auth).toMatchObject({
      type: "oauth2",
      grantType: "client_credentials",
      tokenUrl: "https://modern.example.com/oauth/token",
      scope: "items:write",
    });
    const req = res.requests[0]!;
    expect(req.body.type).toBe("json");
    if (req.body.type === "json") {
      expect(JSON.parse(req.body.content)).toEqual({
        id: "00000000-0000-4000-8000-000000000000",
        nickname: "widget",
      });
    }
  });
});

describe("Insomnia importer (insomnia.ts)", () => {
  test("imports Insomnia v4 JSON with nested folders, templates, GraphQL, and environments", () => {
    const v4 = {
      _type: "export",
      __export_format: 4,
      resources: [
        { _id: "wrk_1", _type: "workspace", name: "Insomnia Workspace", description: "WS docs" },
        { _id: "fld_1", _type: "request_group", parentId: "wrk_1", name: "Users", metaSortKey: 1 },
        { _id: "fld_2", _type: "request_group", parentId: "fld_1", name: "Profile", metaSortKey: 2 },
        {
          _id: "req_1",
          _type: "request",
          parentId: "fld_2",
          name: "Fetch User",
          method: "POST",
          url: "{{ _.baseUrl }}/graphql",
          headers: [{ name: "X-App", value: "{{ _.appId }}" }],
          authentication: { type: "bearer", token: "{{ _.token }}" },
          body: {
            mimeType: "application/graphql",
            text: JSON.stringify({ query: "query { me { id } }", variables: { active: true } }),
          },
        },
        {
          _id: "env_base",
          _type: "environment",
          parentId: "wrk_1",
          name: "Base Environment",
          data: { baseUrl: "https://api.insomnia.local", nested: { appId: "web-1" } },
        },
        {
          _id: "env_prod",
          _type: "environment",
          parentId: "env_base",
          name: "Prod",
          data: { token: "prod-jwt" },
        },
      ],
    };

    const res = importInsomniaExport(v4);
    expect(res.collections).toHaveLength(1);
    const colEntry = res.collections[0]!;
    expect(colEntry.collection.name).toBe("Insomnia Workspace");
    expect(colEntry.folders).toHaveLength(2);
    expect(colEntry.folders[1]?.parentFolderId).toBe(colEntry.folders[0]?.id);

    const req = colEntry.requests[0]!;
    expect(req.url).toBe("{{baseUrl}}/graphql");
    expect(req.headers[0]?.value).toBe("{{appId}}");
    expect(req.auth).toEqual({ type: "bearer", token: "{{token}}" });
    expect(req.body.type).toBe("graphql");

    expect(res.environments).toHaveLength(2);
    const baseEnv = res.environments.find((e) => e.name === "Base Environment")!;
    expect(baseEnv.variables.find((v) => v.name === "nested.appId")?.value).toBe("web-1");
  });

  test("imports Insomnia v5 YAML collection and environments", () => {
    const v5Yaml = `
type: collection.insomnia.rest/5.0
name: V5 Service
meta:
  description: Insomnia v5 YAML fixture
collection:
  - name: Auth
    children:
      - name: Login
        url: "{{ _.host }}/login"
        method: POST
        headers:
          - name: Content-Type
            value: application/json
        body:
          mimeType: application/json
          text: '{"user":"alice"}'
        scripts:
          afterResponse: "tupa.test('logged in', true);"
environments:
  name: Base
  data:
    host: https://v5.example.com
  subEnvironments:
    - name: Staging
      data:
        host: https://staging.v5.example.com
`;

    const res = importInsomniaExport(v5Yaml);
    expect(res.collections).toHaveLength(1);
    const colEntry = res.collections[0]!;
    expect(colEntry.collection.name).toBe("V5 Service");
    expect(colEntry.folders[0]?.name).toBe("Auth");
    expect(colEntry.requests[0]?.url).toBe("{{host}}/login");
    expect(colEntry.requests[0]?.body).toEqual({
      type: "json",
      content: '{"user":"alice"}',
    });
    expect(colEntry.requests[0]?.scripts.postResponseScript).toBe(
      "tupa.test('logged in', true);",
    );
    expect(res.environments.map((e) => e.name)).toEqual(["Base", "Staging"]);

    const standaloneEnv = importInsomniaExport(
      "type: environment.insomnia.rest/5.0\nname: Standalone V5\ndata:\n  token: xyz\n",
    );
    expect(standaloneEnv.collections).toHaveLength(0);
    expect(standaloneEnv.environments).toHaveLength(1);
    expect(standaloneEnv.environments[0]?.name).toBe("Standalone V5");
    expect(standaloneEnv.environments[0]?.variables[0]).toMatchObject({
      name: "token",
      value: "xyz",
    });
  });
});

describe("Hoppscotch importer (hoppscotch.ts)", () => {
  test("imports Hoppscotch collection with nested folders, <<var>> conversion, and environment", () => {
    const hoppCollection = {
      v: 2,
      name: "Hopp API",
      auth: { authType: "bearer", authActive: true, token: "<<authToken>>" },
      headers: [{ key: "X-Client", value: "hopp", active: true }],
      folders: [
        {
          v: 2,
          name: "Tasks",
          folders: [],
          requests: [
            {
              v: "1",
              name: "Create Task",
              endpoint: "<<baseUrl>>/tasks",
              method: "POST",
              params: [{ key: "priority", value: "high", active: true }],
              headers: [{ key: "Accept", value: "application/json", active: true }],
              auth: { authType: "inherit", authActive: true },
              body: {
                contentType: "application/json",
                body: '{"title":"Ship <<milestone>>"}',
              },
              preRequestScript: "console.log('pre');",
              testScript: "console.log('post');",
            },
          ],
        },
      ],
      requests: [],
    };

    const colRes = importHoppscotchExport(hoppCollection);
    expect(colRes.collections).toHaveLength(1);
    const col = colRes.collections[0]!;
    expect(col.collection.name).toBe("Hopp API");
    expect(col.collection.settings.auth).toEqual({
      type: "bearer",
      token: "{{authToken}}",
      prefix: "Bearer",
    });
    expect(col.folders[0]?.name).toBe("Tasks");
    const req = col.requests[0]!;
    expect(req.url).toBe("{{baseUrl}}/tasks");
    expect(req.body).toEqual({
      type: "json",
      content: '{"title":"Ship {{milestone}}"}',
    });
    expect(req.scripts.preRequestScript).toBe("console.log('pre');");
    expect(req.scripts.postResponseScript).toBe("console.log('post');");

    const hoppEnv = [
      {
        v: 2,
        name: "Dev",
        variables: [
          { key: "baseUrl", initialValue: "http://localhost:4000", currentValue: "http://localhost:5000", secret: false },
          { key: "authToken", initialValue: "", currentValue: "tok-123", secret: true },
        ],
      },
    ];
    const envRes = importHoppscotchExport(hoppEnv);
    expect(envRes.environments).toHaveLength(1);
    expect(envRes.environments[0]?.variables[0]?.value).toBe("http://localhost:5000");
    expect(envRes.environments[0]?.variables[1]).toMatchObject({
      name: "authToken",
      value: "tok-123",
      secret: true,
    });
  });
});

describe(".env parser and importer (dotenv.ts)", () => {
  test("parses comments, export prefix, multiline quotes, nested ${VAR} expansion, and defaults", () => {
    const content = `
# Leading comment
export HOST=api.example.com # inline comment
PORT=8443
BASE_URL="https://\${HOST}:\${PORT}/v1"
ENDPOINT=\${BASE_URL}/users#anchor
FALLBACK=\${MISSING:-default-val}
LITERAL='keep \${HOST} literal
line two'
DOUBLE_MULTI="hello\\nworld
with \${HOST}"
ESCAPED="cost is \\$10 and \\\${HOST}"
`;
    const vars = parseDotEnv(content);
    expect(vars.HOST).toBe("api.example.com");
    expect(vars.PORT).toBe("8443");
    expect(vars.BASE_URL).toBe("https://api.example.com:8443/v1");
    expect(vars.ENDPOINT).toBe("https://api.example.com:8443/v1/users#anchor");
    expect(vars.FALLBACK).toBe("default-val");
    expect(vars.LITERAL).toBe("keep ${HOST} literal\nline two");
    expect(vars.DOUBLE_MULTI).toBe("hello\nworld\nwith api.example.com");
    expect(vars.ESCAPED).toBe("cost is $10 and ${HOST}");

    const hyphen = parseDotEnv("API-KEY=secret\nURL=${API-KEY}\nSELF=${SELF:-http://localhost}");
    expect(hyphen["API-KEY"]).toBe("secret");
    expect(hyphen.URL).toBe("secret");
    expect(hyphen.SELF).toBe("http://localhost");

    // Forward reference + POSIX `:-` vs `-` distinction for empty string
    const posix = parseDotEnv("FWD=${TARGET}\nTARGET=resolved\nEMPTY=\nA=${EMPTY:-fb}\nB=${EMPTY-fb}");
    expect(posix.FWD).toBe("resolved");
    expect(posix.A).toBe("fb");
    expect(posix.B).toBe("");
  });

  test("handles circular ${VAR} references safely without infinite recursion", () => {
    const cyclic = `
A=\${B}
B=\${A}
OK=works
`;
    const detailed = parseDotEnvDetailed(cyclic);
    expect(detailed.values.OK).toBe("works");
    expect(detailed.warnings.some((w) => w.includes("Circular"))).toBe(true);
  });

  test("importDotEnvToEnvironment creates Environment with linkedEnvFilePath", () => {
    const env = importDotEnvToEnvironment("API_KEY=abc\nURL=https://local.test", "Local .env", ".env.local");
    expect(env.name).toBe("Local .env");
    expect(env.linkedEnvFilePath).toBe(".env.local");
    expect(env.variables.map((v) => [v.name, v.value])).toEqual([
      ["API_KEY", "abc"],
      ["URL", "https://local.test"],
    ]);
  });
});

describe("Native Tupã bundle export and import (native.ts)", () => {
  test("exports with stripSecrets, round-trips single and bulk multi-file payloads, and regenerates IDs", () => {
    const col: Collection = {
      schemaVersion: 1,
      id: "col-orig",
      name: "Core API",
      sortOrder: 0,
      settings: createDefaultInheritedSettings({ type: "none" }),
      variables: [
        createEnvironmentVariable("baseUrl", "https://core.local", true, false),
        createEnvironmentVariable("colSecret", "secret-1", true, true),
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const folder: Folder = {
      schemaVersion: 1,
      id: "fld-orig",
      collectionId: col.id,
      parentFolderId: null,
      name: "Auth",
      sortOrder: 10,
      settings: createDefaultInheritedSettings({ type: "inherit" }),
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const req1: HttpRequest = createDefaultRequest({
      id: "req-login",
      collectionId: col.id,
      folderId: folder.id,
      name: "Login",
      method: "POST",
      url: "/login",
    });

    const req2: HttpRequest = createDefaultRequest({
      id: "req-me",
      collectionId: col.id,
      folderId: folder.id,
      name: "Profile",
      method: "GET",
      url: "/me",
      scripts: {
        chainedRequests: [
          {
            id: "chain-1",
            enabled: true,
            targetRequestId: req1.id,
            conditionOperator: "*",
            stopOnFail: true,
          },
        ],
      },
    });

    const env: Environment = {
      schemaVersion: 1,
      id: "env-orig",
      name: "Staging",
      kind: "named",
      sortOrder: 0,
      variables: [
        createEnvironmentVariable("host", "staging.local", true, false),
        createEnvironmentVariable("token", "my-secret-token", true, true),
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const strippedBundle = exportNativeBundle(
      { collection: col, folders: [folder], requests: [req1, req2], environment: env },
      { stripSecrets: true },
    );
    expect(strippedBundle.format).toBe(NATIVE_BUNDLE_FORMAT);
    expect(strippedBundle.environments[0]?.variables[1]?.value).toBe("");
    expect(strippedBundle.collections[0]?.collection.variables[1]?.value).toBe("");
    // Originals remain untouched
    expect(env.variables[1]?.value).toBe("my-secret-token");

    // Bulk multi-file import with ID regeneration
    const bundleJson = exportNativeBundleJson({
      collection: col,
      folders: [folder],
      requests: [req1, req2],
    });
    const standaloneEnvJson = JSON.stringify(env);
    const standaloneReqJson = JSON.stringify(
      createDefaultRequest({ name: "Ad-hoc Ping", url: "https://ping.local" }),
    );

    const bulk = importNativeBundle([bundleJson, standaloneEnvJson, standaloneReqJson], {
      regenerateIds: true,
    });
    expect(bulk.collections).toHaveLength(1);
    expect(bulk.environments).toHaveLength(1);
    expect(bulk.standaloneRequests).toHaveLength(1);

    const importedEntry = bulk.collections[0]!;
    const importedFolder = importedEntry.folders[0]!;
    expect(importedEntry.collection.id).not.toBe(col.id);
    expect(importedFolder.collectionId).toBe(importedEntry.collection.id);
    const importedLogin = importedEntry.requests.find((r) => r.name === "Login")!;
    const importedProfile = importedEntry.requests.find((r) => r.name === "Profile")!;
    expect(importedProfile.folderId).toBe(importedFolder.id);
    // Chained request targetRequestId remapped cleanly to new Login request ID
    expect(importedProfile.scripts.chainedRequests?.[0]?.targetRequestId).toBe(importedLogin.id);
  });
});

describe("Auto-format detector (detectImportFormat)", () => {
  test("detects all supported formats accurately", () => {
    expect(detectImportFormat("curl -X GET https://example.com")).toBe("curl");
    expect(detectImportFormat("$ curl.exe https://example.com")).toBe("curl");
    expect(
      detectImportFormat(
        JSON.stringify({
          info: { name: "C", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
          item: [],
        }),
      ),
    ).toBe("postman-collection");
    expect(
      detectImportFormat(
        JSON.stringify({ name: "Dev", _postman_variable_scope: "environment", values: [] }),
      ),
    ).toBe("postman-environment");
    expect(detectImportFormat(JSON.stringify({ openapi: "3.1.0", info: { title: "A" }, paths: {} }))).toBe(
      "openapi-json",
    );
    expect(detectImportFormat("openapi: 3.0.3\ninfo:\n  title: A\npaths: {}")).toBe("openapi-yaml");
    expect(detectImportFormat('swagger: "2.0"\ninfo:\n  title: Legacy\npaths: {}')).toBe("openapi-yaml");
    expect(detectImportFormat(JSON.stringify({ _type: "export", __export_format: 4, resources: [] }))).toBe(
      "insomnia-v4",
    );
    expect(detectImportFormat("type: collection.insomnia.rest/5.0\nname: Test\ncollection: []")).toBe(
      "insomnia-v5",
    );
    expect(detectImportFormat(JSON.stringify({ v: 2, name: "H", folders: [], requests: [] }))).toBe(
      "hoppscotch-collection",
    );
    expect(detectImportFormat(JSON.stringify({ v: 2, name: "Dev", variables: [] }))).toBe(
      "hoppscotch-environment",
    );
    expect(
      detectImportFormat(
        JSON.stringify({ format: NATIVE_BUNDLE_FORMAT, schemaVersion: 1, collections: [], environments: [] }),
      ),
    ).toBe("tupa-native");
    expect(detectImportFormat("# env file\nAPI_KEY=123\nBASE_URL=https://a.test")).toBe("dotenv");
    expect(detectImportFormat("just some random prose without structure")).toBe("unknown");
  });
});
