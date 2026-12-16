import {
  createDefaultRequest,
  createKeyValueItem,
  createMultipartField,
  type AuthConfig,
  type HttpRequest,
  type KeyValueItem,
  type MultipartField,
  type RequestBody,
} from "../../shared/models";
import {
  buildUrlWithQueryParams,
  splitUrlParts,
  syncPathParams,
  syncQueryParamsFromUrl,
} from "../http/url";

export interface ParsedCurlRequest extends HttpRequest {
  insecure?: boolean;
  warnings: string[];
}

interface DataEntry {
  raw: string;
  kind: "data" | "raw" | "binary" | "urlencode";
}

function isCmdStyleCurl(input: string): boolean {
  return /(?:^|\s)\^[ \t]*\r?\n/.test(input) || /\bcurl(?:\.exe)?\s+\^"/i.test(input);
}

/**
 * Normalizes Windows CMD `^` line continuations and caret escapes used by
 * Chrome/Edge DevTools "Copy as cURL (cmd)" before POSIX-style tokenization.
 */
function preprocessCmdCurl(input: string): string {
  // Join `^<newline>` line continuations first
  let text = input.replace(/\^[ \t]*\r?\n[ \t]*/g, " ");
  // Unescape CMD `^\^"` -> `\"` and `^<char>` -> `<char>`
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "^" && i + 1 < text.length) {
      out += text[i + 1] ?? "";
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function decodeAnsiCEscape(
  input: string,
  startIdx: number,
): { char: string; nextIdx: number } {
  const esc = input[startIdx] ?? "";
  switch (esc) {
    case "a":
      return { char: "\x07", nextIdx: startIdx + 1 };
    case "b":
      return { char: "\b", nextIdx: startIdx + 1 };
    case "e":
    case "E":
      return { char: "\x1b", nextIdx: startIdx + 1 };
    case "f":
      return { char: "\f", nextIdx: startIdx + 1 };
    case "n":
      return { char: "\n", nextIdx: startIdx + 1 };
    case "r":
      return { char: "\r", nextIdx: startIdx + 1 };
    case "t":
      return { char: "\t", nextIdx: startIdx + 1 };
    case "v":
      return { char: "\v", nextIdx: startIdx + 1 };
    case "\\":
      return { char: "\\", nextIdx: startIdx + 1 };
    case "'":
      return { char: "'", nextIdx: startIdx + 1 };
    case '"':
      return { char: '"', nextIdx: startIdx + 1 };
    case "?":
      return { char: "?", nextIdx: startIdx + 1 };
    case "x": {
      const match = input.slice(startIdx + 1).match(/^[0-9a-fA-F]{1,2}/);
      if (match && match[0]) {
        return {
          char: String.fromCharCode(parseInt(match[0], 16)),
          nextIdx: startIdx + 1 + match[0].length,
        };
      }
      return { char: "\\x", nextIdx: startIdx + 1 };
    }
    case "u": {
      const match = input.slice(startIdx + 1).match(/^[0-9a-fA-F]{1,4}/);
      if (match && match[0]) {
        return {
          char: String.fromCodePoint(parseInt(match[0], 16)),
          nextIdx: startIdx + 1 + match[0].length,
        };
      }
      return { char: "\\u", nextIdx: startIdx + 1 };
    }
    case "U": {
      const match = input.slice(startIdx + 1).match(/^[0-9a-fA-F]{1,8}/);
      if (match && match[0]) {
        const cp = parseInt(match[0], 16);
        if (cp <= 0x10ffff) {
          return {
            char: String.fromCodePoint(cp),
            nextIdx: startIdx + 1 + match[0].length,
          };
        }
      }
      return { char: "\\U", nextIdx: startIdx + 1 };
    }
    default: {
      // Octal escape \0..\377
      if (esc >= "0" && esc <= "7") {
        const match = input.slice(startIdx).match(/^[0-7]{1,3}/);
        if (match && match[0]) {
          return {
            char: String.fromCharCode(parseInt(match[0], 8) & 0xff),
            nextIdx: startIdx + match[0].length,
          };
        }
      }
      return { char: "\\" + esc, nextIdx: startIdx + 1 };
    }
  }
}

/**
 * Shell-aware tokenizer for cURL commands supporting POSIX `\` continuations,
 * Windows CMD `^` continuations, single quotes, double quotes, and ANSI-C `$'...'` quotes.
 */
export function tokenizeCurlCommand(rawInput: string): string[] {
  const input = isCmdStyleCurl(rawInput) ? preprocessCmdCurl(rawInput) : rawInput;
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i] ?? "";

    // Backslash newline continuation outside quotes
    if (ch === "\\" && (input[i + 1] === "\n" || (input[i + 1] === "\r" && input[i + 2] === "\n"))) {
      i += input[i + 1] === "\r" ? 3 : 2;
      continue;
    }

    // Backslash + spaces + newline continuation (common copy-paste artifact)
    if (ch === "\\") {
      const contMatch = input.slice(i + 1).match(/^[ \t]+\r?\n/);
      if (contMatch) {
        i += 1 + contMatch[0].length;
        continue;
      }
    }

    // Unquoted whitespace separates tokens
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      i++;
      continue;
    }

    // ANSI-C quoting: $'...'
    if (ch === "$" && input[i + 1] === "'") {
      hasToken = true;
      i += 2;
      while (i < len) {
        const c = input[i] ?? "";
        if (c === "'") {
          i++;
          break;
        }
        if (c === "\\" && i + 1 < len) {
          const decoded = decodeAnsiCEscape(input, i + 1);
          current += decoded.char;
          i = decoded.nextIdx;
          continue;
        }
        current += c;
        i++;
      }
      continue;
    }

    // Single quotes: '...'
    if (ch === "'") {
      hasToken = true;
      i++;
      while (i < len) {
        const c = input[i] ?? "";
        if (c === "'") {
          i++;
          break;
        }
        current += c;
        i++;
      }
      continue;
    }

    // Double quotes: "..."
    if (ch === '"') {
      hasToken = true;
      i++;
      while (i < len) {
        const c = input[i] ?? "";
        if (c === '"') {
          i++;
          break;
        }
        if (c === "\\" && i + 1 < len) {
          const next = input[i + 1] ?? "";
          if (next === "\n") {
            i += 2;
            continue;
          }
          if (next === "\r" && input[i + 2] === "\n") {
            i += 3;
            continue;
          }
          if (next === '"' || next === "\\" || next === "$" || next === "`") {
            current += next;
            i += 2;
            continue;
          }
          current += c;
          i++;
          continue;
        }
        current += c;
        i++;
      }
      continue;
    }

    // Unquoted backslash escape
    if (ch === "\\" && i + 1 < len) {
      hasToken = true;
      current += input[i + 1] ?? "";
      i += 2;
      continue;
    }

    hasToken = true;
    current += ch;
    i++;
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

