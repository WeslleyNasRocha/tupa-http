import { createHash, randomBytes } from "node:crypto";

export type DigestAlgorithm = "MD5" | "MD5-sess" | "SHA-256" | "SHA-256-sess";
export type DigestQop = "auth" | "auth-int";

export interface DigestChallenge {
  realm: string;
  nonce: string;
  domain?: string;
  opaque?: string;
  stale?: boolean;
  algorithm: DigestAlgorithm;
  qop?: DigestQop[];
  charset?: string;
  userhash?: boolean;
  rawParams: Record<string, string>;
}

export interface DigestCredentials {
  username: string;
  password: string;
  realm?: string;
  algorithm?: DigestAlgorithm;
  qop?: DigestQop;
}

function normalizeDigestAlgorithm(raw?: string): DigestAlgorithm {
  if (!raw || raw.trim().length === 0) {
    return "MD5";
  }
  const upper = raw.trim().toUpperCase();
  switch (upper) {
    case "MD5":
      return "MD5";
    case "MD5-SESS":
      return "MD5-sess";
    case "SHA-256":
    case "SHA256":
      return "SHA-256";
    case "SHA-256-SESS":
    case "SHA256-SESS":
      return "SHA-256-sess";
    default:
      throw new Error(`Unsupported Digest authentication algorithm: "${raw}"`);
  }
}

function parseQopList(raw?: string): DigestQop[] | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined;
  }
  const tokens = raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t): t is DigestQop => t === "auth" || t === "auth-int");
  return tokens.length > 0 ? tokens : undefined;
}

/**
 * Splits a WWW-Authenticate header that may contain one or more Digest challenges
 * into individual Digest parameter strings while respecting quoted strings.
 */
function extractDigestChallengeStrings(header: string): string[] {
  const results: string[] = [];
  let i = 0;
  const len = header.length;

  // Find every unquoted occurrence of the "Digest" auth-scheme token
  let inQuotes = false;
  let escaped = false;
  const digestStarts: number[] = [];

  while (i < len) {
    const ch = header[i];
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }

    // Match word boundary + "Digest" + whitespace
    if (
      (i === 0 || /[\s,]/.test(header[i - 1] ?? "")) &&
      header.slice(i, i + 6).toLowerCase() === "digest" &&
      i + 6 < len &&
      /\s/.test(header[i + 6] ?? "")
    ) {
      digestStarts.push(i);
      i += 6;
      continue;
    }
    i++;
  }

  for (let idx = 0; idx < digestStarts.length; idx++) {
    const start = digestStarts[idx];
    if (start === undefined) continue;
    const end = digestStarts[idx + 1] ?? len;
    const segment = header
      .slice(start + 6, end)
      .trim()
      .replace(/,\s*$/, "");
    if (segment.length > 0) {
      results.push(segment);
    }
  }

  return results;
}

/**
 * Parses `key=value` / `key="quoted value"` pairs from a Digest challenge parameter list.
 */
function parseChallengeParams(paramString: string): Record<string, string> {
  const params: Record<string, string> = {};
  let i = 0;
  const len = paramString.length;

  while (i < len) {
    // Skip leading whitespace and commas
    while (i < len && (paramString[i] === " " || paramString[i] === "\t" || paramString[i] === ",")) {
      i++;
    }
    if (i >= len) break;

    // Read parameter name up to '=' or whitespace/comma
    const keyStart = i;
    while (
      i < len &&
      paramString[i] !== "=" &&
      paramString[i] !== "," &&
      paramString[i] !== " " &&
      paramString[i] !== "\t"
    ) {
      i++;
    }
    const key = paramString.slice(keyStart, i).trim().toLowerCase();

    // Skip whitespace before '='
    while (i < len && (paramString[i] === " " || paramString[i] === "\t")) {
      i++;
    }

    // If no '=' follows, this could be another auth scheme (e.g. ", Basic realm=...")
    if (i >= len || paramString[i] !== "=") {
      // Stop parsing this challenge when another auth scheme begins
      break;
    }
    i++; // consume '='

    // Skip whitespace after '='
    while (i < len && (paramString[i] === " " || paramString[i] === "\t")) {
      i++;
    }

    let value = "";
    if (i < len && paramString[i] === '"') {
      i++; // consume opening quote
      while (i < len) {
        const ch = paramString[i];
        if (ch === "\\" && i + 1 < len) {
          value += paramString[i + 1] ?? "";
          i += 2;
        } else if (ch === '"') {
          i++; // consume closing quote
          break;
        } else {
          value += ch ?? "";
          i++;
        }
      }
    } else {
      const valStart = i;
      while (i < len && paramString[i] !== ",") {
        i++;
      }
      value = paramString.slice(valStart, i).trim();
    }

    if (key.length > 0) {
      params[key] = value;
    }

    // Skip trailing comma
    while (i < len && (paramString[i] === " " || paramString[i] === "\t" || paramString[i] === ",")) {
      i++;
    }
  }

  return params;
}

