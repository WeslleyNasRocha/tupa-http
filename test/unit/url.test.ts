import { describe, expect, test } from "bun:test";
import {
  applyBaseUrl,
  buildUrlWithQueryParams,
  extractPathParamNames,
  inferUrlScheme,
  safeUrlDecode,
  safeUrlEncode,
  substitutePathParams,
  syncPathParams,
  syncQueryParamsFromUrl,
} from "../../src/core/http/url";
import { createKeyValueItem } from "../../src/shared/models";

describe("URL handling, Path Params & Query Params", () => {
  test("infers http:// by default and https:// for :443", () => {
    expect(inferUrlScheme("localhost:3000/api")).toBe("http://localhost:3000/api");
    expect(inferUrlScheme("api.example.com:443/v1")).toBe("https://api.example.com:443/v1");
    expect(inferUrlScheme("https://already.secure/path")).toBe("https://already.secure/path");
  });

  test("prepends baseUrl only to relative URLs and normalizes slashes", () => {
    expect(applyBaseUrl("/users", "https://api.example.com/v1/")).toBe(
      "https://api.example.com/v1/users",
    );
    expect(applyBaseUrl("users/42", "https://api.example.com/v1")).toBe(
      "https://api.example.com/v1/users/42",
    );
    expect(applyBaseUrl("https://other.host/items", "https://api.example.com/v1")).toBe(
      "https://other.host/items",
    );
    expect(applyBaseUrl("?page=2", "https://api.example.com/items")).toBe(
      "https://api.example.com/items?page=2",
    );
    expect(applyBaseUrl("/users", "https://api.example.com?key=1")).toBe(
      "https://api.example.com/users?key=1",
    );
    expect(applyBaseUrl("/users?page=2", "https://api.example.com/v1?key=1#top")).toBe(
      "https://api.example.com/v1/users?key=1&page=2#top",
    );
  });

  test("extracts :pathParams excluding ports, schemes, query strings, and {{vars}}", () => {
    const names = extractPathParamNames(
      "http://localhost:8080/orgs/:orgId/users/:user_id/{{dynamic}}?filter=:ignored",
    );
    expect(names).toEqual(["orgId", "user_id"]);
  });

  test("syncs pathParams preserving existing values when URL changes", () => {
    const existing = [createKeyValueItem("userId", "42", true)];
    const synced = syncPathParams("/orgs/:orgId/users/:userId", existing);
    expect(synced.map((p) => [p.name, p.value])).toEqual([
      ["orgId", ""],
      ["userId", "42"],
    ]);
  });

  test("substitutes pathParams safely encoding values without double-encoding", () => {
    const substituted = substitutePathParams("https://api.test/users/:id/files/:file", [
      createKeyValueItem("id", "john doe", true),
      createKeyValueItem("file", "report%201.pdf", true),
    ]);
    expect(substituted).toBe("https://api.test/users/john%20doe/files/report%201.pdf");
  });

  test("bidirectionally syncs queryParams preserving duplicates, empty values, and disabled rows", () => {
    const disabledRow = createKeyValueItem("debug", "true", false);
    const parsed = syncQueryParamsFromUrl(
      "https://api.test/search?tag=a&tag=b&empty=&flag",
      [disabledRow],
    );

    expect(parsed.length).toBe(5);
    expect(parsed.filter((p) => p.enabled).map((p) => [p.name, p.value, p.description])).toEqual([
      ["tag", "a", undefined],
      ["tag", "b", undefined],
      ["empty", "", undefined],
      ["flag", "", "no-equals"],
    ]);
    expect(parsed[4]?.enabled).toBe(false);
    expect(parsed[4]?.name).toBe("debug");

    // Rebuilding URL omits disabled row and preserves duplicates + empty vs no-equals
    const rebuilt = buildUrlWithQueryParams("https://api.test/search", parsed);
    expect(rebuilt).toBe("https://api.test/search?tag=a&tag=b&empty=&flag");
  });

  test("encodes special query chars on wire while preserving {{var}} placeholders", () => {
    const params = [
      createKeyValueItem("q", "a+b&c=d", true),
      createKeyValueItem("token", "{{myToken}}", true),
    ];
    const wire = buildUrlWithQueryParams("https://api.test/items", params, {
      encodeForWire: true,
    });
    expect(wire).toBe("https://api.test/items?q=a%2Bb%26c%3Dd&token={{myToken}}");
    expect(safeUrlDecode(safeUrlEncode("hello world & more"))).toBe("hello world & more");
  });
});
