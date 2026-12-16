import { describe, expect, it } from "bun:test";
import {
  CODEGEN_TARGETS,
  TYPEGEN_LANGUAGES,
  generateCodeSnippet,
  generateTypesFromJson,
  getCodegenTarget,
  getTypeGenLanguage,
  type CodegenTargetId,
  type TypeGenLanguageId,
} from "../../src/core/codegen";
import {
  createDefaultRequest,
  createKeyValueItem,
  createMultipartField,
} from "../../src/shared/models";

const REQUIRED_SNIPPET_TARGETS: readonly CodegenTargetId[] = [
  "curl",
  "httpie",
  "powershell",
  "js-fetch",
  "js-axios",
  "node-http",
  "python-requests",
  "python-http-client",
  "python-httpx",
  "go-http",
  "csharp-httpclient",
  "java-httpclient",
  "php-curl",
  "php-guzzle",
  "ruby-net-http",
  "swift-urlsession",
  "kotlin-okhttp",
  "dart-http",
];

const ALL_TYPEGEN_LANGUAGES: readonly TypeGenLanguageId[] = [
  "typescript",
  "go",
  "rust",
  "swift",
  "kotlin",
  "dart",
];

describe("Code Snippet Generator", () => {
  it("exposes metadata for all required codegen targets with unique IDs", () => {
    expect(CODEGEN_TARGETS.length).toBeGreaterThanOrEqual(18);
    const ids = CODEGEN_TARGETS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const targetId of REQUIRED_SNIPPET_TARGETS) {
      const meta = getCodegenTarget(targetId);
      expect(meta).toBeDefined();
      expect(meta?.id).toBe(targetId);
      expect(meta?.label.length).toBeGreaterThan(0);
      expect(meta?.editorLanguageId.length).toBeGreaterThan(0);
    }
  });

  it("generates valid GET snippets with query params, path params, baseUrl, and headers across all targets", () => {
    const req = createDefaultRequest({
      method: "GET",
      url: "/users/:userId/orders",
      pathParams: [createKeyValueItem("userId", "42", true)],
      queryParams: [
        createKeyValueItem("status", "open", true),
        createKeyValueItem("tag", "urgent", true),
        createKeyValueItem("tag", "vip", true),
        createKeyValueItem("debug", "true", false),
      ],
      headers: [
        createKeyValueItem("Accept", "application/json", true),
        createKeyValueItem("X-Disabled", "skip-me", false),
      ],
    });

    for (const target of CODEGEN_TARGETS) {
      const code = generateCodeSnippet(req, target.id, {
        baseUrl: "https://api.example.com/v1/",
        inheritedHeaders: [{ name: "X-Client", value: "tupa" }],
      });

      expect(code.length).toBeGreaterThan(20);
      expect(code).toContain("/v1/users/42/orders?status=open&tag=urgent&tag=vip");
      expect(code).not.toContain("debug=true");
      expect(code).not.toContain("X-Disabled");
      expect(code).toContain("Accept");
      expect(code).toContain("application/json");
      expect(code).toContain("X-Client");
    }
  });

  it("handles Basic, Bearer (default/custom/empty prefix), API Key (header & query), and inherited auth", () => {
    // Basic Auth (including empty password)
    const basicReq = createDefaultRequest({
      method: "GET",
      url: "https://api.example.com/private",
      auth: { type: "basic", username: "admin", password: "" },
    });
    const expectedBasic = Buffer.from("admin:", "utf8").toString("base64");
    const curlBasic = generateCodeSnippet(basicReq, "curl");
    expect(curlBasic).toContain(`Authorization: Basic ${expectedBasic}`);

    // Bearer Auth with default prefix
    const bearerReq = createDefaultRequest({
      method: "GET",
      url: "https://api.example.com/me",
      auth: { type: "bearer", token: "jwt-token-123" },
    });
    expect(generateCodeSnippet(bearerReq, "js-fetch")).toContain("Bearer jwt-token-123");
    expect(generateCodeSnippet(bearerReq, "python-requests")).toContain("Bearer jwt-token-123");

    // Bearer Auth with custom empty prefix
    const rawTokenReq = createDefaultRequest({
      method: "GET",
      url: "https://api.example.com/me",
      auth: { type: "bearer", token: "raw-secret", prefix: "" },
    });
    const curlRaw = generateCodeSnippet(rawTokenReq, "curl");
    expect(curlRaw).toContain("Authorization: raw-secret");
    expect(curlRaw).not.toContain("Bearer raw-secret");

    // API Key in header
    const apiKeyHeaderReq = createDefaultRequest({
      method: "GET",
      url: "https://api.example.com/data",
      auth: { type: "apiKey", key: "X-API-Key", value: "k_live_999", addTo: "header" },
    });
    expect(generateCodeSnippet(apiKeyHeaderReq, "go-http")).toContain('"X-API-Key", "k_live_999"');

    // API Key in query (preserving existing query string in URL)
    const apiKeyQueryReq = createDefaultRequest({
      method: "GET",
      url: "https://api.example.com/data?limit=10",
      auth: { type: "apiKey", key: "api_key", value: "secret123", addTo: "query" },
    });
    expect(generateCodeSnippet(apiKeyQueryReq, "curl")).toContain(
      "https://api.example.com/data?limit=10&api_key=secret123",
    );

    // Inherited auth resolved via options.resolvedAuth
    const inheritReq = createDefaultRequest({
      method: "GET",
      url: "https://api.example.com/inherited",
      auth: { type: "inherit" },
    });
    const inheritedCode = generateCodeSnippet(inheritReq, "curl", {
      resolvedAuth: { type: "bearer", token: "parent-tok", prefix: "Token" },
    });
    expect(inheritedCode).toContain("Authorization: Token parent-tok");
  });

  it("strips JSONC comments cleanly without corrupting URLs inside JSON strings", () => {
    const req = createDefaultRequest({
      method: "POST",
      url: "https://api.example.com/webhooks",
      body: {
        type: "json",
        content: `{
          // Webhook target URL
          "url": "https://hooks.example.com/events",
          /* Enable retries */
          "retries": 3,
        }`,
      },
    });

    for (const target of CODEGEN_TARGETS) {
      const code = generateCodeSnippet(req, target.id);
      expect(code).toContain("https://hooks.example.com/events");
      expect(code).not.toContain("Webhook target URL");
      expect(code).not.toContain("Enable retries");
      expect(code).toContain("application/json");
    }
  });

  it("serializes GraphQL bodies as {query, variables} across all targets", () => {
    const gqlReq = createDefaultRequest({
      method: "POST",
      url: "https://api.example.com/graphql",
      body: {
        type: "graphql",
        query: "query GetUser($id: ID!) {\n  user(id: $id) { id name }\n}",
        variables: '{\n  // user id\n  "id": "usr_1"\n}',
      },
    });

    for (const target of CODEGEN_TARGETS) {
      const code = generateCodeSnippet(gqlReq, target.id);
      expect(code).toContain("GetUser");
      expect(code).toContain("usr_1");
      expect(code).toContain("variables");
      expect(code).toContain("application/json");
    }

    // Empty variables serializes cleanly as {} and never as "{}"
    const gqlEmptyVars = createDefaultRequest({
      method: "POST",
      url: "https://api.example.com/graphql",
      body: {
        type: "graphql",
        query: "{ health }",
        variables: "",
      },
    });
    const curlEmptyGql = generateCodeSnippet(gqlEmptyVars, "curl");
    expect(curlEmptyGql).toContain('"query":"{ health }"');
    expect(curlEmptyGql).toContain('"variables":{}');
    expect(curlEmptyGql).not.toContain('"variables":"{}"');
  });

  it("supports xml, text, formUrlEncoded, multipart (text + files), and binary body types across all targets", () => {
    const bodies = [
      {
        label: "xml",
        body: { type: "xml" as const, content: "<order><id>7</id></order>" },
        expectedToken: "<order><id>7</id></order>",
      },
      {
        label: "text",
        body: { type: "text" as const, content: "plain body content" },
        expectedToken: "plain body content",
      },
      {
        label: "formUrlEncoded",
        body: {
          type: "formUrlEncoded" as const,
          fields: [
            createKeyValueItem("grant_type", "client_credentials", true),
            createKeyValueItem("scope", "read write", true),
            createKeyValueItem("ignored", "no", false),
          ],
        },
        expectedToken: "grant_type",
      },
      {
        label: "multipart",
        body: {
          type: "multipart" as const,
          fields: [
            createMultipartField("text", "title", "Invoice #1", true),
            createMultipartField("text", "meta", '{"tag":"q4"}', true, "application/json"),
            createMultipartField("file", "attachment", "/tmp/report.pdf", true, "application/pdf"),
            createMultipartField("text", "disabled_field", "nope", false),
          ],
        },
        expectedToken: "report.pdf",
      },
      {
        label: "binary",
        body: {
          type: "binary" as const,
          filePath: "/tmp/archive.zip",
          fileName: "archive.zip",
        },
        expectedToken: "archive.zip",
      },
    ];

    for (const tc of bodies) {
      const req = createDefaultRequest({
        method: "POST",
        url: "https://api.example.com/upload",
        body: tc.body,
      });

      for (const target of CODEGEN_TARGETS) {
        const code = generateCodeSnippet(req, target.id);
        expect(code).toContain(tc.expectedToken);
        if (tc.label === "formUrlEncoded") {
          expect(code).not.toContain("ignored");
        }
        if (tc.label === "multipart") {
          expect(code).not.toContain("disabled_field");
        }
      }
    }

    // Verify multipart does not inject bare Content-Type header in libraries that auto-generate boundary
    const mpReq = createDefaultRequest({
      method: "POST",
      url: "https://api.example.com/files",
      body: {
        type: "multipart",
        fields: [
          createMultipartField("text", "note", "hello", true),
          createMultipartField("file", "doc", "/tmp/doc.txt", true),
        ],
      },
    });
    const curlMp = generateCodeSnippet(mpReq, "curl");
    expect(curlMp).toContain("-F 'note=hello'");
    expect(curlMp).toContain("-F 'doc=@/tmp/doc.txt'");
    expect(curlMp).not.toContain("Content-Type: multipart/form-data");

    const fetchMp = generateCodeSnippet(mpReq, "js-fetch");
    expect(fetchMp).toContain("new FormData()");
    expect(fetchMp).not.toContain("multipart/form-data");

    const pyMp = generateCodeSnippet(mpReq, "python-requests");
    expect(pyMp).toContain("files = [");
    expect(pyMp).toContain('open("/tmp/doc.txt", "rb")');
  });

  it("properly escapes quotes, newlines, backslashes, dollar signs, and interpolation tokens", () => {
    const trickyValue = `O'Reilly "quoted" \\path\n$HOME #{ruby} %WIN%`;
    const req = createDefaultRequest({
      method: "POST",
      url: "https://api.example.com/escape",
      headers: [createKeyValueItem("X-Tricky", trickyValue, true)],
      body: { type: "text", content: trickyValue },
    });

    // POSIX cURL uses $'...' when newlines are present, escaping single quotes and backslashes
    const curl = generateCodeSnippet(req, "curl");
    expect(curl).toContain("$'");
    expect(curl).toContain("\\'");
    expect(curl).toContain("\\n");
    expect(curl).toContain("\\\\path");

    // Windows CMD escapes % as %% and " as \"
    const curlWin = generateCodeSnippet(req, "curl-windows");
    expect(curlWin).toContain("%%WIN%%");
    expect(curlWin).toContain('\\"quoted\\"');

    // PowerShell escapes `$` with backtick when double-quoted for multiline strings
    const ps = generateCodeSnippet(req, "powershell");
    expect(ps).toContain("`$HOME");
    expect(ps).toContain("`n");

    // PHP escapes `$` inside double-quoted multiline string
    const php = generateCodeSnippet(req, "php-curl");
    expect(php).toContain("\\$HOME");

    // Ruby escapes `#{` interpolation
    const ruby = generateCodeSnippet(req, "ruby-net-http");
    expect(ruby).toContain("\\#{ruby}");

    // Kotlin & Dart escape `$` string template interpolation
    const kotlin = generateCodeSnippet(req, "kotlin-okhttp");
    expect(kotlin).toContain("\\$HOME");
    const dart = generateCodeSnippet(req, "dart-http");
    expect(dart).toContain("\\$HOME");
  });

  it("supports variable interpolation callback, cookies merging, custom HTTP methods, and uninterpolated URLs", () => {
    const req = createDefaultRequest({
      method: "PURGE",
      url: "https://{{host}}/cache/{{key}}",
      headers: [createKeyValueItem("Cookie", "session=manual; theme=dark", true)],
    });

    // Uninterpolated template URL does not crash URL-parsing targets
    for (const id of ["node-http", "python-http-client", "ruby-net-http"] as const) {
      const uninterp = generateCodeSnippet(req, id);
      expect(uninterp).toContain("{{host}}");
      expect(uninterp).toContain("PURGE");
    }

    // With interpolation + cookies merging (manual session wins, jar csrf preserved)
    const vars: Record<string, string> = { host: "cdn.example.com", key: "page-1" };
    const interp = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? `{{${k}}}`);

    const curl = generateCodeSnippet(req, "curl", {
      interpolate: interp,
      cookies: [
        { name: "session", value: "jar-old" },
        { name: "csrf", value: "tok123" },
      ],
      followRedirects: true,
    });
    expect(curl).toContain("-L");
    expect(curl).toContain("-X PURGE");
    expect(curl).toContain("https://cdn.example.com/cache/page-1");
    expect(curl).toContain("Cookie: csrf=tok123; session=manual; theme=dark");
    expect(curl).not.toContain("jar-old");
  });

  it("throws a descriptive error for unsupported target IDs", () => {
    const req = createDefaultRequest({ url: "https://example.com" });
    expect(() =>
      generateCodeSnippet(req, "unknown-lang" as unknown as CodegenTargetId),
    ).toThrow(/Unsupported codegen target/);
  });
});