const SHORT_FLAGS_WITH_ARG = new Set([
  "X",
  "H",
  "d",
  "F",
  "u",
  "A",
  "b",
  "e",
  "m",
  "o",
  "T",
  "w",
  "x",
  "U",
  "E",
  "c",
  "D",
  "r",
  "K",
  "z",
]);

const LONG_FLAGS_WITH_ARG = new Set([
  "--request",
  "--header",
  "--data",
  "--data-ascii",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--json",
  "--form",
  "--form-string",
  "--user",
  "--user-agent",
  "--cookie",
  "--referer",
  "--url",
  "--max-time",
  "--connect-timeout",
  "--output",
  "--upload-file",
  "--proxy",
  "--proxy-user",
  "--cert",
  "--key",
  "--cacert",
  "--cookie-jar",
  "--dump-header",
  "--resolve",
  "--interface",
  "--config",
  "--write-out",
  "--range",
  "--aws-sigv4",
  "--oauth2-bearer",
]);

function expandTokens(rawTokens: string[]): string[] {
  const expanded: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i] ?? "";

    // Stop flag expansion after `--`
    if (tok === "--") {
      expanded.push("--");
      for (let j = i + 1; j < rawTokens.length; j++) {
        expanded.push(rawTokens[j] ?? "");
      }
      break;
    }

    // Long option with `=` (split ONLY on the FIRST `=`)
    if (tok.startsWith("--")) {
      const eqIdx = tok.indexOf("=");
      if (eqIdx !== -1) {
        const flagName = tok.slice(0, eqIdx);
        const flagVal = tok.slice(eqIdx + 1);
        if (LONG_FLAGS_WITH_ARG.has(flagName)) {
          expanded.push(flagName, flagVal);
          continue;
        }
      }
      expanded.push(tok);
      continue;
    }

    // Combined or attached short flags (e.g. `-sSL`, `-XPOST`, `-HAccept: */*`, `-dfoo=bar`)
    if (tok.startsWith("-") && tok.length > 2 && !/^-\d/.test(tok)) {
      const chars = tok.slice(1);
      let k = 0;
      while (k < chars.length) {
        const c = chars[k] ?? "";
        if (SHORT_FLAGS_WITH_ARG.has(c)) {
          expanded.push(`-${c}`);
          const rest = chars.slice(k + 1);
          if (rest.length > 0) {
            expanded.push(rest);
          }
          break;
        }
        expanded.push(`-${c}`);
        k++;
      }
      continue;
    }

    expanded.push(tok);
  }

  return expanded;
}

