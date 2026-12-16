import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface ClientCertificateConfig {
  host: string;
  certPath?: string;
  keyPath?: string;
  caPath?: string;
  pfxPath?: string;
  passphrase?: string;
  enabled?: boolean;
}

export type ClientCertSource = "workspace" | "user";

export interface ClientCertTlsOptions {
  cert?: Buffer;
  key?: Buffer;
  ca?: Buffer;
  pfx?: Buffer;
  passphrase?: string;
}

export interface ClientCertAuditEntry {
  timestamp: string;
  level: "info" | "warn" | "error";
  targetHost: string;
  matchedPattern?: string;
  source?: ClientCertSource;
  format?: "pem" | "pfx";
  filesLoaded?: string[];
  hasPassphrase?: boolean;
  message: string;
}

export interface ResolvedClientCertificate {
  matched: boolean;
  source?: ClientCertSource;
  matchedPattern?: string;
  format?: "pem" | "pfx";
  tlsOptions?: ClientCertTlsOptions;
  auditLog: ClientCertAuditEntry;
  error?: {
    code: string;
    message: string;
    missingPaths?: string[];
  };
}

export interface ResolveClientCertOptions {
  workspaceRoot?: string;
  homeDir?: string;
}

interface ParsedHostPort {
  hostname: string;
  port?: string;
}

function parseTargetHostAndPort(targetUrl: string | URL): { hostname: string; port: string } | null {
  try {
    const parsed =
      targetUrl instanceof URL
        ? targetUrl
        : new URL(
            /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(targetUrl.trim())
              ? targetUrl.trim()
              : `https://${targetUrl.trim()}`,
          );
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const port = parsed.port || (parsed.protocol === "http:" ? "80" : "443");
    return { hostname, port };
  } catch {
    return null;
  }
}

function parseHostPattern(rawPattern: string): ParsedHostPort | null {
  let cleaned = rawPattern.trim().toLowerCase();
  if (!cleaned) return null;

  // Strip optional scheme and trailing path/query/hash
  cleaned = cleaned.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const slashIdx = cleaned.indexOf("/");
  if (slashIdx !== -1) {
    cleaned = cleaned.slice(0, slashIdx);
  }
  cleaned = cleaned.trim();
  if (!cleaned) return null;

  // IPv6 bracketed form: [::1] or [::1]:8443
  if (cleaned.startsWith("[")) {
    const m = cleaned.match(/^\[([^\]]+)\](?::(\d+))?$/);
    if (!m || !m[1]) return null;
    return { hostname: m[1], ...(m[2] ? { port: m[2] } : {}) };
  }

  const firstColon = cleaned.indexOf(":");
  const lastColon = cleaned.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon) {
    const hostPart = cleaned.slice(0, firstColon);
    const portPart = cleaned.slice(firstColon + 1);
    if (/^\d+$/.test(portPart)) {
      return { hostname: hostPart, port: portPart };
    }
  }

  return { hostname: cleaned };
}

/**
 * Evaluates whether a client certificate host pattern matches a target URL.
 * Supports exact hostnames, wildcard subdomains (`*.example.com`), catch-all `*`,
 * and optional `:port` matching.
 *
 * Returns a positive specificity score when matched (higher = more specific).
 */
