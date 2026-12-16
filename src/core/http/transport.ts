import * as http from "node:http";
import * as http2 from "node:http2";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";
import * as zlib from "node:zlib";
import { promisify } from "node:util";
import { MAX_REDIRECT_HOPS } from "../../shared/constants";
import type {
  HttpMethod,
  HttpResponse,
  RedirectHop,
  RequestTiming,
  ResponseCookie,
} from "../../shared/models";
import {
  buildDigestAuthorization,
  buildNtlmAuthHeader,
  createType1Message,
  createType3Message,
  extractNtlmChallenge,
  parseDigestChallenge,
  type ChallengeAuthConfig,
} from "../auth";
import type { HeaderPair } from "./headers";
import {
  resolveClientCertificate,
  type ClientCertAuditEntry,
  type ClientCertTlsOptions,
  type ClientCertificateConfig,
} from "./mtls";
import { resolveProxyConfig, type ParsedProxyEndpoint } from "./proxy";

const gunzipAsync = promisify(zlib.gunzip);
const inflateAsync = promisify(zlib.inflate);
const inflateRawAsync = promisify(zlib.inflateRaw);
const brotliDecompressAsync = promisify(zlib.brotliDecompress);

const HTTP2_FORBIDDEN_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "host",
]);

export class HttpTransportError extends Error {
  readonly code: string;
  readonly canceled: boolean;

  constructor(message: string, code: string, canceled = false) {
    super(message);
    this.name = "HttpTransportError";
    this.code = code;
    this.canceled = canceled;
  }
}

export interface TransportRequestOptions {
  method: HttpMethod;
  url: string;
  headers: HeaderPair[];
  body: Buffer | null;
  followRedirects: boolean;
  maxRedirects?: number;
  timeoutMs: number;
  rejectUnauthorized: boolean;
  responseDisplayLimitMb: number;
  signal?: AbortSignal;
  httpVersion?: "HTTP/1.1" | "HTTP/2";
  proxyUrl?: string;
  excludeProxyHosts?: string[];
  noProxyEnv?: string;
  proxyStrictSSL?: boolean;
  workspaceCertificates?: ClientCertificateConfig[];
  userCertificates?: ClientCertificateConfig[];
  workspaceRoot?: string;
  challengeAuth?: ChallengeAuthConfig;
}

export interface TransportResult {
  response: HttpResponse;
  rawBodyBuffer: Buffer;
  finalUrl: string;
  auditLogs?: ClientCertAuditEntry[];
  finalSentHeaders?: HeaderPair[];
}

interface SingleHopResult {
  status: number;
  statusText: string;
  httpVersion: string;
  headers: HeaderPair[];
  rawBody: Buffer;
  timing: RequestTiming;
}

interface SingleHopOptions {
  timeoutMs: number;
  rejectUnauthorized: boolean;
  signal?: AbortSignal;
  family?: 4 | 6;
  tlsCertOptions?: ClientCertTlsOptions;
  proxy?: ParsedProxyEndpoint | null;
  agent?: http.Agent | https.Agent;
}

function parseRawHeaders(rawHeaders: string[]): HeaderPair[] {
  const pairs: HeaderPair[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1] ?? "";
    if (name !== undefined) {
      pairs.push({ name, value });
    }
  }
  return pairs;
}

function findHeaderValue(headers: HeaderPair[], target: string): string | undefined {
  const lower = target.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value;
}

function findAllHeaderValues(headers: HeaderPair[], target: string): string[] {
  const lower = target.toLowerCase();
  return headers.filter((h) => h.name.toLowerCase() === lower).map((h) => h.value);
}

function replaceAuthorizationHeader(headers: HeaderPair[], authValue: string): HeaderPair[] {
  const filtered = headers.filter((h) => h.name.toLowerCase() !== "authorization");
  filtered.push({ name: "Authorization", value: authValue });
  return filtered;
}

export function parseSetCookieHeader(headerValue: string): ResponseCookie | null {
  const parts = headerValue
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  const first = parts[0];
  if (!first) return null;
  const eqIdx = first.indexOf("=");
  if (eqIdx === -1) return null;

  const cookie: ResponseCookie = {
    name: first.slice(0, eqIdx).trim(),
    value: first.slice(eqIdx + 1).trim(),
    httpOnly: false,
    secure: false,
  };

  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i];
    if (!attr) continue;
    const attrEq = attr.indexOf("=");
    const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
    const attrVal = attrEq === -1 ? "" : attr.slice(attrEq + 1).trim();

    switch (attrName) {
      case "domain":
        cookie.domain = attrVal;
        break;
      case "path":
        cookie.path = attrVal;
        break;
      case "expires": {
        const parsed = new Date(attrVal);
        if (!Number.isNaN(parsed.getTime())) {
          cookie.expires = parsed.toISOString();
        }
        break;
      }
      case "max-age": {
        const num = Number.parseInt(attrVal, 10);
        if (!Number.isNaN(num)) {
          cookie.maxAge = num;
        }
        break;
      }
      case "httponly":
        cookie.httpOnly = true;
        break;
      case "secure":
        cookie.secure = true;
        break;
      case "samesite": {
        const lower = attrVal.toLowerCase();
        if (lower === "strict") cookie.sameSite = "Strict";
        else if (lower === "lax") cookie.sameSite = "Lax";
        else if (lower === "none") cookie.sameSite = "None";
        break;
      }
    }
  }

  return cookie;
}