function parseFormFieldSpec(rawSpec: string, allowFilePrefix: boolean): MultipartField {
  const eqIdx = rawSpec.indexOf("=");
  if (eqIdx === -1) {
    return createMultipartField("text", rawSpec.trim(), "", true);
  }

  const name = rawSpec.slice(0, eqIdx);
  let valuePart = rawSpec.slice(eqIdx + 1);
  let contentType: string | undefined;

  // Extract trailing `;type=...` or `;filename=...` modifiers (without breaking JSON/values)
  // Support semicolon directives at the end like `@/path/to/file.png;type=image/png`
  // or `{"a":1};type=application/json`
  const typeMatch = valuePart.match(/;\s*type=([^;\s]+)(.*)$/i);
  if (typeMatch && typeMatch.index !== undefined) {
    contentType = typeMatch[1]?.trim();
    const trailing = typeMatch[2] ?? "";
    valuePart = valuePart.slice(0, typeMatch.index) + trailing;
  }

  // Strip optional `;filename=...` directive if present
  valuePart = valuePart.replace(/;\s*filename=[^;]+/i, "");

  if (allowFilePrefix && valuePart.startsWith("@")) {
    let filePath = valuePart.slice(1).trim();
    if (
      (filePath.startsWith('"') && filePath.endsWith('"')) ||
      (filePath.startsWith("'") && filePath.endsWith("'"))
    ) {
      filePath = filePath.slice(1, -1);
    }
    return createMultipartField("file", name, filePath, true, contentType);
  }

  return createMultipartField("text", name, valuePart, true, contentType);
}

function encodeDataUrlEncode(raw: string): { name: string; value: string; hasEquals: boolean } {
  const eqIdx = raw.indexOf("=");
  if (eqIdx === -1) {
    return { name: raw, value: "", hasEquals: false };
  }
  const name = raw.slice(0, eqIdx);
  const value = raw.slice(eqIdx + 1);
  return { name, value, hasEquals: true };
}

function parseFormUrlEncodedPairs(raw: string): KeyValueItem[] {
  if (!raw) return [];
  const pairs = raw.split("&");
  const fields: KeyValueItem[] = [];

  for (const pair of pairs) {
    if (pair === "") continue;
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) {
      fields.push(createKeyValueItem(safeDecodeFormComponent(pair), "", true));
    } else {
      const k = safeDecodeFormComponent(pair.slice(0, eqIdx));
      const v = safeDecodeFormComponent(pair.slice(eqIdx + 1));
      fields.push(createKeyValueItem(k, v, true));
    }
  }
  return fields;
}

function safeDecodeFormComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

