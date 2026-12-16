export interface ParsedProxyEndpoint {
  /** Sanitized proxy URL without embedded credentials (safe for logs/UI). */
  url: string;
  /** Original normalized proxy URL string. */
  rawUrl: string;
  protocol: "http:" | "https:";
  hostname: string;
  port: number;
  username?: string;
  password?: string;
  /** Precomputed `Basic <base64>` header value when credentials are present. */
  proxyAuthorizationHeader?: string;
  strictSSL: boolean;
}

export interface ResolvedProxyConfig {
  bypass: boolean;
  reason?: "no-proxy-configured" | "excluded-host" | "invalid-target-url";
  proxy: ParsedProxyEndpoint | null;
}

export interface ResolveProxyOptions {
  noProxyEnv?: string;
  proxyStrictSSL?: boolean;
}

interface ParsedRule {
  host: string;
  port?: string;
}

function parseTarget(targetUrl: string | URL): { hostname: string; port: string } | null {
  try {
    const parsed =
      targetUrl instanceof URL
        ? targetUrl
        : new URL(
            /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(targetUrl.trim())
              ? targetUrl.trim()
              : `http://${targetUrl.trim()}`,
          );
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    return { hostname, port };
  } catch {
    return null;
  }
}

function normalizeExcludePatterns(
  excludeProxyHosts: string | readonly string[] | undefined,
  noProxyEnv?: string,
): string[] {
  const rawList: string[] = [];

  if (typeof excludeProxyHosts === "string") {
    rawList.push(...excludeProxyHosts.split(/[,\s]+/));
  } else if (Array.isArray(excludeProxyHosts)) {
    for (const item of excludeProxyHosts) {
      if (typeof item === "string") {
        rawList.push(...item.split(/[,\s]+/));
      }
    }
  }

  if (typeof noProxyEnv === "string" && noProxyEnv.trim()) {
    rawList.push(...noProxyEnv.split(/[,\s]+/));
  }

  return rawList.map((entry) => entry.trim()).filter(Boolean);
}

function parseRuleHostAndPort(rawRule: string): ParsedRule | null {
  let cleaned = rawRule.trim().toLowerCase();
  if (!cleaned) return null;

  if (cleaned === "*") {
    return { host: "*" };
  }

  // Strip optional scheme & path
  cleaned = cleaned.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const slashIdx = cleaned.indexOf("/");
  if (slashIdx !== -1) {
    cleaned = cleaned.slice(0, slashIdx);
  }
  cleaned = cleaned.trim();
  if (!cleaned) return null;

  // Bracketed IPv6: [::1] or [::1]:8080
  if (cleaned.startsWith("[")) {
    const match = cleaned.match(/^\[([^\]]+)\](?::(\d+))?$/);
    if (!match || !match[1]) return null;
    return { host: match[1], ...(match[2] ? { port: match[2] } : {}) };
  }

  const firstColon = cleaned.indexOf(":");
  const lastColon = cleaned.lastIndexOf(":");

  // Bare IPv6 address (contains 2+ colons, e.g., `::1`, `fe80::1`)
  if (firstColon !== -1 && firstColon !== lastColon) {
    return { host: cleaned };
  }

  // Host:port
  if (firstColon !== -1) {
    const host = cleaned.slice(0, firstColon);
    const port = cleaned.slice(firstColon + 1);
    if (/^\d+$/.test(port)) {
      return { host, port };
    }
  }

  return { host: cleaned };
}

function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

function matchesSingleExcludeRule(
  targetHost: string,
  targetPort: string,
  rawRule: string,
): boolean {
  const rule = parseRuleHostAndPort(rawRule);
  if (!rule) return false;

  if (rule.host === "*") {
    return rule.port === undefined || rule.port === targetPort;
  }

  if (rule.port !== undefined && rule.port !== targetPort) {
    return false;
  }

  const ruleHost = rule.host;

  // `<local>` matches single-label hostnames (no dots)
  if (ruleHost === "<local>") {
    return !targetHost.includes(".");
  }

  // Exact host match (covers `localhost`, `127.0.0.1`, `::1`, `api.example.com`)
  if (ruleHost === targetHost) {
    return true;
  }

  // Leading-dot domain rule: `.corp.net` matches `corp.net` and `*.corp.net`
  if (ruleHost.startsWith(".")) {
    const suffix = ruleHost.slice(1);
    if (!suffix) return false;
    return targetHost === suffix || targetHost.endsWith(`.${suffix}`);
  }

  // Wildcard subdomain rule: `*.internal.local` matches `a.internal.local`, `a.b.internal.local`
  if (ruleHost.startsWith("*.")) {
    const suffix = ruleHost.slice(2);
    if (!suffix) return false;
    return targetHost.endsWith(`.${suffix}`) && targetHost.length > suffix.length + 1;
  }

  // General wildcard pattern (e.g., `10.*`, `dev-*.example.com`)
  if (ruleHost.includes("*")) {
    return globMatches(ruleHost, targetHost);
  }

  return false;
}