function buildChallengeFromParams(
  rawParams: Record<string, string>,
): DigestChallenge {
  const nonce = rawParams["nonce"];
  if (!nonce) {
    throw new Error("Digest challenge is missing required 'nonce' parameter");
  }

  const realm = rawParams["realm"] ?? "";
  const algorithm = normalizeDigestAlgorithm(rawParams["algorithm"]);
  const qop = parseQopList(rawParams["qop"]);
  const stale =
    rawParams["stale"] !== undefined
      ? rawParams["stale"].toLowerCase() === "true"
      : undefined;
  const userhash =
    rawParams["userhash"] !== undefined
      ? rawParams["userhash"].toLowerCase() === "true"
      : undefined;

  return {
    realm,
    nonce,
    algorithm,
    ...(rawParams["domain"] !== undefined ? { domain: rawParams["domain"] } : {}),
    ...(rawParams["opaque"] !== undefined ? { opaque: rawParams["opaque"] } : {}),
    ...(stale !== undefined ? { stale } : {}),
    ...(qop !== undefined ? { qop } : {}),
    ...(rawParams["charset"] !== undefined ? { charset: rawParams["charset"] } : {}),
    ...(userhash !== undefined ? { userhash } : {}),
    rawParams,
  };
}

/**
 * Parses all Digest challenges from a `WWW-Authenticate` header.
 */
export function parseDigestChallenges(
  wwwAuthenticateHeader: string,
): DigestChallenge[] {
  const segments = extractDigestChallengeStrings(wwwAuthenticateHeader);
  if (segments.length === 0) {
    throw new Error(
      `WWW-Authenticate header does not contain a Digest challenge: "${wwwAuthenticateHeader}"`,
    );
  }
  return segments.map((seg) => buildChallengeFromParams(parseChallengeParams(seg)));
}

/**
 * Parses a `WWW-Authenticate: Digest ...` header into a structured `DigestChallenge`.
 * If multiple Digest challenges are advertised (RFC 7616 §3.7), prefers SHA-256 over MD5.
 */
export function parseDigestChallenge(
  wwwAuthenticateHeader: string,
): DigestChallenge {
  const challenges = parseDigestChallenges(wwwAuthenticateHeader);
  const sha256 = challenges.find(
    (c) => c.algorithm === "SHA-256" || c.algorithm === "SHA-256-sess",
  );
  const chosen = sha256 ?? challenges[0];
  if (!chosen) {
    throw new Error("Failed to parse Digest challenge");
  }
  return chosen;
}

function digestHash(
  algorithm: DigestAlgorithm,
  data: string | Uint8Array | Buffer,
): string {
  const hashName = algorithm.startsWith("SHA-256") ? "sha256" : "md5";
  const hasher = createHash(hashName);
  if (typeof data === "string") {
    hasher.update(data, "utf8");
  } else {
    hasher.update(data);
  }
  return hasher.digest("hex");
}

function formatNonceCount(nc?: number | string): string {
  if (nc === undefined) {
    return "00000001";
  }
  if (typeof nc === "number") {
    if (!Number.isInteger(nc) || nc < 1) {
      throw new RangeError(`Digest nonce count (nc) must be a positive integer (received ${nc})`);
    }
    return nc.toString(16).toLowerCase().padStart(8, "0");
  }
  const trimmed = nc.trim().toLowerCase();
  if (!/^[0-9a-f]{1,8}$/.test(trimmed)) {
    throw new Error(`Invalid Digest nonce count (nc): "${nc}"`);
  }
  return trimmed.padStart(8, "0");
}

