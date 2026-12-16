import { describe, expect, it } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import {
  InMemorySecretStorage,
  OAuth2Error,
  OAuth2TokenStore,
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  formatOAuth2AuthorizationHeader,
  generateCodeChallenge,
  generateCodeVerifier,
  refreshAccessToken,
  requestClientCredentialsToken,
  requestPasswordToken,
  type OAuth2AuthConfig,
  type OAuth2FetchFn,
  type OAuth2LogEntry,
  type SecretStorageBackend,
} from "../../src/core/auth/oauth2";
import {
  AWS4_ALGORITHM,
  UNSIGNED_PAYLOAD_HASH,
  awsUriEncode,
  deriveAwsSigningKey,
  signAwsV4,
} from "../../src/core/auth/awsSigV4";
import {
  buildDigestAuthorization,
  parseDigestChallenge,
  parseDigestChallenges,
} from "../../src/core/auth/digest";
import {
  NTLM_AV_ID,
  NTLM_FLAGS,
  buildNtlmAuthHeader,
  createType1Message,
  createType3Message,
  dateToWindowsFiletime,
  extractNtlmChallenge,
  md4,
  ntlmHash,
  ntowfv2,
  parseType2Message,
} from "../../src/core/auth/ntlm";

// ---------------------------------------------------------------------------
// 1. OAuth 2.0
// ---------------------------------------------------------------------------
describe("OAuth 2.0", () => {
  const baseConfig: OAuth2AuthConfig = {
    type: "oauth2",
    grantType: "authorization_code",
    authUrl: "https://auth.example.com/authorize",
    tokenUrl: "https://auth.example.com/oauth/token",
    callbackUrl: "http://localhost:8765/callback",
    clientId: "client-123",
    clientSecret: "secret-456",
    scope: "openid profile email",
    state: "state-xyz",
    clientAuth: "header",
    tokenPrefix: "Bearer",
    autoRefresh: true,
  };

  it("matches RFC 7636 Appendix B PKCE S256 test vector", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = generateCodeChallenge(verifier, "S256");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(generateCodeChallenge(verifier, "plain")).toBe(verifier);
  });

  it("generates RFC 7636 compliant PKCE code_verifiers and validates bounds", () => {
    const vDefault = generateCodeVerifier();
    expect(vDefault.length).toBe(64);
    expect(vDefault).toMatch(/^[A-Za-z0-9\-._~]{64}$/);

    const vMin = generateCodeVerifier(43);
    const vMax = generateCodeVerifier(128);
    expect(vMin.length).toBe(43);
    expect(vMax.length).toBe(128);

    expect(() => generateCodeVerifier(42)).toThrow(RangeError);
    expect(() => generateCodeVerifier(129)).toThrow(RangeError);
    expect(() => generateCodeVerifier(64.5)).toThrow(RangeError);
  });

  it("builds authorization_code URL with PKCE, audience, resource, and enabled customParams", () => {
    const built = buildAuthorizationUrl(
      {
        ...baseConfig,
        authUrl: "https://auth.example.com/authorize?prompt=consent",
        usePkce: true,
        pkceMethod: "S256",
        audience: "https://api.example.com",
        resource: "urn:resource:billing",
        customParams: [
          { id: "1", name: "acr_values", value: "mfa", enabled: true },
          { id: "2", name: "disabled_param", value: "skip", enabled: false },
        ],
      },
      {
        codeVerifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        extraParams: { login_hint: "user@example.com" },
      },
    );

    const parsed = new URL(built.url);
    expect(parsed.origin + parsed.pathname).toBe("https://auth.example.com/authorize");
    expect(parsed.searchParams.get("prompt")).toBe("consent");
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("client_id")).toBe("client-123");
    expect(parsed.searchParams.get("redirect_uri")).toBe("http://localhost:8765/callback");
    expect(parsed.searchParams.get("scope")).toBe("openid profile email");
    expect(parsed.searchParams.get("state")).toBe("state-xyz");
    expect(parsed.searchParams.get("audience")).toBe("https://api.example.com");
    expect(parsed.searchParams.get("resource")).toBe("urn:resource:billing");
    expect(parsed.searchParams.get("code_challenge")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("acr_values")).toBe("mfa");
    expect(parsed.searchParams.get("disabled_param")).toBeNull();
    expect(parsed.searchParams.get("login_hint")).toBe("user@example.com");
    expect(built.codeVerifier).toBe("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
  });

  it("builds implicit URL and omits empty scope", () => {
    const built = buildAuthorizationUrl({
      ...baseConfig,
      grantType: "implicit",
      scope: "   ",
      usePkce: true, // ignored for implicit
    });
    const parsed = new URL(built.url);
    expect(parsed.searchParams.get("response_type")).toBe("token");
    expect(parsed.searchParams.has("scope")).toBe(false);
    expect(parsed.searchParams.has("code_challenge")).toBe(false);
  });

  it("exchanges authorization code using Basic header auth, PKCE verifier, and Origin header", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    const logs: OAuth2LogEntry[] = [];

    const mockFetch: OAuth2FetchFn = async (url, init) => {
      capturedUrl = url;
      capturedHeaders = init?.headers ?? {};
      capturedBody = init?.body ?? "";
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            access_token: "acc-1",
            refresh_token: "ref-1",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "openid profile",
          }),
      };
    };

    const fixedNow = 1_700_000_000_000;
    const token = await exchangeAuthorizationCode(
      {
        ...baseConfig,
        origin: "https://spa.example.com",
        audience: "https://api.example.com",
      },
      { code: "auth-code-99", codeVerifier: "verifier-abc" },
      { fetchFn: mockFetch, now: () => fixedNow, logger: (e) => logs.push(e) },
    );

    expect(capturedUrl).toBe("https://auth.example.com/oauth/token");
    expect(capturedHeaders["Authorization"]).toBe(
      `Basic ${Buffer.from("client-123:secret-456").toString("base64")}`,
    );
    expect(capturedHeaders["Origin"]).toBe("https://spa.example.com");

    const params = new URLSearchParams(capturedBody);
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("code")).toBe("auth-code-99");
    expect(params.get("code_verifier")).toBe("verifier-abc");
    expect(params.get("redirect_uri")).toBe("http://localhost:8765/callback");
    expect(params.get("audience")).toBe("https://api.example.com");
    expect(params.has("client_id")).toBe(false);
    expect(params.has("client_secret")).toBe(false);

    expect(token.accessToken).toBe("acc-1");
    expect(token.refreshToken).toBe("ref-1");
    expect(token.obtainedAt).toBe(fixedNow);
    expect(token.expiresAt).toBe(fixedNow + 3_600_000);
    expect(logs.length).toBe(2);
  });

  it("supports body clientAuth for client_credentials and password grants with resource", async () => {
    const calls: Array<{ headers: Record<string, string>; body: URLSearchParams }> = [];
    const mockFetch: OAuth2FetchFn = async (_url, init) => {
      calls.push({
        headers: init?.headers ?? {},
        body: new URLSearchParams(init?.body ?? ""),
      });
      return {
        ok: true,
        status: 200,
        text: async () => "access_token=form-tok&token_type=bearer&expires_in=120",
      };
    };

    const ccConfig: OAuth2AuthConfig = {
      ...baseConfig,
      grantType: "client_credentials",
      clientAuth: "body",
      resource: "https://graph.example.com",
    };

    const ccToken = await requestClientCredentialsToken(ccConfig, { fetchFn: mockFetch });
    expect(ccToken.accessToken).toBe("form-tok");
    expect(ccToken.expiresIn).toBe(120);
    expect(calls[0]?.headers["Authorization"]).toBeUndefined();
    expect(calls[0]?.body.get("grant_type")).toBe("client_credentials");
    expect(calls[0]?.body.get("client_id")).toBe("client-123");
    expect(calls[0]?.body.get("client_secret")).toBe("secret-456");
    expect(calls[0]?.body.get("resource")).toBe("https://graph.example.com");

    const pwConfig: OAuth2AuthConfig = {
      ...ccConfig,
      grantType: "password",
      username: "alice",
      password: "pw!",
    };
    await requestPasswordToken(pwConfig, undefined, { fetchFn: mockFetch });
    expect(calls[1]?.body.get("grant_type")).toBe("password");
    expect(calls[1]?.body.get("username")).toBe("alice");
    expect(calls[1]?.body.get("password")).toBe("pw!");
    expect(calls[1]?.body.get("resource")).toBe("https://graph.example.com");
  });

  it("preserves original refreshToken when server does not rotate it and throws OAuth2Error on failure", async () => {
    const mockRefreshFetch: OAuth2FetchFn = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({ access_token: "acc-2", token_type: "Bearer", expires_in: 600 }),
    });

    const refreshed = await refreshAccessToken(baseConfig, "orig-refresh", {
      fetchFn: mockRefreshFetch,
    });
    expect(refreshed.accessToken).toBe("acc-2");
    expect(refreshed.refreshToken).toBe("orig-refresh");

    const mockErrorFetch: OAuth2FetchFn = async () => ({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      text: async () =>
        JSON.stringify({
          error: "invalid_grant",
          error_description: "Refresh token revoked",
        }),
    });

    let caught: unknown;
    try {
      await refreshAccessToken(baseConfig, "bad-refresh", { fetchFn: mockErrorFetch });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OAuth2Error);
    const oauthErr = caught as OAuth2Error;
    expect(oauthErr.status).toBe(400);
    expect(oauthErr.oauthError).toBe("invalid_grant");
    expect(oauthErr.oauthErrorDescription).toBe("Refresh token revoked");
  });

  it("isolates tokens per environment and auto-refreshes expired tokens within skew window", async () => {
    let currentTime = 1_700_000_000_000;
    const rawMap = new Map<string, string>();
    const customSecretStorage: SecretStorageBackend = {
      get: async (k) => rawMap.get(k),
      store: async (k, v) => {
        rawMap.set(k, v);
      },
      delete: async (k) => {
        rawMap.delete(k);
      },
    };

    const store = new OAuth2TokenStore({
      backend: customSecretStorage,
      expirySkewSeconds: 30,
      now: () => currentTime,
    });

    // Save distinct tokens for staging vs prod under the same ownerId
    await store.saveToken(
      { ownerId: "req-1", environmentId: "env-staging", saveTokenPerEnvironment: true },
      {
        accessToken: "staging-tok",
        tokenType: "Bearer",
        refreshToken: "staging-ref",
        obtainedAt: currentTime,
        expiresIn: 100,
        expiresAt: currentTime + 100_000,
      },
    );
    await store.saveToken(
      { ownerId: "req-1", environmentId: "env-prod", saveTokenPerEnvironment: true },
      {
        accessToken: "prod-tok",
        tokenType: "Bearer",
        obtainedAt: currentTime,
        expiresIn: 100,
        expiresAt: currentTime + 100_000,
      },
    );

    let fetchCount = 0;
    const mockFetch: OAuth2FetchFn = async (_url, init) => {
      fetchCount++;
      const body = new URLSearchParams(init?.body ?? "");
      if (body.get("grant_type") === "refresh_token") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              access_token: "staging-tok-refreshed",
              refresh_token: "staging-ref-2",
              token_type: "Bearer",
              expires_in: 300,
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            access_token: "cc-fresh",
            token_type: "Bearer",
            expires_in: 300,
          }),
      };
    };

    // Valid cache hit (no network call)
    const hit = await store.getValidToken(
      { ownerId: "req-1", environmentId: "env-staging", saveTokenPerEnvironment: true },
      baseConfig,
      { fetchFn: mockFetch },
    );
    expect(hit?.accessToken).toBe("staging-tok");
    expect(fetchCount).toBe(0);

    // Advance time into the 30-second skew window (t + 75s >= expiresAt - 30s)
    currentTime += 75_000;
    const refreshed = await store.getValidToken(
      { ownerId: "req-1", environmentId: "env-staging", saveTokenPerEnvironment: true },
      baseConfig,
      { fetchFn: mockFetch },
    );
    expect(refreshed?.accessToken).toBe("staging-tok-refreshed");
    expect(refreshed?.refreshToken).toBe("staging-ref-2");
    expect(fetchCount).toBe(1);

    // Prod token remains completely isolated and untouched
    const prodRaw = await store.getToken({
      ownerId: "req-1",
      environmentId: "env-prod",
      saveTokenPerEnvironment: true,
    });
    expect(prodRaw?.accessToken).toBe("prod-tok");

    // autoRefresh: false returns undefined when expired
    const noRefresh = await store.getValidToken(
      { ownerId: "req-1", environmentId: "env-prod", saveTokenPerEnvironment: true },
      { ...baseConfig, autoRefresh: false },
      { fetchFn: mockFetch },
    );
    expect(noRefresh).toBeUndefined();

    // client_credentials auto-fetches when cache is empty (default InMemorySecretStorage)
    const memStore = new OAuth2TokenStore({
      backend: new InMemorySecretStorage(),
      now: () => currentTime,
    });
    const ccFresh = await memStore.getValidToken(
      { ownerId: "col-1" },
      { ...baseConfig, grantType: "client_credentials" },
      { fetchFn: mockFetch },
    );
    expect(ccFresh?.accessToken).toBe("cc-fresh");
    expect(formatOAuth2AuthorizationHeader(ccFresh!, "JWT")).toBe("JWT cc-fresh");
    expect(formatOAuth2AuthorizationHeader(ccFresh!, "")).toBe("cc-fresh");

    // Non-per-environment key ignores environmentId and deleteToken clears it
    expect(
      memStore.buildKey({ ownerId: "col-1", environmentId: "env-a", saveTokenPerEnvironment: false }),
    ).toBe(
      memStore.buildKey({ ownerId: "col-1", environmentId: "env-b", saveTokenPerEnvironment: false }),
    );
    await memStore.deleteToken({ ownerId: "col-1" });
    expect(await memStore.getToken({ ownerId: "col-1" })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 2. AWS Signature Version 4
// ---------------------------------------------------------------------------
describe("AWS Signature v4", () => {
  it("matches official AWS SigV4 IAM GET canonical test vector", () => {
    const result = signAwsV4({
      method: "GET",
      url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        Host: "iam.amazonaws.com",
      },
      accessKey: "AKIDEXAMPLE",
      secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "iam",
      addAuthTo: "header",
      timestamp: "20150830T123600Z",
    });

    expect(result.canonicalRequest).toBe(
      [
        "GET",
        "/",
        "Action=ListUsers&Version=2010-05-08",
        "content-type:application/x-www-form-urlencoded; charset=utf-8",
        "host:iam.amazonaws.com",
        "x-amz-date:20150830T123600Z",
        "",
        "content-type;host;x-amz-date",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ].join("\n"),
    );

    expect(result.stringToSign).toBe(
      [
        AWS4_ALGORITHM,
        "20150830T123600Z",
        "20150830/us-east-1/iam/aws4_request",
        "f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59",
      ].join("\n"),
    );

    expect(result.signature).toBe(
      "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7",
    );
    expect(result.authorizationHeader).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7",
    );
    expect(result.headers["X-Amz-Date"]).toBe("20150830T123600Z");
    expect(result.headers["Authorization"]).toBe(result.authorizationHeader);
  });

  it("matches official AWS S3 GET object test vector (with X-Amz-Content-Sha256)", () => {
    const result = signAwsV4({
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      headers: {
        Range: "bytes=0-9",
      },
      accessKey: "AKIAIOSFODNN7EXAMPLE",
      secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "s3",
      addAuthTo: "header",
      timestamp: "20130524T000000Z",
    });

    expect(result.headers["X-Amz-Content-Sha256"]).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(result.signedHeaders).toBe("host;range;x-amz-content-sha256;x-amz-date");
    expect(result.signature).toBe(
      "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("matches official AWS S3 PUT object with body test vector", () => {
    const result = signAwsV4({
      method: "PUT",
      url: "https://examplebucket.s3.amazonaws.com/test$file.text",
      headers: {
        Date: "Fri, 24 May 2013 00:00:00 GMT",
        "x-amz-storage-class": "REDUCED_REDUNDANCY",
      },
      body: "Welcome to Amazon S3.",
      accessKey: "AKIAIOSFODNN7EXAMPLE",
      secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "s3",
      addAuthTo: "header",
      timestamp: "20130524T000000Z",
    });

    expect(result.payloadHash).toBe(
      "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    );
    expect(result.signature).toBe(
      "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
    );
  });

  it("matches official AWS S3 presigned query URL test vector", () => {
    const result = signAwsV4({
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      accessKey: "AKIAIOSFODNN7EXAMPLE",
      secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "s3",
      addAuthTo: "query",
      timestamp: "20130524T000000Z",
      expiresInSeconds: 86400,
    });

    expect(result.mode).toBe("query");
    expect(result.payloadHash).toBe(UNSIGNED_PAYLOAD_HASH);
    expect(result.signedHeaders).toBe("host");
    expect(result.signature).toBe(
      "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
    expect(result.queryParams["X-Amz-Algorithm"]).toBe(AWS4_ALGORITHM);
    expect(result.queryParams["X-Amz-Credential"]).toBe(
      "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
    );
    expect(result.queryParams["X-Amz-Date"]).toBe("20130524T000000Z");
    expect(result.queryParams["X-Amz-Expires"]).toBe("86400");
    expect(result.queryParams["X-Amz-SignedHeaders"]).toBe("host");
    expect(result.queryParams["X-Amz-Signature"]).toBe(result.signature);
    expect(result.signedUrl).toContain(`X-Amz-Signature=${result.signature}`);
  });

  it("handles sessionToken, RFC 3986 encoding, duplicate query sorting, and header normalization", () => {
    expect(awsUriEncode("a!b'c(d)e*f ~/_", true)).toBe(
      "a%21b%27c%28d%29e%2Af%20~%2F_",
    );
    expect(awsUriEncode("/a/b", false)).toBe("/a/b");

    const key = deriveAwsSigningKey(
      "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      "20150830",
      "us-east-1",
      "iam",
    );
    expect(key.toString("hex")).toBe(
      "c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9",
    );

    const headerRes = signAwsV4({
      method: "POST",
      url: "https://api.example.com/v1/items?b=2&a=2&a=1",
      headers: [
        { name: "X-Custom", value: "  foo   bar  " },
        { name: "x-custom", value: "baz" },
      ],
      body: '{"ok":true}',
      accessKey: "AKIA_TEST",
      secretKey: "SECRET_TEST",
      sessionToken: "SESSION_TOK",
      region: "sa-east-1",
      service: "execute-api",
      addAuthTo: "header",
      timestamp: new Date("2025-01-15T10:20:30Z"),
      includePayloadHashHeader: true,
    });

    expect(headerRes.headers["X-Amz-Security-Token"]).toBe("SESSION_TOK");
    expect(headerRes.headers["X-Amz-Content-Sha256"]).toBe(headerRes.payloadHash);
    expect(headerRes.canonicalRequest).toContain("a=1&a=2&b=2");
    expect(headerRes.canonicalRequest).toContain("x-custom:foo bar,baz");

    const queryRes = signAwsV4({
      method: "GET",
      url: "https://api.example.com/v1/items?z=1",
      accessKey: "AKIA_TEST",
      secretKey: "SECRET_TEST",
      sessionToken: "SESSION_TOK",
      region: "sa-east-1",
      service: "execute-api",
      addAuthTo: "query",
      timestamp: new Date("2025-01-15T10:20:30Z"),
    });
    expect(queryRes.queryParams["X-Amz-Security-Token"]).toBe("SESSION_TOK");
    expect(queryRes.signedUrl).toContain("X-Amz-Security-Token=SESSION_TOK");
  });
});

// ---------------------------------------------------------------------------
// 3. HTTP Digest Authentication (RFC 7616 & RFC 2617)
// ---------------------------------------------------------------------------
describe("Digest Auth (RFC 7616 / RFC 2617)", () => {
  it("matches RFC 2617 §3.5 MD5 qop=auth test vector", () => {
    const header =
      'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"';
    const challenge = parseDigestChallenge(header);

    expect(challenge.realm).toBe("testrealm@host.com");
    expect(challenge.nonce).toBe("dcd98b7102dd2f0e8b11d0f600bfb0c093");
    expect(challenge.opaque).toBe("5ccc069c403ebaf9f0171e9517f40e41");
    expect(challenge.algorithm).toBe("MD5");
    expect(challenge.qop).toEqual(["auth", "auth-int"]);

    const auth = buildDigestAuthorization(
      challenge,
      { username: "Mufasa", password: "Circle Of Life" },
      "GET",
      "/dir/index.html",
      undefined,
      1,
      "0a4f113b",
    );

    expect(auth).toContain('username="Mufasa"');
    expect(auth).toContain('realm="testrealm@host.com"');
    expect(auth).toContain("qop=auth");
    expect(auth).toContain("nc=00000001");
    expect(auth).toContain('cnonce="0a4f113b"');
    expect(auth).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(auth).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  });

  it("matches RFC 7616 §3.9.1 SHA-256 qop=auth test vector", () => {
    const header =
      'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"';
    const challenge = parseDigestChallenge(header);
    expect(challenge.algorithm).toBe("SHA-256");

    const auth = buildDigestAuthorization(
      challenge,
      { username: "Mufasa", password: "Circle of Life" },
      "GET",
      "/dir/index.html",
      undefined,
      "00000001",
      "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ",
    );

    expect(auth).toContain("algorithm=SHA-256");
    expect(auth).toContain(
      'response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"',
    );
  });

  it("computes MD5-sess, SHA-256-sess, qop=auth-int, and legacy no-qop responses accurately", () => {
    // MD5-sess + qop=auth-int
    const md5SessChallenge = parseDigestChallenge(
      'Digest realm="api", nonce="nonce123", algorithm=MD5-sess, qop="auth-int"',
    );
    const body = '{"hello":"world"}';
    const cnonce = "clientnonce99";
    const authIntHeader = buildDigestAuthorization(
      md5SessChallenge,
      { username: "admin", password: "secret" },
      "POST",
      "/items",
      body,
      2,
      cnonce,
    );

    const md5Hex = (s: string) => createHash("md5").update(s).digest("hex");
    const ha1 = md5Hex(`${md5Hex("admin:api:secret")}:nonce123:${cnonce}`);
    const ha2 = md5Hex(`POST:/items:${md5Hex(body)}`);
    const expectedResp = md5Hex(`${ha1}:nonce123:00000002:${cnonce}:auth-int:${ha2}`);
    expect(authIntHeader).toContain("algorithm=MD5-sess");
    expect(authIntHeader).toContain("qop=auth-int");
    expect(authIntHeader).toContain("nc=00000002");
    expect(authIntHeader).toContain(`response="${expectedResp}"`);

    // SHA-256-sess
    const shaSessHeader = buildDigestAuthorization(
      'Digest realm="api", nonce="n2", algorithm=SHA-256-sess, qop="auth"',
      { username: "bob", password: "pw" },
      "GET",
      "/me",
      undefined,
      1,
      "cn1",
    );
    const shaHex = (s: string) => createHash("sha256").update(s).digest("hex");
    const shaHa1 = shaHex(`${shaHex("bob:api:pw")}:n2:cn1`);
    const shaHa2 = shaHex("GET:/me");
    const shaExpected = shaHex(`${shaHa1}:n2:00000001:cn1:auth:${shaHa2}`);
    expect(shaSessHeader).toContain("algorithm=SHA-256-sess");
    expect(shaSessHeader).toContain(`response="${shaExpected}"`);

    // Legacy RFC 2617 (no qop)
    const legacyHeader = buildDigestAuthorization(
      'Digest realm="legacy", nonce="oldnonce"',
      { username: "user", password: "pass" },
      "GET",
      "/old",
    );
    const legacyHa1 = md5Hex("user:legacy:pass");
    const legacyHa2 = md5Hex("GET:/old");
    const legacyResp = md5Hex(`${legacyHa1}:oldnonce:${legacyHa2}`);
    expect(legacyHeader).not.toContain("qop=");
    expect(legacyHeader).not.toContain("nc=");
    expect(legacyHeader).not.toContain("cnonce=");
    expect(legacyHeader).toContain(`response="${legacyResp}"`);
  });

  it("parses multiple WWW-Authenticate challenges, prefers SHA-256, and supports userhash", () => {
    const multiHeader =
      'Digest realm="corp", nonce="n1", algorithm=MD5, qop="auth", Digest realm="corp", nonce="n2", algorithm=SHA-256, qop="auth", userhash=true, stale=true';
    const all = parseDigestChallenges(multiHeader);
    expect(all.length).toBe(2);

    const best = parseDigestChallenge(multiHeader);
    expect(best.algorithm).toBe("SHA-256");
    expect(best.nonce).toBe("n2");
    expect(best.stale).toBe(true);
    expect(best.userhash).toBe(true);

    const auth = buildDigestAuthorization(
      best,
      { username: "alice", password: "pw" },
      "GET",
      "/secret",
      undefined,
      1,
      "cn",
    );
    const expectedUserHash = createHash("sha256").update("alice:corp").digest("hex");
    expect(auth).toContain(`username="${expectedUserHash}"`);
    expect(auth).toContain("userhash=true");

    // Mixed Basic + Digest with escaped quotes in realm
    const mixed = parseDigestChallenge(
      'Basic realm="basic", Digest realm="my \\"quoted\\" realm", nonce="abc", qop="auth"',
    );
    expect(mixed.realm).toBe('my "quoted" realm');
    expect(mixed.nonce).toBe("abc");
  });
});

// ---------------------------------------------------------------------------
// 4. NTLM Authentication (MD4 + NTLMv2 Type 1 / 2 / 3)
// ---------------------------------------------------------------------------
describe("NTLM Auth (MD4 & NTLMv2 Type 1/2/3)", () => {
  it("matches official RFC 1320 MD4 test vectors", () => {
    const vectors: Array<[string, string]> = [
      ["", "31d6cfe0d16ae931b73c59d7e0c089c0"],
      ["a", "bde52cb31de33e46245e05fbdbd6fb24"],
      ["abc", "a448017aaf21d8525fc10ae87aa6729d"],
      ["message digest", "d9130a8164549fe818874806e1c7014b"],
      ["abcdefghijklmnopqrstuvwxyz", "d79e1c308aa5bbcdeea8ed63df412da9"],
      [
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
        "043f8582f241db351ce627e153e7f0e4",
      ],
      [
        "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
        "e33b4ddc9c38f2199c3e7b164fcc0536",
      ],
    ];

    for (const [input, expected] of vectors) {
      expect(md4(input).toString("hex")).toBe(expected);
    }
  });

  it("matches MS-NLMP §4.2.4 NTLM hash and NTOWFv2 test vectors", () => {
    // MS-NLMP §4.2.4.1.1: Password = "Password"
    expect(ntlmHash("Password").toString("hex")).toBe(
      "a4f49c406510bdcab6824ee7c30fd852",
    );
    // MS-NLMP §4.2.4.1.1: User = "User", UserDom = "Domain", Password = "Password"
    expect(ntowfv2("Password", "User", "Domain").toString("hex")).toBe(
      "0c868a403bfd7a93a3001ef22ef02e3f",
    );
  });

  it("performs full Type 1 -> Type 2 -> Type 3 NTLMv2 round-trip and verifies cryptographic responses", () => {
    // Step 1: Type 1 message
    const type1B64 = createType1Message("CORP", "WORKSTATION1");
    const type1Buf = Buffer.from(type1B64, "base64");
    expect(type1Buf.subarray(0, 8).toString("ascii")).toBe("NTLMSSP\0");
    expect(type1Buf.readUInt32LE(8)).toBe(1);
    const t1Flags = type1Buf.readUInt32LE(12);
    expect((t1Flags & NTLM_FLAGS.NEGOTIATE_OEM_DOMAIN_SUPPLIED) !== 0).toBe(true);
    expect((t1Flags & NTLM_FLAGS.NEGOTIATE_OEM_WORKSTATION_SUPPLIED) !== 0).toBe(true);
    expect(buildNtlmAuthHeader(type1B64)).toBe(`NTLM ${type1B64}`);

    // Step 2: Construct realistic server Type 2 Challenge with targetName + targetInfo (including MsvAvTimestamp)
    const serverChallenge = Buffer.from("0123456789abcdef", "hex");
    const targetNameBuf = Buffer.from("CORP", "utf16le");
    const serverTime = dateToWindowsFiletime(new Date("2025-05-01T12:00:00Z"));
    const nbDomainName = Buffer.from("CORP", "utf16le");

    // AV_PAIRs: MsvAvNbDomainName + MsvAvTimestamp + MsvAvEOL
    const avPair1 = Buffer.alloc(4 + nbDomainName.length);
    avPair1.writeUInt16LE(NTLM_AV_ID.NB_DOMAIN_NAME, 0);
    avPair1.writeUInt16LE(nbDomainName.length, 2);
    nbDomainName.copy(avPair1, 4);

    const avPair2 = Buffer.alloc(4 + 8);
    avPair2.writeUInt16LE(NTLM_AV_ID.TIMESTAMP, 0);
    avPair2.writeUInt16LE(8, 2);
    serverTime.copy(avPair2, 4);

    const avEol = Buffer.alloc(4); // 0x0000, 0x0000
    const targetInfo = Buffer.concat([avPair1, avPair2, avEol]);

    const t2Flags =
      NTLM_FLAGS.NEGOTIATE_UNICODE |
      NTLM_FLAGS.REQUEST_TARGET |
      NTLM_FLAGS.NEGOTIATE_NTLM |
      NTLM_FLAGS.NEGOTIATE_EXTENDED_SESSIONSECURITY |
      NTLM_FLAGS.NEGOTIATE_TARGET_INFO;

    const t2HeaderLen = 48;
    const t2Buf = Buffer.alloc(t2HeaderLen + targetNameBuf.length + targetInfo.length);
    Buffer.from("NTLMSSP\0", "ascii").copy(t2Buf, 0);
    t2Buf.writeUInt32LE(2, 8);
    // TargetNameFields at offset 12
    t2Buf.writeUInt16LE(targetNameBuf.length, 12);
    t2Buf.writeUInt16LE(targetNameBuf.length, 14);
    t2Buf.writeUInt32LE(t2HeaderLen, 16);
    // Flags at offset 20
    t2Buf.writeUInt32LE(t2Flags >>> 0, 20);
    // ServerChallenge at offset 24
    serverChallenge.copy(t2Buf, 24);
    // TargetInfoFields at offset 40
    const targetInfoOffset = t2HeaderLen + targetNameBuf.length;
    t2Buf.writeUInt16LE(targetInfo.length, 40);
    t2Buf.writeUInt16LE(targetInfo.length, 42);
    t2Buf.writeUInt32LE(targetInfoOffset, 44);

    targetNameBuf.copy(t2Buf, t2HeaderLen);
    targetInfo.copy(t2Buf, targetInfoOffset);

    const t2B64 = t2Buf.toString("base64");
    const wwwAuthHeader = `NTLM ${t2B64}`;
    expect(extractNtlmChallenge(wwwAuthHeader)).toBe(t2B64);

    const parsedType2 = parseType2Message(wwwAuthHeader);
    expect(parsedType2.targetName).toBe("CORP");
    expect(parsedType2.serverChallengeHex).toBe("0123456789abcdef");
    expect(parsedType2.targetInfo?.equals(targetInfo)).toBe(true);
    expect(parsedType2.serverTimestamp?.equals(serverTime)).toBe(true);
    expect(parsedType2.targetInfoPairs?.length).toBe(2);

    // Step 3: Build Type 3 Authenticate message with deterministic clientChallenge
    const clientChallenge = Buffer.from("aaaaaaaaaaaaaaaa", "hex");
    const type3B64 = createType3Message(
      parsedType2,
      "User",
      "Password",
      "CORP",
      "WORKSTATION1",
      { clientChallenge },
    );

    const t3Buf = Buffer.from(type3B64, "base64");
    expect(t3Buf.subarray(0, 8).toString("ascii")).toBe("NTLMSSP\0");
    expect(t3Buf.readUInt32LE(8)).toBe(3);

    const readField = (fieldOff: number): Buffer => {
      const len = t3Buf.readUInt16LE(fieldOff);
      const off = t3Buf.readUInt32LE(fieldOff + 4);
      return t3Buf.subarray(off, off + len);
    };

    const lmResp = readField(12);
    const ntResp = readField(20);
    const domainField = readField(28).toString("utf16le");
    const userField = readField(36).toString("utf16le");
    const workstationField = readField(44).toString("utf16le");

    expect(domainField).toBe("CORP");
    expect(userField).toBe("User");
    expect(workstationField).toBe("WORKSTATION1");
    expect(lmResp.length).toBe(24);
    expect(lmResp.subarray(16).equals(clientChallenge)).toBe(true);

    // Independently verify NTProofStr and LMv2 HMAC-MD5
    const responseKey = ntowfv2("Password", "User", "CORP");
    const expectedLmMac = createHmac("md5", responseKey)
      .update(Buffer.concat([serverChallenge, clientChallenge]))
      .digest();
    expect(lmResp.subarray(0, 16).equals(expectedLmMac)).toBe(true);

    const ntProofStr = ntResp.subarray(0, 16);
    const ntBlob = ntResp.subarray(16);
    expect(ntBlob[0]).toBe(0x01);
    expect(ntBlob[1]).toBe(0x01);
    expect(ntBlob.subarray(8, 16).equals(serverTime)).toBe(true);
    expect(ntBlob.subarray(16, 24).equals(clientChallenge)).toBe(true);

    const expectedNtProof = createHmac("md5", responseKey)
      .update(Buffer.concat([serverChallenge, ntBlob]))
      .digest();
    expect(ntProofStr.equals(expectedNtProof)).toBe(true);

    // Passing raw base64 Type 2 directly and defaulting domain to type2.targetName
    const type3FromStr = createType3Message(t2B64, "User", "Password", undefined, "", {
      clientChallenge,
    });
    expect(Buffer.from(type3FromStr, "base64").readUInt32LE(8)).toBe(3);

    // Rejects non-Type 2 message (e.g., Type 1 passed to parseType2Message)
    expect(() => parseType2Message(type1B64)).toThrow(/expected 2/);
  });
});
