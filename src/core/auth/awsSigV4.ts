import { createHash, createHmac } from "node:crypto";

export type AwsSigV4AddAuthTo = "header" | "query";

export interface AwsSigV4Input {
  method: string;
  url: string;
  headers?: Record<string, string> | ReadonlyArray<{ name: string; value: string }>;
  body?: string | Uint8Array | Buffer | null;
  accessKey: string;
  secretKey: string;
  sessionToken?: string;
  region?: string;
  service?: string;
  addAuthTo?: AwsSigV4AddAuthTo;
  timestamp?: Date | string;
  expiresInSeconds?: number;
  includePayloadHashHeader?: boolean;
  unsignedPayload?: boolean;
  doubleEncodePath?: boolean;
}

export interface AwsSigV4Result {
  mode: AwsSigV4AddAuthTo;
  headers: Record<string, string>;
  queryParams: Record<string, string>;
  signedUrl: string;
  amzDate: string;
  dateStamp: string;
  credentialScope: string;
  signedHeaders: string;
  payloadHash: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  authorizationHeader?: string;
}

export const AWS4_ALGORITHM = "AWS4-HMAC-SHA256";
export const UNSIGNED_PAYLOAD_HASH = "UNSIGNED-PAYLOAD";
const DEFAULT_AWS_REGION = "us-east-1";
const DEFAULT_AWS_SERVICE = "execute-api";
const DEFAULT_PRESIGN_EXPIRES_SECONDS = 900;

/**
 * RFC 3986 strict URI encoding as required by AWS Signature Version 4.
 * Encodes all UTF-8 bytes except unreserved characters [A-Za-z0-9-_.~]
 * (and optionally leaves '/' unencoded when encodeSlash is false).
 */
