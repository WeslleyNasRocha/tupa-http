import * as path from "node:path";
import type {
  AuthConfig,
  HttpRequest,
  KeyValueItem,
  RequestBody,
} from "../../shared/models";

export type CodegenTargetId =
  | "curl"
  | "curl-windows"
  | "httpie"
  | "powershell"
  | "js-fetch"
  | "js-axios"
  | "node-http"
  | "python-requests"
  | "python-http-client"
  | "python-httpx"
  | "go-http"
  | "csharp-httpclient"
  | "java-httpclient"
  | "php-curl"
  | "php-guzzle"
  | "ruby-net-http"
  | "swift-urlsession"
  | "kotlin-okhttp"
  | "dart-http";

export interface CodegenTarget {
  id: CodegenTargetId;
  label: string;
  language: string;
  library: string;
  editorLanguageId: string;
  fileExtension: string;
}

export interface CodegenOptions {
  /** Base URL prepended when request.url is relative */
  baseUrl?: string;
  /** Inherited or default headers merged underneath request headers */
  inheritedHeaders?: ReadonlyArray<{ name: string; value: string }>;
  /** Effective resolved auth used when request.auth.type === "inherit" */
  resolvedAuth?: AuthConfig;
  /** Optional interpolation callback applied to URL, params, headers, auth, and body */
  interpolate?: (text: string) => string;
  /** Automatically add Content-Type header when absent (default: true) */
  autoContentType?: boolean;
  /** Cookies to attach via Cookie header (merged with explicit Cookie header) */
  cookies?: ReadonlyArray<{ name: string; value: string }>;
  /** Indentation width in spaces (default: 2) */
  indentSize?: number;
  /** Hint to follow redirects (e.g., -L in cURL) */
  followRedirects?: boolean;
}

export const CODEGEN_TARGETS: readonly CodegenTarget[] = [
  {
    id: "curl",
    label: "cURL (POSIX)",
    language: "Shell",
    library: "cURL",
    editorLanguageId: "shellscript",
    fileExtension: "sh",
  },
  {
    id: "curl-windows",
    label: "cURL (Windows CMD)",
    language: "Shell",
    library: "cURL CMD",
    editorLanguageId: "bat",
    fileExtension: "bat",
  },
  {
    id: "httpie",
    label: "HTTPie",
    language: "Shell",
    library: "HTTPie",
    editorLanguageId: "shellscript",
    fileExtension: "sh",
  },
  {
    id: "powershell",
    label: "PowerShell (Invoke-RestMethod)",
    language: "PowerShell",
    library: "Invoke-RestMethod",
    editorLanguageId: "powershell",
    fileExtension: "ps1",
  },
  {
    id: "js-fetch",
    label: "JavaScript (fetch)",
    language: "JavaScript",
    library: "fetch",
    editorLanguageId: "javascript",
    fileExtension: "js",
  },
  {
    id: "js-axios",
    label: "JavaScript (axios)",
    language: "JavaScript",
    library: "axios",
    editorLanguageId: "javascript",
    fileExtension: "js",
  },
  {
    id: "node-http",
    label: "Node.js (http/https)",
    language: "JavaScript",
    library: "node:http",
    editorLanguageId: "javascript",
    fileExtension: "mjs",
  },
  {
    id: "python-requests",
    label: "Python (requests)",
    language: "Python",
    library: "requests",
    editorLanguageId: "python",
    fileExtension: "py",
  },
  {
    id: "python-http-client",
    label: "Python (http.client)",
    language: "Python",
    library: "http.client",
    editorLanguageId: "python",
    fileExtension: "py",
  },
  {
    id: "python-httpx",
    label: "Python (httpx)",
    language: "Python",
    library: "httpx",
    editorLanguageId: "python",
    fileExtension: "py",
  },
  {
    id: "go-http",
    label: "Go (net/http)",
    language: "Go",
    library: "net/http",
    editorLanguageId: "go",
    fileExtension: "go",
  },
  {
    id: "csharp-httpclient",
    label: "C# (HttpClient)",
    language: "C#",
    library: "HttpClient",
    editorLanguageId: "csharp",
    fileExtension: "cs",
  },
  {
    id: "java-httpclient",
    label: "Java (HttpClient)",
    language: "Java",
    library: "java.net.http.HttpClient",
    editorLanguageId: "java",
    fileExtension: "java",
  },
  {
    id: "php-curl",
    label: "PHP (cURL)",
    language: "PHP",
    library: "cURL",
    editorLanguageId: "php",
    fileExtension: "php",
  },
  {
    id: "php-guzzle",
    label: "PHP (Guzzle)",
    language: "PHP",
    library: "Guzzle",
    editorLanguageId: "php",
    fileExtension: "php",
  },
  {
    id: "ruby-net-http",
    label: "Ruby (Net::HTTP)",
    language: "Ruby",
    library: "Net::HTTP",
    editorLanguageId: "ruby",
    fileExtension: "rb",
  },
  {
    id: "swift-urlsession",
    label: "Swift (URLSession)",
    language: "Swift",
    library: "URLSession",
    editorLanguageId: "swift",
    fileExtension: "swift",
  },
  {
    id: "kotlin-okhttp",
    label: "Kotlin (OkHttp)",
    language: "Kotlin",
    library: "OkHttp",
    editorLanguageId: "kotlin",
    fileExtension: "kt",
  },
  {
    id: "dart-http",
    label: "Dart (http)",
    language: "Dart",
    library: "http",
    editorLanguageId: "dart",
    fileExtension: "dart",
  },
] as const;

interface NormalizedHeader {
  name: string;
  value: string;
}

interface NormalizedFormField {
  name: string;
  value: string;
}

interface NormalizedMultipartField {
  kind: "text" | "file";
  name: string;
  value: string;
  contentType?: string;
}

type NormalizedBody =
  | { kind: "none" }
  | { kind: "raw"; content: string; contentType: string; isJson: boolean; parsedJson?: unknown }
  | { kind: "formUrlEncoded"; fields: NormalizedFormField[]; encoded: string }
  | { kind: "multipart"; fields: NormalizedMultipartField[] }
  | { kind: "binary"; filePath: string; fileName: string; contentType: string };

interface NormalizedRequest {
  method: string;
  url: string;
  headers: NormalizedHeader[];
  body: NormalizedBody;
  followRedirects: boolean;
  indent: string;
}

interface ParsedUrlParts {
  protocol: "http:" | "https:";
  hostname: string;
  port: string;
  pathWithQuery: string;
}

const MULTIPART_BOUNDARY = "----TupaHttpBoundary7MA4YWxkTrZu0gW";
const SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

// ---------------------------------------------------------------------------
// Internal helpers: JSONC, URL, MIME, Headers, Normalization
// ---------------------------------------------------------------------------

function stripJsonComments(input: string): string {
  let out = "";
  let i = 0;
  const len = input.length;
  let inString = false;
  let inSingle = false;
  let inMulti = false;

  while (i < len) {
    const ch = input[i] ?? "";
    const next = input[i + 1] ?? "";

    if (inSingle) {
      if (ch === "\n" || ch === "\r") {
        inSingle = false;
        out += ch;
      }
      i++;
      continue;
    }

    if (inMulti) {
      if (ch === "*" && next === "/") {
        inMulti = false;
        i += 2;
      } else {
        if (ch === "\n" || ch === "\r") {
          out += ch;
        }
        i++;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      inSingle = true;
      i += 2;
      continue;
    }

    if (ch === "/" && next === "*") {
      inMulti = true;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function stripTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i] ?? "";
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += input[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < len && /\s/.test(input[j] ?? "")) {
        j++;
      }
      const nextNonWs = input[j];
      if (nextNonWs === "}" || nextNonWs === "]") {
        i++;
        continue;
      }
    }
    out += ch;
    i++;
  }

  return out;
}

function inferMimeFromFileName(fileName?: string): string {
  if (!fileName) return "application/octet-stream";
  const ext = fileName.toLowerCase().split(".").pop();
  switch (ext) {
    case "json":
      return "application/json";
    case "xml":
      return "application/xml";
    case "txt":
    case "log":
      return "text/plain";
    case "html":
    case "htm":
      return "text/html";
    case "css":
      return "text/css";
    case "js":
    case "mjs":
      return "application/javascript";
    case "csv":
      return "text/csv";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "pdf":
      return "application/pdf";
    case "zip":
      return "application/zip";
    case "gz":
      return "application/gzip";
    default:
      return "application/octet-stream";
  }
}

function applyBaseUrl(requestUrl: string, baseUrl?: string): string {
  const req = requestUrl.trim();
  const base = (baseUrl ?? "").trim();
  if (!base || SCHEME_REGEX.test(req)) return req;
  if (!req) return base;
  if (req.startsWith("?") || req.startsWith("#")) return `${base}${req}`;
  return `${base.replace(/\/+$/, "")}/${req.replace(/^\/+/, "")}`;
}

