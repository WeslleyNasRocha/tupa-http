import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as http2 from "node:http2";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import {
  NTLM_FLAGS,
  OAuth2TokenStore,
  type OAuth2TokenSet,
} from "../../src/core/auth";
import {
  executeHttpRequest,
  formatGraphqlQuery,
  type ClientCertificateConfig,
} from "../../src/core/http";
import {
  encryptSecretValue,
  decryptSecretValue,
  WorkspaceStorageRepository,
} from "../../src/core/storage";
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from "../../src/shared/constants";
import {
  createDefaultRequest,
  createEnvironmentVariable,
  createKeyValueItem,
  generateId,
  type Environment,
  type HttpRequest,
} from "../../src/shared/models";

function readIncomingBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function parseDigestAuthHeader(header: string): Record<string, string> {
  const params: Record<string, string> = {};
  const body = header.replace(/^Digest\s+/i, "");
  const regex = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const key = match[1]?.toLowerCase();
    const val = match[2] ?? match[3] ?? "";
    if (key) params[key] = val;
  }
  return params;
}

function buildMockNtlmType2(serverChallenge: Buffer): string {
  const targetNameBuf = Buffer.from("CORP", "utf16le");
  const headerLen = 32;
  const buf = Buffer.alloc(headerLen + targetNameBuf.length);
  Buffer.from("NTLMSSP\0", "ascii").copy(buf, 0);
  buf.writeUInt32LE(2, 8); // MessageType = 2 (Challenge)
  // TargetNameFields (offset 12)
  buf.writeUInt16LE(targetNameBuf.length, 12);
  buf.writeUInt16LE(targetNameBuf.length, 14);
  buf.writeUInt32LE(headerLen, 16);
  // NegotiateFlags (offset 20)
  const flags =
    NTLM_FLAGS.NEGOTIATE_UNICODE |
    NTLM_FLAGS.REQUEST_TARGET |
    NTLM_FLAGS.NEGOTIATE_NTLM |
    NTLM_FLAGS.NEGOTIATE_EXTENDED_SESSIONSECURITY;
  buf.writeUInt32LE(flags >>> 0, 20);
  // ServerChallenge (offset 24..31)
  serverChallenge.copy(buf, 24);
  targetNameBuf.copy(buf, headerLen);
  return buf.toString("base64");
}

function isOpensslAvailable(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

interface GeneratedCertBundle {
  caCertPath: string;
  serverCertPath: string;
  serverKeyPath: string;
  clientCertPath: string;
  clientKeyPath: string;
}

async function generateMtlsCertBundle(dir: string): Promise<GeneratedCertBundle> {
  const caKeyPath = path.join(dir, "ca.key");
  const caCertPath = path.join(dir, "ca.crt");
  const serverKeyPath = path.join(dir, "server.key");
  const serverCsrPath = path.join(dir, "server.csr");
  const serverCertPath = path.join(dir, "server.crt");
  const serverExtPath = path.join(dir, "server.ext");
  const clientKeyPath = path.join(dir, "client.key");
  const clientCsrPath = path.join(dir, "client.csr");
  const clientCertPath = path.join(dir, "client.crt");

  await fs.writeFile(
    serverExtPath,
    "subjectAltName=IP:127.0.0.1,DNS:localhost\n",
    "utf8",
  );

  // 1. CA key + self-signed CA cert
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      caKeyPath,
      "-out",
      caCertPath,
      "-days",
      "1",
      "-subj",
      "/CN=TupaTestCA",
    ],
    { stdio: "ignore" },
  );

  // 2. Server key + CSR + CA-signed cert with SAN=127.0.0.1,localhost
  execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      serverKeyPath,
      "-out",
      serverCsrPath,
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      serverCsrPath,
      "-CA",
      caCertPath,
      "-CAkey",
      caKeyPath,
      "-CAcreateserial",
      "-out",
      serverCertPath,
      "-days",
      "1",
      "-extfile",
      serverExtPath,
    ],
    { stdio: "ignore" },
  );

  // 3. Client key + CSR + CA-signed cert
  execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      clientKeyPath,
      "-out",
      clientCsrPath,
      "-subj",
      "/CN=TupaTestClient",
    ],
    { stdio: "ignore" },
  );
  execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      clientCsrPath,
      "-CA",
      caCertPath,
      "-CAkey",
      caKeyPath,
      "-CAcreateserial",
      "-out",
      clientCertPath,
      "-days",
      "1",
    ],
    { stdio: "ignore" },
  );

  return {
    caCertPath,
    serverCertPath,
    serverKeyPath,
    clientCertPath,
    clientKeyPath,
  };
}

let apiServer: http.Server;
let apiBaseUrl: string;
let apiPort: number;

let proxyServer: http.Server;
let proxyUrl: string;
let proxyForwardedUrls: string[] = [];
let proxyAuthHeaders: Array<string | undefined> = [];
let proxyConnectTargets: string[] = [];

let h2cServer: http2.Http2Server;
let h2cBaseUrl: string;

let mtlsServer: https.Server | null = null;
let mtlsPort = 0;
let h2SecureServer: http2.Http2SecureServer | null = null;
let h2SecurePort = 0;
let certBundle: GeneratedCertBundle | null = null;

let tmpDir: string;

// Server counters for assertions
let oauthTokenIssuedCount = 0;
let oauthRefreshCount = 0;
let digestRequestsReceived = 0;
let chainLoginHits = 0;
let chainProtectedHits = 0;
let chainBlockedMainHits = 0;

