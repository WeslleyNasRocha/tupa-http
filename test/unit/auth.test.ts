import { describe, expect, test } from "bun:test";
import {
  applyAuth,
  buildAuthAncestors,
  resolveEffectiveAuth,
} from "../../src/core/auth";
import { buildVariableMap } from "../../src/core/variables";
import { SCHEMA_VERSION } from "../../src/shared/constants";
import {
  createDefaultInheritedSettings,
  type Collection,
  type Folder,
} from "../../src/shared/models";

describe("Authentication inheritance & header/query generation", () => {
  const now = new Date().toISOString();
  const collection: Collection = {
    schemaVersion: SCHEMA_VERSION,
    id: "col-1",
    name: "Payments",
    sortOrder: 10,
    settings: {
      ...createDefaultInheritedSettings({ type: "bearer", token: "{{jwt}}", prefix: "Token" }),
    },
    variables: [],
    createdAt: now,
  };

  const outerFolder: Folder = {
    schemaVersion: SCHEMA_VERSION,
    id: "fld-1",
    collectionId: "col-1",
    parentFolderId: null,
    name: "V1",
    sortOrder: 10,
    settings: createDefaultInheritedSettings({ type: "inherit" }),
    createdAt: now,
  };

  const innerFolder: Folder = {
    schemaVersion: SCHEMA_VERSION,
    id: "fld-2",
    collectionId: "col-1",
    parentFolderId: "fld-1",
    name: "Admin",
    sortOrder: 10,
    settings: createDefaultInheritedSettings({ type: "basic", username: "admin", password: "" }),
    createdAt: now,
  };

  test("resolves nearest concrete ancestor auth and respects explicit none", () => {
    const ancestors1 = buildAuthAncestors(collection, [outerFolder]);
    const res1 = resolveEffectiveAuth({ type: "inherit" }, ancestors1);
    expect(res1.auth.type).toBe("bearer");
    expect(res1.summary.sourceLabel).toBe('Collection "Payments"');

    const ancestors2 = buildAuthAncestors(collection, [outerFolder, innerFolder]);
    const res2 = resolveEffectiveAuth({ type: "inherit" }, ancestors2);
    expect(res2.auth.type).toBe("basic");
    expect(res2.summary.sourceLabel).toBe('Folder "Admin"');

    const resNone = resolveEffectiveAuth({ type: "none" }, ancestors2);
    expect(resNone.auth.type).toBe("none");
  });

  test("generates Basic (incl. empty password), Bearer (custom/empty prefix), and API Key (header/query)", () => {
    const vars = buildVariableMap({
      requestVars: {
        user: "alice",
        jwt: "my.jwt.token",
        keyVal: "k-12345",
      },
    });

    const basicEmpty = applyAuth({ type: "basic", username: "{{user}}", password: "" }, vars);
    expect(basicEmpty.headers).toEqual([
      { name: "Authorization", value: `Basic ${Buffer.from("alice:").toString("base64")}` },
    ]);

    const bearerCustom = applyAuth(
      { type: "bearer", token: "{{jwt}}", prefix: "Token" },
      vars,
    );
    expect(bearerCustom.headers).toEqual([
      { name: "Authorization", value: "Token my.jwt.token" },
    ]);

    const bearerRaw = applyAuth({ type: "bearer", token: "{{jwt}}", prefix: "" }, vars);
    expect(bearerRaw.headers).toEqual([
      { name: "Authorization", value: "my.jwt.token" },
    ]);

    const apiKeyHeader = applyAuth(
      { type: "apiKey", key: "X-Api-Key", value: "{{keyVal}}", addTo: "header" },
      vars,
    );
    expect(apiKeyHeader.headers).toEqual([{ name: "X-Api-Key", value: "k-12345" }]);
    expect(apiKeyHeader.queryParams).toEqual([]);

    const apiKeyQuery = applyAuth(
      { type: "apiKey", key: "api_key", value: "{{keyVal}}", addTo: "query" },
      vars,
    );
    expect(apiKeyQuery.headers).toEqual([]);
    expect(apiKeyQuery.queryParams).toEqual([{ name: "api_key", value: "k-12345" }]);
  });
});