function inferUrlScheme(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || SCHEME_REGEX.test(trimmed)) return trimmed;
  const authorityEnd = trimmed.search(/[/?#]/);
  const authority = authorityEnd === -1 ? trimmed : trimmed.slice(0, authorityEnd);
  return /:443$/.test(authority) ? `https://${trimmed}` : `http://${trimmed}`;
}

function splitUrlParts(url: string): { base: string; query: string | null; hash: string } {
  let working = url;
  let hash = "";
  const hashIdx = working.indexOf("#");
  if (hashIdx !== -1) {
    hash = working.slice(hashIdx);
    working = working.slice(0, hashIdx);
  }
  const qIdx = working.indexOf("?");
  if (qIdx === -1) {
    return { base: working, query: null, hash };
  }
  return { base: working.slice(0, qIdx), query: working.slice(qIdx + 1), hash };
}

function encodeQueryPartPreservingTemplates(raw: string): string {
  const parts = raw.split(/(\{\{[^}]*\}\})/g);
  return parts
    .map((part) => {
      if (part.startsWith("{{") && part.endsWith("}}")) {
        return part;
      }
      return part.replace(/%(?![0-9A-Fa-f]{2})|[&=#+\s]|[^\x21-\x7E]/g, (ch) =>
        encodeURIComponent(ch),
      );
    })
    .join("");
}

function encodePathSegmentValue(value: string): string {
  return value.replace(/%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9\-._~!$&'()*+,;=@:%]/g, (ch) =>
    encodeURIComponent(ch),
  );
}

function substitutePathParams(url: string, pathParams: KeyValueItem[]): string {
  const paramMap = new Map<string, string>();
  for (const param of pathParams) {
    if (param.enabled && param.name) {
      paramMap.set(param.name, param.value);
    }
  }
  if (paramMap.size === 0) return url;

  const { base, query, hash } = splitUrlParts(url);
  let prefix = "";
  let pathPart = base;
  const schemeMatch = base.match(SCHEME_REGEX);
  if (schemeMatch) {
    const afterScheme = base.slice(schemeMatch[0].length);
    const firstSlash = afterScheme.indexOf("/");
    if (firstSlash === -1) return url;
    prefix = base.slice(0, schemeMatch[0].length + firstSlash);
    pathPart = afterScheme.slice(firstSlash);
  } else if (!base.startsWith("/")) {
    const firstSlash = base.indexOf("/");
    if (firstSlash === -1) return url;
    prefix = base.slice(0, firstSlash);
    pathPart = base.slice(firstSlash);
  }

  const replacedPath = pathPart
    .split("/")
    .map((segment) => {
      const match = segment.match(/^:([A-Za-z_][A-Za-z0-9_-]*)$/);
      if (!match || !match[1]) return segment;
      const val = paramMap.get(match[1]);
      if (val === undefined) return segment;
      return encodePathSegmentValue(val);
    })
    .join("/");

  const queryStr = query !== null ? `?${query}` : "";
  return `${prefix}${replacedPath}${queryStr}${hash}`;
}

function buildFinalUrl(
  rawUrl: string,
  baseUrl: string | undefined,
  pathParams: KeyValueItem[],
  queryParams: KeyValueItem[],
  authQueryParams: Array<{ name: string; value: string }>,
  interp: (s: string) => string,
): string {
  const withBase = applyBaseUrl(interp(rawUrl), baseUrl ? interp(baseUrl) : undefined);
  const { base, query, hash } = splitUrlParts(withBase);

  let finalUrl: string;
  if (queryParams.length > 0) {
    const segments: string[] = [];
    for (const param of queryParams) {
      if (!param.enabled) continue;
      const name = interp(param.name);
      const value = interp(param.value);
      if (name === "" && value === "") continue;
      const encName = encodeQueryPartPreservingTemplates(name);
      const encVal = encodeQueryPartPreservingTemplates(value);
      if (value === "" && param.description === "no-equals") {
        segments.push(encName);
      } else {
        segments.push(`${encName}=${encVal}`);
      }
    }
    for (const aq of authQueryParams) {
      segments.push(
        `${encodeQueryPartPreservingTemplates(aq.name)}=${encodeQueryPartPreservingTemplates(aq.value)}`,
      );
    }
    finalUrl = segments.length > 0 ? `${base}?${segments.join("&")}${hash}` : `${base}${hash}`;
  } else {
    const existingSegments = query !== null && query !== "" ? [query] : [];
    for (const aq of authQueryParams) {
      existingSegments.push(
        `${encodeQueryPartPreservingTemplates(aq.name)}=${encodeQueryPartPreservingTemplates(aq.value)}`,
      );
    }
    finalUrl =
      existingSegments.length > 0
        ? `${base}?${existingSegments.join("&")}${hash}`
        : `${base}${hash}`;
  }

  const interpolatedPathParams: KeyValueItem[] = pathParams.map((p) => ({
    ...p,
    value: interp(p.value),
  }));
  finalUrl = substitutePathParams(finalUrl, interpolatedPathParams);
  return inferUrlScheme(finalUrl) || "https://example.com";
}

function parseUrlForCodegen(url: string): ParsedUrlParts {
  try {
    const parsed = new URL(url);
    const protocol: "http:" | "https:" = parsed.protocol === "http:" ? "http:" : "https:";
    const pathWithQuery = `${parsed.pathname || "/"}${parsed.search}`;
    return {
      protocol,
      hostname: parsed.hostname,
      port: parsed.port,
      pathWithQuery,
    };
  } catch {
    const match = url.match(/^(https?):\/\/([^/?#]+)(.*)$/i);
    if (match && match[1] && match[2]) {
      const protocol: "http:" | "https:" =
        match[1].toLowerCase() === "http" ? "http:" : "https:";
      const authority = match[2];
      const rest = match[3] || "/";
      const colonIdx = authority.lastIndexOf(":");
      let hostname = authority;
      let port = "";
      if (colonIdx !== -1 && /^\d+$/.test(authority.slice(colonIdx + 1))) {
        hostname = authority.slice(0, colonIdx);
        port = authority.slice(colonIdx + 1);
      }
      const pathWithQuery = rest.startsWith("/") ? rest : `/${rest}`;
      return { protocol, hostname, port, pathWithQuery };
    }
    return {
      protocol: "https:",
      hostname: "example.com",
      port: "",
      pathWithQuery: "/",
    };
  }
}

function resolveAuthForCodegen(
  auth: AuthConfig,
  interp: (s: string) => string,
): {
  headers: NormalizedHeader[];
  queryParams: Array<{ name: string; value: string }>;
} {
  const headers: NormalizedHeader[] = [];
  const queryParams: Array<{ name: string; value: string }> = [];

  switch (auth.type) {
    case "basic": {
      const username = interp(auth.username);
      const password = interp(auth.password);
      const encoded = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
      headers.push({ name: "Authorization", value: `Basic ${encoded}` });
      break;
    }
    case "bearer": {
      const token = interp(auth.token).trim();
      const rawPrefix = auth.prefix === undefined ? "Bearer" : interp(auth.prefix);
      const prefix = rawPrefix.trim();
      const value = prefix.length > 0 ? `${prefix} ${token}` : token;
      if (value.length > 0) {
        headers.push({ name: "Authorization", value });
      }
      break;
    }
    case "apiKey": {
      const key = interp(auth.key).trim();
      const value = interp(auth.value);
      if (key.length > 0) {
        if (auth.addTo === "query") {
          queryParams.push({ name: key, value });
        } else {
          headers.push({ name: key, value });
        }
      }
      break;
    }
    default:
      break;
  }

  return { headers, queryParams };
}

function mergeHeaders(layers: ReadonlyArray<ReadonlyArray<NormalizedHeader>>): NormalizedHeader[] {
  const result: NormalizedHeader[] = [];
  for (const layer of layers) {
    const grouped = new Map<string, NormalizedHeader[]>();
    for (const h of layer) {
      const name = h.name.trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      const list = grouped.get(lower) ?? [];
      list.push({ name, value: h.value });
      grouped.set(lower, list);
    }
    for (const [lower, entries] of grouped.entries()) {
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i]?.name.toLowerCase() === lower) {
          result.splice(i, 1);
        }
      }
      for (const entry of entries) {
        result.push(entry);
      }
    }
  }
  return result;
}

function hasHeader(headers: ReadonlyArray<NormalizedHeader>, name: string): boolean {
  const lower = name.toLowerCase();
  return headers.some((h) => h.name.toLowerCase() === lower);
}

function getHeaderValue(headers: ReadonlyArray<NormalizedHeader>, name: string): string | undefined {
  const lower = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value;
}

function normalizeBody(body: RequestBody, interp: (s: string) => string): NormalizedBody {
  switch (body.type) {
    case "none":
      return { kind: "none" };

    case "json": {
      const interpolated = interp(body.content);
      const stripped = stripJsonComments(interpolated).trim();
      let parsedJson: unknown = undefined;
      let validJson = false;
      if (stripped.length > 0) {
        try {
          parsedJson = JSON.parse(stripTrailingCommas(stripped));
          validJson = true;
        } catch {
          validJson = false;
        }
      }
      return {
        kind: "raw",
        content: validJson ? JSON.stringify(parsedJson) : stripped,
        contentType: "application/json",
        isJson: true,
        ...(validJson ? { parsedJson } : {}),
      };
    }

    case "xml":
      return {
        kind: "raw",
        content: interp(body.content),
        contentType: "application/xml",
        isJson: false,
      };

    case "text":
      return {
        kind: "raw",
        content: interp(body.content),
        contentType: "text/plain",
        isJson: false,
      };

    case "formUrlEncoded": {
      const fields: NormalizedFormField[] = [];
      const params = new URLSearchParams();
      for (const f of body.fields) {
        if (!f.enabled) continue;
        const name = interp(f.name);
        const value = interp(f.value);
        if (name === "" && value === "") continue;
        fields.push({ name, value });
        params.append(name, value);
      }
      return {
        kind: "formUrlEncoded",
        fields,
        encoded: params.toString(),
      };
    }

    case "multipart": {
      const fields: NormalizedMultipartField[] = [];
      for (const f of body.fields) {
        if (!f.enabled) continue;
        const name = interp(f.name);
        const value = interp(f.value);
        if (!name && !value) continue;
        const contentType = f.contentType ? interp(f.contentType).trim() : undefined;
        fields.push({
          kind: f.kind,
          name,
          value,
          ...(contentType ? { contentType } : {}),
        });
      }
      return { kind: "multipart", fields };
    }

    case "binary": {
      const filePath = interp(body.filePath).trim() || "/path/to/file.bin";
      const fileName = body.fileName ? interp(body.fileName).trim() : path.basename(filePath);
      const contentType = inferMimeFromFileName(fileName || filePath);
      return { kind: "binary", filePath, fileName: fileName || "file.bin", contentType };
    }

    case "graphql": {
      const query = interp(body.query);
      const rawVars = stripJsonComments(interp(body.variables)).trim();
      let payloadContent: string;
      let parsedJson: unknown = undefined;

      if (!rawVars) {
        const obj = { query, variables: {} };
        parsedJson = obj;
        payloadContent = JSON.stringify(obj);
      } else {
        try {
          const parsedVars: unknown = JSON.parse(stripTrailingCommas(rawVars));
          const obj = { query, variables: parsedVars };
          parsedJson = obj;
          payloadContent = JSON.stringify(obj);
        } catch {
          if (rawVars.startsWith("{") || rawVars.startsWith("[")) {
            payloadContent = `{"query":${JSON.stringify(query)},"variables":${rawVars}}`;
          } else {
            const obj = { query, variables: {} };
            parsedJson = obj;
            payloadContent = JSON.stringify(obj);
          }
        }
      }

      return {
        kind: "raw",
        content: payloadContent,
        contentType: "application/json",
        isJson: true,
        ...(parsedJson !== undefined ? { parsedJson } : {}),
      };
    }
  }
}

function mergeCookiesIntoHeaders(
  headers: NormalizedHeader[],
  cookies?: ReadonlyArray<{ name: string; value: string }>,
): NormalizedHeader[] {
  if (!cookies || cookies.length === 0) return headers;
  const existingIdx = headers.findIndex((h) => h.name.toLowerCase() === "cookie");
  const jarPairs = cookies.filter((c) => c.name.trim() !== "");
  if (jarPairs.length === 0) return headers;

  if (existingIdx === -1) {
    return [
      ...headers,
      { name: "Cookie", value: jarPairs.map((c) => `${c.name}=${c.value}`).join("; ") },
    ];
  }

  const existingHeader = headers[existingIdx];
  if (!existingHeader) return headers;
  const manualParts = existingHeader.value
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  const manualNames = new Set(
    manualParts.map((p) => {
      const eq = p.indexOf("=");
      return eq === -1 ? p : p.slice(0, eq).trim();
    }),
  );

  const mergedParts = [
    ...jarPairs.filter((c) => !manualNames.has(c.name)).map((c) => `${c.name}=${c.value}`),
    ...manualParts,
  ];
  const next = [...headers];
  next[existingIdx] = { name: existingHeader.name, value: mergedParts.join("; ") };
  return next;
}

function normalizeRequest(request: HttpRequest, options?: CodegenOptions): NormalizedRequest {
  const interp = options?.interpolate ?? ((s: string) => s);
  const method = interp(request.method).trim().toUpperCase() || "GET";
  const effectiveAuth =
    request.auth.type === "inherit" && options?.resolvedAuth
      ? options.resolvedAuth
      : request.auth;

  const authResult = resolveAuthForCodegen(effectiveAuth, interp);
  const url = buildFinalUrl(
    request.url,
    options?.baseUrl,
    request.pathParams,
    request.queryParams,
    authResult.queryParams,
    interp,
  );
  const body = normalizeBody(request.body, interp);

  const inheritedLayer: NormalizedHeader[] = (options?.inheritedHeaders ?? []).map((h) => ({
    name: interp(h.name),
    value: interp(h.value),
  }));

  const requestLayer: NormalizedHeader[] = request.headers
    .filter((h) => h.enabled)
    .map((h) => ({ name: interp(h.name), value: interp(h.value) }));

  let headers = mergeHeaders([inheritedLayer, requestLayer, authResult.headers]);
  headers = mergeCookiesIntoHeaders(headers, options?.cookies);

  const autoContentType = options?.autoContentType ?? true;
  if (autoContentType && !hasHeader(headers, "content-type")) {
    if (body.kind === "raw") {
      headers.push({ name: "Content-Type", value: body.contentType });
    } else if (body.kind === "formUrlEncoded") {
      headers.push({ name: "Content-Type", value: "application/x-www-form-urlencoded" });
    } else if (body.kind === "binary") {
      headers.push({ name: "Content-Type", value: body.contentType });
    }
  }

  const indentSize = options?.indentSize ?? 2;
  const followRedirects = options?.followRedirects ?? request.options?.followRedirects ?? false;

  return {
    method,
    url,
    headers,
    body,
    followRedirects,
    indent: " ".repeat(Math.max(1, indentSize)),
  };
}

// ---------------------------------------------------------------------------
// Language Escaping Helpers
// ---------------------------------------------------------------------------

function escapePosixShell(str: string): string {
  if (/[\r\n\t\x00-\x1f]/.test(str)) {
    const escaped = str
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t");
    return `$'${escaped}'`;
  }
  return `'${str.replace(/'/g, "'\\''")}'`;
}

function escapeWindowsCmd(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/%/g, "%%")
    .replace(/\r/g, "")
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function escapePowerShell(str: string): string {
  if (/[\r\n\t]/.test(str)) {
    const escaped = str
      .replace(/`/g, "``")
      .replace(/"/g, '`"')
      .replace(/\$/g, "`$")
      .replace(/\r/g, "`r")
      .replace(/\n/g, "`n")
      .replace(/\t/g, "`t");
    return `"${escaped}"`;
  }
  return `'${str.replace(/'/g, "''")}'`;
}

function escapeJsString(str: string): string {
  return JSON.stringify(str)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapePythonString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function toPythonLiteral(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  const childPad = " ".repeat(indent + 2);
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (typeof value === "string") return escapePythonString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => `${childPad}${toPythonLiteral(item, indent + 2)}`);
    return `[\n${items.join(",\n")}\n${pad}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const lines = entries.map(
      ([k, v]) => `${childPad}${escapePythonString(k)}: ${toPythonLiteral(v, indent + 2)}`,
    );
    return `{\n${lines.join(",\n")}\n${pad}}`;
  }
  return "None";
}

function escapeGoString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function escapeCSharpString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function escapeJavaString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function escapePhpString(str: string): string {
  if (/[\r\n\t]/.test(str)) {
    const escaped = str
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\$/g, "\\$")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t");
    return `"${escaped}"`;
  }
  const escaped = str.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return `'${escaped}'`;
}

function escapeRubyString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/#([{$@])/g, "\\#$1")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function escapeSwiftString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function escapeKotlinString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function escapeDartString(str: string): string {
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function indentMultiline(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : `${prefix}${line}`))
    .join("\n");
}

function buildRawMultipartPayload(fields: NormalizedMultipartField[]): string {
  const parts: string[] = [];
  for (const field of fields) {
    parts.push(`--${MULTIPART_BOUNDARY}\r\n`);
    if (field.kind === "file") {
      const fileName = path.basename(field.value) || "file";
      const mime = field.contentType || inferMimeFromFileName(fileName);
      parts.push(
        `Content-Disposition: form-data; name="${field.name.replace(/"/g, '\\"')}"; filename="${fileName.replace(/"/g, '\\"')}"\r\n`,
      );
      parts.push(`Content-Type: ${mime}\r\n\r\n`);
      parts.push(`<contents of ${field.value}>\r\n`);
    } else {
      parts.push(`Content-Disposition: form-data; name="${field.name.replace(/"/g, '\\"')}"\r\n`);
      if (field.contentType) {
        parts.push(`Content-Type: ${field.contentType}\r\n`);
      }
      parts.push(`\r\n${field.value}\r\n`);
    }
  }
  parts.push(`--${MULTIPART_BOUNDARY}--\r\n`);
  return parts.join("");
}