export function matchCertificateHost(
  targetUrl: string | URL,
  pattern: string,
): { matched: boolean; specificity: number } {
  const target = parseTargetHostAndPort(targetUrl);
  const parsedPattern = parseHostPattern(pattern);
  if (!target || !parsedPattern) {
    return { matched: false, specificity: 0 };
  }

  if (parsedPattern.port !== undefined && parsedPattern.port !== target.port) {
    return { matched: false, specificity: 0 };
  }

  const portBonus = parsedPattern.port !== undefined ? 10 : 0;
  const pHost = parsedPattern.hostname;
  const tHost = target.hostname;

  if (pHost === "*") {
    return { matched: true, specificity: 1 + portBonus };
  }

  if (pHost === tHost) {
    return { matched: true, specificity: 1000 + pHost.length + portBonus };
  }

  if (pHost.startsWith("*.")) {
    const suffix = pHost.slice(2);
    if (suffix && tHost.endsWith(`.${suffix}`) && tHost.length > suffix.length + 1) {
      return { matched: true, specificity: 100 + suffix.length + portBonus };
    }
    return { matched: false, specificity: 0 };
  }

  // Support leading dot `.example.com` as subdomain wildcard
  if (pHost.startsWith(".")) {
    const suffix = pHost.slice(1);
    if (suffix && (tHost === suffix || tHost.endsWith(`.${suffix}`))) {
      return { matched: true, specificity: 100 + suffix.length + portBonus };
    }
    return { matched: false, specificity: 0 };
  }

  return { matched: false, specificity: 0 };
}

function expandCertFilePath(rawPath: string, options?: ResolveClientCertOptions): string {
  const trimmed = rawPath.trim();
  const home = options?.homeDir ?? os.homedir();

  let expanded = trimmed;
  if (expanded === "~") {
    expanded = home;
  } else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = path.join(home, expanded.slice(2));
  } else if (expanded.startsWith("$HOME/") || expanded.startsWith("${HOME}/")) {
    expanded = path.join(home, expanded.replace(/^\$\{?HOME\}?\//, ""));
  }

  if (path.isAbsolute(expanded)) {
    return path.normalize(expanded);
  }

  if (options?.workspaceRoot) {
    return path.resolve(options.workspaceRoot, expanded);
  }

  return path.resolve(expanded);
}

function findBestCertMatch(
  targetUrl: string | URL,
  certs: readonly ClientCertificateConfig[] | undefined,
): ClientCertificateConfig | null {
  if (!certs || certs.length === 0) return null;

  let best: ClientCertificateConfig | null = null;
  let bestScore = -1;

  for (const cert of certs) {
    if (cert.enabled === false) continue;
    if (!cert.host || !cert.host.trim()) continue;
    const result = matchCertificateHost(targetUrl, cert.host);
    if (result.matched && result.specificity > bestScore) {
      best = cert;
      bestScore = result.specificity;
    }
  }

  return best;
}

async function readCertFile(
  label: string,
  rawPath: string,
  options?: ResolveClientCertOptions,
): Promise<{ ok: true; resolvedPath: string; data: Buffer } | { ok: false; resolvedPath: string; error: string }> {
  const resolvedPath = expandCertFilePath(rawPath, options);
  try {
    const data = await fs.readFile(resolvedPath);
    return { ok: true, resolvedPath, data };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      resolvedPath,
      error: `${label} file not found or unreadable at "${resolvedPath}" (${detail})`,
    };
  }
}

/**
 * Formats a `ClientCertAuditEntry` into a single human-readable Output Channel line.
 * Passphrases are never included.
 */
export function formatClientCertAuditLog(entry: ClientCertAuditEntry): string {
  const parts = [`[mTLS][${entry.level.toUpperCase()}] host=${entry.targetHost}`];
  if (entry.source) parts.push(`source=${entry.source}`);
  if (entry.matchedPattern) parts.push(`pattern="${entry.matchedPattern}"`);
  if (entry.format) parts.push(`format=${entry.format.toUpperCase()}`);
  if (entry.hasPassphrase) parts.push("passphrase=[redacted]");
  parts.push(entry.message);
  return parts.join(" ");
}

/**
 * Resolves and loads an mTLS client certificate (PEM or PFX/PKCS12) for `targetUrl`.
 *
 * Precedence:
 * - Workspace certificates always override User certificates when a workspace rule matches.
 * - Within the same scope, exact matches beat wildcards, and port-specific rules beat host-only rules.
 * - Passphrases are attached to `tlsOptions` for Node's TLS layer and are NEVER written to `auditLog` or errors.
 */
