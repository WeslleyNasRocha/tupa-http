import { describe, expect, test } from "bun:test";
import {
  buildResolvedPreviewMap,
  buildVariableMap,
  collectSecretValues,
  interpolateString,
  redactSecrets,
} from "../../src/core/variables";
import { SCHEMA_VERSION } from "../../src/shared/constants";
import {
  createEnvironmentVariable,
  type Environment,
} from "../../src/shared/models";

function makeEnv(
  id: string,
  kind: Environment["kind"],
  vars: Array<[string, string, boolean?, boolean?]>,
): Environment {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    name: id,
    kind,
    sortOrder: 1,
    variables: vars.map(([n, v, enabled = true, secret = false]) =>
      createEnvironmentVariable(n, v, enabled, secret),
    ),
    createdAt: now,
  };
}

describe("Variables resolution, interpolation & dynamic vars", () => {
  test("enforces exact precedence: Request > Collection > Local > Active > Global", () => {
    const globalEnv = makeEnv("global", "global", [
      ["a", "global"],
      ["b", "global"],
      ["c", "global"],
      ["d", "global"],
      ["e", "global"],
    ]);
    const activeEnv = makeEnv("dev", "named", [
      ["a", "active"],
      ["b", "active"],
      ["c", "active"],
      ["d", "active"],
    ]);
    const localEnv = makeEnv("local", "local", [
      ["a", "local"],
      ["b", "local"],
      ["c", "local"],
    ]);
    const collectionVars = [
      createEnvironmentVariable("a", "collection"),
      createEnvironmentVariable("b", "collection"),
    ];

    const map = buildVariableMap({
      globalEnv,
      activeEnv,
      localEnv,
      collectionVars,
      requestVars: { a: "request" },
      localOverridesActive: true,
    });

    expect(map.get("a")?.value).toBe("request");
    expect(map.get("b")?.value).toBe("collection");
    expect(map.get("c")?.value).toBe("local");
    expect(map.get("d")?.value).toBe("active");
    expect(map.get("e")?.value).toBe("global");

    // Flip localOverridesActive = false -> Active overrides Local
    const flipped = buildVariableMap({
      globalEnv,
      activeEnv,
      localEnv,
      localOverridesActive: false,
    });
    expect(flipped.get("c")?.value).toBe("active");
  });

  test("resolves multi-level recursive variables and catches cycles safely", () => {
    const env = makeEnv("dev", "named", [
      ["host", "api.example.com"],
      ["baseUrl", "https://{{host}}/v1"],
      ["cycleA", "{{cycleB}}"],
      ["cycleB", "{{cycleA}}"],
    ]);
    const map = buildVariableMap({ activeEnv: env });

    const ok = interpolateString("{{baseUrl}}/users", map);
    expect(ok.value).toBe("https://api.example.com/v1/users");
    expect(ok.warnings).toHaveLength(0);

    const cyc = interpolateString("val={{cycleA}}", map);
    expect(cyc.value).toBe("val={{cycleA}}");
    expect(cyc.warnings.some((w) => w.reason === "cycle")).toBe(true);
  });

  test("preserves falsy values ('0', 'false', '') and literal $ sequences ($&, $1, $$)", () => {
    const map = buildVariableMap({
      requestVars: {
        zero: 0,
        zeroStr: "0",
        flag: false,
        empty: "",
        dollar: "price $& $1 $$ $'",
      },
    });

    expect(interpolateString("{{zero}}-{{zeroStr}}-{{flag}}-[{{empty}}]", map).value).toBe(
      "0-0-false-[]",
    );
    expect(interpolateString("cost={{dollar}}", map).value).toBe("cost=price $& $1 $$ $'");
  });

  test("evaluates all Milestone 1 dynamic system variables", () => {
    const map = buildVariableMap({});
    const fixedNow = new Date("2026-06-15T12:30:00.000Z");
    const ctx = {
      now: fixedNow,
      requestName: "Create User",
      collectionName: "Users API",
      processEnv: { TUPA_TEST_ENV: "from-os" },
    };

    const uuid = interpolateString("{{$uuid}}", map, ctx).value;
    expect(uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(interpolateString("{{$guid}}", map, ctx).value.length).toBe(36);
    expect(interpolateString("{{$timestamp}}", map, ctx).value).toBe(
      String(Math.floor(fixedNow.getTime() / 1000)),
    );
    expect(interpolateString("{{$timestampMs}}", map, ctx).value).toBe(String(fixedNow.getTime()));
    expect(interpolateString("{{$isoDate}}", map, ctx).value).toBe("2026-06-15T12:30:00.000Z");
    expect(interpolateString("{{$isoDate +1d -2h}}", map, ctx).value).toBe(
      "2026-06-16T10:30:00.000Z",
    );
    expect(interpolateString("{{$date 'YYYY-MM-DD'}}", map, ctx).value).toBe("2026-06-15");

    const randInt = Number(interpolateString("{{$randomInt 10 20}}", map, ctx).value);
    expect(randInt).toBeGreaterThanOrEqual(10);
    expect(randInt).toBeLessThanOrEqual(20);
    expect(() => interpolateString("{{$randomInt 0 999999999999999}}", map, ctx)).not.toThrow();

    const randStr = interpolateString("{{$randomString 24}}", map, ctx).value;
    expect(randStr).toMatch(/^[A-Za-z0-9]{24}$/);

    expect(interpolateString("{{$randomEmail}}", map, ctx).value).toMatch(/^[^@]+@[^@]+\.[^@]+$/);
    expect(["true", "false"]).toContain(interpolateString("{{$randomBool}}", map, ctx).value);
    expect(interpolateString("{{$env.TUPA_TEST_ENV}}", map, ctx).value).toBe("from-os");
    expect(interpolateString("{{$requestName}} / {{$collectionName}}", map, ctx).value).toBe(
      "Create User / Users API",
    );
  });

  test("redacts secret values in strings and preview maps", () => {
    const env = makeEnv("prod", "named", [
      ["apiKey", "super-secret-key-999", true, true],
      ["publicHost", "api.example.com", true, false],
    ]);
    const map = buildVariableMap({ activeEnv: env });
    const secrets = collectSecretValues(map);
    expect(redactSecrets("Header: Bearer super-secret-key-999", secrets)).toBe(
      "Header: Bearer ••••••••",
    );

    const preview = buildResolvedPreviewMap(map);
    expect(preview.apiKey?.value).toBe("••••••••");
    expect(preview.apiKey?.secret).toBe(true);
    expect(preview.publicHost?.value).toBe("api.example.com");
  });
});