describe("JSON-to-Type Generator", () => {
  it("exposes metadata for all 6 supported languages", () => {
    expect(TYPEGEN_LANGUAGES).toHaveLength(6);
    for (const lang of ALL_TYPEGEN_LANGUAGES) {
      const meta = getTypeGenLanguage(lang);
      expect(meta).toBeDefined();
      expect(meta?.id).toBe(lang);
    }
  });

  it("generates nested object types across all 6 languages", () => {
    const sample = JSON.stringify({
      id: 101,
      username: "alice",
      active: true,
      balance: 49.95,
      profile: {
        display_name: "Alice Smith",
        avatarUrl: null,
      },
      tags: ["admin", "beta"],
    });

    const ts = generateTypesFromJson(sample, "typescript", "UserResponse");
    expect(ts).toContain("export interface UserResponse {");
    expect(ts).toContain("id: number;");
    expect(ts).toContain("username: string;");
    expect(ts).toContain("active: boolean;");
    expect(ts).toContain("balance: number;");
    expect(ts).toContain("profile: Profile;");
    expect(ts).toContain("tags: string[];");
    expect(ts).toContain("export interface Profile {");
    expect(ts).toContain("avatarUrl: null;");

    const go = generateTypesFromJson(sample, "go", "UserResponse");
    expect(go).toContain("type UserResponse struct {");
    expect(go).toContain('Id int64 `json:"id"`');
    expect(go).toContain('Balance float64 `json:"balance"`');
    expect(go).toContain('Profile Profile `json:"profile"`');
    expect(go).toContain('Tags []string `json:"tags"`');
    expect(go).toContain("type Profile struct {");
    expect(go).toContain('DisplayName string `json:"display_name"`');

    const rust = generateTypesFromJson(sample, "rust", "UserResponse");
    expect(rust).toContain("use serde::{Deserialize, Serialize};");
    expect(rust).toContain("#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]");
    expect(rust).toContain("pub struct UserResponse {");
    expect(rust).toContain("pub id: i64,");
    expect(rust).toContain("pub balance: f64,");
    expect(rust).toContain("pub tags: Vec<String>,");
    expect(rust).toContain('#[serde(rename = "avatarUrl")]');
    expect(rust).toContain("pub avatar_url: Option<serde_json::Value>,");

    const swift = generateTypesFromJson(sample, "swift", "UserResponse");
    expect(swift).toContain("struct UserResponse: Codable {");
    expect(swift).toContain("let id: Int");
    expect(swift).toContain("let balance: Double");
    expect(swift).toContain("let tags: [String]");
    expect(swift).toContain("struct Profile: Codable {");
    expect(swift).toContain('case displayName = "display_name"');
    expect(swift).toContain("enum JSONValue: Codable {");

    const kotlin = generateTypesFromJson(sample, "kotlin", "UserResponse");
    expect(kotlin).toContain("data class UserResponse(");
    expect(kotlin).toContain("val id: Int,");
    expect(kotlin).toContain("val balance: Double,");
    expect(kotlin).toContain("val tags: List<String>");
    expect(kotlin).toContain('@SerialName("display_name")');
    expect(kotlin).toContain("val displayName: String,");

    const dart = generateTypesFromJson(sample, "dart", "UserResponse");
    expect(dart).toContain("class UserResponse {");
    expect(dart).toContain("final int id;");
    expect(dart).toContain("final double balance;");
    expect(dart).toContain("final List<String> tags;");
    expect(dart).toContain("factory UserResponse.fromJson(Map<String, dynamic> json)");
    expect(dart).toContain("Map<String, dynamic> toJson()");
    expect(dart).toContain("Profile.fromJson(json['profile'] as Map<String, dynamic>)");
    expect(dart).toContain("profile.toJson()");
  });

  it("merges heterogeneous array items with optional, nullable, numeric promotion, and empty-array inference", () => {
    const sample = JSON.stringify({
      items: [
        {
          id: 1,
          price: 10,
          note: "first",
          labels: [],
          meta: { version: 1 },
        },
        {
          id: 2,
          price: 12.5,
          note: null,
          discount: 0.1,
          labels: ["sale"],
          meta: { version: 2, source: "web" },
        },
      ],
    });

    const ts = generateTypesFromJson(sample, "typescript", "Catalog");
    expect(ts).toContain("items: Item[];");
    expect(ts).toContain("export interface Item {");
    expect(ts).toContain("price: number;");
    expect(ts).toContain("note: string | null;");
    expect(ts).toContain("discount?: number;");
    // Empty array in item 0 + string[] in item 1 => string[]
    expect(ts).toContain("labels: string[];");
    expect(ts).toContain("export interface Meta {");
    expect(ts).toContain("version: number;");
    expect(ts).toContain("source?: string;");

    const go = generateTypesFromJson(sample, "go", "Catalog");
    expect(go).toContain('Price float64 `json:"price"`');
    expect(go).toContain('Note *string `json:"note"`');
    expect(go).toContain('Discount *float64 `json:"discount,omitempty"`');
    expect(go).toContain('Labels []string `json:"labels"`');
    expect(go).toContain('Source *string `json:"source,omitempty"`');

    const rust = generateTypesFromJson(sample, "rust", "Catalog");
    expect(rust).toContain("pub price: f64,");
    expect(rust).toContain("pub note: Option<String>,");
    expect(rust).toContain('#[serde(default, skip_serializing_if = "Option::is_none")]');
    expect(rust).toContain("pub discount: Option<f64>,");
    expect(rust).toContain("pub labels: Vec<String>,");

    const swift = generateTypesFromJson(sample, "swift", "Catalog");
    expect(swift).toContain("let price: Double");
    expect(swift).toContain("let note: String?");
    expect(swift).toContain("let discount: Double?");
    expect(swift).toContain("let labels: [String]");

    const kotlin = generateTypesFromJson(sample, "kotlin", "Catalog");
    expect(kotlin).toContain("val price: Double,");
    expect(kotlin).toContain("val note: String? = null,");
    expect(kotlin).toContain("val discount: Double? = null");
    expect(kotlin).toContain("val labels: List<String>,");

    const dart = generateTypesFromJson(sample, "dart", "Catalog");
    expect(dart).toContain("final double price;");
    expect(dart).toContain("final String? note;");
    expect(dart).toContain("final double? discount;");
    expect(dart).toContain("if (discount != null) 'discount': discount,");
    expect(dart).toContain("final List<String> labels;");
  });

  it("handles empty arrays, mixed/union arrays, nullable array elements, and top-level arrays/primitives", () => {
    const sample = JSON.stringify({
      emptyList: [],
      mixed: [1, "two", true],
      nullableStrings: ["a", null, "b"],
      matrix: [[1, 2], [3, 4]],
    });

    const ts = generateTypesFromJson(sample, "typescript", "ArraysDoc");
    expect(ts).toContain("emptyList: unknown[];");
    expect(ts).toContain("mixed: (number | string | boolean)[];");
    expect(ts).toContain("nullableStrings: (string | null)[];");
    expect(ts).toContain("matrix: number[][];");

    const go = generateTypesFromJson(sample, "go", "ArraysDoc");
    expect(go).toContain('EmptyList []any `json:"emptyList"`');
    expect(go).toContain('Mixed []any `json:"mixed"`');
    expect(go).toContain('NullableStrings []*string `json:"nullableStrings"`');
    expect(go).toContain('Matrix [][]int64 `json:"matrix"`');

    const rust = generateTypesFromJson(sample, "rust", "ArraysDoc");
    expect(rust).toContain("pub empty_list: Vec<serde_json::Value>,");
    expect(rust).toContain("pub mixed: Vec<serde_json::Value>,");
    expect(rust).toContain("pub nullable_strings: Vec<Option<String>>,");
    expect(rust).toContain("pub matrix: Vec<Vec<i64>>,");

    // Top-level array of objects
    const topArray = JSON.stringify([{ id: 1 }, { id: 2, name: "B" }]);
    expect(generateTypesFromJson(topArray, "typescript", "Users")).toContain(
      "export type Users = User[];",
    );
    expect(generateTypesFromJson(topArray, "go", "Users")).toContain("type Users []User");
    expect(generateTypesFromJson(topArray, "rust", "Users")).toContain("pub type Users = Vec<User>;");
    expect(generateTypesFromJson(topArray, "swift", "Users")).toContain("typealias Users = [User]");
    expect(generateTypesFromJson(topArray, "kotlin", "Users")).toContain(
      "typealias Users = List<User>",
    );
    expect(generateTypesFromJson(topArray, "dart", "Users")).toContain("typedef Users = List<User>;");

    // Top-level primitive
    expect(generateTypesFromJson('"hello"', "typescript", "Greeting")).toBe(
      "export type Greeting = string;",
    );
  });

  it("sanitizes invalid identifiers, reserved keywords, empty objects, and colliding field/type names", () => {
    const sample = JSON.stringify({
      "user-id": "u1",
      "first name": "Ada",
      "123count": 5,
      "$ref": "#/defs/a",
      type: "person",
      class: "A",
      default: true,
      self: "me",
      "foo-bar": 1,
      foo_bar: 2,
      emptyObj: {},
      bigId: 9007199254740991,
      author: {
        meta: { rating: 5 },
      },
      post: {
        meta: { views: 100 },
      },
    });

    const ts = generateTypesFromJson(sample, "typescript", "my-api response");
    expect(ts).toContain("export interface MyApiResponse {");
    expect(ts).toContain('"user-id": string;');
    expect(ts).toContain('"first name": string;');
    expect(ts).toContain('"123count": number;');
    expect(ts).toContain("export interface EmptyObj {}");
    // Deduplicated PascalCase nested type names
    expect(ts).toContain("export interface Meta {");
    expect(ts).toContain("export interface PostMeta {");

    const go = generateTypesFromJson(sample, "go", "my-api response");
    expect(go).toContain("type MyApiResponse struct {");
    expect(go).toContain('UserId string `json:"user-id"`');
    expect(go).toContain('Field123count int64 `json:"123count"`');
    expect(go).toContain('FooBar int64 `json:"foo-bar"`');
    expect(go).toContain('FooBar2 int64 `json:"foo_bar"`');
    expect(go).toContain("type EmptyObj struct{}");
    expect(go).toContain("type PostMeta struct {");

    const rust = generateTypesFromJson(sample, "rust", "my-api response");
    expect(rust).toContain("pub r#type: String,");
    expect(rust).toContain('#[serde(rename = "self")]');
    expect(rust).toContain("pub self_: String,");
    expect(rust).toContain("pub foo_bar: i64,");
    expect(rust).toContain("pub foo_bar2: i64,");
    expect(rust).toContain("pub struct EmptyObj {}");

    const swift = generateTypesFromJson(sample, "swift", "my-api response");
    expect(swift).toContain("let classValue: String");
    expect(swift).toContain('case classValue = "class"');
    expect(swift).toContain("let defaultValue: Bool");
    expect(swift).toContain("struct EmptyObj: Codable {}");

    const kotlin = generateTypesFromJson(sample, "kotlin", "my-api response");
    expect(kotlin).toContain("val classValue: String,");
    expect(kotlin).toContain('@SerialName("class")');
    expect(kotlin).toContain("val bigId: Long,");
    // Empty object uses `class EmptyObj` (not invalid 0-param `data class`)
    expect(kotlin).toContain("@Serializable\nclass EmptyObj");

    const dart = generateTypesFromJson(sample, "dart", "my-api response");
    expect(dart).toContain("final String classValue;");
    expect(dart).toContain("final bool defaultValue;");
    expect(dart).toContain("json['\\$ref'] as String");
    expect(dart).toContain("class EmptyObj {");
    expect(dart).toContain("const EmptyObj();");
  });

  it("throws a clear error on empty or malformed JSON", () => {
    expect(() => generateTypesFromJson("", "typescript")).toThrow(/Invalid JSON input/);
    expect(() => generateTypesFromJson("{bad json", "go")).toThrow(/Invalid JSON input/);
  });
});