export function extractSuggestedFileName(
  contentDisposition: string | undefined,
  urlStr: string,
  contentType: string,
): string {
  if (contentDisposition) {
    // RFC 5987 filename*=UTF-8''...
    const extMatch = contentDisposition.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
    if (extMatch && extMatch[1]) {
      try {
        return decodeURIComponent(extMatch[1].trim().replace(/^["']|["']$/g, ""));
      } catch {
        return extMatch[1].trim().replace(/^["']|["']$/g, "");
      }
    }
    const stdMatch = contentDisposition.match(
      /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i,
    );
    const rawName = stdMatch?.[1] ?? stdMatch?.[2];
    if (rawName) {
      return rawName.trim();
    }
  }

  // Fallback to URL path segment
  try {
    const parsed = new URL(urlStr);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last && last.includes(".") && last.length < 120) {
      return decodeURIComponent(last);
    }
  } catch {
    // ignore invalid URL fallback
  }

  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  const extMap: Record<string, string> = {
    "application/json": "json",
    "application/xml": "xml",
    "text/xml": "xml",
    "text/html": "html",
    "text/plain": "txt",
    "text/csv": "csv",
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "application/pdf": "pdf",
    "application/zip": "zip",
  };
  const ext =
    extMap[mime] ?? (mime.endsWith("+json") ? "json" : mime.endsWith("+xml") ? "xml" : "bin");
  return `response.${ext}`;
}

export function isBinaryContentType(contentType: string, buffer: Buffer): boolean {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/x-www-form-urlencoded" ||
    mime === "image/svg+xml" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  ) {
    return false;
  }

  if (
    mime.startsWith("image/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    mime === "application/pdf" ||
    mime === "application/octet-stream" ||
    mime === "application/zip" ||
    mime === "application/gzip"
  ) {
    return true;
  }

  // Fallback sniff first 512 bytes for null bytes
  const sampleLen = Math.min(buffer.length, 512);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

async function decompressBody(raw: Buffer, contentEncoding: string | undefined): Promise<Buffer> {
  if (!contentEncoding || raw.length === 0) {
    return raw;
  }

  // Handle chained encodings right-to-left (e.g., "gzip, br")
  const encodings = contentEncoding
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .reverse();

  let current = raw;
  for (const enc of encodings) {
    if (enc === "identity") continue;
    try {
      if (enc === "gzip" || enc === "x-gzip") {
        current = await gunzipAsync(current);
      } else if (enc === "deflate") {
        try {
          current = await inflateAsync(current);
        } catch {
          current = await inflateRawAsync(current);
        }
      } else if (enc === "br") {
        current = await brotliDecompressAsync(current);
      } else if (
        enc === "zstd" &&
        typeof (zlib as unknown as { zstdDecompress?: unknown }).zstdDecompress === "function"
      ) {
        const zstdAsync = promisify(
          (
            zlib as unknown as {
              zstdDecompress: (buf: Buffer, cb: (err: Error | null, res: Buffer) => void) => void;
            }
          ).zstdDecompress,
        );
        current = await zstdAsync(current);
      }
    } catch {
      // If server declared wrong Content-Encoding or sent partial payload, return raw bytes safely
      return raw;
    }
  }
  return current;
}

function buildNodeHeaders(headers: HeaderPair[], body: Buffer | null): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  const seenLower = new Map<string, string>();

  for (const h of headers) {
    const lower = h.name.toLowerCase();
    const existingKey = seenLower.get(lower);
    if (existingKey) {
      const prev = out[existingKey];
      if (Array.isArray(prev)) {
        prev.push(h.value);
      } else if (prev !== undefined) {
        out[existingKey] = [String(prev), h.value];
      }
    } else {
      seenLower.set(lower, h.name);
      out[h.name] = h.value;
    }
  }

  if (!seenLower.has("accept-encoding")) {
    out["Accept-Encoding"] = "gzip, deflate, br";
  }

  if (body !== null && !seenLower.has("content-length") && !seenLower.has("transfer-encoding")) {
    out["Content-Length"] = String(body.byteLength);
  }

  return out;
}

function buildHttp2Headers(
  urlObj: URL,
  method: HttpMethod,
  headers: HeaderPair[],
  body: Buffer | null,
): http2.OutgoingHttpHeaders {
  const out: http2.OutgoingHttpHeaders = {
    [http2.constants.HTTP2_HEADER_METHOD]: method.toUpperCase(),
    [http2.constants.HTTP2_HEADER_PATH]: `${urlObj.pathname}${urlObj.search}` || "/",
    [http2.constants.HTTP2_HEADER_SCHEME]: urlObj.protocol.replace(":", ""),
    [http2.constants.HTTP2_HEADER_AUTHORITY]: urlObj.host,
  };

  let hasAcceptEncoding = false;
  let hasContentLength = false;

  for (const h of headers) {
    const lower = h.name.trim().toLowerCase();
    if (!lower || lower.startsWith(":") || HTTP2_FORBIDDEN_HEADERS.has(lower)) {
      continue;
    }
    if (lower === "accept-encoding") hasAcceptEncoding = true;
    if (lower === "content-length") hasContentLength = true;

    const existing = out[lower];
    if (existing === undefined) {
      out[lower] = h.value;
    } else if (Array.isArray(existing)) {
      existing.push(h.value);
    } else {
      out[lower] = [String(existing), h.value];
    }
  }

  if (!hasAcceptEncoding) {
    out["accept-encoding"] = "gzip, deflate, br";
  }
  if (body !== null && !hasContentLength) {
    out["content-length"] = String(body.byteLength);
  }

  return out;
}

function openProxyConnectTunnel(
  proxy: ParsedProxyEndpoint,
  targetUrl: URL,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new HttpTransportError("Request canceled", "ABORT_ERR", true));
      return;
    }

    const targetPort = targetUrl.port || (targetUrl.protocol === "https:" ? "443" : "80");
    const targetAuthority = `${targetUrl.hostname}:${targetPort}`;
    const proxyMod = proxy.protocol === "https:" ? https : http;

    const connectHeaders: http.OutgoingHttpHeaders = {
      Host: targetAuthority,
    };
    if (proxy.proxyAuthorizationHeader) {
      connectHeaders["Proxy-Authorization"] = proxy.proxyAuthorizationHeader;
    }

    const req = proxyMod.request({
      protocol: proxy.protocol,
      hostname: proxy.hostname,
      port: proxy.port,
      method: "CONNECT",
      path: targetAuthority,
      headers: connectHeaders,
      agent: false,
      ...(proxy.protocol === "https:" ? { rejectUnauthorized: proxy.strictSSL } : {}),
    });

    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
    };

    const fail = (err: HttpTransportError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = (): void => {
      req.destroy();
      fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
    };

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        req.destroy();
        fail(
          new HttpTransportError(
            `Proxy CONNECT tunnel timed out after ${options.timeoutMs} ms`,
            "ETIMEDOUT",
            false,
          ),
        );
      }, options.timeoutMs);
    }

    req.on("connect", (res, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(
          new HttpTransportError(
            `Proxy CONNECT tunnel to ${targetAuthority} failed with HTTP ${res.statusCode ?? 0}`,
            "ERR_PROXY_CONNECT",
          ),
        );
        return;
      }
      settled = true;
      cleanup();
      resolve(socket);
    });

    req.on("error", (err: NodeJS.ErrnoException) => {
      if (options.signal?.aborted) {
        fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
        return;
      }
      fail(
        new HttpTransportError(
          `Proxy connection error: ${err.message}`,
          err.code ?? "ERR_PROXY_CONNECT",
        ),
      );
    });

    req.end();
  });
}

