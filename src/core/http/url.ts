import { createKeyValueItem, type KeyValueItem } from "../../shared/models";

const SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

export function hasUrlScheme(url: string): boolean {
  return SCHEME_REGEX.test(url.trim());
}

/**
 * Prepends `baseUrl` ONLY when `requestUrl` is relative (does not start with a scheme).
 * Normalizes trailing/leading slashes cleanly to a single `/`.
 */
export function applyBaseUrl(requestUrl: string, baseUrl?: string): string {
  const trimmedReq = requestUrl.trim();
  const trimmedBase = (baseUrl ?? "").trim();

  if (!trimmedBase) {
    return trimmedReq;
  }

  if (hasUrlScheme(trimmedReq)) {
    return trimmedReq;
  }

  if (!trimmedReq) {
    return trimmedBase;
  }

  const base = splitUrlParts(trimmedBase);
  const req = splitUrlParts(trimmedReq);
  const normalizedBase = base.base.replace(/\/+$/, "");
  const normalizedPath = req.base.replace(/^\/+/, "");
  const path = normalizedPath ? `${normalizedBase}/${normalizedPath}` : normalizedBase || base.base;

  const queries = [base.query, req.query].filter((q): q is string => q !== null && q !== "");
  const query = queries.length > 0 ? `?${queries.join("&")}` : "";
  return `${path}${query}${req.hash || base.hash}`;
}

/**
 * Infers `http://` when a resolved URL lacks a scheme,
 * or `https://` if the host explicitly specifies port `:443`.
 */