function escapeQuotedString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Builds an RFC 7616 / RFC 2617 `Authorization: Digest ...` header value.
 * Supports MD5, MD5-sess, SHA-256, SHA-256-sess, qop=auth, qop=auth-int,
 * legacy no-qop challenges, opaque, and userhash.
 */
export function buildDigestAuthorization(
  challengeInput: DigestChallenge | string,
  credentials: DigestCredentials,
  method: string,
  uri: string,
  body?: string | Uint8Array | Buffer | null,
  nc?: number | string,
  cnonce?: string,
): string {
  const challenge =
    typeof challengeInput === "string"
      ? parseDigestChallenge(challengeInput)
      : challengeInput;

  const realm = challenge.realm || credentials.realm || "";
  const algorithm: DigestAlgorithm =
    credentials.algorithm ?? challenge.algorithm ?? "MD5";
  const isSess = algorithm.endsWith("-sess");
  const normalizedMethod = method.trim().toUpperCase();

  let selectedQop: DigestQop | undefined;
  if (challenge.qop && challenge.qop.length > 0) {
    if (credentials.qop && challenge.qop.includes(credentials.qop)) {
      selectedQop = credentials.qop;
    } else if (challenge.qop.includes("auth")) {
      selectedQop = "auth";
    } else {
      selectedQop = challenge.qop[0];
    }
  }

  const effectiveCnonce =
    selectedQop !== undefined || isSess
      ? cnonce ?? randomBytes(16).toString("hex")
      : undefined;

  const ncHex = selectedQop !== undefined ? formatNonceCount(nc) : undefined;

  // HA1
  const baseHa1 = digestHash(
    algorithm,
    `${credentials.username}:${realm}:${credentials.password}`,
  );
  const ha1 = isSess
    ? digestHash(algorithm, `${baseHa1}:${challenge.nonce}:${effectiveCnonce ?? ""}`)
    : baseHa1;

  // HA2
  let ha2: string;
  if (selectedQop === "auth-int") {
    const entityHash = digestHash(algorithm, body ?? "");
    ha2 = digestHash(algorithm, `${normalizedMethod}:${uri}:${entityHash}`);
  } else {
    ha2 = digestHash(algorithm, `${normalizedMethod}:${uri}`);
  }

  // Response digest
  const response =
    selectedQop !== undefined
      ? digestHash(
          algorithm,
          `${ha1}:${challenge.nonce}:${ncHex}:${effectiveCnonce}:${selectedQop}:${ha2}`,
        )
      : digestHash(algorithm, `${ha1}:${challenge.nonce}:${ha2}`);

  const usernameValue = challenge.userhash
    ? digestHash(algorithm, `${credentials.username}:${realm}`)
    : credentials.username;

  const parts: string[] = [
    `username="${escapeQuotedString(usernameValue)}"`,
    `realm="${escapeQuotedString(realm)}"`,
    `nonce="${escapeQuotedString(challenge.nonce)}"`,
    `uri="${escapeQuotedString(uri)}"`,
    `algorithm=${algorithm}`,
  ];

  if (selectedQop !== undefined && ncHex !== undefined && effectiveCnonce !== undefined) {
    parts.push(`qop=${selectedQop}`);
    parts.push(`nc=${ncHex}`);
    parts.push(`cnonce="${escapeQuotedString(effectiveCnonce)}"`);
  } else if (isSess && effectiveCnonce !== undefined) {
    parts.push(`cnonce="${escapeQuotedString(effectiveCnonce)}"`);
  }

  parts.push(`response="${response}"`);

  if (challenge.opaque !== undefined) {
    parts.push(`opaque="${escapeQuotedString(challenge.opaque)}"`);
  }

  if (challenge.userhash) {
    parts.push("userhash=true");
  }

  return `Digest ${parts.join(", ")}`;
}