export function awsUriEncode(value: string, encodeSlash = true): string {
  const bytes = Buffer.from(value, "utf8");
  let encoded = "";
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === undefined) continue;
    const isUnreserved =
      (byte >= 0x41 && byte <= 0x5a) || // A-Z
      (byte >= 0x61 && byte <= 0x7a) || // a-z
      (byte >= 0x30 && byte <= 0x39) || // 0-9
      byte === 0x2d || // -
      byte === 0x2e || // .
      byte === 0x5f || // _
      byte === 0x7e; // ~

    if (isUnreserved || (!encodeSlash && byte === 0x2f)) {
      encoded += String.fromCharCode(byte);
    } else {
      encoded += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return encoded;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Formats a Date or AWS timestamp string into `{ amzDate: YYYYMMDDTHHMMSSZ, dateStamp: YYYYMMDD }`.
 */
export function formatAmzDate(timestamp?: Date | string): {
  amzDate: string;
  dateStamp: string;
} {
  if (typeof timestamp === "string") {
    const trimmed = timestamp.trim();
    if (/^\d{8}T\d{6}Z$/.test(trimmed)) {
      return {
        amzDate: trimmed,
        dateStamp: trimmed.slice(0, 8),
      };
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid AWS SigV4 timestamp: "${timestamp}"`);
    }
    return formatAmzDate(parsed);
  }

  const date = timestamp ?? new Date();
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const amzDate = iso.replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate,
    dateStamp: amzDate.slice(0, 8),
  };
}

/**
 * Computes lowercase hex SHA-256 hash of a request payload (empty string if null/undefined).
 */
export function hashPayloadSha256(
  body?: string | Uint8Array | Buffer | null,
): string {
  const hash = createHash("sha256");
  if (body !== undefined && body !== null) {
    if (typeof body === "string") {
      hash.update(body, "utf8");
    } else {
      hash.update(body);
    }
  }
  return hash.digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/**
 * Derives the AWS SigV4 signing key:
 * HMAC(HMAC(HMAC(HMAC("AWS4" + secretKey, dateStamp), region), service), "aws4_request").
 */
export function deriveAwsSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

function normalizeHeaderValue(value: string): string {
  return value.trim().replace(/[ \t]+/g, " ");
}

function buildCanonicalUri(pathname: string, doubleEncodePath: boolean): string {
  if (!pathname || pathname === "/") {
    return "/";
  }
  const segments = pathname.split("/");
  const encodedSegments = segments.map((segment) => {
    if (segment.length === 0) return "";
    if (doubleEncodePath) {
      // Standard SigV4: wire path segment is already percent-encoded once; encode again per RFC 3986
      return awsUriEncode(segment, true);
    }
    // S3 single-encoding: decode any existing percent escapes, then RFC 3986 encode once
    return awsUriEncode(safeDecodeURIComponent(segment), true);
  });
  const joined = encodedSegments.join("/");
  return joined.startsWith("/") ? joined : `/${joined}`;
}

interface QueryPair {
  key: string;
  value: string;
}

function parseRawQueryPairs(rawSearch: string): QueryPair[] {
  const query = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  if (query.length === 0) {
    return [];
  }
  const pairs: QueryPair[] = [];
  for (const part of query.split("&")) {
    if (part.length === 0) continue;
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) {
      pairs.push({
        key: safeDecodeURIComponent(part),
        value: "",
      });
    } else {
      pairs.push({
        key: safeDecodeURIComponent(part.slice(0, eqIndex)),
        value: safeDecodeURIComponent(part.slice(eqIndex + 1)),
      });
    }
  }
  return pairs;
}

function buildCanonicalQueryString(pairs: QueryPair[]): string {
  const encoded = pairs.map((p) => ({
    key: awsUriEncode(p.key, true),
    value: awsUriEncode(p.value, true),
  }));

  encoded.sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    if (a.value < b.value) return -1;
    if (a.value > b.value) return 1;
    return 0;
  });

  return encoded.map((p) => `${p.key}=${p.value}`).join("&");
}

function normalizeInputHeaders(
  headers?: Record<string, string> | ReadonlyArray<{ name: string; value: string }>,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (!headers) {
    return map;
  }

  const pushHeader = (rawName: string, rawValue: string): void => {
    const lower = rawName.trim().toLowerCase();
    if (
      lower.length === 0 ||
      lower === "authorization" ||
      lower === "x-amz-signature"
    ) {
      return;
    }
    const existing = map.get(lower);
    const normalizedVal = normalizeHeaderValue(rawValue);
    if (existing) {
      existing.push(normalizedVal);
    } else {
      map.set(lower, [normalizedVal]);
    }
  };

  if (Array.isArray(headers)) {
    for (const item of headers) {
      pushHeader(item.name, item.value);
    }
  } else {
    for (const [name, value] of Object.entries(headers)) {
      pushHeader(name, value);
    }
  }

  return map;
}

function buildCanonicalHeaders(headerMap: Map<string, string[]>): {
  canonicalHeaders: string;
  signedHeaders: string;
} {
  const names = Array.from(headerMap.keys()).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const lines: string[] = [];
  for (const name of names) {
    const values = headerMap.get(name) ?? [];
    lines.push(`${name}:${values.join(",")}`);
  }

  return {
    canonicalHeaders: `${lines.join("\n")}\n`,
    signedHeaders: names.join(";"),
  };
}

/**
 * Signs an HTTP request using AWS Signature Version 4 (`header` or presigned `query` mode).
 */
export function signAwsV4(input: AwsSigV4Input): AwsSigV4Result {
  const method = input.method.trim().toUpperCase();
  const parsedUrl = new URL(input.url);
  const region = (input.region?.trim() || DEFAULT_AWS_REGION);
  const service = (input.service?.trim() || DEFAULT_AWS_SERVICE);
  const mode: AwsSigV4AddAuthTo = input.addAuthTo ?? "header";
  const sessionToken = input.sessionToken?.trim() || undefined;

  const { amzDate, dateStamp } = formatAmzDate(input.timestamp);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const useUnsignedPayload =
    input.unsignedPayload ?? (mode === "query" && service === "s3");
  const payloadHash = useUnsignedPayload
    ? UNSIGNED_PAYLOAD_HASH
    : hashPayloadSha256(input.body);

  const doubleEncodePath = input.doubleEncodePath ?? service !== "s3";
  const canonicalUri = buildCanonicalUri(parsedUrl.pathname, doubleEncodePath);

  const headerMap = normalizeInputHeaders(input.headers);
  if (!headerMap.has("host")) {
    headerMap.set("host", [parsedUrl.host]);
  }

  const shouldIncludePayloadHashHeader =
    mode === "header" &&
    (input.includePayloadHashHeader ??
      (service === "s3" || headerMap.has("x-amz-content-sha256")));

  const outHeaders: Record<string, string> = {};
  const outQueryParams: Record<string, string> = {};

  const queryPairs = parseRawQueryPairs(parsedUrl.search);

  if (mode === "header") {
    headerMap.set("x-amz-date", [amzDate]);
    outHeaders["X-Amz-Date"] = amzDate;

    if (sessionToken) {
      headerMap.set("x-amz-security-token", [sessionToken]);
      outHeaders["X-Amz-Security-Token"] = sessionToken;
    }

    if (shouldIncludePayloadHashHeader) {
      headerMap.set("x-amz-content-sha256", [payloadHash]);
      outHeaders["X-Amz-Content-Sha256"] = payloadHash;
    }
  } else {
    // Query presigning removes x-amz-date / security-token from headers if any were passed
    headerMap.delete("x-amz-date");
    headerMap.delete("x-amz-security-token");
  }

  const { canonicalHeaders, signedHeaders } = buildCanonicalHeaders(headerMap);

  if (mode === "query") {
    const expires = String(
      Math.max(
        1,
        Math.min(
          604800,
          Math.floor(input.expiresInSeconds ?? DEFAULT_PRESIGN_EXPIRES_SECONDS),
        ),
      ),
    );
    const credential = `${input.accessKey}/${credentialScope}`;

    outQueryParams["X-Amz-Algorithm"] = AWS4_ALGORITHM;
    outQueryParams["X-Amz-Credential"] = credential;
    outQueryParams["X-Amz-Date"] = amzDate;
    outQueryParams["X-Amz-Expires"] = expires;
    outQueryParams["X-Amz-SignedHeaders"] = signedHeaders;
    if (sessionToken) {
      outQueryParams["X-Amz-Security-Token"] = sessionToken;
    }

    // Replace any pre-existing auth query params so re-signing is idempotent
    const authParamNames = new Set(
      Object.keys(outQueryParams).concat("X-Amz-Signature"),
    );
    const filteredPairs = queryPairs.filter((p) => !authParamNames.has(p.key));
    for (const [key, value] of Object.entries(outQueryParams)) {
      filteredPairs.push({ key, value });
    }
    queryPairs.length = 0;
    queryPairs.push(...filteredPairs);
  }

  const canonicalQueryString = buildCanonicalQueryString(queryPairs);

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const canonicalRequestHash = createHash("sha256")
    .update(canonicalRequest, "utf8")
    .digest("hex");

  const stringToSign = [
    AWS4_ALGORITHM,
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join("\n");

  const signingKey = deriveAwsSigningKey(
    input.secretKey,
    dateStamp,
    region,
    service,
  );
  const signature = hmacSha256(signingKey, stringToSign).toString("hex");

  let authorizationHeader: string | undefined;
  let signedUrl = parsedUrl.toString();

  if (mode === "header") {
    authorizationHeader = `${AWS4_ALGORITHM} Credential=${input.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    outHeaders["Authorization"] = authorizationHeader;
  } else {
    outQueryParams["X-Amz-Signature"] = signature;
    const baseWithoutSearch = `${parsedUrl.origin}${parsedUrl.pathname}`;
    const finalQuery = `${canonicalQueryString}&X-Amz-Signature=${signature}`;
    signedUrl = `${baseWithoutSearch}?${finalQuery}${parsedUrl.hash}`;
  }

  return {
    mode,
    headers: outHeaders,
    queryParams: outQueryParams,
    signedUrl,
    amzDate,
    dateStamp,
    credentialScope,
    signedHeaders,
    payloadHash,
    canonicalRequest,
    stringToSign,
    signature,
    ...(authorizationHeader ? { authorizationHeader } : {}),
  };
}