export function inferUrlScheme(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;
  if (hasUrlScheme(trimmed)) return trimmed;

  // Inspect authority segment before first `/`, `?`, or `#`
  const authorityEnd = trimmed.search(/[/?#]/);
  const authority = authorityEnd === -1 ? trimmed : trimmed.slice(0, authorityEnd);

  // Match `:443` at the end of authority (IPv4, hostname, or bracketed IPv6)
  if (/:443$/.test(authority)) {
    return `https://${trimmed}`;
  }
  return `http://${trimmed}`;
}

/**
 * Splits a URL into `{ base, query, hash }` without corrupting templates (`{{var}}`) or raw encoding.
 */
export function splitUrlParts(url: string): {
  base: string;
  query: string | null;
  hash: string;
} {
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

  return {
    base: working.slice(0, qIdx),
    query: working.slice(qIdx + 1),
    hash,
  };
}

/**
 * Extracts unique `:paramName` path parameter names in order of appearance.
 * Excludes scheme colons (`://`), numeric ports (`:8080`), query/hash segments,
 * and anything inside `{{...}}` template placeholders.
 */
export function extractPathParamNames(url: string): string[] {
  const { base } = splitUrlParts(url);

  // Strip scheme and authority so ports and userinfo (`user:pass@host:8080`) are ignored
  let pathPart = base;
  const schemeMatch = base.match(SCHEME_REGEX);
  if (schemeMatch) {
    const afterScheme = base.slice(schemeMatch[0].length);
    const firstSlash = afterScheme.indexOf("/");
    if (firstSlash === -1) {
      return [];
    }
    pathPart = afterScheme.slice(firstSlash);
  } else {
    // Could be `localhost:3000/users/:id` or `/users/:id`
    if (!base.startsWith("/")) {
      const firstSlash = base.indexOf("/");
      if (firstSlash === -1) {
        return [];
      }
      pathPart = base.slice(firstSlash);
    }
  }

  // Mask out `{{...}}` placeholders so colons inside templates are ignored
  const maskedPath = pathPart.replace(/\{\{[^}]*\}\}/g, "__TPL__");
  const segments = maskedPath.split("/");
  const seen = new Set<string>();
  const names: string[] = [];

  for (const segment of segments) {
    // Match `:paramName` starting with a letter or underscore (never pure digits)
    const match = segment.match(/^:([A-Za-z_][A-Za-z0-9_-]*)$/);
    if (match && match[1] && !seen.has(match[1])) {
      seen.add(match[1]);
      names.push(match[1]);
    }
  }

  return names;
}

/**
 * Syncs detected `:paramName` path parameters with existing parameter rows,
 * preserving values for unchanged parameter names.
 */
export function syncPathParams(
  url: string,
  existing: KeyValueItem[],
): KeyValueItem[] {
  const names = extractPathParamNames(url);
  const byName = new Map<string, KeyValueItem>();
  for (const item of existing) {
    byName.set(item.name, item);
  }
  return names.map((name) => {
    const prev = byName.get(name);
    return prev ? { ...prev, enabled: true } : createKeyValueItem(name, "", true);
  });
}

function encodePathSegmentValue(value: string): string {
  // Preserve already percent-encoded sequences while encoding unsafe path chars
  return value.replace(/%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9\-._~!$&'()*+,;=@:%]/g, (ch) =>
    encodeURIComponent(ch),
  );
}

/**
 * Substitutes `:paramName` segments in the URL path with encoded values from `pathParams`.
 */
export function substitutePathParams(
  url: string,
  pathParams: KeyValueItem[],
): string {
  if (pathParams.length === 0) return url;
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
    if (firstSlash === -1) {
      return url;
    }
    prefix = base.slice(0, schemeMatch[0].length + firstSlash);
    pathPart = afterScheme.slice(firstSlash);
  } else if (!base.startsWith("/")) {
    const firstSlash = base.indexOf("/");
    if (firstSlash === -1) {
      return url;
    }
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

export interface ParsedQueryToken {
  name: string;
  value: string;
  hasEquals: boolean;
}

export function parseRawQueryString(query: string): ParsedQueryToken[] {
  if (query === "") return [];
  const pairs = query.split("&");
  const result: ParsedQueryToken[] = [];
  for (const pair of pairs) {
    if (pair === "") continue;
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) {
      result.push({ name: pair, value: "", hasEquals: false });
    } else {
      result.push({
        name: pair.slice(0, eqIdx),
        value: pair.slice(eqIdx + 1),
        hasEquals: true,
      });
    }
  }
  return result;
}

/**
 * Parses query params from the URL bar and merges them with any existing disabled rows
 * so disabled rows stay persisted in the structured table without appearing in the URL.
 */
export function syncQueryParamsFromUrl(
  url: string,
  existingParams: KeyValueItem[],
): KeyValueItem[] {
  const { query } = splitUrlParts(url);
  const parsed = query !== null ? parseRawQueryString(query) : [];

  const existingEnabled = existingParams.filter((p) => p.enabled);
  const existingDisabled = existingParams.filter((p) => !p.enabled);

  // Match parsed tokens to existing enabled items in order to preserve stable row IDs
  const usedIds = new Set<string>();
  const nextEnabled: KeyValueItem[] = parsed.map((tok, idx) => {
    const candidate = existingEnabled[idx];
    if (candidate && !usedIds.has(candidate.id) && candidate.name === tok.name) {
      usedIds.add(candidate.id);
      return {
        ...candidate,
        name: tok.name,
        value: tok.value,
        enabled: true,
        description: tok.hasEquals ? undefined : "no-equals",
      };
    }
    const item = createKeyValueItem(tok.name, tok.value, true);
    if (!tok.hasEquals) {
      item.description = "no-equals";
    }
    return item;
  });

  return [...nextEnabled, ...existingDisabled];
}

function encodeQueryPartPreservingTemplates(raw: string): string {
  // Split around `{{...}}` tokens so template placeholders stay intact in URL bar/wire
  const parts = raw.split(/(\{\{[^}]*\}\})/g);
  return parts
    .map((part) => {
      if (part.startsWith("{{") && part.endsWith("}}")) {
        return part;
      }
      // Preserve already valid %XX escapes; encode unsafe chars including &, =, +, #, space, UTF-8
      return part.replace(/%(?![0-9A-Fa-f]{2})|[&=#+\s]|[^\x21-\x7E]/g, (ch) =>
        encodeURIComponent(ch),
      );
    })
    .join("");
}

/**
 * Rebuilds the URL string from the structured `queryParams` rows.
 * Only enabled rows with non-empty names (or values) appear in the URL;
 * duplicate names and empty values (`?flag=` vs `?flag`) are preserved in exact order.
 */
export function buildUrlWithQueryParams(
  currentUrl: string,
  queryParams: KeyValueItem[],
  options: { encodeForWire?: boolean } = {},
): string {
  const { base, hash } = splitUrlParts(currentUrl);
  const encodeForWire = options.encodeForWire ?? false;

  const activeSegments: string[] = [];
  for (const param of queryParams) {
    if (!param.enabled) continue;
    if (param.name === "" && param.value === "") continue;

    const encodedName = encodeForWire
      ? encodeQueryPartPreservingTemplates(param.name)
      : param.name;
    const encodedVal = encodeForWire
      ? encodeQueryPartPreservingTemplates(param.value)
      : param.value;

    if (param.value === "" && param.description === "no-equals") {
      activeSegments.push(encodedName);
    } else {
      activeSegments.push(`${encodedName}=${encodedVal}`);
    }
  }

  if (activeSegments.length === 0) {
    return `${base}${hash}`;
  }

  return `${base}?${activeSegments.join("&")}${hash}`;
}

export function safeUrlEncode(value: string): string {
  return encodeURIComponent(value);
}

export function safeUrlDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}
