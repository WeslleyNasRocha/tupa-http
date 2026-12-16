import { describe, expect, test } from "bun:test";
import {
  evaluateAssertions,
  evaluateExtractions,
  evaluateJsonQuery,
  mergeInheritedAssertions,
  parseXmlToJson,
  validateJsonSchema,
} from "../../src/core/assertions";
import { SCHEMA_VERSION } from "../../src/shared/constants";
import {
  createDefaultInheritedSettings,
  createDefaultRequest,
  generateId,
  type Collection,
  type DeclarativeAssertion,
  type Folder,
  type HttpResponse,
} from "../../src/shared/models";

function makeResponse(bodyText: string, overrides: Partial<HttpResponse> = {}): HttpResponse {
  return {
    status: 200,
    statusText: "OK",
    httpVersion: "HTTP/1.1",
    headers: [
      { name: "Content-Type", value: "application/json" },
      { name: "X-Trace-Id", value: "trace-999" },
    ],
    cookies: [{ name: ".App.Session", value: "sess-abc", httpOnly: true, secure: false }],
    contentType: "application/json",
    bodySizeBytes: Buffer.byteLength(bodyText, "utf8"),
    isBinary: false,
    isTruncatedForDisplay: false,
    bodyText,
    timing: { totalMs: 42 },
    redirects: [],
    ...overrides,
  };
}

