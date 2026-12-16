import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface FilterContext {
  resolveVar: (name: string) => string | undefined;
  workspaceRoot?: string;
}

/**
 * Splits a template expression on unquoted `|` characters so strings like
 * `{{val | replace '|' '-' | btoa}}` split cleanly into segments.
 */
export function splitPipeSegments(expr: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inQuote: "'" | '"' | null = null;
  let parenDepth = 0;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i] ?? "";
    if (inQuote) {
      current += ch;
      if (ch === "\\" && i + 1 < expr.length) {
        current += expr[i + 1] ?? "";
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }

    if (ch === "'" || ch === '"') {
      inQuote = ch;
      current += ch;
      continue;
    }

    if (ch === "(") {
      parenDepth++;
      current += ch;
      continue;
    }

    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }

    if (ch === "|" && parenDepth === 0) {
      segments.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }

  segments.push(current.trim());
  return segments;
}

interface ParsedFilterCall {
  name: string;
  args: string[];
}

function parseFilterCall(segment: string, ctx: FilterContext): ParsedFilterCall {
  const trimmed = segment.trim();
  // Match either `name(arg1, arg2)` or `name arg1 arg2`
  const parenMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\((.*)\)$/);
  let name: string;
  let rawArgs: string;

  if (parenMatch && parenMatch[1]) {
    name = parenMatch[1];
    rawArgs = (parenMatch[2] ?? "").trim();
  } else {
    const spaceIdx = trimmed.search(/\s/);
    if (spaceIdx === -1) {
      return { name: trimmed, args: [] };
    }
    name = trimmed.slice(0, spaceIdx).trim();
    rawArgs = trimmed.slice(spaceIdx + 1).trim();
  }

  const args: string[] = [];
  let i = 0;
  const len = rawArgs.length;
  while (i < len) {
    while (i < len && (/\s/.test(rawArgs[i] ?? "") || rawArgs[i] === ",")) i++;
    if (i >= len) break;
    const ch = rawArgs[i] ?? "";
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let val = "";
      while (i < len) {
        const c = rawArgs[i] ?? "";
        if (c === "\\" && i + 1 < len) {
          val += rawArgs[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        val += c;
        i++;
      }
      args.push(val);
    } else {
      let token = "";
      while (i < len && !/\s|,/.test(rawArgs[i] ?? "")) {
        token += rawArgs[i] ?? "";
        i++;
      }
      if (token) {
        // Resolve variable reference if argument isn't a number/boolean literal
        if (!/^-?\d+(\.\d+)?$/.test(token) && token !== "true" && token !== "false") {
          const resolved = ctx.resolveVar(token);
          args.push(resolved !== undefined ? resolved : token);
        } else {
          args.push(token);
        }
      }
    }
  }

  return { name, args };
}

function getPropertyByPath(obj: unknown, propPath: string): unknown {
  if (obj === null || obj === undefined) return undefined;
  const normalized = propPath.replace(/^\$\.?/, "");
  const tokens: string[] = [];
  const regex = /([^.[\]]+)|\[([^\]]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(normalized)) !== null) {
    if (m[1]) tokens.push(m[1]);
    else if (m[2]) tokens.push(m[2].replace(/^['"]|['"]$/g, ""));
  }
  let cur: unknown = obj;
  for (const tok of tokens) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^-?\d+$/.test(tok)) {
      const idx = Number.parseInt(tok, 10);
      cur = cur[idx < 0 ? cur.length + idx : idx];
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[tok];
    } else {
      return undefined;
    }
  }
  return cur;
}

function toStringValue(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
}

function ensureArray(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed: unknown = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through
    }
  }
  return [];
}