// ---------------------------------------------------------------------------
// Target Generators
// ---------------------------------------------------------------------------

function generateCurl(req: NormalizedRequest, windowsCmd = false): string {
  const esc = windowsCmd ? escapeWindowsCmd : escapePosixShell;
  const cont = windowsCmd ? " ^\n  " : " \\\n  ";
  const parts: string[] = ["curl"];

  if (req.followRedirects) {
    parts.push("-L");
  }
  parts.push(`-X ${req.method}`);
  parts.push(esc(req.url));

  for (const h of req.headers) {
    if (req.body.kind === "multipart" && h.name.toLowerCase() === "content-type") {
      continue;
    }
    parts.push(`-H ${esc(`${h.name}: ${h.value}`)}`);
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      parts.push(`--data-raw ${esc(req.body.content)}`);
      break;
    case "formUrlEncoded":
      for (const f of req.body.fields) {
        parts.push(`--data-urlencode ${esc(`${f.name}=${f.value}`)}`);
      }
      break;
    case "multipart":
      for (const f of req.body.fields) {
        const typeSuffix = f.contentType ? `;type=${f.contentType}` : "";
        if (f.kind === "file") {
          parts.push(`-F ${esc(`${f.name}=@${f.value}${typeSuffix}`)}`);
        } else {
          parts.push(`-F ${esc(`${f.name}=${f.value}${typeSuffix}`)}`);
        }
      }
      break;
    case "binary":
      parts.push(`--data-binary ${esc(`@${req.body.filePath}`)}`);
      break;
  }

  if (parts.length <= 3) {
    return parts.join(" ");
  }
  return `${parts[0]} ${parts[1]} ${parts[2]}${cont}${parts.slice(3).join(cont)}`;
}