/**
 * Determines whether `targetUrl` should bypass the configured HTTP/HTTPS proxy.
 *
 * Matches:
 * - Exact hosts (`api.internal.local`, `localhost`, `127.0.0.1`, `::1`)
 * - Wildcard subdomain patterns (`*.internal.local`) and general glob wildcards (`10.*`)
 * - Leading-dot domain patterns (`.corp.net`, matching both `corp.net` and subdomains)
 * - Port-specific rules (`localhost:3000`, `*.internal.local:8443`, `[::1]:8080`)
 * - Catch-all `*`
 */
export function shouldBypassProxy(
  targetUrl: string | URL,
  excludeProxyHosts?: string | readonly string[],
  noProxyEnv?: string,
): boolean {
  const target = parseTarget(targetUrl);
  if (!target) return false;

  const rules = normalizeExcludePatterns(excludeProxyHosts, noProxyEnv);
  if (rules.length === 0) return false;

  for (const rule of rules) {
    if (matchesSingleExcludeRule(target.hostname, target.port, rule)) {
      return true;
    }
  }

  return false;
}

/**
 * Parses an HTTP/HTTPS proxy URL (including optional Basic auth credentials).
 * Throws an Error when the URL is malformed or uses an unsupported scheme.
 */
export function parseProxyUrl(
  proxyUrl: string,
  strictSSL = true,
): ParsedProxyEndpoint {
  const trimmed = proxyUrl.trim();
  const normalizedInput = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalizedInput);
  } catch {
    throw new Error(`Invalid proxy URL: "${proxyUrl}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported proxy protocol "${parsed.protocol}" in "${proxyUrl}". Only http:// and https:// proxies are supported.`,
    );
  }

  if (!parsed.hostname) {
    throw new Error(`Proxy URL is missing a hostname: "${proxyUrl}"`);
  }

  const protocol = parsed.protocol;
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : protocol === "https:" ? 443 : 80;
  if (Number.isNaN(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid proxy port in "${proxyUrl}"`);
  }

  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  const hasCredentials = username !== undefined || password !== undefined;

  const proxyAuthorizationHeader = hasCredentials
    ? `Basic ${Buffer.from(`${username ?? ""}:${password ?? ""}`, "utf8").toString("base64")}`
    : undefined;

  const hostForDisplay = parsed.hostname.includes(":") ? `[${parsed.hostname}]` : parsed.hostname;
  const sanitizedUrl = `${protocol}//${hostForDisplay}:${port}`;

  return {
    url: sanitizedUrl,
    rawUrl: normalizedInput,
    protocol,
    hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
    port,
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(proxyAuthorizationHeader ? { proxyAuthorizationHeader } : {}),
    strictSSL,
  };
}

/**
 * Resolves the effective proxy configuration for `targetUrl`.
 *
 * Returns `{ bypass: true, proxy: null }` when no proxy is configured or when
 * `targetUrl` matches `excludeProxyHosts` / `noProxyEnv`.
 */
export function resolveProxyConfig(
  targetUrl: string | URL,
  proxyUrl: string | undefined | null,
  excludeProxyHosts?: string | readonly string[],
  options?: ResolveProxyOptions,
): ResolvedProxyConfig {
  const trimmedProxy = proxyUrl?.trim() ?? "";
  if (!trimmedProxy) {
    return {
      bypass: true,
      reason: "no-proxy-configured",
      proxy: null,
    };
  }

  const target = parseTarget(targetUrl);
  if (!target) {
    return {
      bypass: true,
      reason: "invalid-target-url",
      proxy: null,
    };
  }

  if (shouldBypassProxy(targetUrl, excludeProxyHosts, options?.noProxyEnv)) {
    return {
      bypass: true,
      reason: "excluded-host",
      proxy: null,
    };
  }

  const proxy = parseProxyUrl(trimmedProxy, options?.proxyStrictSSL ?? true);
  return {
    bypass: false,
    proxy,
  };
}