function isHttp2FallbackError(err: unknown, isHttps: boolean): boolean {
  if (!(err instanceof HttpTransportError)) {
    return false;
  }
  if (err.canceled) return false;
  if (
    err.code === "ABORT_ERR" ||
    err.code === "ETIMEDOUT" ||
    err.code === "ECONNREFUSED" ||
    err.code === "ENOTFOUND" ||
    err.code === "EHOSTUNREACH" ||
    err.code === "ERR_PROXY_CONNECT"
  ) {
    return false;
  }

  const msg = err.message.toLowerCase();
  // Never mask TLS/mTLS handshake or certificate validation failures as HTTP/2 fallback
  if (
    err.code.startsWith("ERR_TLS_") ||
    err.code.startsWith("ERR_SSL_") ||
    err.code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    err.code === "SELF_SIGNED_CERT_IN_CHAIN" ||
    err.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    err.code === "CERT_HAS_EXPIRED" ||
    msg.includes("certificate") ||
    msg.includes("handshake failure") ||
    msg.includes("alert bad") ||
    msg.includes("tlsv1")
  ) {
    return false;
  }

  if (
    err.code.startsWith("ERR_HTTP2") ||
    err.code === "ERR_H2_FALLBACK" ||
    msg.includes("h2 is not supported") ||
    msg.includes("alpn") ||
    msg.includes("http/2") ||
    msg.includes("protocol error")
  ) {
    return true;
  }

  // For cleartext h2c against an HTTP/1.1 server, peers may reset or close immediately
  if (!isHttps && (err.code === "ECONNRESET" || err.code === "ERR_STREAM_PREMATURE_CLOSE")) {
    return true;
  }

  return false;
}