function generateHttpie(req: NormalizedRequest): string {
  const parts: string[] = ["http"];
  if (req.followRedirects) {
    parts.push("--follow");
  }
  if (req.body.kind === "formUrlEncoded") {
    parts.push("--form");
  } else if (req.body.kind === "multipart") {
    parts.push("--multipart");
  }

  parts.push(req.method);
  parts.push(escapePosixShell(req.url));

  for (const h of req.headers) {
    if (req.body.kind === "multipart" && h.name.toLowerCase() === "content-type") {
      continue;
    }
    parts.push(escapePosixShell(`${h.name}:${h.value}`));
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      parts.push(`--raw=${escapePosixShell(req.body.content)}`);
      break;
    case "formUrlEncoded":
      for (const f of req.body.fields) {
        parts.push(escapePosixShell(`${f.name}=${f.value}`));
      }
      break;
    case "multipart":
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const suffix = f.contentType ? `;type=${f.contentType}` : "";
          parts.push(escapePosixShell(`${f.name}@${f.value}${suffix}`));
        } else {
          parts.push(escapePosixShell(`${f.name}=${f.value}`));
        }
      }
      break;
    case "binary":
      parts.push(`< ${escapePosixShell(req.body.filePath)}`);
      break;
  }

  return parts.join(" \\\n  ");
}

function generatePowerShell(req: NormalizedRequest): string {
  const lines: string[] = [];

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  if (filteredHeaders.length > 0) {
    lines.push("$headers = @{");
    for (const h of filteredHeaders) {
      lines.push(`  ${escapePowerShell(h.name)} = ${escapePowerShell(h.value)}`);
    }
    lines.push("}");
  }

  const cmdArgs: string[] = [
    `-Uri ${escapePowerShell(req.url)}`,
    `-Method ${escapePowerShell(req.method)}`,
  ];

  if (filteredHeaders.length > 0) {
    cmdArgs.push("-Headers $headers");
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      lines.push(`$body = ${escapePowerShell(req.body.content)}`);
      cmdArgs.push("-Body $body");
      break;
    case "formUrlEncoded":
      lines.push("$body = @{");
      for (const f of req.body.fields) {
        lines.push(`  ${escapePowerShell(f.name)} = ${escapePowerShell(f.value)}`);
      }
      lines.push("}");
      cmdArgs.push("-Body $body");
      break;
    case "multipart":
      lines.push("$form = @{");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          lines.push(`  ${escapePowerShell(f.name)} = Get-Item -Path ${escapePowerShell(f.value)}`);
        } else {
          lines.push(`  ${escapePowerShell(f.name)} = ${escapePowerShell(f.value)}`);
        }
      }
      lines.push("}");
      cmdArgs.push("-Form $form");
      break;
    case "binary":
      cmdArgs.push(`-InFile ${escapePowerShell(req.body.filePath)}`);
      break;
  }

  if (lines.length > 0) {
    lines.push("");
  }
  lines.push(`$response = Invoke-RestMethod ${cmdArgs.join(" `\n  ")}`);
  lines.push("$response");
  return lines.join("\n");
}

function generateJsFetch(req: NormalizedRequest): string {
  const lines: string[] = [];
  const needsFs =
    req.body.kind === "binary" ||
    (req.body.kind === "multipart" && req.body.fields.some((f) => f.kind === "file"));

  if (needsFs) {
    lines.push('import * as fs from "node:fs";');
    lines.push("");
  }

  lines.push(`const url = ${escapeJsString(req.url)};`);

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  if (filteredHeaders.length > 0) {
    lines.push("const headers = {");
    for (const h of filteredHeaders) {
      lines.push(`  ${escapeJsString(h.name)}: ${escapeJsString(h.value)},`);
    }
    lines.push("};");
  }

  let bodyExpr: string | null = null;
  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      if (req.body.isJson && req.body.parsedJson !== undefined) {
        const pretty = indentMultiline(JSON.stringify(req.body.parsedJson, null, 2), "");
        lines.push(`const body = JSON.stringify(${pretty});`);
        bodyExpr = "body";
      } else {
        lines.push(`const body = ${escapeJsString(req.body.content)};`);
        bodyExpr = "body";
      }
      break;
    case "formUrlEncoded":
      lines.push("const body = new URLSearchParams([");
      for (const f of req.body.fields) {
        lines.push(`  [${escapeJsString(f.name)}, ${escapeJsString(f.value)}],`);
      }
      lines.push("]);");
      bodyExpr = "body";
      break;
    case "multipart":
      lines.push("const formData = new FormData();");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const fileName = path.basename(f.value) || "file";
          const mime = f.contentType || inferMimeFromFileName(fileName);
          lines.push(
            `formData.append(${escapeJsString(f.name)}, new Blob([fs.readFileSync(${escapeJsString(f.value)})], { type: ${escapeJsString(mime)} }), ${escapeJsString(fileName)});`,
          );
        } else if (f.contentType) {
          lines.push(
            `formData.append(${escapeJsString(f.name)}, new Blob([${escapeJsString(f.value)}], { type: ${escapeJsString(f.contentType)} }));`,
          );
        } else {
          lines.push(`formData.append(${escapeJsString(f.name)}, ${escapeJsString(f.value)});`);
        }
      }
      bodyExpr = "formData";
      break;
    case "binary":
      lines.push(`const body = fs.readFileSync(${escapeJsString(req.body.filePath)});`);
      bodyExpr = "body";
      break;
  }

  lines.push("");
  lines.push("const response = await fetch(url, {");
  lines.push(`  method: ${escapeJsString(req.method)},`);
  if (filteredHeaders.length > 0) {
    lines.push("  headers,");
  }
  if (bodyExpr) {
    lines.push(`  body: ${bodyExpr},`);
  }
  if (req.followRedirects) {
    lines.push('  redirect: "follow",');
  }
  lines.push("});");
  lines.push("");
  lines.push("const result = await response.text();");
  lines.push("console.log(response.status, result);");
  return lines.join("\n");
}

function generateJsAxios(req: NormalizedRequest): string {
  const lines: string[] = ['import axios from "axios";'];
  const needsFs =
    req.body.kind === "binary" ||
    (req.body.kind === "multipart" && req.body.fields.some((f) => f.kind === "file"));
  if (needsFs) {
    lines.push('import * as fs from "node:fs";');
  }
  lines.push("");

  let dataExpr: string | null = null;
  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      if (req.body.isJson && req.body.parsedJson !== undefined) {
        lines.push(`const data = ${JSON.stringify(req.body.parsedJson, null, 2)};`);
        dataExpr = "data";
      } else {
        lines.push(`const data = ${escapeJsString(req.body.content)};`);
        dataExpr = "data";
      }
      break;
    case "formUrlEncoded":
      lines.push("const data = new URLSearchParams([");
      for (const f of req.body.fields) {
        lines.push(`  [${escapeJsString(f.name)}, ${escapeJsString(f.value)}],`);
      }
      lines.push("]);");
      dataExpr = "data";
      break;
    case "multipart":
      lines.push("const formData = new FormData();");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const fileName = path.basename(f.value) || "file";
          const mime = f.contentType || inferMimeFromFileName(fileName);
          lines.push(
            `formData.append(${escapeJsString(f.name)}, new Blob([fs.readFileSync(${escapeJsString(f.value)})], { type: ${escapeJsString(mime)} }), ${escapeJsString(fileName)});`,
          );
        } else {
          lines.push(`formData.append(${escapeJsString(f.name)}, ${escapeJsString(f.value)});`);
        }
      }
      dataExpr = "formData";
      break;
    case "binary":
      lines.push(`const data = fs.readFileSync(${escapeJsString(req.body.filePath)});`);
      dataExpr = "data";
      break;
  }

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  if (dataExpr) {
    lines.push("");
  }
  lines.push("const config = {");
  lines.push(`  method: ${escapeJsString(req.method.toLowerCase())},`);
  lines.push(`  url: ${escapeJsString(req.url)},`);
  if (filteredHeaders.length > 0) {
    lines.push("  headers: {");
    for (const h of filteredHeaders) {
      lines.push(`    ${escapeJsString(h.name)}: ${escapeJsString(h.value)},`);
    }
    lines.push("  },");
  }
  if (dataExpr) {
    lines.push(`  data: ${dataExpr},`);
  }
  lines.push("};");
  lines.push("");
  lines.push("const response = await axios.request(config);");
  lines.push("console.log(response.status, response.data);");
  return lines.join("\n");
}