export async function resolveClientCertificate(
  targetUrl: string | URL,
  workspaceCerts?: readonly ClientCertificateConfig[],
  userCerts?: readonly ClientCertificateConfig[],
  options?: ResolveClientCertOptions,
): Promise<ResolvedClientCertificate> {
  const timestamp = new Date().toISOString();
  const target = parseTargetHostAndPort(targetUrl);
  const targetHostLabel = target ? `${target.hostname}:${target.port}` : String(targetUrl);

  if (!target) {
    const message = `Cannot resolve mTLS client certificate: invalid target URL "${String(targetUrl)}".`;
    return {
      matched: false,
      auditLog: {
        timestamp,
        level: "warn",
        targetHost: targetHostLabel,
        message,
      },
      error: {
        code: "ERR_MTLS_INVALID_URL",
        message,
      },
    };
  }

  let matchedConfig = findBestCertMatch(targetUrl, workspaceCerts);
  let source: ClientCertSource | undefined = matchedConfig ? "workspace" : undefined;

  if (!matchedConfig) {
    matchedConfig = findBestCertMatch(targetUrl, userCerts);
    if (matchedConfig) {
      source = "user";
    }
  }

  if (!matchedConfig || !source) {
    return {
      matched: false,
      auditLog: {
        timestamp,
        level: "info",
        targetHost: targetHostLabel,
        message: `No matching mTLS client certificate configured for ${targetHostLabel}.`,
      },
    };
  }

  const matchedPattern = matchedConfig.host.trim();
  const hasPassphrase =
    matchedConfig.passphrase !== undefined && matchedConfig.passphrase.length > 0;
  const resolveOpts: ResolveClientCertOptions =
    source === "workspace"
      ? options ?? {}
      : { ...(options?.homeDir ? { homeDir: options.homeDir } : {}), ...(options?.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}) };

  const hasPfx = Boolean(matchedConfig.pfxPath?.trim());
  const hasCert = Boolean(matchedConfig.certPath?.trim());
  const hasKey = Boolean(matchedConfig.keyPath?.trim());
  const hasCa = Boolean(matchedConfig.caPath?.trim());

  // ---- PFX / PKCS12 mode ----
  if (hasPfx) {
    const missingPaths: string[] = [];
    const errors: string[] = [];
    const filesLoaded: string[] = [];

    const pfxRes = await readCertFile("PFX certificate", matchedConfig.pfxPath!, resolveOpts);
    if (!pfxRes.ok) {
      missingPaths.push(pfxRes.resolvedPath);
      errors.push(pfxRes.error);
    } else {
      filesLoaded.push(pfxRes.resolvedPath);
    }

    let caBuf: Buffer | undefined;
    if (hasCa) {
      const caRes = await readCertFile("CA bundle", matchedConfig.caPath!, resolveOpts);
      if (!caRes.ok) {
        missingPaths.push(caRes.resolvedPath);
        errors.push(caRes.error);
      } else {
        filesLoaded.push(caRes.resolvedPath);
        caBuf = caRes.data;
      }
    }

    if (errors.length > 0 || !pfxRes.ok) {
      const message = `Failed to load mTLS PFX certificate for "${matchedPattern}" (${source}): ${errors.join("; ")}`;
      return {
        matched: true,
        source,
        matchedPattern,
        format: "pfx",
        auditLog: {
          timestamp,
          level: "error",
          targetHost: targetHostLabel,
          matchedPattern,
          source,
          format: "pfx",
          hasPassphrase,
          message,
        },
        error: {
          code: "ERR_MTLS_CERT_NOT_FOUND",
          message,
          missingPaths,
        },
      };
    }

    const tlsOptions: ClientCertTlsOptions = {
      pfx: pfxRes.data,
      ...(caBuf ? { ca: caBuf } : {}),
      ...(matchedConfig.passphrase !== undefined
        ? { passphrase: matchedConfig.passphrase }
        : {}),
    };

    const message = `Loaded PFX client certificate from ${filesLoaded.join(", ")}${hasPassphrase ? " (passphrase protected)" : ""}.`;
    return {
      matched: true,
      source,
      matchedPattern,
      format: "pfx",
      tlsOptions,
      auditLog: {
        timestamp,
        level: "info",
        targetHost: targetHostLabel,
        matchedPattern,
        source,
        format: "pfx",
        filesLoaded,
        hasPassphrase,
        message,
      },
    };
  }

  // ---- PEM mode (cert + key + optional ca) ----
  if (hasCert || hasKey) {
    if (!hasCert || !hasKey) {
      const missingField = !hasCert ? "certPath" : "keyPath";
      const message = `Incomplete PEM mTLS configuration for "${matchedPattern}" (${source}): missing required "${missingField}".`;
      return {
        matched: true,
        source,
        matchedPattern,
        format: "pem",
        auditLog: {
          timestamp,
          level: "error",
          targetHost: targetHostLabel,
          matchedPattern,
          source,
          format: "pem",
          hasPassphrase,
          message,
        },
        error: {
          code: "ERR_MTLS_INCOMPLETE_CONFIG",
          message,
        },
      };
    }

    const missingPaths: string[] = [];
    const errors: string[] = [];
    const filesLoaded: string[] = [];

    const [certRes, keyRes, caRes] = await Promise.all([
      readCertFile("PEM certificate", matchedConfig.certPath!, resolveOpts),
      readCertFile("PEM private key", matchedConfig.keyPath!, resolveOpts),
      hasCa
        ? readCertFile("CA certificate", matchedConfig.caPath!, resolveOpts)
        : Promise.resolve(null),
    ]);

    if (!certRes.ok) {
      missingPaths.push(certRes.resolvedPath);
      errors.push(certRes.error);
    } else {
      filesLoaded.push(certRes.resolvedPath);
    }

    if (!keyRes.ok) {
      missingPaths.push(keyRes.resolvedPath);
      errors.push(keyRes.error);
    } else {
      filesLoaded.push(keyRes.resolvedPath);
    }

    if (caRes) {
      if (!caRes.ok) {
        missingPaths.push(caRes.resolvedPath);
        errors.push(caRes.error);
      } else {
        filesLoaded.push(caRes.resolvedPath);
      }
    }

    if (errors.length > 0 || !certRes.ok || !keyRes.ok) {
      const message = `Failed to load mTLS PEM certificate for "${matchedPattern}" (${source}): ${errors.join("; ")}`;
      return {
        matched: true,
        source,
        matchedPattern,
        format: "pem",
        auditLog: {
          timestamp,
          level: "error",
          targetHost: targetHostLabel,
          matchedPattern,
          source,
          format: "pem",
          hasPassphrase,
          message,
        },
        error: {
          code: "ERR_MTLS_CERT_NOT_FOUND",
          message,
          missingPaths,
        },
      };
    }

    const tlsOptions: ClientCertTlsOptions = {
      cert: certRes.data,
      key: keyRes.data,
      ...(caRes && caRes.ok ? { ca: caRes.data } : {}),
      ...(matchedConfig.passphrase !== undefined
        ? { passphrase: matchedConfig.passphrase }
        : {}),
    };

    const message = `Loaded PEM client certificate from ${filesLoaded.join(", ")}${hasPassphrase ? " (passphrase protected)" : ""}.`;
    return {
      matched: true,
      source,
      matchedPattern,
      format: "pem",
      tlsOptions,
      auditLog: {
        timestamp,
        level: "info",
        targetHost: targetHostLabel,
        matchedPattern,
        source,
        format: "pem",
        filesLoaded,
        hasPassphrase,
        message,
      },
    };
  }

  // Neither PFX nor PEM paths provided
  const message = `Invalid mTLS configuration for "${matchedPattern}" (${source}): specify either "pfxPath" or both "certPath" and "keyPath".`;
  return {
    matched: true,
    source,
    matchedPattern,
    auditLog: {
      timestamp,
      level: "error",
      targetHost: targetHostLabel,
      matchedPattern,
      source,
      hasPassphrase,
      message,
    },
    error: {
      code: "ERR_MTLS_INVALID_CONFIG",
      message,
    },
  };
}
