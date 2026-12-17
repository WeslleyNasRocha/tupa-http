import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { executeHttpRequest } from "../../src/core/http";
import { importOpenApiSpec } from "../../src/core/interop";
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from "../../src/shared/constants";
import {
  createDefaultInheritedSettings,
  createDefaultRequest,
  createEnvironmentVariable,
  createKeyValueItem,
  createMultipartField,
  type Collection,
  type Environment,
  type Folder,
} from "../../src/shared/models";

let server: http.Server;
let baseUrl: string;
let tmpDir: string;

function readIncomingBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-http-int-"));

  server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    if (pathname === "/echo") {
      const bodyBuf = await readIncomingBody(req);
      const payload = {
        method: req.method,
        path: pathname,
        query: Object.fromEntries(urlObj.searchParams.entries()),
        headers: req.headers,
        bodyText: bodyBuf.toString("utf8"),
        bodyLength: bodyBuf.byteLength,
      };
      const json = JSON.stringify(payload);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.method === "HEAD") {
        res.end();
      } else {
        res.end(json);
      }
      return;
    }

    if (pathname === "/redirect/start") {
      res.writeHead(301, { Location: "/redirect/hop2" });
      res.end();
      return;
    }

    if (pathname === "/redirect/hop2") {
      res.writeHead(302, { Location: "/echo?landed=yes" });
      res.end();
      return;
    }

    if (pathname === "/redirect/preserve-307") {
      res.writeHead(307, { Location: "/echo" });
      res.end();
      return;
    }

    if (pathname === "/slow") {
      const delayMs = Number(urlObj.searchParams.get("ms") ?? "500");
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("slow-ok");
        }
      }, delayMs);
      req.on("close", () => clearTimeout(timer));
      return;
    }

    if (pathname === "/compressed/gzip") {
      const raw = JSON.stringify({ encoding: "gzip", data: "x".repeat(500) });
      const gz = zlib.gzipSync(Buffer.from(raw, "utf8"));
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      });
      res.end(gz);
      return;
    }

    if (pathname === "/compressed/deflate") {
      const raw = JSON.stringify({ encoding: "deflate", data: "y".repeat(500) });
      const df = zlib.deflateSync(Buffer.from(raw, "utf8"));
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Encoding": "deflate",
      });
      res.end(df);
      return;
    }

    if (pathname === "/compressed/br") {
      const raw = JSON.stringify({ encoding: "br", data: "z".repeat(500) });
      const br = zlib.brotliCompressSync(Buffer.from(raw, "utf8"));
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Encoding": "br",
      });
      res.end(br);
      return;
    }

    if (pathname === "/download") {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="invoice-2026.bin"',
      });
      res.end(Buffer.from([0x00, 0x01, 0x02, 0xff]));
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind local test HTTP server");
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("HTTP Client Integration Tests (Real Local Server)", () => {
  test("executes GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS accurately", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const) {
      const req = createDefaultRequest({
        method,
        url: `${baseUrl}/echo`,
        body: method === "POST" || method === "PUT" || method === "PATCH"
          ? { type: "text", content: `body-${method}` }
          : { type: "none" },
      });

      const { result } = await executeHttpRequest({
        request: req,
        settings: DEFAULT_SETTINGS,
      });

      expect(result.error).toBeUndefined();
      expect(result.response?.status).toBe(200);
      if (method !== "HEAD") {
        const echo = JSON.parse(result.response!.bodyText!) as {
          method: string;
          bodyText: string;
        };
        expect(echo.method).toBe(method);
        if (method === "POST" || method === "PUT" || method === "PATCH") {
          expect(echo.bodyText).toBe(`body-${method}`);
        }
      }
    }
  });

  test("sends JSONC body with comments stripped and URL strings intact", async () => {
    const req = createDefaultRequest({
      method: "POST",
      url: `${baseUrl}/echo`,
      body: {
        type: "json",
        content: `{
          // greeting comment
          "homepage": "https://tupa.dev//docs",
          /* block */
          "count": 7
        }`,
      },
    });

    const { result } = await executeHttpRequest({
      request: req,
      settings: DEFAULT_SETTINGS,
    });

    expect(result.response?.status).toBe(200);
    const echo = JSON.parse(result.response!.bodyText!) as {
      headers: Record<string, string>;
      bodyText: string;
    };
    expect(echo.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(echo.bodyText)).toEqual({
      homepage: "https://tupa.dev//docs",
      count: 7,
    });
  });

  test("sends formUrlEncoded, multipart (with real file), and binary file uploads", async () => {
    // 1. Form URL-Encoded
    const formReq = createDefaultRequest({
      method: "POST",
      url: `${baseUrl}/echo`,
      body: {
        type: "formUrlEncoded",
        fields: [
          createKeyValueItem("name", "Tupã HTTP"),
          createKeyValueItem("mode", "fast"),
        ],
      },
    });
    const formRes = await executeHttpRequest({ request: formReq, settings: DEFAULT_SETTINGS });
    const formEcho = JSON.parse(formRes.result.response!.bodyText!) as {
      headers: Record<string, string>;
      bodyText: string;
    };
    expect(formEcho.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(formEcho.bodyText).toBe("name=Tup%C3%A3+HTTP&mode=fast");

    // 2. Multipart with real temp file & custom per-field Content-Type
    const uploadPath = path.join(tmpDir, "upload.txt");
    await fs.writeFile(uploadPath, "hello-multipart-file", "utf8");
    const mpReq = createDefaultRequest({
      method: "POST",
      url: `${baseUrl}/echo`,
      body: {
        type: "multipart",
        fields: [
          createMultipartField("text", "meta", '{"tag":"v1"}', true, "application/json"),
          createMultipartField("file", "attachment", uploadPath, true, "text/plain"),
        ],
      },
    });
    const mpRes = await executeHttpRequest({ request: mpReq, settings: DEFAULT_SETTINGS });
    const mpEcho = JSON.parse(mpRes.result.response!.bodyText!) as {
      headers: Record<string, string>;
      bodyText: string;
    };
    expect(mpEcho.headers["content-type"]).toContain("multipart/form-data; boundary=");
    expect(mpEcho.bodyText).toContain('name="attachment"; filename="upload.txt"');
    expect(mpEcho.bodyText).toContain("hello-multipart-file");
    expect(mpEcho.bodyText).toContain("Content-Type: application/json");

    // 3. Binary file upload
    const binPath = path.join(tmpDir, "payload.bin");
    const binBytes = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);
    await fs.writeFile(binPath, binBytes);
    const binReq = createDefaultRequest({
      method: "PUT",
      url: `${baseUrl}/echo`,
      body: { type: "binary", filePath: binPath },
    });
    const binRes = await executeHttpRequest({ request: binReq, settings: DEFAULT_SETTINGS });
    const binEcho = JSON.parse(binRes.result.response!.bodyText!) as {
      bodyLength: number;
      headers: Record<string, string>;
    };
    expect(binEcho.bodyLength).toBe(6);
    expect(binEcho.headers["content-type"]).toBe("application/octet-stream");
  });

  test("follows multi-hop redirects (301/302 POST->GET, 307 preserves POST+body) and tracks hops", async () => {
    const req301 = createDefaultRequest({
      method: "POST",
      url: `${baseUrl}/redirect/start`,
      body: { type: "text", content: "initial" },
    });
    const res301 = await executeHttpRequest({ request: req301, settings: DEFAULT_SETTINGS });
    expect(res301.result.response?.status).toBe(200);
    expect(res301.result.response?.redirects).toHaveLength(2);
    expect(res301.result.response?.redirects[0]?.status).toBe(301);
    expect(res301.result.response?.redirects[1]?.status).toBe(302);
    const echo301 = JSON.parse(res301.result.response!.bodyText!) as {
      method: string;
      query: Record<string, string>;
    };
    expect(echo301.method).toBe("GET");
    expect(echo301.query.landed).toBe("yes");

    const req307 = createDefaultRequest({
      method: "POST",
      url: `${baseUrl}/redirect/preserve-307`,
      body: { type: "text", content: "keep-me" },
    });
    const res307 = await executeHttpRequest({ request: req307, settings: DEFAULT_SETTINGS });
    expect(res307.result.response?.redirects).toHaveLength(1);
    const echo307 = JSON.parse(res307.result.response!.bodyText!) as {
      method: string;
      bodyText: string;
    };
    expect(echo307.method).toBe("POST");
    expect(echo307.bodyText).toBe("keep-me");
  });

  test("handles request timeout and mid-flight AbortController cancellation cleanly", async () => {
    const slowReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/slow?ms=400`,
      options: { timeoutMs: 60 },
    });
    const timeoutRes = await executeHttpRequest({
      request: slowReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(timeoutRes.result.error?.code).toBe("ETIMEDOUT");
    expect(timeoutRes.result.error?.canceled).toBe(false);

    const controller = new AbortController();
    const cancelReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/slow?ms=600`,
    });
    setTimeout(() => controller.abort(), 50);
    const cancelRes = await executeHttpRequest({
      request: cancelReq,
      settings: DEFAULT_SETTINGS,
      signal: controller.signal,
    });
    expect(cancelRes.result.error?.canceled).toBe(true);
    expect(cancelRes.result.error?.code).toBe("ABORT_ERR");
  });

  test("resolves templated OpenAPI baseUrl from the active environment when executing", async () => {
    const imported = importOpenApiSpec(`
openapi: 3.0.3
info: { title: Env Base URL, version: "1" }
servers:
  - url: "{{baseUrl}}"
paths:
  /echo:
    get:
      summary: echo
      responses: { "200": { description: ok } }
`);
    const collection = imported.collection;
    expect(collection.settings.baseUrl).toBe("{{baseUrl}}");
    expect(collection.variables.find((v) => v.name === "baseUrl")).toBeUndefined();

    const activeEnv: Environment = {
      schemaVersion: SCHEMA_VERSION,
      id: "env-base-url",
      name: "Local",
      kind: "named",
      sortOrder: 10,
      variables: [createEnvironmentVariable("baseUrl", baseUrl, true, false)],
      createdAt: new Date().toISOString(),
    };
    const request = imported.requests[0]!;
    const out = await executeHttpRequest({
      request,
      collection,
      activeEnv,
      settings: DEFAULT_SETTINGS,
    });
    expect(out.result.error).toBeUndefined();
    expect(out.result.resolvedUrl).toBe(`${baseUrl}/echo`);
    expect(out.result.response?.status).toBe(200);
  });

  test("sends Basic (empty password), Bearer (custom prefix), API Key (header & query) + Collection inheritance", async () => {
    const now = new Date().toISOString();
    const collection: Collection = {
      schemaVersion: SCHEMA_VERSION,
      id: "col-int",
      name: "Integration API",
      sortOrder: 10,
      settings: {
        ...createDefaultInheritedSettings({
          type: "bearer",
          token: "{{colToken}}",
          prefix: "JWT",
        }),
        baseUrl,
        headers: [createKeyValueItem("X-Col-Header", "inherited-ok")],
      },
      variables: [createEnvironmentVariable("colToken", "secret-jwt-val", true, true)],
      createdAt: now,
    };
    const folder: Folder = {
      schemaVersion: SCHEMA_VERSION,
      id: "fld-int",
      collectionId: "col-int",
      parentFolderId: null,
      name: "Echo",
      sortOrder: 10,
      settings: createDefaultInheritedSettings({ type: "inherit" }),
      createdAt: now,
    };

    // Inherited baseUrl + inherited Bearer with custom prefix + redacted sentHeaders
    const inheritedReq = createDefaultRequest({
      collectionId: "col-int",
      folderId: "fld-int",
      method: "GET",
      url: "/echo",
      auth: { type: "inherit" },
    });
    const inheritedOut = await executeHttpRequest({
      request: inheritedReq,
      collection,
      foldersOuterToInner: [folder],
      settings: DEFAULT_SETTINGS,
    });
    const inheritedEcho = JSON.parse(inheritedOut.result.response!.bodyText!) as {
      headers: Record<string, string>;
    };
    expect(inheritedEcho.headers.authorization).toBe("JWT secret-jwt-val");
    expect(inheritedEcho.headers["x-col-header"]).toBe("inherited-ok");
    // Secret must be masked in sentHeaders snapshot
    const sentAuth = inheritedOut.result.sentHeaders.find(
      (h) => h.name.toLowerCase() === "authorization",
    );
    expect(sentAuth?.value).toBe("JWT ••••••••");

    // Basic Auth with empty password
    const basicReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/echo`,
      auth: { type: "basic", username: "tokenuser", password: "" },
    });
    const basicOut = await executeHttpRequest({ request: basicReq, settings: DEFAULT_SETTINGS });
    const basicEcho = JSON.parse(basicOut.result.response!.bodyText!) as {
      headers: Record<string, string>;
    };
    expect(basicEcho.headers.authorization).toBe(
      `Basic ${Buffer.from("tokenuser:").toString("base64")}`,
    );

    // API Key in Header and Query
    const apiHeaderReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/echo`,
      auth: { type: "apiKey", key: "X-Api-Key", value: "abc-key", addTo: "header" },
    });
    const apiHeaderOut = await executeHttpRequest({
      request: apiHeaderReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(
      (JSON.parse(apiHeaderOut.result.response!.bodyText!) as { headers: Record<string, string> })
        .headers["x-api-key"],
    ).toBe("abc-key");

    const apiQueryReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/echo`,
      auth: { type: "apiKey", key: "api_key", value: "q-key", addTo: "query" },
    });
    const apiQueryOut = await executeHttpRequest({
      request: apiQueryReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(
      (JSON.parse(apiQueryOut.result.response!.bodyText!) as { query: Record<string, string> })
        .query.api_key,
    ).toBe("q-key");
  });

  test("decompresses gzip, deflate, and brotli responses and extracts Content-Disposition filename", async () => {
    for (const enc of ["gzip", "deflate", "br"] as const) {
      const req = createDefaultRequest({
        method: "GET",
        url: `${baseUrl}/compressed/${enc}`,
      });
      const { result } = await executeHttpRequest({
        request: req,
        settings: DEFAULT_SETTINGS,
      });
      expect(result.response?.status).toBe(200);
      const parsed = JSON.parse(result.response!.bodyText!) as {
        encoding: string;
        data: string;
      };
      expect(parsed.encoding).toBe(enc);
      expect(parsed.data.length).toBe(500);
      expect(result.response!.wireSizeBytes).toBeLessThan(result.response!.bodySizeBytes);
    }

    const dlReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/download`,
    });
    const { result, rawBodyBuffer } = await executeHttpRequest({
      request: dlReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(result.response?.isBinary).toBe(true);
    expect(result.response?.suggestedFileName).toBe("invoice-2026.bin");
    expect(rawBodyBuffer).toEqual(Buffer.from([0x00, 0x01, 0x02, 0xff]));
  });
});