function generateNodeHttp(req: NormalizedRequest): string {
  const parsed = parseUrlForCodegen(req.url);
  const mod = parsed.protocol === "http:" ? "http" : "https";
  const lines: string[] = [`import * as ${mod} from "node:${mod}";`];

  const needsFs = req.body.kind === "binary";
  if (needsFs) {
    lines.push('import * as fs from "node:fs";');
  }
  lines.push("");

  const headers = [...req.headers];
  if (req.body.kind === "multipart" && !hasHeader(headers, "content-type")) {
    headers.push({
      name: "Content-Type",
      value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    });
  }

  lines.push("const options = {");
  lines.push(`  hostname: ${escapeJsString(parsed.hostname)},`);
  if (parsed.port) {
    lines.push(`  port: ${parsed.port},`);
  }
  lines.push(`  path: ${escapeJsString(parsed.pathWithQuery)},`);
  lines.push(`  method: ${escapeJsString(req.method)},`);
  if (headers.length > 0) {
    lines.push("  headers: {");
    for (const h of headers) {
      lines.push(`    ${escapeJsString(h.name)}: ${escapeJsString(h.value)},`);
    }
    lines.push("  },");
  }
  lines.push("};");
  lines.push("");
  lines.push(`const req = ${mod}.request(options, (res) => {`);
  lines.push("  const chunks = [];");
  lines.push("  res.on(\"data\", (chunk) => chunks.push(chunk));");
  lines.push("  res.on(\"end\", () => {");
  lines.push("    const body = Buffer.concat(chunks).toString(\"utf8\");");
  lines.push("    console.log(res.statusCode, body);");
  lines.push("  });");
  lines.push("});");
  lines.push("");
  lines.push("req.on(\"error\", (err) => console.error(err));");

  switch (req.body.kind) {
    case "none":
      lines.push("req.end();");
      break;
    case "raw":
      lines.push(`req.write(${escapeJsString(req.body.content)});`);
      lines.push("req.end();");
      break;
    case "formUrlEncoded":
      lines.push(`req.write(${escapeJsString(req.body.encoded)});`);
      lines.push("req.end();");
      break;
    case "multipart":
      lines.push(`req.write(${escapeJsString(buildRawMultipartPayload(req.body.fields))});`);
      lines.push("req.end();");
      break;
    case "binary":
      lines.push(`fs.createReadStream(${escapeJsString(req.body.filePath)}).pipe(req);`);
      break;
  }

  return lines.join("\n");
}

function generatePythonRequests(req: NormalizedRequest): string {
  const lines: string[] = ["import requests", ""];
  lines.push(`url = ${escapePythonString(req.url)}`);

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  if (filteredHeaders.length > 0) {
    lines.push("headers = {");
    for (const h of filteredHeaders) {
      lines.push(`    ${escapePythonString(h.name)}: ${escapePythonString(h.value)},`);
    }
    lines.push("}");
  }

  const callArgs: string[] = [escapePythonString(req.method), "url"];
  if (filteredHeaders.length > 0) {
    callArgs.push("headers=headers");
  }
  if (req.followRedirects) {
    callArgs.push("allow_redirects=True");
  }

  switch (req.body.kind) {
    case "none":
      lines.push("");
      lines.push(`response = requests.request(${callArgs.join(", ")})`);
      lines.push("print(response.status_code, response.text)");
      break;
    case "raw":
      if (req.body.isJson && req.body.parsedJson !== undefined) {
        lines.push(`payload = ${toPythonLiteral(req.body.parsedJson)}`);
        callArgs.push("json=payload");
      } else {
        lines.push(`payload = ${escapePythonString(req.body.content)}`);
        callArgs.push("data=payload.encode(\"utf-8\")");
      }
      lines.push("");
      lines.push(`response = requests.request(${callArgs.join(", ")})`);
      lines.push("print(response.status_code, response.text)");
      break;
    case "formUrlEncoded":
      lines.push("payload = [");
      for (const f of req.body.fields) {
        lines.push(`    (${escapePythonString(f.name)}, ${escapePythonString(f.value)}),`);
      }
      lines.push("]");
      callArgs.push("data=payload");
      lines.push("");
      lines.push(`response = requests.request(${callArgs.join(", ")})`);
      lines.push("print(response.status_code, response.text)");
      break;
    case "multipart": {
      const textFields = req.body.fields.filter((f) => f.kind === "text" && !f.contentType);
      const fileOrTypedFields = req.body.fields.filter((f) => f.kind === "file" || !!f.contentType);

      if (textFields.length > 0) {
        lines.push("data = [");
        for (const f of textFields) {
          lines.push(`    (${escapePythonString(f.name)}, ${escapePythonString(f.value)}),`);
        }
        lines.push("]");
        callArgs.push("data=data");
      }
      if (fileOrTypedFields.length > 0) {
        lines.push("files = [");
        for (const f of fileOrTypedFields) {
          if (f.kind === "file") {
            const fileName = path.basename(f.value) || "file";
            const mime = f.contentType || inferMimeFromFileName(fileName);
            lines.push(
              `    (${escapePythonString(f.name)}, (${escapePythonString(fileName)}, open(${escapePythonString(f.value)}, "rb"), ${escapePythonString(mime)})),`,
            );
          } else {
            lines.push(
              `    (${escapePythonString(f.name)}, (None, ${escapePythonString(f.value)}, ${escapePythonString(f.contentType ?? "text/plain")})),`,
            );
          }
        }
        lines.push("]");
        callArgs.push("files=files");
      }
      lines.push("");
      lines.push(`response = requests.request(${callArgs.join(", ")})`);
      lines.push("print(response.status_code, response.text)");
      break;
    }
    case "binary":
      callArgs.push("data=f");
      lines.push("");
      lines.push(`with open(${escapePythonString(req.body.filePath)}, "rb") as f:`);
      lines.push(`    response = requests.request(${callArgs.join(", ")})`);
      lines.push("print(response.status_code, response.text)");
      break;
  }

  return lines.join("\n");
}

function generatePythonHttpClient(req: NormalizedRequest): string {
  const parsed = parseUrlForCodegen(req.url);
  const connClass = parsed.protocol === "http:" ? "HTTPConnection" : "HTTPSConnection";
  const hostArg = parsed.port
    ? `${escapePythonString(parsed.hostname)}, ${parsed.port}`
    : escapePythonString(parsed.hostname);

  const lines: string[] = ["import http.client", ""];
  lines.push(`conn = http.client.${connClass}(${hostArg})`);

  const headers = [...req.headers];
  if (req.body.kind === "multipart" && !hasHeader(headers, "content-type")) {
    headers.push({
      name: "Content-Type",
      value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    });
  }

  lines.push("headers = {");
  for (const h of headers) {
    lines.push(`    ${escapePythonString(h.name)}: ${escapePythonString(h.value)},`);
  }
  lines.push("}");

  switch (req.body.kind) {
    case "none":
      lines.push("payload = None");
      break;
    case "raw":
      lines.push(`payload = ${escapePythonString(req.body.content)}.encode("utf-8")`);
      break;
    case "formUrlEncoded":
      lines.push(`payload = ${escapePythonString(req.body.encoded)}.encode("utf-8")`);
      break;
    case "multipart":
      lines.push(
        `payload = ${escapePythonString(buildRawMultipartPayload(req.body.fields))}.encode("utf-8")`,
      );
      break;
    case "binary":
      lines.push(`with open(${escapePythonString(req.body.filePath)}, "rb") as f:`);
      lines.push("    payload = f.read()");
      break;
  }

  lines.push("");
  lines.push(
    `conn.request(${escapePythonString(req.method)}, ${escapePythonString(parsed.pathWithQuery)}, body=payload, headers=headers)`,
  );
  lines.push("res = conn.getresponse()");
  lines.push("data = res.read()");
  lines.push('print(res.status, data.decode("utf-8"))');
  return lines.join("\n");
}

function generatePythonHttpx(req: NormalizedRequest): string {
  const lines: string[] = ["import httpx", ""];
  lines.push(`url = ${escapePythonString(req.url)}`);

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  if (filteredHeaders.length > 0) {
    lines.push("headers = {");
    for (const h of filteredHeaders) {
      lines.push(`    ${escapePythonString(h.name)}: ${escapePythonString(h.value)},`);
    }
    lines.push("}");
  }

  const callArgs: string[] = [escapePythonString(req.method), "url"];
  if (filteredHeaders.length > 0) {
    callArgs.push("headers=headers");
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      if (req.body.isJson && req.body.parsedJson !== undefined) {
        lines.push(`payload = ${toPythonLiteral(req.body.parsedJson)}`);
        callArgs.push("json=payload");
      } else {
        lines.push(`payload = ${escapePythonString(req.body.content)}`);
        callArgs.push('content=payload.encode("utf-8")');
      }
      break;
    case "formUrlEncoded":
      lines.push("payload = [");
      for (const f of req.body.fields) {
        lines.push(`    (${escapePythonString(f.name)}, ${escapePythonString(f.value)}),`);
      }
      lines.push("]");
      callArgs.push("data=payload");
      break;
    case "multipart": {
      const textFields = req.body.fields.filter((f) => f.kind === "text" && !f.contentType);
      const fileOrTypedFields = req.body.fields.filter((f) => f.kind === "file" || !!f.contentType);
      if (textFields.length > 0) {
        lines.push("data = {");
        for (const f of textFields) {
          lines.push(`    ${escapePythonString(f.name)}: ${escapePythonString(f.value)},`);
        }
        lines.push("}");
        callArgs.push("data=data");
      }
      if (fileOrTypedFields.length > 0) {
        lines.push("files = [");
        for (const f of fileOrTypedFields) {
          if (f.kind === "file") {
            const fileName = path.basename(f.value) || "file";
            const mime = f.contentType || inferMimeFromFileName(fileName);
            lines.push(
              `    (${escapePythonString(f.name)}, (${escapePythonString(fileName)}, open(${escapePythonString(f.value)}, "rb"), ${escapePythonString(mime)})),`,
            );
          } else {
            lines.push(
              `    (${escapePythonString(f.name)}, (None, ${escapePythonString(f.value)}, ${escapePythonString(f.contentType ?? "text/plain")})),`,
            );
          }
        }
        lines.push("]");
        callArgs.push("files=files");
      }
      break;
    }
    case "binary":
      lines.push(`with open(${escapePythonString(req.body.filePath)}, "rb") as f:`);
      lines.push("    payload = f.read()");
      callArgs.push("content=payload");
      break;
  }

  lines.push("");
  const clientArg = req.followRedirects ? "follow_redirects=True" : "";
  lines.push(`with httpx.Client(${clientArg}) as client:`);
  lines.push(`    response = client.request(${callArgs.join(", ")})`);
  lines.push("    print(response.status_code, response.text)");
  return lines.join("\n");
}