const DIGEST_REALM = "tupa-digest-realm";
const DIGEST_NONCE = "dcd98b7102dd2f0e8b11d0f600bfb0c093";
const DIGEST_OPAQUE = "5ccc069c403ebaf9f0171e9517f40e41";
const DIGEST_USER = "Mufasa";
const DIGEST_PASS = "CircleOfLife";

const NTLM_CHALLENGE = Buffer.from("0123456789abcdef", "hex");

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-m34-int-"));

  // ---- Main HTTP Mock API Server ----
  apiServer = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    // a) GraphQL endpoint
    if (pathname === "/graphql" && req.method === "POST") {
      const raw = (await readIncomingBody(req)).toString("utf8");
      const parsed = JSON.parse(raw) as {
        query: string;
        variables?: Record<string, unknown>;
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: {
            user: {
              id: parsed.variables?.id ?? null,
              role: parsed.variables?.role ?? null,
              queryReceived: parsed.query,
            },
          },
          receivedContentType: req.headers["content-type"],
        }),
      );
      return;
    }

    // b) OAuth 2.0 Token Endpoint (client_credentials + refresh_token)
    if (pathname === "/oauth/token" && req.method === "POST") {
      const raw = (await readIncomingBody(req)).toString("utf8");
      const form = new URLSearchParams(raw);
      const grantType = form.get("grant_type");

      // Validate Basic header or body credentials
      const authHeader = req.headers.authorization ?? "";
      let clientId = form.get("client_id") ?? "";
      let clientSecret = form.get("client_secret") ?? "";
      if (authHeader.startsWith("Basic ")) {
        const decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf8");
        const sep = decoded.indexOf(":");
        clientId = decoded.slice(0, sep);
        clientSecret = decoded.slice(sep + 1);
      }

      if (clientId !== "tupa-client" || clientSecret !== "tupa-secret-xyz") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_client" }));
        return;
      }

      if (grantType === "client_credentials") {
        oauthTokenIssuedCount++;
        const scope = form.get("scope") ?? "read";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: `oauth-cc-token-${oauthTokenIssuedCount}-${scope}`,
            token_type: "Bearer",
            expires_in: 3600,
            scope,
          }),
        );
        return;
      }

      if (grantType === "refresh_token") {
        const refreshTok = form.get("refresh_token");
        if (refreshTok !== "valid-refresh-tok-1") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        oauthRefreshCount++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: `oauth-refreshed-token-${oauthRefreshCount}`,
            token_type: "Bearer",
            expires_in: 3600,
            refresh_token: "valid-refresh-tok-2",
          }),
        );
        return;
      }

      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unsupported_grant_type" }));
      return;
    }

    if (pathname === "/oauth/protected") {
      const auth = req.headers.authorization ?? "";
      if (
        auth.startsWith("Bearer oauth-cc-token-") ||
        auth.startsWith("Bearer oauth-refreshed-token-")
      ) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, tokenSeen: auth }));
      } else {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      }
      return;
    }

    // c) Digest Auth (SHA-256, qop=auth) Endpoint
    if (pathname === "/digest/resource") {
      digestRequestsReceived++;
      const auth = req.headers.authorization;
      const challengeHeader = `Digest realm="${DIGEST_REALM}", qop="auth", algorithm=SHA-256, nonce="${DIGEST_NONCE}", opaque="${DIGEST_OPAQUE}"`;

      if (!auth || !auth.startsWith("Digest ")) {
        res.writeHead(401, {
          "WWW-Authenticate": challengeHeader,
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ error: "digest required" }));
        return;
      }

      const params = parseDigestAuthHeader(auth);
      const uri = `${urlObj.pathname}${urlObj.search}`;
      const ha1 = sha256Hex(`${DIGEST_USER}:${DIGEST_REALM}:${DIGEST_PASS}`);
      const ha2 = sha256Hex(`${req.method ?? "GET"}:${uri}`);
      const expectedResponse = sha256Hex(
        `${ha1}:${DIGEST_NONCE}:${params.nc}:${params.cnonce}:${params.qop}:${ha2}`,
      );

      if (
        params.username === DIGEST_USER &&
        params.realm === DIGEST_REALM &&
        params.nonce === DIGEST_NONCE &&
        params.opaque === DIGEST_OPAQUE &&
        params.response === expectedResponse
      ) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            authenticated: true,
            user: params.username,
            algorithm: params.algorithm,
          }),
        );
      } else {
        res.writeHead(401, {
          "WWW-Authenticate": challengeHeader,
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ error: "invalid digest credentials" }));
      }
      return;
    }

    // c2) Mock NTLM Endpoint (401 -> Type 1 -> Type 2 -> Type 3 -> 200)
    if (pathname === "/ntlm/resource") {
      const auth = req.headers.authorization ?? "";
      if (!auth) {
        res.writeHead(401, { "WWW-Authenticate": "NTLM" });
        res.end("ntlm required");
        return;
      }
      if (auth.startsWith("NTLM ")) {
        const msgBuf = Buffer.from(auth.slice(5).trim(), "base64");
        const msgType = msgBuf.length >= 12 ? msgBuf.readUInt32LE(8) : 0;
        if (msgType === 1) {
          const type2 = buildMockNtlmType2(NTLM_CHALLENGE);
          res.writeHead(401, { "WWW-Authenticate": `NTLM ${type2}` });
          res.end("ntlm type2 challenge");
          return;
        }
        if (msgType === 3) {
          const body = (await readIncomingBody(req)).toString("utf8");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ authenticated: true, ntlmType: 3, body }));
          return;
        }
      }
      res.writeHead(401, { "WWW-Authenticate": "NTLM" });
      res.end("invalid ntlm");
      return;
    }

    // d) AWS SigV4 Echo Endpoint
    if (pathname === "/aws/echo") {
      const body = (await readIncomingBody(req)).toString("utf8");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          headers: req.headers,
          query: Object.fromEntries(urlObj.searchParams.entries()),
          body,
        }),
      );
      return;
    }

    // e) Direct/Proxy Echo Endpoint
    if (pathname === "/proxy-target") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          directTarget: true,
          viaProxyHeader: req.headers["x-via-mock-proxy"] ?? null,
          query: urlObj.searchParams.get("q"),
        }),
      );
      return;
    }

    // g) Conditional Pre-Request Chaining Endpoints
    if (pathname === "/chain/login" && req.method === "POST") {
      chainLoginHits++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: `chain-token-${chainLoginHits}` }));
      return;
    }

    if (pathname === "/chain/fail-login" && req.method === "POST") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "login service down" }));
      return;
    }

    if (pathname === "/chain/protected" && req.method === "GET") {
      chainProtectedHits++;
      const auth = req.headers.authorization ?? "";
      if (auth.startsWith("Bearer chain-token-")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, auth }));
      } else {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }

    if (pathname === "/chain/blocked-main") {
      chainBlockedMainHits++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ reached: true }));
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", () => resolve()));
  const apiAddr = apiServer.address();
  if (!apiAddr || typeof apiAddr === "string") throw new Error("Failed to bind apiServer");
  apiPort = apiAddr.port;
  apiBaseUrl = `http://127.0.0.1:${apiPort}`;

  // ---- Mock HTTP Forward Proxy Server ----
  proxyServer = http.createServer(async (req, res) => {
    const targetRawUrl = req.url ?? "";
    proxyForwardedUrls.push(targetRawUrl);
    proxyAuthHeaders.push(req.headers["proxy-authorization"]);

    let targetUrl: URL;
    try {
      targetUrl = new URL(targetRawUrl);
    } catch {
      res.writeHead(400);
      res.end("Expected absolute URI in forward proxy request");
      return;
    }

    const reqBody = await readIncomingBody(req);
    const forwardHeaders: http.OutgoingHttpHeaders = {
      ...req.headers,
      "x-via-mock-proxy": "true",
    };
    delete forwardHeaders["proxy-authorization"];

    const proxyReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || 80,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: req.method,
        headers: forwardHeaders,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on("error", (err) => {
      res.writeHead(502);
      res.end(err.message);
    });

    if (reqBody.byteLength > 0) {
      proxyReq.write(reqBody);
    }
    proxyReq.end();
  });

  proxyServer.on("connect", (req, clientSocket, head) => {
    const targetAuthority = req.url ?? "";
    proxyConnectTargets.push(targetAuthority);
    const [host, portStr] = targetAuthority.split(":");
    const port = Number.parseInt(portStr ?? "443", 10);
    const upstream = net.connect(port, host || "127.0.0.1", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  });

  await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()));
  const proxyAddr = proxyServer.address();
  if (!proxyAddr || typeof proxyAddr === "string") throw new Error("Failed to bind proxyServer");
  proxyUrl = `http://proxyuser:proxypass@127.0.0.1:${proxyAddr.port}`;

  // ---- Mock Cleartext HTTP/2 (h2c) Server ----
  h2cServer = http2.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        protocol: "h2c",
        httpVersion: req.httpVersion,
        path: req.url,
        customHeader: req.headers["x-test-h2"] ?? null,
      }),
    );
  });
  await new Promise<void>((resolve) => h2cServer.listen(0, "127.0.0.1", () => resolve()));
  const h2cAddr = h2cServer.address();
  if (!h2cAddr || typeof h2cAddr === "string") throw new Error("Failed to bind h2cServer");
  h2cBaseUrl = `http://127.0.0.1:${h2cAddr.port}`;

  // ---- Optional OpenSSL-backed HTTPS mTLS & Secure HTTP/2 Servers ----
  if (isOpensslAvailable()) {
    const certDir = path.join(tmpDir, "certs");
    await fs.mkdir(certDir, { recursive: true });
    certBundle = await generateMtlsCertBundle(certDir);

    const [caCert, serverCert, serverKey] = await Promise.all([
      fs.readFile(certBundle.caCertPath),
      fs.readFile(certBundle.serverCertPath),
      fs.readFile(certBundle.serverKeyPath),
    ]);

    mtlsServer = https.createServer(
      {
        key: serverKey,
        cert: serverCert,
        ca: caCert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        const sock = req.socket as import("node:tls").TLSSocket & {
          getPeerCertificate?: () => { subject?: { CN?: string } };
        };
        const peerCert =
          typeof sock.getPeerCertificate === "function"
            ? sock.getPeerCertificate()
            : undefined;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            mtls: true,
            authorized: Boolean(sock.authorized),
            clientSubjectCN: peerCert?.subject?.CN ?? null,
          }),
        );
      },
    );
    await new Promise<void>((resolve) => mtlsServer!.listen(0, "127.0.0.1", () => resolve()));
    const mtlsAddr = mtlsServer.address();
    if (mtlsAddr && typeof mtlsAddr !== "string") {
      mtlsPort = mtlsAddr.port;
    }

    h2SecureServer = http2.createSecureServer(
      {
        key: serverKey,
        cert: serverCert,
        allowHTTP1: true,
      },
      (req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            secureH2: true,
            httpVersion: req.httpVersion,
            path: req.url,
          }),
        );
      },
    );
    await new Promise<void>((resolve) => h2SecureServer!.listen(0, "127.0.0.1", () => resolve()));
    const h2sAddr = h2SecureServer.address();
    if (h2sAddr && typeof h2sAddr !== "string") {
      h2SecurePort = h2sAddr.port;
    }
  }
});

