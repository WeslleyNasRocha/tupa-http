import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildGraphqlPayload,
  buildGraphqlPayloadObject,
  formatGraphqlQuery,
  GraphqlPayloadError,
  parseGraphqlVariables,
} from "../../src/core/http/graphql";
import {
  formatClientCertAuditLog,
  matchCertificateHost,
  resolveClientCertificate,
  type ClientCertificateConfig,
} from "../../src/core/http/mtls";
import {
  parseProxyUrl,
  resolveProxyConfig,
  shouldBypassProxy,
} from "../../src/core/http/proxy";
import {
  DEFAULT_MAX_CHAIN_DEPTH,
  evaluateChainCondition,
  executePreRequestChains,
  resolveChainSequence,
  type ChildChainContext,
} from "../../src/core/chaining";
import type {
  ChainedRequestRule,
  ExecutionResult,
} from "../../src/shared/models";

function makeExecutionResult(
  requestId: string,
  overrides: Partial<ExecutionResult> = {},
): ExecutionResult {
  return {
    executionId: `exec-${requestId}`,
    requestId,
    resolvedMethod: "POST",
    resolvedUrl: `https://api.example.com/${requestId}`,
    sentHeaders: [],
    response: {
      status: 200,
      statusText: "OK",
      httpVersion: "HTTP/1.1",
      headers: [],
      cookies: [],
      contentType: "application/json",
      bodySizeBytes: 2,
      isBinary: false,
      isTruncatedForDisplay: false,
      bodyText: "{}",
      timing: { totalMs: 12 },
      redirects: [],
    },
    assertionResults: [],
    extractedVariables: [],
    logs: [],
    executedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("GraphQL formatter & serializer (src/core/http/graphql.ts)", () => {
  test("formats complex query with arguments, input objects, lists, directives, aliases, comments, and fragments", () => {
    const raw = `
      query GetUser($id:ID!,$limit:Int=10){
        # Fetch primary profile
        primary:user(id:$id,filter:{active:true,roles:["admin","editor"]}){
          id # unique id
          name @include(if:$showName)
          ...UserFields
          ... on AdminUser {
            permissions
          }
        }
      }
      fragment UserFields on User{email avatarUrl}
    `;

    const formatted = formatGraphqlQuery(raw, 2);
    expect(formatted).toBe(
      [
        "query GetUser($id: ID!, $limit: Int = 10) {",
        "  # Fetch primary profile",
        '  primary: user(id: $id, filter: { active: true, roles: ["admin", "editor"] }) {',
        "    id # unique id",
        "    name @include(if: $showName)",
        "    ...UserFields",
        "    ... on AdminUser {",
        "      permissions",
        "    }",
        "  }",
        "}",
        "",
        "fragment UserFields on User {",
        "  email",
        "  avatarUrl",
        "}",
      ].join("\n"),
    );

    // Formatting must be deterministic / idempotent
    expect(formatGraphqlQuery(formatted, 2)).toBe(formatted);
  });

  test("preserves strings, escaped quotes, block strings, comments inside strings, and {{var}} tokens", () => {
    const raw = `mutation CreatePost($title:String!){createPost(title:"hello \\"world\\" # not a comment {x}",body:"""Line 1\n  Line 2 with \\""" and {braces}\nLine 3""",authorId:{{authorId}}){id title}}`;
    const formatted = formatGraphqlQuery(raw, 4);

    expect(formatted).toBe(
      [
        "mutation CreatePost($title: String!) {",
        `    createPost(title: "hello \\"world\\" # not a comment {x}", body: """Line 1\n  Line 2 with \\""" and {braces}\nLine 3""", authorId: {{authorId}}) {`,
        "        id",
        "        title",
        "    }",
        "}",
      ].join("\n"),
    );
    expect(formatGraphqlQuery(formatted, 4)).toBe(formatted);
  });

  test("formats shorthand queries, subscriptions, empty selection sets, and space-separated args", () => {
    expect(formatGraphqlQuery("{ id name }")).toBe("{\n  id\n  name\n}");
    expect(formatGraphqlQuery("subscription OnMsg($room:ID!){messageAdded(room:$room){id text}}")).toBe(
      [
        "subscription OnMsg($room: ID!) {",
        "  messageAdded(room: $room) {",
        "    id",
        "    text",
        "  }",
        "}",
      ].join("\n"),
    );
    expect(formatGraphqlQuery("query Empty { health {} }")).toBe("query Empty {\n  health {}\n}");
    expect(formatGraphqlQuery("   ")).toBe("");
  });

  test("buildGraphqlPayload interpolates {{var}} in query & JSONC variables and serializes cleanly", () => {
    const vars: Record<string, string> = {
      userId: "42",
      field: "email",
      tag: "beta",
    };
    const interp = (text: string) =>
      text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? `{{${key}}}`);

    const json = buildGraphqlPayload(
      "query GetUser($id: ID!) { user(id: $id) { id {{field}} } }",
      `{
        // JSONC comment & trailing comma
        "id": {{userId}},
        "tag": "{{tag}}", /* inline block comment */
      }`,
      interp,
    );

    const parsed = JSON.parse(json) as { query: string; variables?: Record<string, unknown> };
    expect(parsed).toEqual({
      query: "query GetUser($id: ID!) { user(id: $id) { id email } }",
      variables: { id: 42, tag: "beta" },
    });
  });

  test("buildGraphqlPayload handles empty/whitespace/comment-only variables without double-quoting", () => {
    const emptyJson = buildGraphqlPayload("{ viewer { id } }", "   // only comment\n");
    expect(JSON.parse(emptyJson)).toEqual({ query: "{ viewer { id } }" });
    expect(emptyJson).not.toContain('"{}"');

    const explicitEmptyObj = buildGraphqlPayload("{ viewer { id } }", "{}");
    expect(JSON.parse(explicitEmptyObj)).toEqual({ query: "{ viewer { id } }", variables: {} });

    const withOption = buildGraphqlPayloadObject("{ viewer { id } }", "", undefined, {
      includeEmptyVariables: true,
      operationName: "Viewer",
    });
    expect(withOption).toEqual({
      query: "{ viewer { id } }",
      variables: {},
      operationName: "Viewer",
    });
  });

  test("parseGraphqlVariables / buildGraphqlPayload reject invalid JSON and non-object variables", () => {
    expect(() => buildGraphqlPayload("{ a }", "{ invalid json }")).toThrow(GraphqlPayloadError);
    expect(() => parseGraphqlVariables("[1, 2, 3]")).toThrow(/must be a JSON object/i);
    expect(() => parseGraphqlVariables('"just-a-string"')).toThrow(/must be a JSON object/i);
    expect(parseGraphqlVariables("null")).toBeUndefined();
  });
});

describe("mTLS client certificate resolver (src/core/http/mtls.ts)", () => {
  test("matches exact hosts, wildcards (*.example.com), and optional ports", () => {
    expect(matchCertificateHost("https://api.example.com/v1", "api.example.com").matched).toBe(true);
    expect(matchCertificateHost("https://api.example.com/v1", "*.example.com").matched).toBe(true);
    expect(matchCertificateHost("https://a.b.example.com/v1", "*.example.com").matched).toBe(true);
    expect(matchCertificateHost("https://example.com/v1", "*.example.com").matched).toBe(false);
    expect(matchCertificateHost("https://notexample.com/v1", "*.example.com").matched).toBe(false);

    // Port-specific matching
    expect(matchCertificateHost("https://api.example.com:8443/v1", "api.example.com:8443").matched).toBe(true);
    expect(matchCertificateHost("https://api.example.com/v1", "api.example.com:8443").matched).toBe(false);
    expect(matchCertificateHost("https://api.example.com/v1", "api.example.com:443").matched).toBe(true);

    // Specificity ordering: exact > wildcard, port > no-port
    const exactScore = matchCertificateHost("https://api.example.com:8443", "api.example.com").specificity;
    const exactPortScore = matchCertificateHost("https://api.example.com:8443", "api.example.com:8443").specificity;
    const wildcardScore = matchCertificateHost("https://api.example.com:8443", "*.example.com").specificity;
    expect(exactPortScore).toBeGreaterThan(exactScore);
    expect(exactScore).toBeGreaterThan(wildcardScore);
  });

  test("loads PEM cert + key + optional CA, workspace overrides user, and never logs passphrases", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-mtls-pem-"));
    try {
      const wsCertPath = path.join(tmpDir, "ws-client.crt");
      const wsKeyPath = path.join(tmpDir, "ws-client.key");
      const wsCaPath = path.join(tmpDir, "ws-ca.crt");
      const userCertPath = path.join(tmpDir, "user-client.crt");
      const userKeyPath = path.join(tmpDir, "user-client.key");

      await fs.writeFile(wsCertPath, "WS-CERT-DATA", "utf8");
      await fs.writeFile(wsKeyPath, "WS-KEY-DATA", "utf8");
      await fs.writeFile(wsCaPath, "WS-CA-DATA", "utf8");
      await fs.writeFile(userCertPath, "USER-CERT-DATA", "utf8");
      await fs.writeFile(userKeyPath, "USER-KEY-DATA", "utf8");

      const secretPass = "super-secret-mtls-pass-999";

      const workspaceCerts: ClientCertificateConfig[] = [
        {
          host: "*.internal.local",
          certPath: "ws-client.crt", // relative to workspaceRoot
          keyPath: "ws-client.key",
          caPath: "ws-ca.crt",
          passphrase: secretPass,
        },
      ];
      const userCerts: ClientCertificateConfig[] = [
        {
          host: "api.internal.local",
          certPath: userCertPath,
          keyPath: userKeyPath,
        },
        {
          host: "partner.external.org",
          certPath: userCertPath,
          keyPath: userKeyPath,
        },
      ];

      // Workspace overrides user for api.internal.local
      const wsResolved = await resolveClientCertificate(
        "https://api.internal.local/orders",
        workspaceCerts,
        userCerts,
        { workspaceRoot: tmpDir },
      );

      expect(wsResolved.matched).toBe(true);
      expect(wsResolved.source).toBe("workspace");
      expect(wsResolved.format).toBe("pem");
      expect(wsResolved.error).toBeUndefined();
      expect(wsResolved.tlsOptions?.cert?.toString("utf8")).toBe("WS-CERT-DATA");
      expect(wsResolved.tlsOptions?.key?.toString("utf8")).toBe("WS-KEY-DATA");
      expect(wsResolved.tlsOptions?.ca?.toString("utf8")).toBe("WS-CA-DATA");
      expect(wsResolved.tlsOptions?.passphrase).toBe(secretPass);

      // Passphrase MUST NEVER appear in audit log or formatted log line
      expect(wsResolved.auditLog.hasPassphrase).toBe(true);
      expect(JSON.stringify(wsResolved.auditLog)).not.toContain(secretPass);
      const formattedLog = formatClientCertAuditLog(wsResolved.auditLog);
      expect(formattedLog).toContain("passphrase=[redacted]");
      expect(formattedLog).not.toContain(secretPass);

      // Falls back to user cert when workspace has no match
      const userResolved = await resolveClientCertificate(
        "https://partner.external.org/ping",
        workspaceCerts,
        userCerts,
        { workspaceRoot: tmpDir },
      );
      expect(userResolved.matched).toBe(true);
      expect(userResolved.source).toBe("user");
      expect(userResolved.tlsOptions?.cert?.toString("utf8")).toBe("USER-CERT-DATA");

      // Unmatched host returns matched: false
      const unmatched = await resolveClientCertificate(
        "https://public.example.org/",
        workspaceCerts,
        userCerts,
      );
      expect(unmatched.matched).toBe(false);
      expect(unmatched.tlsOptions).toBeUndefined();
      expect(unmatched.error).toBeUndefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("loads PFX/PKCS12 cert with passphrase and reports clear diagnostics for missing files", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-mtls-pfx-"));
    try {
      const pfxPath = path.join(tmpDir, "client.p12");
      await fs.writeFile(pfxPath, Buffer.from([0x30, 0x82, 0x01, 0x02]));

      const secretPass = "pkcs12-secret-pass";
      const okRes = await resolveClientCertificate(
        "https://secure.bank.local:8443/api",
        [
          {
            host: "secure.bank.local:8443",
            pfxPath: "~/client.p12",
            passphrase: secretPass,
          },
        ],
        [],
        { homeDir: tmpDir },
      );

      expect(okRes.matched).toBe(true);
      expect(okRes.format).toBe("pfx");
      expect(okRes.error).toBeUndefined();
      expect(okRes.tlsOptions?.pfx).toEqual(Buffer.from([0x30, 0x82, 0x01, 0x02]));
      expect(okRes.tlsOptions?.passphrase).toBe(secretPass);
      expect(JSON.stringify(okRes.auditLog)).not.toContain(secretPass);

      // Missing PFX file -> clear diagnostic, still never leaking passphrase
      const missingPfx = await resolveClientCertificate(
        "https://missing.bank.local/api",
        [
          {
            host: "missing.bank.local",
            pfxPath: path.join(tmpDir, "does-not-exist.p12"),
            passphrase: secretPass,
          },
        ],
      );
      expect(missingPfx.matched).toBe(true);
      expect(missingPfx.tlsOptions).toBeUndefined();
      expect(missingPfx.error?.code).toBe("ERR_MTLS_CERT_NOT_FOUND");
      expect(missingPfx.error?.missingPaths?.[0]).toContain("does-not-exist.p12");
      expect(missingPfx.auditLog.level).toBe("error");
      expect(JSON.stringify(missingPfx)).not.toContain(secretPass);

      // Incomplete PEM config (certPath without keyPath)
      const incompletePem = await resolveClientCertificate(
        "https://badpem.local/",
        [{ host: "badpem.local", certPath: pfxPath }],
      );
      expect(incompletePem.error?.code).toBe("ERR_MTLS_INCOMPLETE_CONFIG");
      expect(incompletePem.error?.message).toContain("keyPath");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Proxy bypass matcher & config resolver (src/core/http/proxy.ts)", () => {
  test("shouldBypassProxy matches exact hosts, wildcards, leading-dot, loopback, ports, and *", () => {
    const excludes = "api.exact.local, *.internal.local, .corp.net, localhost, 127.0.0.1, ::1, staged.dev:8443";

    // Exact host
    expect(shouldBypassProxy("https://api.exact.local/v1", excludes)).toBe(true);
    expect(shouldBypassProxy("https://sub.api.exact.local/v1", excludes)).toBe(false);

    // Wildcard subdomain (*.internal.local)
    expect(shouldBypassProxy("https://svc.internal.local/health", excludes)).toBe(true);
    expect(shouldBypassProxy("https://a.b.internal.local/health", excludes)).toBe(true);
    expect(shouldBypassProxy("https://internal.local/health", excludes)).toBe(false);
    expect(shouldBypassProxy("https://fakeinternal.local/health", excludes)).toBe(false);

    // Leading-dot (.corp.net)
    expect(shouldBypassProxy("https://corp.net/", excludes)).toBe(true);
    expect(shouldBypassProxy("https://git.corp.net/repo", excludes)).toBe(true);
    expect(shouldBypassProxy("https://a.b.corp.net/repo", excludes)).toBe(true);
    expect(shouldBypassProxy("https://notcorp.net/", excludes)).toBe(false);

    // Loopback (localhost, 127.0.0.1, ::1)
    expect(shouldBypassProxy("http://localhost:3000/api", excludes)).toBe(true);
    expect(shouldBypassProxy("http://127.0.0.1:8080/api", excludes)).toBe(true);
    expect(shouldBypassProxy("http://[::1]:9000/api", excludes)).toBe(true);

    // Port-specific rules
    expect(shouldBypassProxy("https://staged.dev:8443/api", excludes)).toBe(true);
    expect(shouldBypassProxy("https://staged.dev/api", excludes)).toBe(false);
    expect(shouldBypassProxy("http://[::1]:8080/api", "[::1]:8080")).toBe(true);
    expect(shouldBypassProxy("http://[::1]:9090/api", "[::1]:8080")).toBe(false);
    expect(shouldBypassProxy("https://defaultport.test/api", "defaultport.test:443")).toBe(true);

    // Catch-all *
    expect(shouldBypassProxy("https://anywhere.example.com", "*")).toBe(true);

    // External non-excluded host
    expect(shouldBypassProxy("https://api.github.com/users", excludes)).toBe(false);

    // Merges noProxyEnv alongside excludeProxyHosts array
    expect(
      shouldBypassProxy("https://metrics.envonly.io/v1", ["foo.local"], "*.envonly.io"),
    ).toBe(true);
  });

  test("resolveProxyConfig parses HTTP/HTTPS proxies with credentials and honors exclusions", () => {
    // No proxy configured
    const none = resolveProxyConfig("https://api.example.com", "");
    expect(none).toEqual({
      bypass: true,
      reason: "no-proxy-configured",
      proxy: null,
    });

    // Excluded host bypasses proxy
    const bypassed = resolveProxyConfig(
      "https://svc.internal.local/v1",
      "http://proxy.corp.net:8080",
      "*.internal.local",
    );
    expect(bypassed).toEqual({
      bypass: true,
      reason: "excluded-host",
      proxy: null,
    });

    // Authenticated HTTPS proxy
    const resolved = resolveProxyConfig(
      "https://api.example.com/users",
      "https://alice:s3cr%40t@proxy.corp.net:8443",
      "localhost,*.internal.local",
      { proxyStrictSSL: false },
    );
    expect(resolved.bypass).toBe(false);
    expect(resolved.proxy?.protocol).toBe("https:");
    expect(resolved.proxy?.hostname).toBe("proxy.corp.net");
    expect(resolved.proxy?.port).toBe(8443);
    expect(resolved.proxy?.username).toBe("alice");
    expect(resolved.proxy?.password).toBe("s3cr@t");
    expect(resolved.proxy?.proxyAuthorizationHeader).toBe(
      `Basic ${Buffer.from("alice:s3cr@t", "utf8").toString("base64")}`,
    );
    expect(resolved.proxy?.url).toBe("https://proxy.corp.net:8443");
    expect(resolved.proxy?.url).not.toContain("s3cr@t");
    expect(resolved.proxy?.strictSSL).toBe(false);

    // Scheme inference & invalid protocol rejection
    expect(parseProxyUrl("proxy.local:3128").protocol).toBe("http:");
    expect(() => parseProxyUrl("ftp://proxy.local:21")).toThrow(/Unsupported proxy protocol/);
  });
});

describe("Declarative conditional request chaining (src/core/chaining/)", () => {
  test("evaluateChainCondition supports all 10 operators with numeric & string semantics", () => {
    expect(evaluateChainCondition("anything", "*", "ignored")).toBe(true);
    expect(evaluateChainCondition("", "=", "")).toBe(true);
    expect(evaluateChainCondition("abc", "=", "abc")).toBe(true);
    expect(evaluateChainCondition("", "=", "0")).toBe(false);
    expect(evaluateChainCondition("abc", "!=", "xyz")).toBe(true);
    expect(evaluateChainCondition("abc", "!=", "abc")).toBe(false);

    // Numeric ordering ("9" < "10", timestamps)
    expect(evaluateChainCondition("9", "<", "10")).toBe(true);
    expect(evaluateChainCondition("10", "<", "9")).toBe(false);
    expect(evaluateChainCondition("10", "<=", "10")).toBe(true);
    expect(evaluateChainCondition("1700000500", ">", "1700000100")).toBe(true);
    expect(evaluateChainCondition("1700000100", ">=", "1700000100")).toBe(true);

    // Lexicographical fallback (e.g., ISO dates)
    expect(evaluateChainCondition("2025-01-01", "<", "2025-06-01")).toBe(true);
    expect(evaluateChainCondition(undefined, "<", "1700000100")).toBe(true);

    // String pattern operators
    expect(evaluateChainCondition("Bearer eyJhbGci", "*=", "eyJ")).toBe(true);
    expect(evaluateChainCondition("Bearer eyJhbGci", "*=", "Basic")).toBe(false);
    expect(evaluateChainCondition("Bearer eyJhbGci", "^=", "Bearer ")).toBe(true);
    expect(evaluateChainCondition("Bearer eyJhbGci", "^=", "Token ")).toBe(false);
    expect(evaluateChainCondition("user@corp.net", "$=", "@corp.net")).toBe(true);
    expect(evaluateChainCondition("user@corp.net", "$=", "@gmail.com")).toBe(false);
  });

  test("resolveChainSequence orders Collection -> Outer Folder -> Inner Folder -> Request and filters disabled", () => {
    const col: ChainedRequestRule[] = [
      { id: "c1", enabled: true, targetRequestId: "req-col", conditionOperator: "*", stopOnFail: true },
      { id: "c2", enabled: false, targetRequestId: "req-disabled", conditionOperator: "*", stopOnFail: true },
    ];
    const outerFolder: ChainedRequestRule[] = [
      { id: "f1", enabled: true, targetRequestId: "req-outer", conditionOperator: "*", stopOnFail: true },
    ];
    const innerFolder: ChainedRequestRule[] = [
      { id: "f2", enabled: true, targetRequestId: "req-inner", conditionOperator: "*", stopOnFail: false },
    ];
    const req: ChainedRequestRule[] = [
      { id: "r1", enabled: true, targetRequestId: "req-local", conditionOperator: "=", conditionVariable: "{{token}}", conditionValue: "", stopOnFail: true },
    ];

    const seq = resolveChainSequence(col, [outerFolder, innerFolder], req);
    expect(seq.map((r) => `${r.source}:${r.targetRequestId}`)).toEqual([
      "collection:req-col",
      "folder:req-outer",
      "folder:req-inner",
      "request:req-local",
    ]);
    expect(seq[1]?.folderIndex).toBe(0);
    expect(seq[2]?.folderIndex).toBe(1);
  });

  test("runs login when {{token}} == '' and skips when populated, propagating updated vars to next chain", async () => {
    const envVars: Record<string, string> = {};
    const executedIds: string[] = [];

    const interpolate = (tpl: string) =>
      tpl.replace(/\{\{(\w+)\}\}/g, (full, k: string) =>
        Object.prototype.hasOwnProperty.call(envVars, k) ? (envVars[k] ?? "") : full,
      );

    const rules: ChainedRequestRule[] = [
      {
        id: "rule-login",
        enabled: true,
        targetRequestId: "req-login",
        conditionVariable: "{{token}}",
        conditionOperator: "=",
        conditionValue: "",
        stopOnFail: true,
      },
      {
        id: "rule-profile",
        enabled: true,
        targetRequestId: "req-warmup",
        conditionVariable: "token",
        conditionOperator: "^=",
        conditionValue: "tok_",
        stopOnFail: true,
      },
    ];

    const executeRequest = async (targetId: string) => {
      executedIds.push(targetId);
      if (targetId === "req-login") {
        envVars.token = "tok_live_123";
      }
      return makeExecutionResult(targetId);
    };

    // First run: token is unset -> req-login RUNS and sets token, then req-warmup sees token and RUNS
    const first = await executePreRequestChains(rules, {
      currentRequestId: "req-main",
      getVariable: (name) => envVars[name],
      interpolate,
      executeRequest,
    });

    expect(first.ok).toBe(true);
    expect(first.aborted).toBe(false);
    expect(first.executedCount).toBe(2);
    expect(first.skippedCount).toBe(0);
    expect(executedIds).toEqual(["req-login", "req-warmup"]);
    expect(first.traces.map((t) => t.outcome)).toEqual(["executed", "executed"]);

    // Second run: token is already populated -> req-login is SKIPPED, req-warmup RUNS
    executedIds.length = 0;
    const second = await executePreRequestChains(rules, {
      currentRequestId: "req-main",
      getVariable: (name) => envVars[name],
      interpolate,
      executeRequest,
    });

    expect(second.ok).toBe(true);
    expect(second.executedCount).toBe(1);
    expect(second.skippedCount).toBe(1);
    expect(executedIds).toEqual(["req-warmup"]);
    expect(second.traces[0]?.outcome).toBe("skipped");
    expect(second.traces[0]?.reason).toBe("condition-not-met");
    expect(second.traces[1]?.outcome).toBe("executed");
  });

  test("honors stopOnFail=true vs stopOnFail=false on network error and assertion failure", async () => {
    const executed: string[] = [];
    const rulesStop: ChainedRequestRule[] = [
      { id: "r1", enabled: true, targetRequestId: "req-fail-assert", conditionOperator: "*", stopOnFail: true },
      { id: "r2", enabled: true, targetRequestId: "req-after", conditionOperator: "*", stopOnFail: true },
    ];

    const stopped = await executePreRequestChains(rulesStop, {
      currentRequestId: "req-main",
      interpolate: (s) => s,
      executeRequest: async (id) => {
        executed.push(id);
        return makeExecutionResult(id, {
          assertionResults: [
            { id: "a1", source: "declarative", label: "status == 200", passed: false, expected: "200", actual: "401" },
          ],
        });
      },
    });

    expect(stopped.ok).toBe(false);
    expect(stopped.aborted).toBe(true);
    expect(stopped.abortCode).toBe("ERR_CHAIN_FAILED");
    expect(stopped.failedCount).toBe(1);
    expect(executed).toEqual(["req-fail-assert"]);
    expect(stopped.traces[0]?.outcome).toBe("failed");
    expect(stopped.traces[0]?.reason).toBe("assertion-failed");

    // With stopOnFail: false, subsequent rule still executes
    executed.length = 0;
    const rulesContinue: ChainedRequestRule[] = [
      { id: "r1", enabled: true, targetRequestId: "req-net-err", conditionOperator: "*", stopOnFail: false },
      { id: "r2", enabled: true, targetRequestId: "req-after", conditionOperator: "*", stopOnFail: true },
    ];

    const continued = await executePreRequestChains(rulesContinue, {
      currentRequestId: "req-main",
      interpolate: (s) => s,
      executeRequest: async (id) => {
        executed.push(id);
        if (id === "req-net-err") {
          return makeExecutionResult(id, {
            error: { code: "ECONNREFUSED", message: "Connection refused", phase: "network" },
          });
        }
        return makeExecutionResult(id);
      },
    });

    expect(continued.aborted).toBe(false);
    expect(continued.ok).toBe(false);
    expect(continued.failedCount).toBe(1);
    expect(continued.executedCount).toBe(1);
    expect(executed).toEqual(["req-net-err", "req-after"]);
  });

  test("guards against direct cycles, transitive cycles (A -> B -> A), and max recursion depth", async () => {
    // 1. Direct self-cycle: req-a chains req-a
    const selfCycle = await executePreRequestChains(
      [{ id: "r-self", enabled: true, targetRequestId: "req-a", conditionOperator: "*", stopOnFail: true }],
      {
        currentRequestId: "req-a",
        interpolate: (s) => s,
        executeRequest: async (id) => makeExecutionResult(id),
      },
    );
    expect(selfCycle.ok).toBe(false);
    expect(selfCycle.aborted).toBe(true);
    expect(selfCycle.abortCode).toBe("ERR_CHAIN_CYCLE");
    expect(selfCycle.abortReason).toContain("req-a -> req-a");
    expect(selfCycle.traces[0]?.outcome).toBe("blocked");

    // 2. Transitive cycle: req-a -> req-b -> req-a
    const graph: Record<string, ChainedRequestRule[]> = {
      "req-a": [{ id: "ab", enabled: true, targetRequestId: "req-b", conditionOperator: "*", stopOnFail: true }],
      "req-b": [{ id: "ba", enabled: true, targetRequestId: "req-a", conditionOperator: "*", stopOnFail: true }],
    };

    const runWithNestedChains = async (
      reqId: string,
      childCtx: ChildChainContext,
    ): Promise<ExecutionResult> => {
      const nestedRules = graph[reqId] ?? [];
      const summary = await executePreRequestChains(nestedRules, {
        currentRequestId: reqId,
        callStack: childCtx.callStack,
        depth: childCtx.depth,
        interpolate: (s) => s,
        executeRequest: runWithNestedChains,
      });
      if (summary.aborted) {
        return makeExecutionResult(reqId, {
          error: {
            code: summary.abortCode ?? "ERR_CHAIN_FAILED",
            message: summary.abortReason ?? "Chain aborted",
            phase: "preScript",
          },
        });
      }
      return makeExecutionResult(reqId);
    };

    const transitive = await executePreRequestChains(graph["req-a"]!, {
      currentRequestId: "req-a",
      interpolate: (s) => s,
      executeRequest: runWithNestedChains,
    });
    expect(transitive.ok).toBe(false);
    expect(transitive.aborted).toBe(true);
    expect(transitive.abortReason).toContain("req-a -> req-b -> req-a");

    // 3. Max recursion depth guard
    expect(DEFAULT_MAX_CHAIN_DEPTH).toBe(10);
    const maxDepthHit = await executePreRequestChains(
      [{ id: "r-deep", enabled: true, targetRequestId: "req-deep", conditionOperator: "*", stopOnFail: true }],
      {
        currentRequestId: "req-root",
        depth: 3,
        maxDepth: 3,
        interpolate: (s) => s,
        executeRequest: async (id) => makeExecutionResult(id),
      },
    );
    expect(maxDepthHit.ok).toBe(false);
    expect(maxDepthHit.aborted).toBe(true);
    expect(maxDepthHit.abortCode).toBe("ERR_CHAIN_MAX_DEPTH");
    expect(maxDepthHit.traces[0]?.reason).toBe("max-depth-exceeded");

    // 4. Non-cyclic sibling repeats ([step-1, step-2, step-1]) are allowed
    const siblingRuns: string[] = [];
    const siblings = await executePreRequestChains(
      [
        { id: "s1", enabled: true, targetRequestId: "step-1", conditionOperator: "*", stopOnFail: true },
        { id: "s2", enabled: true, targetRequestId: "step-2", conditionOperator: "*", stopOnFail: true },
        { id: "s3", enabled: true, targetRequestId: "step-1", conditionOperator: "*", stopOnFail: true },
      ],
      {
        currentRequestId: "req-main",
        interpolate: (s) => s,
        executeRequest: async (id) => {
          siblingRuns.push(id);
          return makeExecutionResult(id);
        },
      },
    );
    expect(siblings.ok).toBe(true);
    expect(siblingRuns).toEqual(["step-1", "step-2", "step-1"]);
  });
});