function generateGoHttp(req: NormalizedRequest): string {
  const imports = new Set<string>(["fmt", "io", "net/http"]);
  const bodyLines: string[] = [];
  let bodyExpr = "nil";
  let setMultipartHeader = false;

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      imports.add("strings");
      bodyLines.push(`  payload := strings.NewReader(${escapeGoString(req.body.content)})`);
      bodyExpr = "payload";
      break;
    case "formUrlEncoded":
      imports.add("net/url");
      imports.add("strings");
      bodyLines.push("  form := url.Values{}");
      for (const f of req.body.fields) {
        bodyLines.push(`  form.Add(${escapeGoString(f.name)}, ${escapeGoString(f.value)})`);
      }
      bodyLines.push("  payload := strings.NewReader(form.Encode())");
      bodyExpr = "payload";
      break;
    case "multipart":
      imports.add("bytes");
      imports.add("mime/multipart");
      if (req.body.fields.some((f) => f.kind === "file")) {
        imports.add("os");
        imports.add("path/filepath");
      }
      bodyLines.push("  var buf bytes.Buffer");
      bodyLines.push("  writer := multipart.NewWriter(&buf)");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          bodyLines.push(`  {`);
          bodyLines.push(`    file, err := os.Open(${escapeGoString(f.value)})`);
          bodyLines.push("    if err != nil {");
          bodyLines.push("      panic(err)");
          bodyLines.push("    }");
          bodyLines.push(
            `    part, err := writer.CreateFormFile(${escapeGoString(f.name)}, filepath.Base(${escapeGoString(f.value)}))`,
          );
          bodyLines.push("    if err != nil {");
          bodyLines.push("      file.Close()");
          bodyLines.push("      panic(err)");
          bodyLines.push("    }");
          bodyLines.push("    _, _ = io.Copy(part, file)");
          bodyLines.push("    file.Close()");
          bodyLines.push("  }");
        } else {
          bodyLines.push(
            `  _ = writer.WriteField(${escapeGoString(f.name)}, ${escapeGoString(f.value)})`,
          );
        }
      }
      bodyLines.push("  _ = writer.Close()");
      bodyExpr = "&buf";
      setMultipartHeader = true;
      break;
    case "binary":
      imports.add("os");
      bodyLines.push(`  file, err := os.Open(${escapeGoString(req.body.filePath)})`);
      bodyLines.push("  if err != nil {");
      bodyLines.push("    panic(err)");
      bodyLines.push("  }");
      bodyLines.push("  defer file.Close()");
      bodyExpr = "file";
      break;
  }

  const sortedImports = Array.from(imports).sort();
  const lines: string[] = ["package main", "", "import ("];
  for (const imp of sortedImports) {
    lines.push(`  "${imp}"`);
  }
  lines.push(")", "", "func main() {");
  lines.push(...bodyLines);
  lines.push(
    `  req, err := http.NewRequest(${escapeGoString(req.method)}, ${escapeGoString(req.url)}, ${bodyExpr})`,
  );
  lines.push("  if err != nil {");
  lines.push("    panic(err)");
  lines.push("  }");

  for (const h of req.headers) {
    if (req.body.kind === "multipart" && h.name.toLowerCase() === "content-type") {
      continue;
    }
    lines.push(`  req.Header.Add(${escapeGoString(h.name)}, ${escapeGoString(h.value)})`);
  }
  if (setMultipartHeader) {
    lines.push('  req.Header.Set("Content-Type", writer.FormDataContentType())');
  }

  lines.push("");
  lines.push("  client := &http.Client{}");
  lines.push("  res, err := client.Do(req)");
  lines.push("  if err != nil {");
  lines.push("    panic(err)");
  lines.push("  }");
  lines.push("  defer res.Body.Close()");
  lines.push("");
  lines.push("  body, err := io.ReadAll(res.Body)");
  lines.push("  if err != nil {");
  lines.push("    panic(err)");
  lines.push("  }");
  lines.push('  fmt.Println(res.StatusCode, string(body))');
  lines.push("}");
  return lines.join("\n");
}

function generateCSharpHttpClient(req: NormalizedRequest): string {
  const usings = new Set<string>(["System", "System.Net.Http", "System.Text"]);
  if (req.body.kind === "formUrlEncoded") {
    usings.add("System.Collections.Generic");
  }
  if (
    req.body.kind === "binary" ||
    (req.body.kind === "multipart" && req.body.fields.some((f) => f.kind === "file"))
  ) {
    usings.add("System.IO");
    usings.add("System.Net.Http.Headers");
  }

  const lines: string[] = Array.from(usings)
    .sort()
    .map((u) => `using ${u};`);
  lines.push("");
  lines.push("using var client = new HttpClient();");
  lines.push(
    `using var request = new HttpRequestMessage(new HttpMethod(${escapeCSharpString(req.method)}), ${escapeCSharpString(req.url)});`,
  );

  for (const h of req.headers) {
    if (h.name.toLowerCase() === "content-type") continue;
    lines.push(
      `request.Headers.TryAddWithoutValidation(${escapeCSharpString(h.name)}, ${escapeCSharpString(h.value)});`,
    );
  }

  const explicitContentType = getHeaderValue(req.headers, "content-type");

  switch (req.body.kind) {
    case "none":
      break;
    case "raw": {
      const mediaType = (explicitContentType ?? req.body.contentType).split(";")[0]?.trim() || "text/plain";
      lines.push(
        `request.Content = new StringContent(${escapeCSharpString(req.body.content)}, Encoding.UTF8, ${escapeCSharpString(mediaType)});`,
      );
      break;
    }
    case "formUrlEncoded":
      lines.push("request.Content = new FormUrlEncodedContent(new[] {");
      for (const f of req.body.fields) {
        lines.push(
          `    new KeyValuePair<string, string>(${escapeCSharpString(f.name)}, ${escapeCSharpString(f.value)}),`,
        );
      }
      lines.push("});");
      break;
    case "multipart":
      lines.push("using var content = new MultipartFormDataContent();");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const fileName = path.basename(f.value) || "file";
          lines.push(
            `content.Add(new StreamContent(File.OpenRead(${escapeCSharpString(f.value)})), ${escapeCSharpString(f.name)}, ${escapeCSharpString(fileName)});`,
          );
        } else if (f.contentType) {
          lines.push(
            `content.Add(new StringContent(${escapeCSharpString(f.value)}, Encoding.UTF8, ${escapeCSharpString(f.contentType)}), ${escapeCSharpString(f.name)});`,
          );
        } else {
          lines.push(
            `content.Add(new StringContent(${escapeCSharpString(f.value)}), ${escapeCSharpString(f.name)});`,
          );
        }
      }
      lines.push("request.Content = content;");
      break;
    case "binary": {
      const mediaType = (explicitContentType ?? req.body.contentType).split(";")[0]?.trim() || "application/octet-stream";
      lines.push(
        `var fileContent = new ByteArrayContent(await File.ReadAllBytesAsync(${escapeCSharpString(req.body.filePath)}));`,
      );
      lines.push(
        `fileContent.Headers.ContentType = new MediaTypeHeaderValue(${escapeCSharpString(mediaType)});`,
      );
      lines.push("request.Content = fileContent;");
      break;
    }
  }

  lines.push("");
  lines.push("using var response = await client.SendAsync(request);");
  lines.push("var responseBody = await response.Content.ReadAsStringAsync();");
  lines.push("Console.WriteLine($\"{(int)response.StatusCode} {responseBody}\");");
  return lines.join("\n");
}

function generateJavaHttpClient(req: NormalizedRequest): string {
  const imports = [
    "java.net.URI",
    "java.net.http.HttpClient",
    "java.net.http.HttpRequest",
    "java.net.http.HttpResponse",
  ];
  if (req.body.kind === "binary") {
    imports.push("java.nio.file.Path");
  }

  const lines: string[] = imports.map((i) => `import ${i};`);
  lines.push("");
  lines.push("public class Main {");
  lines.push("    public static void main(String[] args) throws Exception {");
  lines.push(
    req.followRedirects
      ? "        HttpClient client = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NORMAL).build();"
      : "        HttpClient client = HttpClient.newHttpClient();",
  );

  const headers = [...req.headers];
  let bodyPublisher = "HttpRequest.BodyPublishers.noBody()";

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      lines.push(`        String body = ${escapeJavaString(req.body.content)};`);
      bodyPublisher = "HttpRequest.BodyPublishers.ofString(body)";
      break;
    case "formUrlEncoded":
      lines.push(`        String body = ${escapeJavaString(req.body.encoded)};`);
      bodyPublisher = "HttpRequest.BodyPublishers.ofString(body)";
      break;
    case "multipart":
      if (!hasHeader(headers, "content-type")) {
        headers.push({
          name: "Content-Type",
          value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
        });
      }
      lines.push(
        `        String body = ${escapeJavaString(buildRawMultipartPayload(req.body.fields))};`,
      );
      bodyPublisher = "HttpRequest.BodyPublishers.ofString(body)";
      break;
    case "binary":
      bodyPublisher = `HttpRequest.BodyPublishers.ofFile(Path.of(${escapeJavaString(req.body.filePath)}))`;
      break;
  }

  lines.push("");
  lines.push("        HttpRequest request = HttpRequest.newBuilder()");
  lines.push(`            .uri(URI.create(${escapeJavaString(req.url)}))`);
  for (const h of headers) {
    lines.push(`            .header(${escapeJavaString(h.name)}, ${escapeJavaString(h.value)})`);
  }
  lines.push(`            .method(${escapeJavaString(req.method)}, ${bodyPublisher})`);
  lines.push("            .build();");
  lines.push("");
  lines.push(
    "        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());",
  );
  lines.push('        System.out.println(response.statusCode() + " " + response.body());');
  lines.push("    }");
  lines.push("}");
  return lines.join("\n");
}

