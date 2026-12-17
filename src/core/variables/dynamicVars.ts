import * as crypto from "node:crypto";

export interface DynamicVarContext {
  requestName?: string;
  collectionName?: string;
  now?: Date;
  processEnv?: Record<string, string | undefined>;
  workspaceRoot?: string;
}

const ALPHANUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const FIRST_NAMES = [
  "Ana", "Bruno", "Camila", "Daniel", "Elena", "Felipe", "Gabriela", "Henrique",
  "Isabel", "Lucas", "Marina", "Mateus", "Nadia", "Rafael", "Sofia", "Thiago",
];

const LAST_NAMES = [
  "Almeida", "Barbosa", "Carvalho", "Costa", "Ferreira", "Gomes", "Lima", "Martins",
  "Mendes", "Oliveira", "Pereira", "Ribeiro", "Rocha", "Santos", "Silva", "Souza",
];

function parseEnumArgs(input: string): string[] {
  const result: string[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    while (i < len && /\s/.test(input[i] ?? "")) i++;
    if (i >= len) break;
    const ch = input[i] ?? "";
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let token = "";
      while (i < len) {
        const c = input[i] ?? "";
        if (c === "\\" && i + 1 < len) {
          token += input[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        token += c;
        i++;
      }
      result.push(token);
    } else {
      let token = "";
      while (i < len && !/\s|,/.test(input[i] ?? "")) {
        token += input[i] ?? "";
        i++;
      }
      if (token) result.push(token);
      if (input[i] === ",") i++;
    }
  }
  return result;
}

function applyDateOffset(base: Date, offsetExpr: string): Date {
  const result = new Date(base.getTime());
  const matches = offsetExpr.matchAll(/([+-]?\d+)\s*(year|yr|y|mon|month|day|d|hour|hr|h|min|m|sec|s)\b/gi);
  for (const match of matches) {
    const amount = Number.parseInt(match[1] ?? "0", 10);
    const unit = (match[2] ?? "").toLowerCase();
    if (Number.isNaN(amount)) continue;
    switch (unit) {
      case "y":
      case "yr":
      case "year":
        result.setUTCFullYear(result.getUTCFullYear() + amount);
        break;
      case "mon":
      case "month":
        result.setUTCMonth(result.getUTCMonth() + amount);
        break;
      case "d":
      case "day":
        result.setUTCDate(result.getUTCDate() + amount);
        break;
      case "h":
      case "hr":
      case "hour":
        result.setUTCHours(result.getUTCHours() + amount);
        break;
      case "m":
      case "min":
        result.setUTCMinutes(result.getUTCMinutes() + amount);
        break;
      case "s":
      case "sec":
        result.setUTCSeconds(result.getUTCSeconds() + amount);
        break;
    }
  }
  return result;
}

function pad(n: number, len = 2): string {
  return String(n).padStart(len, "0");
}

function formatUtcDate(date: Date, pattern: string): string {
  return pattern
    .replace(/YYYY/g, String(date.getUTCFullYear()))
    .replace(/YY/g, String(date.getUTCFullYear()).slice(-2))
    .replace(/MM/g, pad(date.getUTCMonth() + 1))
    .replace(/DD/g, pad(date.getUTCDate()))
    .replace(/HH/g, pad(date.getUTCHours()))
    .replace(/mm/g, pad(date.getUTCMinutes()))
    .replace(/ss/g, pad(date.getUTCSeconds()))
    .replace(/SSS/g, pad(date.getUTCMilliseconds(), 3));
}

function randomAlphanumeric(length: number): string {
  const safeLen = Math.max(0, Math.min(length, 4096));
  const bytes = crypto.randomBytes(safeLen);
  let out = "";
  for (let i = 0; i < safeLen; i++) {
    const b = bytes[i] ?? 0;
    out += ALPHANUM[b % ALPHANUM.length] ?? "a";
  }
  return out;
}

const CRYPTO_RANDOM_SPAN = 2 ** 48 - 1;

function randomIntInclusive(min: number, max: number): number {
  const low = Math.ceil(Math.min(min, max));
  const high = Math.floor(Math.max(min, max));
  if (!Number.isFinite(low) || !Number.isFinite(high)) return 0;
  // crypto.randomInt throws when the span exceeds 2**48 - 1.
  if (high - low > CRYPTO_RANDOM_SPAN) {
    return low + Math.floor(Math.random() * (high - low + 1));
  }
  return crypto.randomInt(low, high + 1);
}

/**
 * Evaluates a dynamic variable expression (without surrounding `{{` `}}`).
 * Returns `undefined` if the expression is not a recognized `$` dynamic variable.
 */
export function evaluateDynamicVariable(
  rawExpr: string,
  ctx: DynamicVarContext = {},
): string | undefined {
  const expr = rawExpr.trim();
  if (!expr.startsWith("$")) {
    return undefined;
  }

  const now = ctx.now ?? new Date();
  const env = ctx.processEnv ?? process.env;

  if (expr === "$uuid" || expr === "$guid") {
    return crypto.randomUUID();
  }

  if (expr === "$timestamp") {
    return String(Math.floor(now.getTime() / 1000));
  }

  if (expr === "$timestampMs") {
    return String(now.getTime());
  }

  if (expr === "$isoDate" || expr.startsWith("$isoDate ")) {
    const offset = expr.slice("$isoDate".length).trim();
    const target = offset ? applyDateOffset(now, offset) : now;
    return target.toISOString();
  }

  if (expr === "$date" || expr.startsWith("$date ")) {
    const rest = expr.slice("$date".length).trim();
    let format = "YYYY-MM-DD";
    let offset = "";

    const quotedMatch = rest.match(/^(['"])(.*?)\1(?:\s+(.*))?$/);
    if (quotedMatch) {
      format = quotedMatch[2] || format;
      offset = (quotedMatch[3] ?? "").trim();
    } else if (rest) {
      const parts = rest.split(/\s+/);
      format = parts[0] || format;
      offset = parts.slice(1).join(" ");
    }
    const target = offset ? applyDateOffset(now, offset) : now;
    return formatUtcDate(target, format);
  }

  if (expr === "$randomInt" || expr.startsWith("$randomInt ")) {
    const rest = expr.slice("$randomInt".length).trim();
    if (!rest) {
      return String(randomIntInclusive(0, 1000));
    }
    const parts = rest.split(/\s+/);
    if (parts.length === 1) {
      const max = Number.parseInt(parts[0] ?? "1000", 10);
      return String(randomIntInclusive(0, Number.isNaN(max) ? 1000 : max));
    }
    const min = Number.parseInt(parts[0] ?? "0", 10);
    const max = Number.parseInt(parts[1] ?? "1000", 10);
    return String(
      randomIntInclusive(
        Number.isNaN(min) ? 0 : min,
        Number.isNaN(max) ? 1000 : max,
      ),
    );
  }

  if (expr === "$randomString" || expr.startsWith("$randomString ")) {
    const rest = expr.slice("$randomString".length).trim();
    const len = rest ? Number.parseInt(rest, 10) : 16;
    return randomAlphanumeric(Number.isNaN(len) ? 16 : len);
  }

  if (expr === "$randomEmail") {
    const user = randomAlphanumeric(8).toLowerCase();
    const domain = randomAlphanumeric(6).toLowerCase();
    return `user.${user}@${domain}.example.com`;
  }

  if (expr === "$randomName") {
    const first = FIRST_NAMES[crypto.randomInt(0, FIRST_NAMES.length)] ?? "Ana";
    const last = LAST_NAMES[crypto.randomInt(0, LAST_NAMES.length)] ?? "Silva";
    return `${first} ${last}`;
  }

  if (expr === "$randomBool") {
    return crypto.randomInt(0, 2) === 1 ? "true" : "false";
  }

  if (expr.startsWith("$randomEnum")) {
    let rest = expr.slice("$randomEnum".length).trim();
    if (rest.startsWith("(") && rest.endsWith(")")) {
      rest = rest.slice(1, -1).trim();
    }
    const choices = parseEnumArgs(rest);
    if (choices.length === 0) return "";
    return choices[crypto.randomInt(0, choices.length)] ?? "";
  }

  if (expr.startsWith("$env.")) {
    const varName = expr.slice("$env.".length).trim();
    if (!varName) return undefined;
    const val = env[varName];
    return val !== undefined ? val : undefined;
  }

  if (expr === "$requestName") {
    return ctx.requestName ?? "";
  }

  if (expr === "$collectionName") {
    return ctx.collectionName ?? "";
  }

  return undefined;
}