async function executeSingleHopHttp2(
  urlObj: URL,
  method: HttpMethod,
  headers: HeaderPair[],
  body: Buffer | null,
  options: SingleHopOptions,
): Promise<SingleHopResult> {
  const isHttps = urlObj.protocol === "https:";
  let tunnelSocket: net.Socket | undefined;

  if (options.proxy && isHttps) {
    tunnelSocket = await openProxyConnectTunnel(options.proxy, urlObj, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
  }

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      tunnelSocket?.destroy();
      reject(new HttpTransportError("Request canceled", "ABORT_ERR", true));
      return;
    }

    const startTime = performance.now();
    let firstByteAt: number | undefined;
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let client: http2.ClientHttp2Session | undefined;
    let reqStream: http2.ClientHttp2Stream | undefined;

    const cleanup = (): void => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
    };

    const closeSession = (destroyNow = false): void => {
      if (client) {
        try {
          if (destroyNow) {
            client.destroy();
          } else {
            client.close();
          }
        } catch {
          // ignore close errors
        }
        client = undefined;
      }
    };

    const fail = (err: HttpTransportError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        reqStream?.destroy();
      } catch {
        // ignore
      }
      closeSession(true);
      tunnelSocket?.destroy();
      reject(err);
    };

    const onAbort = (): void => {
      fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
    };

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        const elapsed = Math.round(performance.now() - startTime);
        fail(
          new HttpTransportError(
            `Request timed out after ${elapsed} ms (limit: ${options.timeoutMs} ms)`,
            "ETIMEDOUT",
            false,
          ),
        );
      }, options.timeoutMs);
    }

    const certOpts = options.tlsCertOptions;
    const sniServername = net.isIP(urlObj.hostname) === 0 ? urlObj.hostname : undefined;
    const connectOpts: http2.SecureClientSessionOptions = isHttps
      ? {
          rejectUnauthorized: options.rejectUnauthorized,
          ALPNProtocols: ["h2", "http/1.1"],
          ...(certOpts?.cert ? { cert: certOpts.cert } : {}),
          ...(certOpts?.key ? { key: certOpts.key } : {}),
          ...(certOpts?.ca ? { ca: certOpts.ca } : {}),
          ...(certOpts?.pfx ? { pfx: certOpts.pfx } : {}),
          ...(certOpts?.passphrase !== undefined ? { passphrase: certOpts.passphrase } : {}),
          ...(tunnelSocket
            ? {
                createConnection: () =>
                  tls.connect({
                    socket: tunnelSocket,
                    ...(sniServername ? { servername: sniServername } : {}),
                    rejectUnauthorized: options.rejectUnauthorized,
                    ALPNProtocols: ["h2", "http/1.1"],
                    ...(certOpts?.cert ? { cert: certOpts.cert } : {}),
                    ...(certOpts?.key ? { key: certOpts.key } : {}),
                    ...(certOpts?.ca ? { ca: certOpts.ca } : {}),
                    ...(certOpts?.pfx ? { pfx: certOpts.pfx } : {}),
                    ...(certOpts?.passphrase !== undefined
                      ? { passphrase: certOpts.passphrase }
                      : {}),
                  }),
              }
            : {}),
        }
      : {};

    try {
      client = http2.connect(urlObj.origin, connectOpts);
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      fail(new HttpTransportError(e.message || "HTTP/2 connect failed", e.code ?? "ERR_HTTP2_ERROR"));
      return;
    }

    client.on("connect", (_session, socket) => {
      if (isHttps) {
        const alpn = (socket as tls.TLSSocket).alpnProtocol;
        if (alpn && alpn !== "h2") {
          fail(
            new HttpTransportError(
              `Server negotiated ALPN "${alpn}" instead of HTTP/2`,
              "ERR_H2_FALLBACK",
            ),
          );
        }
      }
    });

    client.on("error", (err: NodeJS.ErrnoException) => {
      if (options.signal?.aborted) {
        fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
        return;
      }
      fail(new HttpTransportError(err.message || "HTTP/2 session error", err.code ?? "ERR_HTTP2_ERROR"));
    });

    const h2Headers = buildHttp2Headers(urlObj, method, headers, body);
    const hasBody = body !== null && body.byteLength > 0;

    try {
      reqStream = client.request(h2Headers, { endStream: !hasBody });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      fail(new HttpTransportError(e.message || "HTTP/2 request failed", e.code ?? "ERR_HTTP2_ERROR"));
      return;
    }

    let status = 0;
    const responseHeaders: HeaderPair[] = [];
    const chunks: Buffer[] = [];

    reqStream.on("response", (respHeaders) => {
      firstByteAt = performance.now();
      const rawStatus = respHeaders[http2.constants.HTTP2_HEADER_STATUS];
      status = typeof rawStatus === "number" ? rawStatus : Number.parseInt(String(rawStatus ?? "0"), 10);

      for (const [name, value] of Object.entries(respHeaders)) {
        if (name.startsWith(":") || value === undefined) continue;
        if (Array.isArray(value)) {
          for (const v of value) {
            responseHeaders.push({ name, value: String(v) });
          }
        } else {
          responseHeaders.push({ name, value: String(value) });
        }
      }
    });

    reqStream.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });

    reqStream.on("end", () => {
      if (settled) return;
      settled = true;
      cleanup();
      closeSession(false);

      const endTime = performance.now();
      const rawBody = Buffer.concat(chunks);
      const timing: RequestTiming = {
        totalMs: Math.max(0, Math.round(endTime - startTime)),
      };
      if (firstByteAt !== undefined) {
        timing.firstByteMs = Math.max(0, Math.round(firstByteAt - startTime));
        timing.contentDownloadMs = Math.max(0, Math.round(endTime - firstByteAt));
      }

      resolve({
        status,
        statusText: http.STATUS_CODES[status] ?? "",
        httpVersion: "HTTP/2",
        headers: responseHeaders,
        rawBody,
        timing,
      });
    });

    reqStream.on("error", (err: NodeJS.ErrnoException) => {
      if (options.signal?.aborted) {
        fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
        return;
      }
      fail(new HttpTransportError(err.message || "HTTP/2 stream error", err.code ?? "ERR_HTTP2_ERROR"));
    });

    if (hasBody && body) {
      reqStream.write(body);
      reqStream.end();
    }
  });
}

