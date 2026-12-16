import { generateId, type StoredCookie } from "../../shared/models";

function isIpAddress(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/**
 * RFC 6265 Section 5.1.4 Default Path derivation.
 */
export function deriveDefaultCookiePath(requestPath: string): string {
  if (!requestPath || !requestPath.startsWith("/")) return "/";
  const lastSlash = requestPath.lastIndexOf("/");
  if (lastSlash <= 0) return "/";
  return requestPath.slice(0, lastSlash);
}

/**
 * RFC 6265 Section 5.1.3 Domain Matching.
 */
export function domainMatches(
  requestHost: string,
  cookieDomain: string,
  hostOnly: boolean,
): boolean {
  const host = requestHost.toLowerCase();
  const domain = cookieDomain.toLowerCase().replace(/^\./, "");
  if (host === domain) return true;
  if (hostOnly || isIpAddress(host)) return false;
  return host.endsWith(`.${domain}`);
}

/**
 * RFC 6265 Section 5.1.4 Path Matching.
 */
export function pathMatches(requestPath: string, cookiePath: string): boolean {
  const reqPath = requestPath || "/";
  if (reqPath === cookiePath) return true;
  if (!reqPath.startsWith(cookiePath)) return false;
  if (cookiePath.endsWith("/")) return true;
  return reqPath[cookiePath.length] === "/";
}

export class CookieJar {
  private cookies: StoredCookie[] = [];

  constructor(initialCookies: StoredCookie[] = []) {
    this.cookies = initialCookies.map((c) => ({ ...c }));
  }

  getAll(now = new Date()): StoredCookie[] {
    this.pruneExpired(now);
    return this.cookies.map((c) => ({ ...c }));
  }

  loadFrom(cookies: StoredCookie[]): void {
    this.cookies = cookies.map((c) => ({ ...c }));
  }

  pruneExpired(now = new Date()): boolean {
    const nowMs = now.getTime();
    const before = this.cookies.length;
    this.cookies = this.cookies.filter((c) => {
      if (!c.expires) return true;
      const expMs = Date.parse(c.expires);
      return Number.isNaN(expMs) || expMs > nowMs;
    });
    return this.cookies.length !== before;
  }

  /**
   * Parses and stores one or more `Set-Cookie` headers for `requestUrl`.
   * Returns `true` if the jar changed.
   */
  storeSetCookies(
    requestUrl: string,
    setCookieHeaders: readonly string[],
    now = new Date(),
  ): boolean {
    if (setCookieHeaders.length === 0) return false;
    let urlObj: URL;
    try {
      urlObj = new URL(requestUrl);
    } catch {
      return false;
    }

    let changed = false;
    const reqHost = urlObj.hostname.toLowerCase();

    for (const rawHeader of setCookieHeaders) {
      const parts = rawHeader
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean);
      const nameVal = parts[0];
      if (!nameVal) continue;

      const eqIdx = nameVal.indexOf("=");
      if (eqIdx === -1) continue;

      const name = nameVal.slice(0, eqIdx).trim();
      const value = nameVal.slice(eqIdx + 1).trim();
      if (!name) continue;

      let domain = reqHost;
      let hostOnly = true;
      let cookiePath = deriveDefaultCookiePath(urlObj.pathname);
      let expires: string | undefined;
      let hasMaxAge = false;
      let expiredImmediately = false;
      let httpOnly = false;
      let secure = false;
      let sameSite: StoredCookie["sameSite"];

      for (let i = 1; i < parts.length; i++) {
        const attr = parts[i];
        if (!attr) continue;
        const attrEq = attr.indexOf("=");
        const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
        const attrVal = attrEq === -1 ? "" : attr.slice(attrEq + 1).trim();

        switch (attrName) {
          case "domain": {
            const cleanDomain = attrVal.toLowerCase().replace(/^\./, "");
            if (cleanDomain && domainMatches(reqHost, cleanDomain, false)) {
              domain = cleanDomain;
              hostOnly = false;
            }
            break;
          }
          case "path": {
            if (attrVal.startsWith("/")) {
              cookiePath = attrVal;
            }
            break;
          }
          case "max-age": {
            const secs = Number.parseInt(attrVal, 10);
            if (!Number.isNaN(secs)) {
              hasMaxAge = true;
              if (secs <= 0) {
                expiredImmediately = true;
              } else {
                expires = new Date(now.getTime() + secs * 1000).toISOString();
              }
            }
            break;
          }
          case "expires": {
            if (!hasMaxAge) {
              const parsed = new Date(attrVal);
              if (!Number.isNaN(parsed.getTime())) {
                if (parsed.getTime() <= now.getTime()) {
                  expiredImmediately = true;
                } else {
                  expires = parsed.toISOString();
                }
              }
            }
            break;
          }
          case "httponly":
            httpOnly = true;
            break;
          case "secure":
            secure = true;
            break;
          case "samesite": {
            const lower = attrVal.toLowerCase();
            if (lower === "strict") sameSite = "Strict";
            else if (lower === "lax") sameSite = "Lax";
            else if (lower === "none") sameSite = "None";
            break;
          }
        }
      }

      // Remove existing cookie with same (name, domain, path)
      const existingIdx = this.cookies.findIndex(
        (c) => c.name === name && c.domain === domain && c.path === cookiePath,
      );

      if (expiredImmediately) {
        if (existingIdx !== -1) {
          this.cookies.splice(existingIdx, 1);
          changed = true;
        }
        continue;
      }

      const stored: StoredCookie = {
        id: existingIdx !== -1 ? this.cookies[existingIdx]!.id : generateId(),
        name,
        value,
        domain,
        path: cookiePath,
        ...(expires ? { expires } : {}),
        httpOnly,
        secure,
        ...(sameSite ? { sameSite } : {}),
        hostOnly,
        updatedAt: now.toISOString(),
      };

      if (existingIdx !== -1) {
        this.cookies[existingIdx] = stored;
      } else {
        this.cookies.push(stored);
      }
      changed = true;
    }

    return changed;
  }

  /**
   * Manually sets a cookie for a URL (used by `tupa.cookies.set`).
   */
  setCookie(url: string, name: string, value: string, now = new Date()): void {
    const cleanName = name.trim();
    if (!cleanName) return;
    this.storeSetCookies(url, [`${cleanName}=${value}; Path=/`], now);
  }

  /**
   * Returns all matching non-expired cookies for `requestUrl` ordered longest-path-first.
   */
  getMatchingCookies(requestUrl: string, now = new Date()): StoredCookie[] {
    this.pruneExpired(now);
    let urlObj: URL;
    try {
      urlObj = new URL(requestUrl);
    } catch {
      return [];
    }

    const reqHost = urlObj.hostname.toLowerCase();
    const reqPath = urlObj.pathname || "/";
    const isSecure = urlObj.protocol === "https:";

    return this.cookies
      .filter((c) => {
        if (c.secure && !isSecure) return false;
        if (!domainMatches(reqHost, c.domain, c.hostOnly)) return false;
        if (!pathMatches(reqPath, c.path)) return false;
        return true;
      })
      .sort((a, b) => b.path.length - a.path.length);
  }

  /**
   * Builds the merged `Cookie` request header combining jar cookies with any explicit
   * user-supplied `Cookie` header (manual pairs override same-named jar cookies).
   */
  buildCookieHeader(
    requestUrl: string,
    manualCookieHeader?: string,
    now = new Date(),
  ): string | undefined {
    const jarMatches = this.getMatchingCookies(requestUrl, now);
    const orderedNames: string[] = [];
    const values = new Map<string, string>();

    for (const c of jarMatches) {
      if (!values.has(c.name)) {
        orderedNames.push(c.name);
      }
      values.set(c.name, c.value);
    }

    if (manualCookieHeader && manualCookieHeader.trim()) {
      for (const pair of manualCookieHeader.split(";")) {
        const trimmed = pair.trim();
        if (!trimmed) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        const name = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (!name) continue;
        if (!values.has(name)) {
          orderedNames.push(name);
        }
        values.set(name, val);
      }
    }

    if (orderedNames.length === 0) return undefined;
    return orderedNames.map((n) => `${n}=${values.get(n) ?? ""}`).join("; ");
  }

  deleteCookieById(id: string): boolean {
    const before = this.cookies.length;
    this.cookies = this.cookies.filter((c) => c.id !== id);
    return this.cookies.length !== before;
  }

  deleteCookiesForDomain(domain: string): boolean {
    const target = domain.toLowerCase().replace(/^\./, "");
    const before = this.cookies.length;
    this.cookies = this.cookies.filter((c) => c.domain.toLowerCase() !== target);
    return this.cookies.length !== before;
  }

  clearCookiesForUrl(url: string, name?: string): boolean {
    let urlObj: URL;
    try {
      urlObj = new URL(url);
    } catch {
      return false;
    }
    const reqHost = urlObj.hostname.toLowerCase();
    const before = this.cookies.length;
    this.cookies = this.cookies.filter((c) => {
      if (!domainMatches(reqHost, c.domain, c.hostOnly)) return true;
      if (name !== undefined && c.name !== name) return true;
      return false;
    });
    return this.cookies.length !== before;
  }

  clearAll(): boolean {
    if (this.cookies.length === 0) return false;
    this.cookies = [];
    return true;
  }
}