afterAll(async () => {
  await Promise.all([
    new Promise<void>((resolve) => apiServer.close(() => resolve())),
    new Promise<void>((resolve) => proxyServer.close(() => resolve())),
    new Promise<void>((resolve) => h2cServer.close(() => resolve())),
    mtlsServer ? new Promise<void>((resolve) => mtlsServer!.close(() => resolve())) : Promise.resolve(),
    h2SecureServer
      ? new Promise<void>((resolve) => h2SecureServer!.close(() => resolve()))
      : Promise.resolve(),
  ]);
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("Milestone 3 & 4 Core Wiring Integration Tests (Real Local Servers)", () => {
  test("a) GraphQL request serializes interpolated query + JSONC variables and auto-sets Content-Type", async () => {
    const req = createDefaultRequest({
      method: "POST",
      url: `${apiBaseUrl}/graphql`,
      body: {
        type: "graphql",
        query: formatGraphqlQuery("query GetUser($id: ID!) { user(id: $id) { id name } }"),
        variables: `{
          // JSONC comment supported in GraphQL variables
          "id": "{{userId}}",
          "role": "{{userRole}}",
        }`,
      },
    });

    const out = await executeHttpRequest({
      request: req,
      requestVars: { userId: "usr-42", userRole: "architect" },
      settings: DEFAULT_SETTINGS,
    });

    expect(out.result.error).toBeUndefined();
    expect(out.result.response?.status).toBe(200);
    const body = JSON.parse(out.result.response!.bodyText!) as {
      data: { user: { id: string; role: string; queryReceived: string } };
      receivedContentType: string;
    };
    expect(body.receivedContentType).toBe("application/json");
    expect(body.data.user.id).toBe("usr-42");
    expect(body.data.user.role).toBe("architect");
    expect(body.data.user.queryReceived).toContain("query GetUser($id: ID!)");

    // Verify user explicit Content-Type overrides auto application/json
    const reqCustomCt = createDefaultRequest({
      method: "POST",
      url: `${apiBaseUrl}/graphql`,
      headers: [createKeyValueItem("Content-Type", "application/graphql+json")],
      body: {
        type: "graphql",
        query: "{ ping }",
        variables: "",
      },
    });

    const outCustom = await executeHttpRequest({
      request: reqCustomCt,
      settings: DEFAULT_SETTINGS,
    });
    expect(outCustom.result.response?.status).toBe(200);
    const customBody = JSON.parse(outCustom.result.response!.bodyText!) as {
      receivedContentType: string;
    };
    expect(customBody.receivedContentType).toBe("application/graphql+json");
  });

  test("b) OAuth 2.0 Client Credentials caches per-env tokens and auto-refreshes expired tokens", async () => {
    oauthTokenIssuedCount = 0;
    oauthRefreshCount = 0;

    const tokenStore = new OAuth2TokenStore();
    const req = createDefaultRequest({
      id: "req-oauth2-cc",
      method: "GET",
      url: `${apiBaseUrl}/oauth/protected`,
      auth: {
        type: "oauth2",
        grantType: "client_credentials",
        tokenUrl: `${apiBaseUrl}/oauth/token`,
        clientId: "{{oauthClientId}}",
        clientSecret: "{{oauthClientSecret}}",
        scope: "{{oauthScope}}",
        clientAuth: "header",
        autoRefresh: true,
      },
    });

    // 1st call in "dev" env -> fetches token from server
    const first = await executeHttpRequest({
      request: req,
      requestVars: {
        oauthClientId: "tupa-client",
        oauthClientSecret: "tupa-secret-xyz",
        oauthScope: "dev-scope",
      },
      oauth2TokenStore: tokenStore,
      oauth2EnvKey: "env-dev",
      saveTokenPerEnvironment: true,
      settings: DEFAULT_SETTINGS,
    });

    expect(first.result.error).toBeUndefined();
    expect(first.result.response?.status).toBe(200);
    expect(oauthTokenIssuedCount).toBe(1);
    const firstBody = JSON.parse(first.result.response!.bodyText!) as {
      ok: boolean;
      tokenSeen: string;
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.tokenSeen).toBe("Bearer oauth-cc-token-1-dev-scope");
    // Access token must be redacted in sentHeaders
    const authSentHeader = first.result.sentHeaders.find(
      (h) => h.name.toLowerCase() === "authorization",
    );
    expect(authSentHeader?.value).not.toContain("oauth-cc-token-1-dev-scope");

    // 2nd call in "dev" env -> uses cached token without hitting token endpoint
    const second = await executeHttpRequest({
      request: req,
      requestVars: {
        oauthClientId: "tupa-client",
        oauthClientSecret: "tupa-secret-xyz",
        oauthScope: "dev-scope",
      },
      oauth2TokenStore: tokenStore,
      oauth2EnvKey: "env-dev",
      saveTokenPerEnvironment: true,
      settings: DEFAULT_SETTINGS,
    });
    expect(second.result.response?.status).toBe(200);
    expect(oauthTokenIssuedCount).toBe(1);

    // 3rd call in "prod" env -> separate cache slot, fetches a fresh token
    const prod = await executeHttpRequest({
      request: req,
      requestVars: {
        oauthClientId: "tupa-client",
        oauthClientSecret: "tupa-secret-xyz",
        oauthScope: "prod-scope",
      },
      oauth2TokenStore: tokenStore,
      oauth2EnvKey: "env-prod",
      saveTokenPerEnvironment: true,
      settings: DEFAULT_SETTINGS,
    });
    expect(prod.result.response?.status).toBe(200);
    expect(oauthTokenIssuedCount).toBe(2);
    const prodBody = JSON.parse(prod.result.response!.bodyText!) as { tokenSeen: string };
    expect(prodBody.tokenSeen).toBe("Bearer oauth-cc-token-2-prod-scope");

    // 4th call: expired token with refreshToken triggers automatic refresh_token grant
    const expiredToken: OAuth2TokenSet = {
      accessToken: "expired-access-token",
      tokenType: "Bearer",
      refreshToken: "valid-refresh-tok-1",
      obtainedAt: Date.now() - 120_000,
      expiresAt: Date.now() - 60_000,
    };
    await tokenStore.saveToken(
      {
        ownerId: "req-oauth2-refresh",
        environmentId: "env-dev",
        saveTokenPerEnvironment: true,
      },
      expiredToken,
    );

    const refreshReq = createDefaultRequest({
      id: "req-oauth2-refresh",
      method: "GET",
      url: `${apiBaseUrl}/oauth/protected`,
      auth: {
        type: "oauth2",
        grantType: "authorization_code",
        tokenUrl: `${apiBaseUrl}/oauth/token`,
        clientId: "tupa-client",
        clientSecret: "tupa-secret-xyz",
        clientAuth: "body",
        autoRefresh: true,
      },
    });

    const refreshedOut = await executeHttpRequest({
      request: refreshReq,
      oauth2TokenStore: tokenStore,
      oauth2EnvKey: "env-dev",
      saveTokenPerEnvironment: true,
      settings: DEFAULT_SETTINGS,
    });
    expect(refreshedOut.result.error).toBeUndefined();
    expect(refreshedOut.result.response?.status).toBe(200);
    expect(oauthRefreshCount).toBe(1);
    const refreshedBody = JSON.parse(refreshedOut.result.response!.bodyText!) as {
      tokenSeen: string;
    };
    expect(refreshedBody.tokenSeen).toBe("Bearer oauth-refreshed-token-1");
  });

  test("c) Digest Auth (SHA-256 qop=auth) handles 401 challenge -> authenticated retry -> 200", async () => {
    digestRequestsReceived = 0;

    const req = createDefaultRequest({
      method: "GET",
      url: `${apiBaseUrl}/digest/resource?check=1`,
      auth: {
        type: "digest",
        username: DIGEST_USER,
        password: DIGEST_PASS,
        algorithm: "SHA-256",
      },
    });

    const out = await executeHttpRequest({
      request: req,
      settings: DEFAULT_SETTINGS,
    });

    expect(out.result.error).toBeUndefined();
    expect(out.result.response?.status).toBe(200);
    expect(digestRequestsReceived).toBe(2); // Initial 401 + authenticated retry
    const body = JSON.parse(out.result.response!.bodyText!) as {
      authenticated: boolean;
      user: string;
      algorithm: string;
    };
    expect(body.authenticated).toBe(true);
    expect(body.user).toBe(DIGEST_USER);
    expect(body.algorithm).toBe("SHA-256");

    // Wrong password must fail with 401 cleanly (no infinite retry loop)
    digestRequestsReceived = 0;
    const badReq = createDefaultRequest({
      method: "GET",
      url: `${apiBaseUrl}/digest/resource`,
      auth: {
        type: "digest",
        username: DIGEST_USER,
        password: "wrong-password",
      },
    });
    const badOut = await executeHttpRequest({
      request: badReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(badOut.result.response?.status).toBe(401);
    expect(digestRequestsReceived).toBe(2);
  });

  test("c2) NTLM Auth completes 401 -> Type 1 -> Type 2 -> Type 3 handshake -> 200", async () => {
    const req = createDefaultRequest({
      method: "POST",
      url: `${apiBaseUrl}/ntlm/resource`,
      body: { type: "json", content: '{"action":"ping"}' },
      auth: {
        type: "ntlm",
        username: "jdoe",
        password: "ntlm-secret-password",
        domain: "CORP",
        workstation: "DEVBOX",
      },
    });

    const out = await executeHttpRequest({
      request: req,
      settings: DEFAULT_SETTINGS,
    });

    expect(out.result.error).toBeUndefined();
    expect(out.result.response?.status).toBe(200);
    const body = JSON.parse(out.result.response!.bodyText!) as {
      authenticated: boolean;
      ntlmType: number;
      body: string;
    };
    expect(body.authenticated).toBe(true);
    expect(body.ntlmType).toBe(3);
    expect(JSON.parse(body.body)).toEqual({ action: "ping" });
  });

  test("d) AWS SigV4 signs requests with Authorization: AWS4-HMAC-SHA256 & X-Amz-Date (header & query)", async () => {
    const headerReq = createDefaultRequest({
      method: "POST",
      url: `${apiBaseUrl}/aws/echo?Action=ListBuckets`,
      body: { type: "json", content: '{"bucket":"tupa"}' },
      auth: {
        type: "awsSigV4",
        accessKey: "AKIAIOSFODNN7EXAMPLE",
        secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        sessionToken: "FwoGZXIvYXdzEBYaD-SESSION-TOKEN",
        region: "us-east-1",
        service: "s3",
        addAuthTo: "header",
      },
    });

    const out = await executeHttpRequest({
      request: headerReq,
      settings: DEFAULT_SETTINGS,
    });

    expect(out.result.error).toBeUndefined();
    expect(out.result.response?.status).toBe(200);
    const echoed = JSON.parse(out.result.response!.bodyText!) as {
      headers: Record<string, string>;
      body: string;
    };

    expect(echoed.headers["authorization"]).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=.+, Signature=[0-9a-f]{64}$/,
    );
    expect(echoed.headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(echoed.headers["x-amz-security-token"]).toBe("FwoGZXIvYXdzEBYaD-SESSION-TOKEN");
    expect(echoed.headers["x-amz-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(echoed.body)).toEqual({ bucket: "tupa" });

    // Session token must be redacted in ExecutionResult.sentHeaders
    const sentSecTok = out.result.sentHeaders.find(
      (h) => h.name.toLowerCase() === "x-amz-security-token",
    );
    expect(sentSecTok?.value).not.toContain("FwoGZXIvYXdzEBYaD-SESSION-TOKEN");

    // Presigned query mode
    const queryReq = createDefaultRequest({
      method: "GET",
      url: `${apiBaseUrl}/aws/echo?prefix=docs`,
      auth: {
        type: "awsSigV4",
        accessKey: "AKIAIOSFODNN7EXAMPLE",
        secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region: "us-west-2",
        service: "s3",
        addAuthTo: "query",
      },
    });
    const queryOut = await executeHttpRequest({
      request: queryReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(queryOut.result.response?.status).toBe(200);
    const queryEcho = JSON.parse(queryOut.result.response!.bodyText!) as {
      query: Record<string, string>;
    };
    expect(queryEcho.query["X-Amz-Algorithm"]).toBe("AWS4-HMAC-SHA256");
    expect(queryEcho.query["X-Amz-Credential"]).toContain("AKIAIOSFODNN7EXAMPLE/");
    expect(queryEcho.query["X-Amz-Date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(queryEcho.query["X-Amz-Signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(queryEcho.query["prefix"]).toBe("docs");
  });

  test("e) HTTP Proxy routes requests through proxy when not excluded and bypasses when host matches excludeProxyHosts", async () => {
    proxyForwardedUrls = [];
    proxyAuthHeaders = [];

    const req = createDefaultRequest({
      method: "GET",
      url: `${apiBaseUrl}/proxy-target?q=proxied`,
    });

    // 1. Not excluded -> routed through mock HTTP proxy
    const proxied = await executeHttpRequest({
      request: req,
      proxyUrl,
      excludeProxyHosts: ["*.corp.internal"],
      settings: DEFAULT_SETTINGS,
    });

    expect(proxied.result.error).toBeUndefined();
    expect(proxied.result.response?.status).toBe(200);
    expect(proxyForwardedUrls).toEqual([`${apiBaseUrl}/proxy-target?q=proxied`]);
    expect(proxyAuthHeaders[0]).toBe(
      `Basic ${Buffer.from("proxyuser:proxypass").toString("base64")}`,
    );
    const proxiedBody = JSON.parse(proxied.result.response!.bodyText!) as {
      viaProxyHeader: string | null;
      query: string;
    };
    expect(proxiedBody.viaProxyHeader).toBe("true");
    expect(proxiedBody.query).toBe("proxied");

    // 2. Host excluded via excludeProxyHosts -> connects directly, proxy NOT hit
    const direct = await executeHttpRequest({
      request: createDefaultRequest({
        method: "GET",
        url: `${apiBaseUrl}/proxy-target?q=direct`,
      }),
      proxyUrl,
      excludeProxyHosts: [`127.0.0.1:${apiPort}`],
      settings: DEFAULT_SETTINGS,
    });

    expect(direct.result.error).toBeUndefined();
    expect(direct.result.response?.status).toBe(200);
    expect(proxyForwardedUrls.length).toBe(1); // unchanged
    const directBody = JSON.parse(direct.result.response!.bodyText!) as {
      viaProxyHeader: string | null;
      query: string;
    };
    expect(directBody.viaProxyHeader).toBeNull();
    expect(directBody.query).toBe("direct");

    // 3. HTTPS target through proxy uses CONNECT tunnel
    if (certBundle && h2SecureServer && h2SecurePort > 0) {
      proxyConnectTargets = [];
      const tunneled = await executeHttpRequest({
        request: createDefaultRequest({
          method: "GET",
          url: `https://127.0.0.1:${h2SecurePort}/via-connect`,
        }),
        proxyUrl,
        excludeProxyHosts: [],
        httpVersion: "HTTP/1.1",
        settings: {
          ...DEFAULT_SETTINGS,
          rejectUnauthorized: false,
        },
      });
      expect(tunneled.result.error).toBeUndefined();
      expect(tunneled.result.response?.status).toBe(200);
      expect(proxyConnectTargets).toEqual([`127.0.0.1:${h2SecurePort}`]);
    }
  });

  test("f) HTTPS mTLS succeeds with matching client cert, fails without it, and HTTP/2 works (with HTTP/1.1 fallback)", async () => {
    // 1. Cleartext HTTP/2 (h2c)
    const h2cOut = await executeHttpRequest({
      request: createDefaultRequest({
        method: "GET",
        url: `${h2cBaseUrl}/h2c-check`,
        headers: [createKeyValueItem("X-Test-H2", "hello-h2")],
      }),
      httpVersion: "HTTP/2",
      settings: DEFAULT_SETTINGS,
    });
    expect(h2cOut.result.error).toBeUndefined();
    expect(h2cOut.result.response?.status).toBe(200);
    expect(h2cOut.result.response?.httpVersion).toBe("HTTP/2");
    const h2cBody = JSON.parse(h2cOut.result.response!.bodyText!) as {
      protocol: string;
      httpVersion: string;
      customHeader: string;
    };
    expect(h2cBody.protocol).toBe("h2c");
    expect(h2cBody.httpVersion).toBe("2.0");
    expect(h2cBody.customHeader).toBe("hello-h2");

    // 2. HTTP/2 graceful fallback to HTTP/1.1 against HTTP/1.1-only server
    const fallbackOut = await executeHttpRequest({
      request: createDefaultRequest({
        method: "GET",
        url: `${apiBaseUrl}/proxy-target?q=h2-fallback`,
      }),
      httpVersion: "HTTP/2",
      settings: DEFAULT_SETTINGS,
    });
    expect(fallbackOut.result.error).toBeUndefined();
    expect(fallbackOut.result.response?.status).toBe(200);
    expect(fallbackOut.result.response?.httpVersion).toBe("HTTP/1.1");

    // 3. OpenSSL-backed HTTPS mTLS & Secure HTTP/2 tests (gracefully skipped only if openssl unavailable)
    if (!certBundle || !mtlsServer || !h2SecureServer) {
      return;
    }

    // 3a) Secure HTTP/2 over TLS (ALPN h2)
    const h2sOut = await executeHttpRequest({
      request: createDefaultRequest({
        method: "GET",
        url: `https://127.0.0.1:${h2SecurePort}/secure-h2`,
      }),
      httpVersion: "HTTP/2",
      settings: {
        ...DEFAULT_SETTINGS,
        rejectUnauthorized: false,
      },
    });
    expect(h2sOut.result.error).toBeUndefined();
    expect(h2sOut.result.response?.status).toBe(200);
    expect(h2sOut.result.response?.httpVersion).toBe("HTTP/2");
    const h2sBody = JSON.parse(h2sOut.result.response!.bodyText!) as {
      secureH2: boolean;
      httpVersion: string;
    };
    expect(h2sBody.secureH2).toBe(true);
    expect(h2sBody.httpVersion).toBe("2.0");

    // 3b) mTLS succeeds with matching workspace client certificate & CA (with strict SSL enabled!)
    const mtlsCerts: ClientCertificateConfig[] = [
      {
        host: `127.0.0.1:${mtlsPort}`,
        certPath: certBundle.clientCertPath,
        keyPath: certBundle.clientKeyPath,
        caPath: certBundle.caCertPath,
        passphrase: "super-secret-passphrase-never-logged",
      },
    ];

    const mtlsOk = await executeHttpRequest({
      request: createDefaultRequest({
        method: "GET",
        url: `https://127.0.0.1:${mtlsPort}/mtls-check`,
      }),
      workspaceCertificates: mtlsCerts,
      settings: {
        ...DEFAULT_SETTINGS,
        rejectUnauthorized: true,
      },
    });
    expect(mtlsOk.result.error).toBeUndefined();
    expect(mtlsOk.result.response?.status).toBe(200);
    const mtlsBody = JSON.parse(mtlsOk.result.response!.bodyText!) as {
      mtls: boolean;
      authorized: boolean;
      clientSubjectCN: string;
    };
    expect(mtlsBody.mtls).toBe(true);
    expect(mtlsBody.authorized).toBe(true);
    if (mtlsBody.clientSubjectCN !== null) {
      expect(mtlsBody.clientSubjectCN).toBe("TupaTestClient");
    }

    // Audit log recorded and NEVER leaks passphrase
    const mtlsLogs = mtlsOk.result.logs.filter((l) => l.message.includes("[mTLS]"));
    expect(mtlsLogs.length).toBeGreaterThan(0);
    for (const log of mtlsOk.result.logs) {
      expect(log.message).not.toContain("super-secret-passphrase-never-logged");
    }

    // 3c) mTLS fails when no client certificate is supplied
    const mtlsFail = await executeHttpRequest({
      request: createDefaultRequest({
        method: "GET",
        url: `https://127.0.0.1:${mtlsPort}/mtls-check`,
      }),
      settings: {
        ...DEFAULT_SETTINGS,
        rejectUnauthorized: false,
      },
    });
    expect(mtlsFail.result.error).toBeDefined();
    expect(mtlsFail.result.error?.phase).toBe("network");
    expect(mtlsFail.result.response).toBeUndefined();
  });

  test("g) Conditional pre-request chaining runs when {{token}} == '', skips when populated, and aborts on stopOnFail", async () => {
    chainLoginHits = 0;
    chainProtectedHits = 0;
    chainBlockedMainHits = 0;

    const activeEnv: Environment = {
      schemaVersion: SCHEMA_VERSION,
      id: "env-chain",
      name: "Chain Env",
      kind: "named",
      sortOrder: 10,
      variables: [],
      createdAt: new Date().toISOString(),
    };

    const setEnvVar = (name: string, value: string): void => {
      const existing = activeEnv.variables.find((v) => v.name === name);
      if (existing) {
        existing.value = value;
      } else {
        activeEnv.variables.push(createEnvironmentVariable(name, value, true, false));
      }
    };

    const loginReq: HttpRequest = createDefaultRequest({
      id: "req-chain-login",
      name: "Login",
      method: "POST",
      url: `${apiBaseUrl}/chain/login`,
      extractions: [
        {
          id: generateId(),
          enabled: true,
          source: "jsonQuery",
          expression: "$.token",
          variableName: "token",
          scope: "active",
          mode: "always",
        },
      ],
    });

    const failingLoginReq: HttpRequest = createDefaultRequest({
      id: "req-chain-fail-login",
      name: "Failing Login",
      method: "POST",
      url: `${apiBaseUrl}/chain/fail-login`,
      assertions: [
        {
          id: generateId(),
          enabled: true,
          target: "status",
          operator: "eq",
          expected: "200",
        },
      ],
    });

    const protectedReq: HttpRequest = createDefaultRequest({
      id: "req-chain-protected",
      name: "Protected Profile",
      method: "GET",
      url: `${apiBaseUrl}/chain/protected`,
      auth: { type: "bearer", token: "{{token}}" },
      scripts: {
        chainedRequests: [
          {
            id: "rule-login-if-empty",
            enabled: true,
            targetRequestId: loginReq.id,
            conditionVariable: "{{token}}",
            conditionOperator: "=",
            conditionValue: "",
            stopOnFail: true,
          },
        ],
      },
    });

    const requestById = new Map<string, HttpRequest>([
      [loginReq.id, loginReq],
      [failingLoginReq.id, failingLoginReq],
      [protectedReq.id, protectedReq],
    ]);

    // 1st execution: {{token}} is empty -> login runs, extracts token, main request succeeds with Bearer token
    const first = await executeHttpRequest({
      request: protectedReq,
      activeEnv,
      settings: DEFAULT_SETTINGS,
      resolveRequestById: (id) => requestById.get(id),
      variableCallbacks: {
        setVariable: (name, value) => setEnvVar(name, value),
      },
    });

    expect(first.result.error).toBeUndefined();
    expect(first.result.response?.status).toBe(200);
    expect(chainLoginHits).toBe(1);
    expect(chainProtectedHits).toBe(1);
    expect(first.chainSummary?.executedCount).toBe(1);
    expect(first.chainSummary?.skippedCount).toBe(0);
    const firstBody = JSON.parse(first.result.response!.bodyText!) as {
      ok: boolean;
      auth: string;
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.auth).toBe("Bearer chain-token-1");

    // 2nd execution: {{token}} is now populated -> login is SKIPPED, main request still succeeds
    const second = await executeHttpRequest({
      request: protectedReq,
      activeEnv,
      settings: DEFAULT_SETTINGS,
      resolveRequestById: (id) => requestById.get(id),
      variableCallbacks: {
        setVariable: (name, value) => setEnvVar(name, value),
      },
    });

    expect(second.result.error).toBeUndefined();
    expect(second.result.response?.status).toBe(200);
    expect(chainLoginHits).toBe(1); // Did NOT re-run login!
    expect(chainProtectedHits).toBe(2);
    expect(second.chainSummary?.executedCount).toBe(0);
    expect(second.chainSummary?.skippedCount).toBe(1);

    // 3rd execution: failing chained request with stopOnFail=true aborts main request
    const blockedMainReq = createDefaultRequest({
      id: "req-chain-blocked",
      name: "Blocked Main",
      method: "GET",
      url: `${apiBaseUrl}/chain/blocked-main`,
      scripts: {
        chainedRequests: [
          {
            id: "rule-must-succeed",
            enabled: true,
            targetRequestId: failingLoginReq.id,
            conditionOperator: "*",
            stopOnFail: true,
          },
        ],
      },
    });

    const aborted = await executeHttpRequest({
      request: blockedMainReq,
      activeEnv,
      settings: DEFAULT_SETTINGS,
      resolveRequestById: (id) => requestById.get(id),
    });

    expect(aborted.result.error).toBeDefined();
    expect(aborted.result.error?.code).toBe("ERR_CHAIN_FAILED");
    expect(aborted.result.response).toBeUndefined();
    expect(chainBlockedMainHits).toBe(0); // Main request was never executed
    expect(aborted.chainSummary?.aborted).toBe(true);
    expect(aborted.chainSummary?.failedCount).toBe(1);
  });

  test("h) Barrel exports from src/core/storage expose WorkspaceStorageRepository and secretCrypto helpers", async () => {
    const key = crypto.randomBytes(32);
    const enc = encryptSecretValue("top-secret-api-key", key);
    expect(decryptSecretValue(enc, key)).toBe("top-secret-api-key");

    const wsDir = path.join(tmpDir, "ws-barrel-check");
    const repo = new WorkspaceStorageRepository({ workspacePath: wsDir });
    await repo.loadAll();
    const col = await repo.createCollection("BarrelCheck");
    expect(col.name).toBe("BarrelCheck");
  });
});