async function executeSingleHopHttp1(
  urlObj: URL,
  method: HttpMethod,
  headers: HeaderPair[],
  body: Buffer | null,
  options: SingleHopOptions,
): Promise<SingleHopResult> {
  const isHttps = urlObj.protocol === "https:";
  const proxy = options.proxy ?? null;
  let tunnelSocket: net.Socket | undefined;

  if (proxy && isHttps) {
    tunnelSocket = await openProxyConnectTunnel(proxy, urlObj, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
  }

  let tunnelTlsSocket: tls.TLSSocket | undefined;
  let tunnelAgent: https.Agent | undefined;

  if (tunnelSocket && isHttps) {
    const certOpts = options.tlsCertOptions;
    const sniServername = net.isIP(urlObj.hostname) === 0 ? urlObj.hostname : undefined;
    const establishedTlsSock = tls.connect({
      socket: tunnelSocket,
      ...(sniServername ? { servername: sniServername } : {}),
      rejectUnauthorized: options.rejectUnauthorized,
      ...(certOpts?.cert ? { cert: certOpts.cert } : {}),
      ...(certOpts?.key ? { key: certOpts.key } : {}),
      ...(certOpts?.ca ? { ca: certOpts.ca } : {}),
      ...(certOpts?.pfx ? { pfx: certOpts.pfx } : {}),
      ...(certOpts?.passphrase !== undefined ? { passphrase: certOpts.passphrase } : {}),
    });
    tunnelTlsSocket = establishedTlsSock;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        establishedTlsSock.destroy();
        tunnelSocket?.destroy();
        reject(
          new HttpTransportError(
            err.message || "TLS handshake over proxy tunnel failed",
            err.code ?? "ERR_TLS_HANDSHAKE",
          ),
        );
      };
      establishedTlsSock.once("error", onError);
      establishedTlsSock.once("secureConnect", () => {
        establishedTlsSock.removeListener("error", onError);
        resolve();
      });
    });

    class ProxyTunnelAgent extends https.Agent {
      override createConnection(): net.Socket {
        return establishedTlsSock;
      }
    }
    tunnelAgent = new ProxyTunnelAgent({ keepAlive: false });
  }

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      tunnelAgent?.destroy();
      tunnelTlsSocket?.destroy();
      tunnelSocket?.destroy();
      reject(new HttpTransportError("Request canceled", "ABORT_ERR", true));
      return;
    }

    const startTime = performance.now();
    let dnsStart = startTime;
    let dnsEnd: number | undefined;
    let tcpEnd: number | undefined;
    let tlsEnd: number | undefined;
    let firstByteAt: number | undefined;

    const nodeHeaders = buildNodeHeaders(headers, body);
    const certOpts = options.tlsCertOptions;
    let requestOptions: https.RequestOptions;
    let transportMod: typeof http | typeof https;

    if (proxy && !isHttps) {
      // Plain HTTP via HTTP/HTTPS forward proxy: send full target URL as request path
      transportMod = proxy.protocol === "https:" ? https : http;
      const hasHost = Object.keys(nodeHeaders).some((k) => k.toLowerCase() === "host");
      if (!hasHost) {
        nodeHeaders["Host"] = urlObj.host;
      }
      if (proxy.proxyAuthorizationHeader) {
        nodeHeaders["Proxy-Authorization"] = proxy.proxyAuthorizationHeader;
      }
      requestOptions = {
        protocol: proxy.protocol,
        hostname: proxy.hostname,
        port: proxy.port,
        path: urlObj.toString(),
        method: method.toUpperCase(),
        headers: nodeHeaders,
        ...(proxy.protocol === "https:" ? { rejectUnauthorized: proxy.strictSSL } : {}),
        ...(options.agent ? { agent: options.agent } : {}),
      };
    } else if (tunnelAgent && isHttps) {
      // HTTPS over proxy CONNECT tunnel (via custom Agent so both Node & Bun route over the TLS-upgraded tunnel socket)
      transportMod = https;
      requestOptions = {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || 443,
        path: `${urlObj.pathname}${urlObj.search}`,
        method: method.toUpperCase(),
        headers: nodeHeaders,
        agent: tunnelAgent,
      };
    } else {
      // Direct HTTP or HTTPS request
      transportMod = isHttps ? https : http;
      requestOptions = {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method: method.toUpperCase(),
        headers: nodeHeaders,
        ...(isHttps
          ? {
              rejectUnauthorized: options.rejectUnauthorized,
              ...(certOpts?.cert ? { cert: certOpts.cert } : {}),
              ...(certOpts?.key ? { key: certOpts.key } : {}),
              ...(certOpts?.ca ? { ca: certOpts.ca } : {}),
              ...(certOpts?.pfx ? { pfx: certOpts.pfx } : {}),
              ...(certOpts?.passphrase !== undefined ? { passphrase: certOpts.passphrase } : {}),
            }
          : {}),
        ...(options.family ? { family: options.family } : {}),
        ...(options.agent ? { agent: options.agent } : {}),
      };
    }

    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let trackedSocket: net.Socket | undefined;

    const onLookup = (): void => {
      dnsEnd = performance.now();
    };
    const onConnect = (): void => {
      tcpEnd = performance.now();
    };
    const onSecureConnect = (): void => {
      tlsEnd = performance.now();
    };

    const cleanup = (): void => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      if (trackedSocket) {
        trackedSocket.removeListener("lookup", onLookup);
        trackedSocket.removeListener("connect", onConnect);
        trackedSocket.removeListener("secureConnect", onSecureConnect);
        trackedSocket = undefined;
      }
    };

    const fail = (err: HttpTransportError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      tunnelAgent?.destroy();
      tunnelTlsSocket?.destroy();
      tunnelSocket?.destroy();
      reject(err);
    };

    const req = transportMod.request(requestOptions, (res) => {
      firstByteAt = performance.now();
      const chunks: Buffer[] = [];

      res.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });

      res.on("end", () => {
        if (settled) return;
        settled = true;
        cleanup();
        tunnelAgent?.destroy();
        tunnelTlsSocket?.destroy();
        tunnelSocket?.destroy();
        const endTime = performance.now();
        const rawBody = Buffer.concat(chunks);

        const timing: RequestTiming = {
          totalMs: Math.max(0, Math.round(endTime - startTime)),
        };
        if (dnsEnd !== undefined) {
          timing.dnsLookupMs = Math.max(0, Math.round(dnsEnd - dnsStart));
        }
        if (tcpEnd !== undefined) {
          timing.tcpConnectMs = Math.max(0, Math.round(tcpEnd - (dnsEnd ?? startTime)));
        }
        if (tlsEnd !== undefined && tcpEnd !== undefined) {
          timing.tlsHandshakeMs = Math.max(0, Math.round(tlsEnd - tcpEnd));
        }
        if (firstByteAt !== undefined) {
          const reqSentAt = tlsEnd ?? tcpEnd ?? dnsEnd ?? startTime;
          timing.firstByteMs = Math.max(0, Math.round(firstByteAt - reqSentAt));
          timing.contentDownloadMs = Math.max(0, Math.round(endTime - firstByteAt));
        }

        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage || http.STATUS_CODES[res.statusCode ?? 0] || "",
          httpVersion: res.httpVersion ? `HTTP/${res.httpVersion}` : "HTTP/1.1",
          headers: parseRawHeaders(res.rawHeaders),
          rawBody,
          timing,
        });
      });

      res.on("error", (err: NodeJS.ErrnoException) => {
        if (options.signal?.aborted) {
          fail(new HttpTransportError("Request canceled", "ABORT_ERR", true));
        } else {
          fail(new HttpTransportError(err.message, err.code ?? "NETWORK_ERROR"));
        }
      });
    });

    const onAbort = (): void => {
      req.destroy();
      fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
    };

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        const elapsed = Math.round(performance.now() - startTime);
        req.destroy();
        fail(
          new HttpTransportError(
            `Request timed out after ${elapsed} ms (limit: ${options.timeoutMs} ms)`,
            "ETIMEDOUT",
            false,
          ),
        );
      }, options.timeoutMs);
    }

    req.on("socket", (socket) => {
      dnsStart = performance.now();
      if (socket.connecting) {
        trackedSocket = socket;
        socket.once("lookup", onLookup);
        socket.once("connect", onConnect);
        if (isHttps) {
          socket.once("secureConnect", onSecureConnect);
        }
      }
    });

    req.on("error", (err: NodeJS.ErrnoException) => {
      if (options.signal?.aborted) {
        fail(new HttpTransportError("Request canceled by user", "ABORT_ERR", true));
        return;
      }
      fail(new HttpTransportError(err.message || "Network error", err.code ?? "NETWORK_ERROR"));
    });

    if (body !== null && body.byteLength > 0) {
      req.write(body);
    }
    req.end();
  });
}

