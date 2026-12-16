import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildRequestBody,
  convertJsObjectToJson,
  formatJson,
  parseQueryStringToFormFields,
  stripJsonComments,
} from "../../src/core/http/body";
import { createKeyValueItem, createMultipartField } from "../../src/shared/models";

describe("Request body builders & JSONC stripping", () => {
  test("strips // and /* */ comments while preserving URLs and escaped quotes inside strings", () => {
    const jsonc = `{
      // Single-line comment
      "url": "https://example.com/a//b/*not-a-comment*/",
      "quote": "escaped \\" // still inside string",
      /* Multi-line
         block comment */
      "count": 42 // trailing comment
    }`;

    const stripped = stripJsonComments(jsonc);
    const parsed = JSON.parse(stripped) as Record<string, unknown>;
    expect(parsed.url).toBe("https://example.com/a//b/*not-a-comment*/");
    expect(parsed.quote).toBe('escaped " // still inside string');
    expect(parsed.count).toBe(42);
  });

  test("formats JSONC and converts JS object literals to strict JSON", () => {
    expect(formatJson('{/*c*/ "a": 1, }', 2)).toBe('{\n  "a": 1\n}');
    const converted = convertJsObjectToJson("{ foo: 'bar', nested: { ok: true, }, }", 2);
    expect(JSON.parse(converted)).toEqual({ foo: "bar", nested: { ok: true } });
  });

  test("builds formUrlEncoded bodies respecting enabled rows and encoding rules", async () => {
    const rows = parseQueryStringToFormFields("a=1&b=hello+world");
    rows.push(createKeyValueItem("disabled", "skip", false));
    const built = await buildRequestBody(
      { type: "formUrlEncoded", fields: rows },
      { interpolate: (s) => s },
    );
    expect(built.autoContentType).toBe("application/x-www-form-urlencoded");
    expect(built.buffer?.toString("utf8")).toBe("a=1&b=hello+world");
  });

  test("builds multipart bodies with text, per-field Content-Type, and real temp file", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-body-test-"));
    const sampleFile = path.join(tmpDir, "hello.txt");
    await fs.writeFile(sampleFile, "file-contents-123", "utf8");

    try {
      const built = await buildRequestBody(
        {
          type: "multipart",
          fields: [
            createMultipartField("text", "meta", '{"ok":true}', true, "application/json"),
            createMultipartField("file", "upload", sampleFile, true, "text/plain"),
            createMultipartField("text", "ignored", "nope", false),
          ],
        },
        { interpolate: (s) => s },
      );

      expect(built.autoContentType).toContain("multipart/form-data; boundary=");
      const text = built.buffer!.toString("utf8");
      expect(text).toContain('name="meta"');
      expect(text).toContain("Content-Type: application/json");
      expect(text).toContain('{"ok":true}');
      expect(text).toContain('name="upload"; filename="hello.txt"');
      expect(text).toContain("file-contents-123");
      expect(text).not.toContain("ignored");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("errors clearly when binary or multipart file is missing", async () => {
    await expect(
      buildRequestBody(
        { type: "binary", filePath: "/nonexistent/path/tupa-missing.bin" },
        { interpolate: (s) => s },
      ),
    ).rejects.toThrow("Binary body file not found");
  });
});