function generatePhpCurl(req: NormalizedRequest): string {
  const lines: string[] = ["<?php", "", "$ch = curl_init();"];

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  const opts: string[] = [
    `    CURLOPT_URL => ${escapePhpString(req.url)},`,
    "    CURLOPT_RETURNTRANSFER => true,",
    `    CURLOPT_CUSTOMREQUEST => ${escapePhpString(req.method)},`,
  ];

  if (req.followRedirects) {
    opts.push("    CURLOPT_FOLLOWLOCATION => true,");
  }

  if (filteredHeaders.length > 0) {
    const headerLines = filteredHeaders.map(
      (h) => `        ${escapePhpString(`${h.name}: ${h.value}`)},`,
    );
    opts.push(`    CURLOPT_HTTPHEADER => [\n${headerLines.join("\n")}\n    ],`);
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      opts.push(`    CURLOPT_POSTFIELDS => ${escapePhpString(req.body.content)},`);
      break;
    case "formUrlEncoded":
      opts.push(`    CURLOPT_POSTFIELDS => ${escapePhpString(req.body.encoded)},`);
      break;
    case "multipart": {
      const fieldLines: string[] = [];
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const fileName = path.basename(f.value) || "file";
          const mime = f.contentType || inferMimeFromFileName(fileName);
          fieldLines.push(
            `        ${escapePhpString(f.name)} => new CURLFile(${escapePhpString(f.value)}, ${escapePhpString(mime)}, ${escapePhpString(fileName)}),`,
          );
        } else {
          fieldLines.push(
            `        ${escapePhpString(f.name)} => ${escapePhpString(f.value)},`,
          );
        }
      }
      opts.push(`    CURLOPT_POSTFIELDS => [\n${fieldLines.join("\n")}\n    ],`);
      break;
    }
    case "binary":
      opts.push(
        `    CURLOPT_POSTFIELDS => file_get_contents(${escapePhpString(req.body.filePath)}),`,
      );
      break;
  }

  lines.push("curl_setopt_array($ch, [");
  lines.push(...opts);
  lines.push("]);");
  lines.push("");
  lines.push("$response = curl_exec($ch);");
  lines.push("$statusCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);");
  lines.push("curl_close($ch);");
  lines.push("");
  lines.push('echo $statusCode . " " . $response . PHP_EOL;');
  return lines.join("\n");
}

function generatePhpGuzzle(req: NormalizedRequest): string {
  const lines: string[] = [
    "<?php",
    "",
    "require 'vendor/autoload.php';",
    "",
    "use GuzzleHttp\\Client;",
    "",
    "$client = new Client();",
  ];

  const filteredHeaders = req.headers.filter(
    (h) => !(req.body.kind === "multipart" && h.name.toLowerCase() === "content-type"),
  );

  const optionBlocks: string[] = [];
  if (filteredHeaders.length > 0) {
    const hLines = filteredHeaders.map(
      (h) => `        ${escapePhpString(h.name)} => ${escapePhpString(h.value)},`,
    );
    optionBlocks.push(`    'headers' => [\n${hLines.join("\n")}\n    ],`);
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      optionBlocks.push(`    'body' => ${escapePhpString(req.body.content)},`);
      break;
    case "formUrlEncoded": {
      const fLines = req.body.fields.map(
        (f) => `        ${escapePhpString(f.name)} => ${escapePhpString(f.value)},`,
      );
      optionBlocks.push(`    'form_params' => [\n${fLines.join("\n")}\n    ],`);
      break;
    }
    case "multipart": {
      const mLines: string[] = [];
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const fileName = path.basename(f.value) || "file";
          const entry = [
            `            'name' => ${escapePhpString(f.name)},`,
            `            'contents' => fopen(${escapePhpString(f.value)}, 'r'),`,
            `            'filename' => ${escapePhpString(fileName)},`,
          ];
          if (f.contentType) {
            entry.push(`            'headers' => ['Content-Type' => ${escapePhpString(f.contentType)}],`);
          }
          mLines.push(`        [\n${entry.join("\n")}\n        ],`);
        } else {
          const entry = [
            `            'name' => ${escapePhpString(f.name)},`,
            `            'contents' => ${escapePhpString(f.value)},`,
          ];
          if (f.contentType) {
            entry.push(`            'headers' => ['Content-Type' => ${escapePhpString(f.contentType)}],`);
          }
          mLines.push(`        [\n${entry.join("\n")}\n        ],`);
        }
      }
      optionBlocks.push(`    'multipart' => [\n${mLines.join("\n")}\n    ],`);
      break;
    }
    case "binary":
      optionBlocks.push(
        `    'body' => fopen(${escapePhpString(req.body.filePath)}, 'r'),`,
      );
      break;
  }

  if (optionBlocks.length > 0) {
    lines.push(
      `$response = $client->request(${escapePhpString(req.method)}, ${escapePhpString(req.url)}, [`,
    );
    lines.push(...optionBlocks);
    lines.push("]);");
  } else {
    lines.push(
      `$response = $client->request(${escapePhpString(req.method)}, ${escapePhpString(req.url)});`,
    );
  }
  lines.push("");
  lines.push('echo $response->getStatusCode() . " " . $response->getBody() . PHP_EOL;');
  return lines.join("\n");
}

function generateRubyNetHttp(req: NormalizedRequest): string {
  const lines: string[] = ['require "net/http"', 'require "uri"', ""];
  lines.push(`uri = URI.parse(${escapeRubyString(req.url)})`);
  lines.push("http = Net::HTTP.new(uri.host, uri.port)");
  lines.push('http.use_ssl = (uri.scheme == "https")');
  lines.push("");

  const standardRubyMethods: Record<string, string> = {
    GET: "Net::HTTP::Get",
    POST: "Net::HTTP::Post",
    PUT: "Net::HTTP::Put",
    PATCH: "Net::HTTP::Patch",
    DELETE: "Net::HTTP::Delete",
    HEAD: "Net::HTTP::Head",
    OPTIONS: "Net::HTTP::Options",
  };
  const rubyClass = standardRubyMethods[req.method];
  if (rubyClass) {
    lines.push(`request = ${rubyClass}.new(uri.request_uri)`);
  } else {
    lines.push("class CustomHttpRequest < Net::HTTPRequest");
    lines.push(`  METHOD = ${escapeRubyString(req.method)}`);
    lines.push("  REQUEST_HAS_BODY = true");
    lines.push("  RESPONSE_HAS_BODY = true");
    lines.push("end");
    lines.push("request = CustomHttpRequest.new(uri.request_uri)");
  }

  for (const h of req.headers) {
    if (req.body.kind === "multipart" && h.name.toLowerCase() === "content-type") {
      continue;
    }
    lines.push(`request[${escapeRubyString(h.name)}] = ${escapeRubyString(h.value)}`);
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      lines.push(`request.body = ${escapeRubyString(req.body.content)}`);
      break;
    case "formUrlEncoded":
      lines.push("request.set_form_data([");
      for (const f of req.body.fields) {
        lines.push(`  [${escapeRubyString(f.name)}, ${escapeRubyString(f.value)}],`);
      }
      lines.push("])");
      break;
    case "multipart":
      lines.push("form_data = [");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          lines.push(
            `  [${escapeRubyString(f.name)}, File.open(${escapeRubyString(f.value)})],`,
          );
        } else {
          lines.push(`  [${escapeRubyString(f.name)}, ${escapeRubyString(f.value)}],`);
        }
      }
      lines.push("]");
      lines.push('request.set_form(form_data, "multipart/form-data")');
      break;
    case "binary":
      lines.push(`request.body = File.binread(${escapeRubyString(req.body.filePath)})`);
      break;
  }

  lines.push("");
  lines.push("response = http.request(request)");
  lines.push('puts "#{response.code} #{response.body}"');
  return lines.join("\n");
}