function findHeaderValue(headers: KeyValueItem[], name: string): string | undefined {
  const lower = name.toLowerCase();
  for (let i = headers.length - 1; i >= 0; i--) {
    const h = headers[i];
    if (h && h.enabled && h.name.toLowerCase() === lower) {
      return h.value;
    }
  }
  return undefined;
}

function tryDetectGraphQlBody(
  parsed: unknown,
  url: string,
): { query: string; variables: string } | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.query !== "string" || obj.query.trim() === "") {
    return null;
  }

  const allowedKeys = new Set(["query", "variables", "operationName", "extensions"]);
  const keys = Object.keys(obj);
  const allAllowed = keys.every((k) => allowedKeys.has(k));
  const looksLikeGraphQlUrl = /\/graphql(?:[/?#]|$)/i.test(url);
  const looksLikeGraphQlQuery = /^\s*(?:query|mutation|subscription|fragment|\{)/i.test(obj.query);

  if (!allAllowed && !looksLikeGraphQlUrl) {
    return null;
  }
  if (!looksLikeGraphQlQuery && !looksLikeGraphQlUrl && !("variables" in obj) && !("operationName" in obj)) {
    return null;
  }

  let variables = "";
  if (obj.variables !== undefined && obj.variables !== null) {
    variables =
      typeof obj.variables === "string"
        ? obj.variables
        : JSON.stringify(obj.variables, null, 2);
  }

  return {
    query: obj.query,
    variables,
  };
}

function detectRequestBody(
  dataEntries: DataEntry[],
  multipartFields: MultipartField[],
  headers: KeyValueItem[],
  url: string,
  jsonFlagUsed: boolean,
): RequestBody {
  if (multipartFields.length > 0) {
    return { type: "multipart", fields: multipartFields };
  }

  if (dataEntries.length === 0) {
    return { type: "none" };
  }

  // Binary file upload: `--data-binary @/path/to/file`
  const singleEntry = dataEntries.length === 1 ? dataEntries[0] : undefined;
  if (singleEntry && singleEntry.kind === "binary" && singleEntry.raw.startsWith("@")) {
    const filePath = singleEntry.raw.slice(1).trim();
    const segments = filePath.split(/[\\/]/);
    const fileName = segments[segments.length - 1] || undefined;
    return {
      type: "binary",
      filePath,
      ...(fileName ? { fileName } : {}),
    };
  }

  const contentType = (findHeaderValue(headers, "content-type") ?? "").toLowerCase();

  // If every entry is `--data-urlencode`, construct structured form fields preserving `=` inside values
  if (dataEntries.every((d) => d.kind === "urlencode")) {
    const fields = dataEntries.map((d) => {
      const parsed = encodeDataUrlEncode(d.raw);
      return createKeyValueItem(parsed.name, parsed.value, true);
    });
    return { type: "formUrlEncoded", fields };
  }

  const combined = dataEntries.map((d) => d.raw).join("&");
  const trimmed = combined.trim();

  // Explicit or auto-detected JSON / GraphQL
  const isJsonContentType =
    jsonFlagUsed ||
    contentType.includes("application/json") ||
    contentType.includes("+json") ||
    contentType.includes("text/json");

  if (isJsonContentType || (!contentType && (trimmed.startsWith("{") || trimmed.startsWith("[")))) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const gql = tryDetectGraphQlBody(parsed, url);
      if (gql) {
        return {
          type: "graphql",
          query: gql.query,
          variables: gql.variables,
        };
      }
      return { type: "json", content: combined };
    } catch {
      if (isJsonContentType) {
        return { type: "json", content: combined };
      }
    }
  }

  // XML detection
  if (
    contentType.includes("application/xml") ||
    contentType.includes("text/xml") ||
    contentType.includes("+xml") ||
    (!contentType && trimmed.startsWith("<?xml"))
  ) {
    return { type: "xml", content: combined };
  }

  // Form URL-encoded detection
  const isFormContentType = contentType.includes("application/x-www-form-urlencoded");
  const looksLikeForm =
    !contentType &&
    !trimmed.includes("\n") &&
    !trimmed.startsWith("<") &&
    !trimmed.startsWith("{") &&
    !trimmed.startsWith("[") &&
    (dataEntries.length > 1 || /^[A-Za-z0-9_.\-[\]%]+=/.test(trimmed));

  if (isFormContentType || looksLikeForm) {
    return {
      type: "formUrlEncoded",
      fields: parseFormUrlEncodedPairs(combined),
    };
  }

  return { type: "text", content: combined };
}