function applySingleFilter(current: unknown, call: ParsedFilterCall, ctx: FilterContext): unknown {
  const { name, args } = call;
  const str = toStringValue(current);

  switch (name) {
    // ---- String filters ----
    case "lower":
      return str.toLowerCase();
    case "upper":
      return str.toUpperCase();
    case "trim":
      return str.trim();
    case "removeSpaces":
      return str.replace(/\s+/g, "");
    case "removeQuotes":
      return str.replace(/^["']|["']$/g, "");
    case "replace": {
      const search = args[0] ?? "";
      const repl = args[1] ?? "";
      if (!search) return str;
      return str.split(search).join(repl);
    }
    case "substring": {
      const start = Number.parseInt(args[0] ?? "0", 10) || 0;
      const end = args[1] !== undefined ? Number.parseInt(args[1], 10) : undefined;
      return end !== undefined && !Number.isNaN(end)
        ? str.substring(start, end)
        : str.substring(start);
    }
    case "slice": {
      const start = Number.parseInt(args[0] ?? "0", 10) || 0;
      const end = args[1] !== undefined ? Number.parseInt(args[1], 10) : undefined;
      if (Array.isArray(current)) {
        return end !== undefined && !Number.isNaN(end)
          ? current.slice(start, end)
          : current.slice(start);
      }
      return end !== undefined && !Number.isNaN(end) ? str.slice(start, end) : str.slice(start);
    }
    case "split": {
      const sep = args[0] ?? ",";
      return str.split(sep);
    }
    case "join": {
      const sep = args[0] ?? ",";
      const arr = ensureArray(current);
      return arr.map(toStringValue).join(sep);
    }
    case "format": {
      const template = args[0] ?? "%s";
      return template.includes("%s")
        ? template.replace(/%s/g, str)
        : template.replace(/\{0\}/g, str);
    }

    // ---- Encoding & Crypto ----
    case "btoa":
      return Buffer.from(str, "utf8").toString("base64");
    case "atob":
      return Buffer.from(str, "base64").toString("utf8");
    case "urlEncode":
      return encodeURIComponent(str);
    case "urlDecode":
      try {
        return decodeURIComponent(str.replace(/\+/g, " "));
      } catch {
        return str;
      }
    case "hash": {
      const algo = (args[0] ?? "sha256").toLowerCase();
      const allowed = new Set(["md5", "sha1", "sha256", "sha512"]);
      const safeAlgo = allowed.has(algo) ? algo : "sha256";
      return crypto.createHash(safeAlgo).update(str, "utf8").digest("hex");
    }
    case "hmac": {
      const algo = (args[0] ?? "sha256").toLowerCase();
      const key = args[1] ?? "";
      const allowed = new Set(["md5", "sha1", "sha256", "sha512"]);
      const safeAlgo = allowed.has(algo) ? algo : "sha256";
      return crypto.createHmac(safeAlgo, key).update(str, "utf8").digest("hex");
    }

    // ---- Data & Collections ----
    case "parseJson":
      return JSON.parse(str);
    case "stringify":
      return typeof current === "string" ? JSON.stringify(current) : JSON.stringify(current);
    case "prop": {
      const pathArg = args[0] ?? "";
      const obj =
        typeof current === "string"
          ? (() => {
              try {
                return JSON.parse(current) as unknown;
              } catch {
                return current;
              }
            })()
          : current;
      return getPropertyByPath(obj, pathArg);
    }
    case "first": {
      const arr = ensureArray(current);
      return arr[0];
    }
    case "last": {
      const arr = ensureArray(current);
      return arr[arr.length - 1];
    }
    case "at": {
      const idx = Number.parseInt(args[0] ?? "0", 10) || 0;
      const arr = ensureArray(current);
      const resolved = idx < 0 ? arr.length + idx : idx;
      return arr[resolved];
    }
    case "length": {
      if (Array.isArray(current)) return current.length;
      if (typeof current === "string") return current.length;
      if (current && typeof current === "object") {
        return Object.keys(current as Record<string, unknown>).length;
      }
      return 0;
    }
    case "unique": {
      const arr = ensureArray(current);
      const seen = new Set<string>();
      return arr.filter((item) => {
        const key = JSON.stringify(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    case "map": {
      const propArg = args[0] ?? "";
      const arr = ensureArray(current);
      return propArg ? arr.map((item) => getPropertyByPath(item, propArg)) : arr;
    }
    case "filter": {
      const exprArg = args[0] ?? "";
      const arr = ensureArray(current);
      const eqIdx = exprArg.indexOf("=");
      if (eqIdx === -1) {
        return arr.filter((item) => Boolean(getPropertyByPath(item, exprArg)));
      }
      const field = exprArg.slice(0, eqIdx).trim();
      const expected = exprArg.slice(eqIdx + 1).trim();
      return arr.filter((item) => toStringValue(getPropertyByPath(item, field)) === expected);
    }

    // ---- Numeric ----
    case "abs":
      return Math.abs(Number(current));
    case "add":
      return Number(current) + Number(args[0] ?? 0);
    case "subtract":
      return Number(current) - Number(args[0] ?? 0);
    case "multiply":
      return Number(current) * Number(args[0] ?? 1);

    // ---- Files ----
    case "readFile": {
      const rawFilePath = str.trim();
      if (!rawFilePath) return "";
      const resolved =
        path.isAbsolute(rawFilePath) || !ctx.workspaceRoot
          ? rawFilePath
          : path.resolve(ctx.workspaceRoot, rawFilePath);
      const encoding = (args[0] ?? "utf8").toLowerCase();
      const bytes = fs.readFileSync(resolved);
      if (encoding === "base64") return bytes.toString("base64");
      if (encoding === "hex") return bytes.toString("hex");
      return bytes.toString("utf8");
    }

    default:
      throw new Error(`Unknown variable pipe filter: "${name}"`);
  }
}

export function applyPipeFilters(
  initialValue: unknown,
  filterSegments: string[],
  ctx: FilterContext,
): string {
  let current: unknown = initialValue;
  for (const segment of filterSegments) {
    if (!segment) continue;
    const call = parseFilterCall(segment, ctx);
    current = applySingleFilter(current, call, ctx);
  }
  return toStringValue(current);
}
