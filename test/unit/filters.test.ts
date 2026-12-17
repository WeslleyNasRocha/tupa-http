import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { buildVariableMap, interpolateString } from "../../src/core/variables";

describe("Extended Dynamic Variables & Value Pipe Filters", () => {
  test("evaluates $randomName and Unicode/emoji-safe $randomEnum", () => {
    const vars = buildVariableMap({});
    const name = interpolateString("{{$randomName}}", vars).value;
    expect(name.split(" ")).toHaveLength(2);

    const picked = interpolateString("{{$randomEnum '⚡' '🔥' '🌿'}}", vars).value;
    expect(["⚡", "🔥", "🌿"]).toContain(picked);
  });

  test("evaluates chained string, encoding, crypto, data, numeric, and file pipe filters", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-filter-test-"));
    const filePath = path.join(tmpDir, "secret.txt");
    await fs.writeFile(filePath, "hello-file", "utf8");

    try {
      const vars = buildVariableMap({
        requestVars: {
          raw: "  Hello World  ",
          secretKey: "my-key",
          jsonStr: JSON.stringify({
            items: [
              { id: 1, role: "admin", tag: "a" },
              { id: 2, role: "user", tag: "b" },
              { id: 3, role: "admin", tag: "a" },
            ],
          }),
          num: "10",
          fileRef: filePath,
        },
      });

      expect(interpolateString("{{raw | trim | lower | replace ' ' '-'}}", vars).value).toBe(
        "hello-world",
      );
      expect(interpolateString("{{raw | trim | btoa | atob}}", vars).value).toBe("Hello World");
      expect(interpolateString("{{'a$&b' | format 'x=%s'}}", vars).value).toBe("x=a$&b");
      expect(interpolateString("{{'a+b&c' | urlEncode | urlDecode}}", vars).value).toBe("a+b&c");

      const sha = interpolateString("{{'hello' | hash 'sha256'}}", vars).value;
      expect(sha).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");

      const sig = interpolateString("{{'payload' | hmac 'sha256' secretKey}}", vars).value;
      expect(sig).toMatch(/^[0-9a-f]{64}$/);

      expect(
        interpolateString("{{jsonStr | parseJson | prop 'items' | filter 'role=admin' | map 'id' | join ','}}", vars).value,
      ).toBe("1,3");

      expect(
        interpolateString("{{jsonStr | parseJson | prop 'items' | map 'tag' | unique | length}}", vars).value,
      ).toBe("2");

      expect(interpolateString("{{num | add 5 | multiply 2 | subtract 3}}", vars).value).toBe(
        "27",
      );

      expect(interpolateString("{{fileRef | readFile}}", vars).value).toBe("hello-file");
      expect(interpolateString("{{fileRef | readFile 'base64'}}", vars).value).toBe(
        Buffer.from("hello-file").toString("base64"),
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
