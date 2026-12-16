import { describe, expect, test } from "bun:test";
import {
  computeInheritedHeadersPreview,
  formatBulkHeaders,
  getAutoContentType,
  mergeHeaderLayers,
  parseBulkHeaders,
} from "../../src/core/http/headers";
import { createKeyValueItem } from "../../src/shared/models";

describe("Headers merging, casing & bulk raw round-trip", () => {
  test("merges layers with case-insensitive overrides and preserves user casing", () => {
    const merged = mergeHeaderLayers([
      {
        source: "Default",
        headers: [
          { name: "Accept", value: "*/*" },
          { name: "User-Agent", value: "TupaHTTP/1.0" },
        ],
      },
      {
        source: "Collection",
        headers: [
          { name: "X-Custom-Header", value: "from-col" },
          { name: "accept", value: "application/json" },
        ],
      },
      {
        source: "Request",
        headers: [
          { name: "x-custom-header", value: "from-req" },
          { name: "X-Multi", value: "one" },
          { name: "X-Multi", value: "two" },
        ],
      },
    ]);

    expect(merged).toEqual([
      { name: "User-Agent", value: "TupaHTTP/1.0" },
      { name: "accept", value: "application/json" },
      { name: "x-custom-header", value: "from-req" },
      { name: "X-Multi", value: "one" },
      { name: "X-Multi", value: "two" },
    ]);
  });

  test("computes automatic Content-Type per body format", () => {
    expect(getAutoContentType({ type: "none" })).toBeUndefined();
    expect(getAutoContentType({ type: "json", content: "{}" })).toBe("application/json");
    expect(getAutoContentType({ type: "xml", content: "<a/>" })).toBe("application/xml");
    expect(getAutoContentType({ type: "text", content: "hi" })).toBe("text/plain");
    expect(getAutoContentType({ type: "formUrlEncoded", fields: [] })).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(getAutoContentType({ type: "multipart", fields: [] }, "abc123")).toBe(
      "multipart/form-data; boundary=abc123",
    );
    expect(getAutoContentType({ type: "binary", filePath: "/tmp/doc.pdf" })).toBe(
      "application/pdf",
    );
  });

  test("round-trips bulk raw headers including disabled // and # rows", () => {
    const raw = [
      "Authorization: Bearer abc",
      "// X-Disabled-Slash: 123",
      "# X-Disabled-Hash: 456",
      "X-With-Colon: http://localhost:3000",
    ].join("\n");

    const parsed = parseBulkHeaders(raw);
    expect(parsed.map((h) => [h.enabled, h.name, h.value])).toEqual([
      [true, "Authorization", "Bearer abc"],
      [false, "X-Disabled-Slash", "123"],
      [false, "X-Disabled-Hash", "456"],
      [true, "X-With-Colon", "http://localhost:3000"],
    ]);

    const formatted = formatBulkHeaders(parsed);
    expect(formatted).toBe(
      [
        "Authorization: Bearer abc",
        "// X-Disabled-Slash: 123",
        "// X-Disabled-Hash: 456",
        "X-With-Colon: http://localhost:3000",
      ].join("\n"),
    );
  });

  test("marks overridden inherited headers accurately", () => {
    const preview = computeInheritedHeadersPreview(
      [
        { name: "Accept", value: "*/*" },
        { name: "User-Agent", value: "TupaHTTP/1.0" },
      ],
      [{ source: 'Collection "API"', headers: [{ name: "X-Tenant", value: "acme" }] }],
      [createKeyValueItem("accept", "application/json", true)],
    );

    const accept = preview.find((h) => h.name === "Accept");
    const tenant = preview.find((h) => h.name === "X-Tenant");
    expect(accept?.overridden).toBe(true);
    expect(tenant?.overridden).toBe(false);
  });
});