async function executeHopWithLocalhostFallback(
  urlObj: URL,
  method: HttpMethod,
  headers: HeaderPair[],
  body: Buffer | null,
  options: SingleHopOptions & { httpVersion?: "HTTP/1.1" | "HTTP/2" },
): Promise<SingleHopResult> {
  const isHttps = urlObj.protocol === "https:";
  const canTryHttp2 =
    options.httpVersion === "HTTP/2" && !(options.proxy && !isHttps) && !options.agent;

  if (canTryHttp2) {
    try {
      return await executeSingleHopHttp2(urlObj, method, headers, body, options);
    } catch (err) {
      if (!isHttp2FallbackError(err, isHttps)) {
        throw err;
      }
      // Graceful fallback to HTTP/1.1 when peer negotiates http/1.1 or rejects h2
    }
  }

  try {
    return await executeSingleHopHttp1(urlObj, method, headers, body, options);
  } catch (err) {
    // Dual-stack localhost fallback: retry IPv4 then IPv6 on ECONNREFUSED (direct only)
    if (
      !options.proxy &&
      err instanceof HttpTransportError &&
      err.code === "ECONNREFUSED" &&
      !err.canceled &&
      urlObj.hostname.toLowerCase() === "localhost"
    ) {
      for (const family of [4, 6] as const) {
        try {
          return await executeSingleHopHttp1(urlObj, method, headers, body, {
            ...options,
            family,
          });
        } catch (retryErr) {
          if (retryErr instanceof HttpTransportError && retryErr.canceled) {
            throw retryErr;
          }
          // Try next family
        }
      }
    }
    throw err;
  }
}