function generateSwiftUrlSession(req: NormalizedRequest): string {
  const lines: string[] = ["import Foundation", ""];
  lines.push(`guard let url = URL(string: ${escapeSwiftString(req.url)}) else {`);
  lines.push('    fatalError("Invalid URL")');
  lines.push("}");
  lines.push("var request = URLRequest(url: url)");
  lines.push(`request.httpMethod = ${escapeSwiftString(req.method)}`);

  const headers = [...req.headers];
  if (req.body.kind === "multipart" && !hasHeader(headers, "content-type")) {
    headers.push({
      name: "Content-Type",
      value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    });
  }

  for (const h of headers) {
    lines.push(
      `request.setValue(${escapeSwiftString(h.value)}, forHTTPHeaderField: ${escapeSwiftString(h.name)})`,
    );
  }

  switch (req.body.kind) {
    case "none":
      break;
    case "raw":
      lines.push(`request.httpBody = ${escapeSwiftString(req.body.content)}.data(using: .utf8)`);
      break;
    case "formUrlEncoded":
      lines.push(`request.httpBody = ${escapeSwiftString(req.body.encoded)}.data(using: .utf8)`);
      break;
    case "multipart":
      lines.push(
        `request.httpBody = ${escapeSwiftString(buildRawMultipartPayload(req.body.fields))}.data(using: .utf8)`,
      );
      break;
    case "binary":
      lines.push(
        `request.httpBody = try Data(contentsOf: URL(fileURLWithPath: ${escapeSwiftString(req.body.filePath)}))`,
      );
      break;
  }

  lines.push("");
  lines.push("let (data, response) = try await URLSession.shared.data(for: request)");
  lines.push("if let httpResponse = response as? HTTPURLResponse {");
  lines.push('    print(httpResponse.statusCode, String(data: data, encoding: .utf8) ?? "")');
  lines.push("}");
  return lines.join("\n");
}

function generateKotlinOkHttp(req: NormalizedRequest): string {
  const imports = new Set<string>(["okhttp3.OkHttpClient", "okhttp3.Request"]);
  const bodyLines: string[] = [];
  let bodyExpr = "null";

  const explicitContentType = getHeaderValue(req.headers, "content-type");

  switch (req.body.kind) {
    case "none":
      if (["POST", "PUT", "PATCH"].includes(req.method)) {
        imports.add("okhttp3.RequestBody.Companion.toRequestBody");
        bodyExpr = '"".toRequestBody(null)';
      }
      break;
    case "raw": {
      imports.add("okhttp3.MediaType.Companion.toMediaType");
      imports.add("okhttp3.RequestBody.Companion.toRequestBody");
      const mediaType = explicitContentType ?? req.body.contentType;
      bodyLines.push(`val mediaType = ${escapeKotlinString(mediaType)}.toMediaType()`);
      bodyLines.push(
        `val requestBody = ${escapeKotlinString(req.body.content)}.toRequestBody(mediaType)`,
      );
      bodyExpr = "requestBody";
      break;
    }
    case "formUrlEncoded":
      imports.add("okhttp3.FormBody");
      bodyLines.push("val requestBody = FormBody.Builder()");
      for (const f of req.body.fields) {
        bodyLines.push(`    .add(${escapeKotlinString(f.name)}, ${escapeKotlinString(f.value)})`);
      }
      bodyLines.push("    .build()");
      bodyExpr = "requestBody";
      break;
    case "multipart":
      imports.add("okhttp3.MultipartBody");
      if (req.body.fields.some((f) => f.kind === "file")) {
        imports.add("java.io.File");
        imports.add("okhttp3.MediaType.Companion.toMediaType");
        imports.add("okhttp3.RequestBody.Companion.asRequestBody");
      }
      bodyLines.push("val requestBody = MultipartBody.Builder()");
      bodyLines.push("    .setType(MultipartBody.FORM)");
      for (const f of req.body.fields) {
        if (f.kind === "file") {
          const fileName = path.basename(f.value) || "file";
          const mime = f.contentType || inferMimeFromFileName(fileName);
          bodyLines.push(
            `    .addFormDataPart(${escapeKotlinString(f.name)}, ${escapeKotlinString(fileName)}, File(${escapeKotlinString(f.value)}).asRequestBody(${escapeKotlinString(mime)}.toMediaType()))`,
          );
        } else {
          bodyLines.push(
            `    .addFormDataPart(${escapeKotlinString(f.name)}, ${escapeKotlinString(f.value)})`,
          );
        }
      }
      bodyLines.push("    .build()");
      bodyExpr = "requestBody";
      break;
    case "binary": {
      imports.add("java.io.File");
      imports.add("okhttp3.MediaType.Companion.toMediaType");
      imports.add("okhttp3.RequestBody.Companion.asRequestBody");
      const mediaType = explicitContentType ?? req.body.contentType;
      bodyLines.push(
        `val requestBody = File(${escapeKotlinString(req.body.filePath)}).asRequestBody(${escapeKotlinString(mediaType)}.toMediaType())`,
      );
      bodyExpr = "requestBody";
      break;
    }
  }

  const lines: string[] = Array.from(imports)
    .sort()
    .map((imp) => `import ${imp}`);
  lines.push("");
  lines.push("fun main() {");
  lines.push("    val client = OkHttpClient()");
  for (const bl of bodyLines) {
    lines.push(`    ${bl}`);
  }
  lines.push("    val request = Request.Builder()");
  lines.push(`        .url(${escapeKotlinString(req.url)})`);
  lines.push(`        .method(${escapeKotlinString(req.method)}, ${bodyExpr})`);
  for (const h of req.headers) {
    if (req.body.kind === "multipart" && h.name.toLowerCase() === "content-type") {
      continue;
    }
    lines.push(`        .addHeader(${escapeKotlinString(h.name)}, ${escapeKotlinString(h.value)})`);
  }
  lines.push("        .build()");
  lines.push("");
  lines.push("    client.newCall(request).execute().use { response ->");
  lines.push('        println("${response.code} ${response.body?.string() ?: ""}")');
  lines.push("    }");
  lines.push("}");
  return lines.join("\n");
}

function generateDartHttp(req: NormalizedRequest): string {
  const lines: string[] = [];
  if (req.body.kind === "binary") {
    lines.push("import 'dart:io';");
  }
  lines.push("import 'package:http/http.dart' as http;");
  lines.push("");
  lines.push("Future<void> main() async {");
  lines.push(`  final uri = Uri.parse(${escapeDartString(req.url)});`);

  if (req.body.kind === "multipart") {
    lines.push(`  final request = http.MultipartRequest(${escapeDartString(req.method)}, uri);`);
    for (const h of req.headers) {
      if (h.name.toLowerCase() === "content-type") continue;
      lines.push(`  request.headers[${escapeDartString(h.name)}] = ${escapeDartString(h.value)};`);
    }
    for (const f of req.body.fields) {
      if (f.kind === "file") {
        lines.push(
          `  request.files.add(await http.MultipartFile.fromPath(${escapeDartString(f.name)}, ${escapeDartString(f.value)}));`,
        );
      } else {
        lines.push(`  request.fields[${escapeDartString(f.name)}] = ${escapeDartString(f.value)};`);
      }
    }
  } else {
    lines.push(`  final request = http.Request(${escapeDartString(req.method)}, uri);`);
    for (const h of req.headers) {
      lines.push(`  request.headers[${escapeDartString(h.name)}] = ${escapeDartString(h.value)};`);
    }
    switch (req.body.kind) {
      case "none":
        break;
      case "raw":
        lines.push(`  request.body = ${escapeDartString(req.body.content)};`);
        break;
      case "formUrlEncoded":
        lines.push("  request.bodyFields = {");
        for (const f of req.body.fields) {
          lines.push(`    ${escapeDartString(f.name)}: ${escapeDartString(f.value)},`);
        }
        lines.push("  };");
        break;
      case "binary":
        lines.push(
          `  request.bodyBytes = await File(${escapeDartString(req.body.filePath)}).readAsBytes();`,
        );
        break;
    }
  }

  lines.push("");
  lines.push("  final streamedResponse = await request.send();");
  lines.push("  final response = await http.Response.fromStream(streamedResponse);");
  lines.push("  print('${response.statusCode} ${response.body}');");
  lines.push("}");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function generateCodeSnippet(
  request: HttpRequest,
  targetId: CodegenTargetId,
  options?: CodegenOptions,
): string {
  const normalized = normalizeRequest(request, options);

  switch (targetId) {
    case "curl":
      return generateCurl(normalized, false);
    case "curl-windows":
      return generateCurl(normalized, true);
    case "httpie":
      return generateHttpie(normalized);
    case "powershell":
      return generatePowerShell(normalized);
    case "js-fetch":
      return generateJsFetch(normalized);
    case "js-axios":
      return generateJsAxios(normalized);
    case "node-http":
      return generateNodeHttp(normalized);
    case "python-requests":
      return generatePythonRequests(normalized);
    case "python-http-client":
      return generatePythonHttpClient(normalized);
    case "python-httpx":
      return generatePythonHttpx(normalized);
    case "go-http":
      return generateGoHttp(normalized);
    case "csharp-httpclient":
      return generateCSharpHttpClient(normalized);
    case "java-httpclient":
      return generateJavaHttpClient(normalized);
    case "php-curl":
      return generatePhpCurl(normalized);
    case "php-guzzle":
      return generatePhpGuzzle(normalized);
    case "ruby-net-http":
      return generateRubyNetHttp(normalized);
    case "swift-urlsession":
      return generateSwiftUrlSession(normalized);
    case "kotlin-okhttp":
      return generateKotlinOkHttp(normalized);
    case "dart-http":
      return generateDartHttp(normalized);
    default: {
      const _exhaustive: never = targetId;
      throw new Error(`Unsupported codegen target: "${String(_exhaustive)}"`);
    }
  }
}

export function getCodegenTarget(targetId: CodegenTargetId): CodegenTarget | undefined {
  return CODEGEN_TARGETS.find((t) => t.id === targetId);
}