describe("Declarative Assertions, Query Engine, JSON Schema & Extractions", () => {
  test("evaluates JSONPath with negative indices, wildcards, predicates, and bracket keys", () => {
    const data = {
      "x-meta": { version: "2.0" },
      users: [
        { id: 1, role: "user", email: "a@example.com" },
        { id: 2, role: "admin", email: "boss@example.com" },
        { id: 3, role: "user", email: "last@example.com" },
      ],
    };

    expect(evaluateJsonQuery(data, "$['x-meta'].version")).toEqual({ found: true, value: "2.0" });
    expect(evaluateJsonQuery(data, "$.users[-1].id")).toEqual({ found: true, value: 3 });
    expect(evaluateJsonQuery(data, "$.users[*].id")).toEqual({ found: true, value: [1, 2, 3] });
    expect(evaluateJsonQuery(data, "$.users[role=admin].email")).toEqual({
      found: true,
      value: "boss@example.com",
    });
    expect(evaluateJsonQuery(data, "$.missing.field")).toEqual({ found: false, value: undefined });
  });

  test("converts XML including attributes, CDATA, entities, and repeated tags to deterministic JSON", () => {
    const xml = `<?xml version="1.0"?>
      <catalog region="BR">
        <book id="b1" currency="BRL"><title>Tupã &amp; Friends</title><price>49.90</price></book>
        <book id="b2" currency="USD"><title><![CDATA[API <Guide>]]></title><price>19.99</price></book>
      </catalog>`;

    const parsed = parseXmlToJson(xml);
    expect(evaluateJsonQuery(parsed, "catalog['@region']").value).toBe("BR");
    expect(evaluateJsonQuery(parsed, "catalog.book[0]['@id']").value).toBe("b1");
    expect(evaluateJsonQuery(parsed, "catalog.book[0].title").value).toBe("Tupã & Friends");
    expect(evaluateJsonQuery(parsed, "catalog.book[-1].title").value).toBe("API <Guide>");
    expect(evaluateJsonQuery(parsed, "catalog.book[*]['@currency']").value).toEqual(["BRL", "USD"]);
  });

  test("validates Draft-07 and Draft 2019-09 JSON Schemas with formats and $defs/$ref", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2019-09/schema",
      type: "object",
      required: ["id", "email", "homepage", "tags", "address"],
      additionalProperties: false,
      properties: {
        id: { type: "string", format: "uuid" },
        email: { type: "string", format: "email" },
        homepage: { type: "string", format: "uri" },
        score: { type: "number", exclusiveMinimum: 0, maximum: 100 },
        tags: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string" } },
        address: { $ref: "#/$defs/Address" },
      },
      $defs: {
        Address: {
          type: "object",
          required: ["city"],
          properties: { city: { type: "string", minLength: 2 } },
        },
      },
    };

    const validPayload = {
      id: "550e8400-e29b-41d4-a716-446655440000",
      email: "dev@tupa.dev",
      homepage: "https://tupa.dev",
      score: 95,
      tags: ["http", "local"],
      address: { city: "São Paulo" },
    };
    expect(validateJsonSchema(validPayload, schema)).toEqual({ valid: true, errors: [] });

    const invalidPayload = {
      id: "not-a-uuid",
      email: "bad-email",
      homepage: "nope",
      score: 0,
      tags: ["dup", "dup"],
      address: { city: "A" },
      extra: true,
    };
    const res = validateJsonSchema(invalidPayload, schema);
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(5);
    expect(res.errors.some((e) => e.includes("$.email"))).toBe(true);
    expect(res.errors.some((e) => e.includes("$.address.city"))).toBe(true);
  });

  test("evaluates all declarative targets and operators cleanly", () => {
    const body = JSON.stringify({
      id: 42,
      email: "alice@example.com",
      url: "https://example.com/docs",
      note: null,
      tags: ["alpha", "beta"],
      zero: 0,
      active: false,
    });
    const resp = makeResponse(body);

    const assertions: DeclarativeAssertion[] = [
      { id: "1", enabled: true, target: "status", operator: "eq", expected: "200" },
      { id: "2", enabled: true, target: "responseTime", operator: "lt", expected: "500" },
      { id: "3", enabled: true, target: "contentLength", operator: "gt", expected: "10" },
      { id: "4", enabled: true, target: "bodyText", operator: "isJson", expected: "true" },
      { id: "5", enabled: true, target: "header", property: "x-trace-id", operator: "startsWith", expected: "trace-" },
      { id: "6", enabled: true, target: "cookie", property: ".App.Session", operator: "eq", expected: "sess-abc" },
      { id: "7", enabled: true, target: "jsonQuery", property: "$.email", operator: "isEmail", expected: "" },
      { id: "8", enabled: true, target: "jsonQuery", property: "$.url", operator: "isUrl", expected: "" },
      { id: "9", enabled: true, target: "jsonQuery", property: "$.note", operator: "isNull", expected: "" },
      { id: "10", enabled: true, target: "jsonQuery", property: "$.id", operator: "isType", expected: "number" },
      { id: "11", enabled: true, target: "jsonQuery", property: "$.tags", operator: "count", expected: "2" },
      { id: "12", enabled: true, target: "jsonQuery", property: "$.tags", operator: "includes", expected: "beta" },
      { id: "13", enabled: true, target: "jsonQuery", property: "$.missing", operator: "notExists", expected: "" },
      { id: "14", enabled: true, target: "jsonQuery", property: "$.email", operator: "matchesRegex", expected: "^alice@.+\\.com$" },
    ];

    const results = evaluateAssertions(assertions, resp, body, (s) => s);
    expect(results.every((r) => r.passed)).toBe(true);
  });

  test("merges inherited assertions (Request overrides identical Folder/Collection assertions)", () => {
    const now = new Date().toISOString();
    const col: Collection = {
      schemaVersion: SCHEMA_VERSION,
      id: "c1",
      name: "Col",
      sortOrder: 10,
      settings: {
        ...createDefaultInheritedSettings(),
        assertions: [
          { id: "ca1", enabled: true, target: "status", operator: "eq", expected: "200" },
          { id: "ca2", enabled: true, target: "responseTime", operator: "lt", expected: "1000" },
        ],
      },
      variables: [],
      createdAt: now,
    };
    const fld: Folder = {
      schemaVersion: SCHEMA_VERSION,
      id: "f1",
      collectionId: "c1",
      parentFolderId: null,
      name: "Fld",
      sortOrder: 10,
      settings: createDefaultInheritedSettings(),
      createdAt: now,
    };
    const req = createDefaultRequest({
      assertions: [
        { id: "ra1", enabled: true, target: "status", operator: "eq", expected: "201" },
      ],
    });

    const merged = mergeInheritedAssertions(col, [fld], req);
    expect(merged).toHaveLength(2);
    expect(merged.find((a) => a.target === "status")?.expected).toBe("201");
    expect(merged.find((a) => a.target === "responseTime")?.expected).toBe("1000");
  });

  test("extracts variables preserving falsy 0/false values and honoring always/ifPresent/setNull", () => {
    const body = JSON.stringify({ count: 0, flag: false, token: "tok-123" });
    const resp = makeResponse(body);

    const extracted = evaluateExtractions(
      [
        { id: generateId(), enabled: true, source: "jsonQuery", expression: "$.count", variableName: "cnt", scope: "active", mode: "ifPresent" },
        { id: generateId(), enabled: true, source: "jsonQuery", expression: "$.flag", variableName: "flg", scope: "active", mode: "ifPresent" },
        { id: generateId(), enabled: true, source: "jsonQuery", expression: "$.missing", variableName: "skipMe", scope: "active", mode: "ifPresent" },
        { id: generateId(), enabled: true, source: "header", expression: "x-trace-id", variableName: "trace", scope: "local", mode: "always" },
        { id: generateId(), enabled: true, source: "cookie", expression: ".App.Session", variableName: "sess", scope: "global", mode: "always" },
        { id: generateId(), enabled: true, source: "bodyText", expression: "tok-(\\d+)", variableName: "tokNum", scope: "collection", mode: "always" },
        { id: generateId(), enabled: true, source: "jsonQuery", expression: "$.token", variableName: "cleared", scope: "active", mode: "setNull" },
      ],
      resp,
      body,
      (s) => s,
    );

    expect(extracted.map((e) => [e.name, e.value, e.scope])).toEqual([
      ["cnt", "0", "active"],
      ["flg", "false", "active"],
      ["trace", "trace-999", "local"],
      ["sess", "sess-abc", "global"],
      ["tokNum", "123", "collection"],
      ["cleared", "", "active"],
    ]);
  });
});