function deriveRequestName(method: string, url: string): string {
  if (!url) return `${method} Request`;
  const { base } = splitUrlParts(url);
  const withoutScheme = base.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const slashIdx = withoutScheme.indexOf("/");
  if (slashIdx !== -1) {
    const pathPart = withoutScheme.slice(slashIdx);
    if (pathPart && pathPart !== "/") {
      return `${method} ${pathPart}`;
    }
  }
  return `${method} ${withoutScheme || url}`;
}

/**
 * Parses a cURL command string into a hydrated Tupã HTTP request.
 */
export function parseCurlCommand(input: string): ParsedCurlRequest {
  const trimmedInput = input.trim();
  if (!trimmedInput) {
    throw new Error("Empty cURL command.");
  }

  const rawTokens = tokenizeCurlCommand(trimmedInput);
  if (rawTokens.length === 0) {
    throw new Error("Empty cURL command.");
  }

  // Strip optional leading shell prompt (`$`) and `curl` / `curl.exe` executable
  let startIdx = 0;
  if (rawTokens[startIdx] === "$") {
    startIdx++;
  }
  const firstCmd = rawTokens[startIdx] ?? "";
  if (/^(?:.*[/\\])?curl(?:\.exe)?$/i.test(firstCmd)) {
    startIdx++;
  }

  const tokens = expandTokens(rawTokens.slice(startIdx));

  let explicitMethod: string | undefined;
  let headFlag = false;
  let getFlag = false;
  let ntlmFlag = false;
  let digestFlag = false;
  let followRedirects: boolean | undefined;
  let insecure: boolean | undefined;
  let timeoutMs: number | undefined;
  let jsonFlagUsed = false;
  let url = "";
  let userCredentials: string | undefined;
  let oauth2BearerToken: string | undefined;

  const headers: KeyValueItem[] = [];
  const cookies: string[] = [];
  const dataEntries: DataEntry[] = [];
  const multipartFields: MultipartField[] = [];
  const warnings: string[] = [];

  let positionalOnly = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] ?? "";

    if (!positionalOnly && tok === "--") {
      positionalOnly = true;
      continue;
    }

    if (positionalOnly) {
      if (!url) url = tok;
      continue;
    }

    const nextArg = (): string => {
      i++;
      return tokens[i] ?? "";
    };

    switch (tok) {
      case "-X":
      case "--request": {
        explicitMethod = nextArg().trim().toUpperCase();
        break;
      }
      case "--url": {
        url = nextArg().trim();
        break;
      }
      case "-H":
      case "--header": {
        const rawHeader = nextArg();
        const colonIdx = rawHeader.indexOf(":");
        if (colonIdx !== -1) {
          const name = rawHeader.slice(0, colonIdx).trim();
          const value = rawHeader.slice(colonIdx + 1).trim();
          if (name) {
            headers.push(createKeyValueItem(name, value, true));
          }
        } else if (rawHeader.endsWith(";")) {
          // curl syntax `-H "Header;"` sends empty header value
          const name = rawHeader.slice(0, -1).trim();
          if (name) {
            headers.push(createKeyValueItem(name, "", true));
          }
        }
        break;
      }
      case "-d":
      case "--data":
      case "--data-ascii": {
        dataEntries.push({ raw: nextArg(), kind: "data" });
        break;
      }
      case "--data-raw": {
        dataEntries.push({ raw: nextArg(), kind: "raw" });
        break;
      }
      case "--data-binary": {
        dataEntries.push({ raw: nextArg(), kind: "binary" });
        break;
      }
      case "--data-urlencode": {
        dataEntries.push({ raw: nextArg(), kind: "urlencode" });
        break;
      }
      case "--json": {
        jsonFlagUsed = true;
        dataEntries.push({ raw: nextArg(), kind: "raw" });
        if (!findHeaderValue(headers, "content-type")) {
          headers.push(createKeyValueItem("Content-Type", "application/json", true));
        }
        if (!findHeaderValue(headers, "accept")) {
          headers.push(createKeyValueItem("Accept", "application/json", true));
        }
        break;
      }
      case "-F":
      case "--form": {
        multipartFields.push(parseFormFieldSpec(nextArg(), true));
        break;
      }
      case "--form-string": {
        multipartFields.push(parseFormFieldSpec(nextArg(), false));
        break;
      }
      case "-u":
      case "--user": {
        userCredentials = nextArg();
        break;
      }
      case "--ntlm": {
        ntlmFlag = true;
        break;
      }
      case "--digest": {
        digestFlag = true;
        break;
      }
      case "--oauth2-bearer": {
        oauth2BearerToken = nextArg();
        break;
      }
      case "-G":
      case "--get": {
        getFlag = true;
        break;
      }
      case "-I":
      case "--head": {
        headFlag = true;
        break;
      }
      case "-A":
      case "--user-agent": {
        headers.push(createKeyValueItem("User-Agent", nextArg(), true));
        break;
      }
      case "-b":
      case "--cookie": {
        const cookieArg = nextArg().trim();
        if (cookieArg) {
          cookies.push(cookieArg);
        }
        break;
      }
      case "-e":
      case "--referer": {
        headers.push(createKeyValueItem("Referer", nextArg(), true));
        break;
      }
      case "-L":
      case "--location": {
        followRedirects = true;
        break;
      }
      case "-k":
      case "--insecure": {
        insecure = true;
        warnings.push("cURL used --insecure (-k): TLS verification disabled.");
        break;
      }
      case "-m":
      case "--max-time": {
        const secs = Number(nextArg());
        if (Number.isFinite(secs) && secs > 0) {
          timeoutMs = Math.round(secs * 1000);
        }
        break;
      }
      case "-T":
      case "--upload-file": {
        const filePath = nextArg().trim();
        if (!explicitMethod) explicitMethod = "PUT";
        dataEntries.push({ raw: `@${filePath}`, kind: "binary" });
        break;
      }
      // Known curl flags that take an argument we safely skip
      case "--connect-timeout":
      case "-o":
      case "--output":
      case "-w":
      case "--write-out":
      case "-x":
      case "--proxy":
      case "-U":
      case "--proxy-user":
      case "-E":
      case "--cert":
      case "--key":
      case "--cacert":
      case "-c":
      case "--cookie-jar":
      case "-D":
      case "--dump-header":
      case "-r":
      case "--range":
      case "-K":
      case "--config":
      case "-z":
      case "--resolve":
      case "--interface":
      case "--aws-sigv4": {
        nextArg();
        break;
      }
      // Known boolean curl flags we safely ignore
      case "--compressed":
      case "-s":
      case "--silent":
      case "-S":
      case "--show-error":
      case "-v":
      case "--verbose":
      case "-i":
      case "--include":
      case "--http1.1":
      case "--http2":
      case "--http3":
      case "-g":
      case "--globoff":
      case "--raw":
      case "-4":
      case "--ipv4":
      case "-6":
      case "--ipv6":
      case "-f":
      case "--fail":
      case "--fail-with-body":
      case "-N":
      case "--no-buffer":
      case "--basic":
      case "--anyauth":
      case "--location-trusted":
      case "--tr-encoding": {
        break;
      }
      default: {
        if (!tok.startsWith("-")) {
          if (!url) {
            url = tok;
          }
        } else {
          warnings.push(`Ignored unrecognized cURL flag: ${tok}`);
        }
        break;
      }
    }
  }

  // Merge `-b`/`--cookie` into `Cookie` header
  if (cookies.length > 0) {
    const existingCookieIdx = headers.findIndex(
      (h) => h.name.toLowerCase() === "cookie",
    );
    const mergedCookies = cookies.join("; ");
    if (existingCookieIdx !== -1 && headers[existingCookieIdx]) {
      headers[existingCookieIdx] = {
        ...headers[existingCookieIdx],
        value: `${headers[existingCookieIdx].value}; ${mergedCookies}`,
      };
    } else {
      headers.push(createKeyValueItem("Cookie", mergedCookies, true));
    }
  }

  // Determine effective HTTP method
  let method = explicitMethod;
  if (!method) {
    if (getFlag) {
      method = "GET";
    } else if (headFlag) {
      method = "HEAD";
    } else if (dataEntries.length > 0 || multipartFields.length > 0) {
      method = "POST";
    } else {
      method = "GET";
    }
  }

  // Parse URL query params first
  let queryParams = syncQueryParamsFromUrl(url, []);
  let effectiveDataEntries = dataEntries;

  // `-G` / `--get`: move `-d` / `--data-urlencode` parameters to URL query params
  if (getFlag && dataEntries.length > 0) {
    for (const entry of dataEntries) {
      if (entry.kind === "urlencode") {
        const parsed = encodeDataUrlEncode(entry.raw);
        const item = createKeyValueItem(parsed.name, parsed.value, true);
        if (!parsed.hasEquals) item.description = "no-equals";
        queryParams.push(item);
      } else {
        const pairs = entry.raw.split("&");
        for (const pair of pairs) {
          if (!pair) continue;
          const eqIdx = pair.indexOf("=");
          if (eqIdx === -1) {
            const item = createKeyValueItem(pair, "", true);
            item.description = "no-equals";
            queryParams.push(item);
          } else {
            queryParams.push(
              createKeyValueItem(pair.slice(0, eqIdx), pair.slice(eqIdx + 1), true),
            );
          }
        }
      }
    }
    url = buildUrlWithQueryParams(url, queryParams);
    effectiveDataEntries = [];
  }

  const pathParams = syncPathParams(url, []);

  // Build AuthConfig from `-u` / `--ntlm` / `--digest` / `--oauth2-bearer`
  let auth: AuthConfig = { type: "none" };
  if (oauth2BearerToken !== undefined) {
    auth = { type: "bearer", token: oauth2BearerToken, prefix: "Bearer" };
  } else if (userCredentials !== undefined || ntlmFlag || digestFlag) {
    const rawCreds = userCredentials ?? "";
    const colonIdx = rawCreds.indexOf(":");
    const rawUser = colonIdx === -1 ? rawCreds : rawCreds.slice(0, colonIdx);
    const password = colonIdx === -1 ? "" : rawCreds.slice(colonIdx + 1);

    if (ntlmFlag) {
      let domain: string | undefined;
      let username = rawUser;
      const slashIdx = rawUser.search(/[\\/]/);
      if (slashIdx !== -1) {
        domain = rawUser.slice(0, slashIdx);
        username = rawUser.slice(slashIdx + 1);
      }
      auth = {
        type: "ntlm",
        username,
        password,
        ...(domain ? { domain } : {}),
      };
    } else if (digestFlag) {
      auth = {
        type: "digest",
        username: rawUser,
        password,
      };
    } else {
      auth = {
        type: "basic",
        username: rawUser,
        password,
      };
    }
  }

  const body = detectRequestBody(
    effectiveDataEntries,
    multipartFields,
    headers,
    url,
    jsonFlagUsed,
  );

  const options: HttpRequest["options"] =
    followRedirects !== undefined || timeoutMs !== undefined
      ? {
          ...(followRedirects !== undefined ? { followRedirects } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        }
      : undefined;

  const request = createDefaultRequest({
    name: deriveRequestName(method, url),
    method,
    url,
    queryParams,
    pathParams,
    headers,
    auth,
    body,
    options,
  });

  return {
    ...request,
    ...(insecure ? { insecure } : {}),
    warnings,
  };
}