export async function sendHttpRequest(
  options: TransportRequestOptions,
): Promise<TransportResult> {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECT_HOPS;
  const totalStart = performance.now();

  let currentUrl: URL;
  try {
    currentUrl = new URL(options.url);
  } catch {
    throw new HttpTransportError(`Invalid URL: "${options.url}"`, "ERR_INVALID_URL");
  }

  let currentMethod = options.method;
  let currentHeaders = [...options.headers];
  let currentBody = options.body;

  const redirects: RedirectHop[] = [];
  const visitedUrls = new Set<string>([currentUrl.toString()]);
  const auditLogs: ClientCertAuditEntry[] = [];

  let digestAttempts = 0;
  let ntlmPhase: 0 | 1 | 2 = 0;
  let ntlmSavedBody: Buffer | null = currentBody;
  let ntlmAgent: http.Agent | https.Agent | undefined;

  const hasCertConfig =
    (options.workspaceCertificates !== undefined && options.workspaceCertificates.length > 0) ||
    (options.userCertificates !== undefined && options.userCertificates.length > 0);

  let lastHop: SingleHopResult;

  try {
    while (true) {
      const hopStart = performance.now();
      const isHttps = currentUrl.protocol === "https:";

      // Resolve mTLS client certificate for HTTPS hops when configured
      let tlsCertOptions: ClientCertTlsOptions | undefined;
      if (isHttps && hasCertConfig) {
        const resolvedCert = await resolveClientCertificate(
          currentUrl,
          options.workspaceCertificates,
          options.userCertificates,
          { workspaceRoot: options.workspaceRoot },
        );
        auditLogs.push(resolvedCert.auditLog);
        if (resolvedCert.error) {
          throw new HttpTransportError(resolvedCert.error.message, resolvedCert.error.code);
        }
        tlsCertOptions = resolvedCert.tlsOptions;
      }

      // Resolve proxy config per hop
      const proxyResolution = resolveProxyConfig(
        currentUrl,
        options.proxyUrl,
        options.excludeProxyHosts,
        {
          noProxyEnv: options.noProxyEnv,
          proxyStrictSSL: options.proxyStrictSSL,
        },
      );
      const activeProxy = proxyResolution.bypass ? null : proxyResolution.proxy;

      // Keep a single Keep-Alive agent across NTLM 3-step handshake on the same host
      if (options.challengeAuth?.type === "ntlm" && !ntlmAgent && !activeProxy) {
        ntlmAgent = isHttps
          ? new https.Agent({
              keepAlive: true,
              maxSockets: 1,
              rejectUnauthorized: options.rejectUnauthorized,
              ...(tlsCertOptions?.cert ? { cert: tlsCertOptions.cert } : {}),
              ...(tlsCertOptions?.key ? { key: tlsCertOptions.key } : {}),
              ...(tlsCertOptions?.ca ? { ca: tlsCertOptions.ca } : {}),
              ...(tlsCertOptions?.pfx ? { pfx: tlsCertOptions.pfx } : {}),
              ...(tlsCertOptions?.passphrase !== undefined
                ? { passphrase: tlsCertOptions.passphrase }
                : {}),
            })
          : new http.Agent({ keepAlive: true, maxSockets: 1 });
      }

      lastHop = await executeHopWithLocalhostFallback(
        currentUrl,
        currentMethod,
        currentHeaders,
        currentBody,
        {
          timeoutMs: options.timeoutMs,
          rejectUnauthorized: options.rejectUnauthorized,
          signal: options.signal,
          httpVersion: options.httpVersion,
          tlsCertOptions,
          proxy: activeProxy,
          agent: ntlmAgent,
        },
      );

      // ---- Digest & NTLM Challenge-Response Handshake on 401 Unauthorized ----
      if (lastHop.status === 401 && options.challengeAuth) {
        const wwwAuthValues = findAllHeaderValues(lastHop.headers, "www-authenticate");
        const combinedWwwAuth = wwwAuthValues.join(", ");

        if (
          options.challengeAuth.type === "digest" &&
          /\bDigest\s+/i.test(combinedWwwAuth) &&
          digestAttempts < 2
        ) {
          const challenge = parseDigestChallenge(combinedWwwAuth);
          if (digestAttempts === 0 || challenge.stale === true) {
            const requestUri = `${currentUrl.pathname}${currentUrl.search}` || "/";
            const digestHeader = buildDigestAuthorization(
              challenge,
              options.challengeAuth.credentials,
              currentMethod,
              requestUri,
              currentBody,
              digestAttempts + 1,
            );
            currentHeaders = replaceAuthorizationHeader(currentHeaders, digestHeader);
            digestAttempts++;
            continue;
          }
        }

        if (
          options.challengeAuth.type === "ntlm" &&
          /(?:^|,\s*)NTLM(?:\s|$)/i.test(combinedWwwAuth) &&
          ntlmPhase < 2
        ) {
          const type2Token = extractNtlmChallenge(combinedWwwAuth);
          if (ntlmPhase === 0 && !type2Token) {
            // Send Type 1 Negotiate message on the same Keep-Alive connection
            const type1 = createType1Message(
              options.challengeAuth.domain,
              options.challengeAuth.workstation,
            );
            ntlmSavedBody = currentBody;
            currentBody = null;
            currentHeaders = replaceAuthorizationHeader(
              currentHeaders,
              buildNtlmAuthHeader(type1),
            );
            ntlmPhase = 1;
            continue;
          }
          if (type2Token) {
            // Compute and send Type 3 Authenticate message with original body
            const type3 = createType3Message(
              type2Token,
              options.challengeAuth.username,
              options.challengeAuth.password,
              options.challengeAuth.domain,
              options.challengeAuth.workstation,
            );
            currentBody = ntlmSavedBody;
            currentHeaders = replaceAuthorizationHeader(
              currentHeaders,
              buildNtlmAuthHeader(type3),
            );
            ntlmPhase = 2;
            continue;
          }
        }
      }

      const isRedirectStatus =
        lastHop.status === 301 ||
        lastHop.status === 302 ||
        lastHop.status === 303 ||
        lastHop.status === 307 ||
        lastHop.status === 308;

      const locationHeader = findHeaderValue(lastHop.headers, "location");

      if (!options.followRedirects || !isRedirectStatus || !locationHeader) {
        break;
      }

      if (redirects.length >= maxRedirects) {
        throw new HttpTransportError(
          `Maximum redirects exceeded (${maxRedirects} hops)`,
          "ERR_TOO_MANY_REDIRECTS",
        );
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(locationHeader, currentUrl);
      } catch {
        throw new HttpTransportError(
          `Invalid redirect Location header: "${locationHeader}"`,
          "ERR_INVALID_REDIRECT",
        );
      }

      const nextUrlStr = nextUrl.toString();
      redirects.push({
        status: lastHop.status,
        fromUrl: currentUrl.toString(),
        toUrl: nextUrlStr,
        durationMs: Math.max(0, Math.round(performance.now() - hopStart)),
      });

      if (visitedUrls.has(nextUrlStr) && redirects.length >= 2) {
        throw new HttpTransportError(
          `Redirect loop detected at ${nextUrlStr}`,
          "ERR_REDIRECT_LOOP",
        );
      }
      visitedUrls.add(nextUrlStr);

      // Strip Authorization header across origins for security
      if (nextUrl.origin !== currentUrl.origin) {
        currentHeaders = currentHeaders.filter(
          (h) => h.name.toLowerCase() !== "authorization",
        );
        digestAttempts = 0;
        ntlmPhase = 0;
        if (ntlmAgent) {
          ntlmAgent.destroy();
          ntlmAgent = undefined;
        }
      }

      // RFC 9110 redirect method preservation rules
      const upperMethod = currentMethod.toUpperCase();
      if (
        lastHop.status === 303 ||
        ((lastHop.status === 301 || lastHop.status === 302) && upperMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = null;
        ntlmSavedBody = null;
        currentHeaders = currentHeaders.filter((h) => {
          const lower = h.name.toLowerCase();
          return lower !== "content-length" && lower !== "content-type";
        });
      }

      currentUrl = nextUrl;
    }
  } finally {
    if (ntlmAgent) {
      ntlmAgent.destroy();
    }
  }

  const contentEncoding = findHeaderValue(lastHop.headers, "content-encoding");
  const wireSizeBytes = lastHop.rawBody.byteLength;
  const decompressed = await decompressBody(lastHop.rawBody, contentEncoding);
  const bodySizeBytes = decompressed.byteLength;

  const contentType = findHeaderValue(lastHop.headers, "content-type") ?? "";
  const contentDisposition = findHeaderValue(lastHop.headers, "content-disposition");
  const suggestedFileName = extractSuggestedFileName(
    contentDisposition,
    currentUrl.toString(),
    contentType,
  );

  const cookies = findAllHeaderValues(lastHop.headers, "set-cookie")
    .map(parseSetCookieHeader)
    .filter((c): c is ResponseCookie => c !== null);

  const binary = isBinaryContentType(contentType, decompressed);
  const displayLimitBytes = Math.max(1, options.responseDisplayLimitMb) * 1024 * 1024;
  const isTruncatedForDisplay = bodySizeBytes > displayLimitBytes;

  let bodyText: string | undefined;
  let bodyBase64Preview: string | undefined;

  if (binary) {
    const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
    if (!isTruncatedForDisplay && (mime.startsWith("image/") || mime === "application/pdf")) {
      bodyBase64Preview = decompressed.toString("base64");
    } else {
      // Hex preview snippet for generic binary files (first 4 KB)
      const slice = decompressed.subarray(0, Math.min(decompressed.length, 4096));
      bodyBase64Preview = slice.toString("base64");
    }
  } else {
    if (isTruncatedForDisplay) {
      bodyText = decompressed.subarray(0, displayLimitBytes).toString("utf8");
    } else {
      bodyText = decompressed.toString("utf8");
    }
  }

  const totalMs = Math.max(
    lastHop.timing.totalMs,
    Math.round(performance.now() - totalStart),
  );

  const response: HttpResponse = {
    status: lastHop.status,
    statusText: lastHop.statusText,
    httpVersion: lastHop.httpVersion,
    headers: lastHop.headers,
    cookies,
    contentType,
    bodySizeBytes,
    ...(wireSizeBytes !== bodySizeBytes ? { wireSizeBytes } : {}),
    isBinary: binary,
    isTruncatedForDisplay,
    ...(bodyText !== undefined ? { bodyText } : {}),
    ...(bodyBase64Preview !== undefined ? { bodyBase64Preview } : {}),
    suggestedFileName,
    timing: {
      ...lastHop.timing,
      totalMs,
    },
    redirects,
  };

  return {
    response,
    rawBodyBuffer: decompressed,
    finalUrl: currentUrl.toString(),
    ...(auditLogs.length > 0 ? { auditLogs } : {}),
    finalSentHeaders: currentHeaders,
  };
}
