import { MAX_VARIABLE_RECURSION_DEPTH, SCHEMA_VERSION } from "../../shared/constants";
import {
  createEnvironmentVariable,
  generateId,
  type Environment,
  type EnvironmentKind,
} from "../../shared/models";

export interface DotEnvEntry {
  name: string;
  rawValue: string;
  value: string;
  quoted: "none" | "single" | "double" | "backtick";
}

export interface DotEnvParseResult {
  values: Record<string, string>;
  entries: DotEnvEntry[];
  warnings: string[];
}

export interface DotEnvImportOptions {
  kind?: EnvironmentKind;
  sortOrder?: number;
  externalEnv?: Record<string, string | undefined>;
}

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function stripUnquotedInlineComment(raw: string): string {
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (ch === "#") {
      if (i === 0) {
        return "";
      }
      const prev = raw[i - 1] ?? "";
      if (prev === " " || prev === "\t") {
        return raw.slice(0, i).trimEnd();
      }
    }
  }
  return raw.trimEnd();
}

function unescapeDoubleQuotedDotEnv(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i] ?? "";
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1] ?? "";
      switch (next) {
        case "n":
          out += "\n";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "$":
          // Keep sentinel so expansion knows `$` was escaped
          out += "\\$";
          i += 2;
          break;
        default:
          out += "\\" + next;
          i += 2;
          break;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function parseRawEntries(content: string): { entries: DotEnvEntry[]; warnings: string[] } {
  const cleaned = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = cleaned.length;
  let i = 0;

  const entries: DotEnvEntry[] = [];
  const warnings: string[] = [];

  while (i < len) {
    // Skip leading blank lines and whitespace
    while (i < len && (cleaned[i] === " " || cleaned[i] === "\t" || cleaned[i] === "\n")) {
      i++;
    }
    if (i >= len) break;

    // Skip comment lines
    if (cleaned[i] === "#") {
      while (i < len && cleaned[i] !== "\n") {
        i++;
      }
      continue;
    }

    // Optional `export ` prefix
    const lineStart = i;
    if (
      cleaned.slice(i, i + 6) === "export" &&
      (cleaned[i + 6] === " " || cleaned[i + 6] === "\t")
    ) {
      i += 6;
      while (i < len && (cleaned[i] === " " || cleaned[i] === "\t")) {
        i++;
      }
    }

    // Read key until `=` or `\n`
    const keyStart = i;
    while (i < len && cleaned[i] !== "=" && cleaned[i] !== "\n") {
      i++;
    }

    if (i >= len || cleaned[i] === "\n") {
      const badLine = cleaned.slice(lineStart, i).trim();
      if (badLine) {
        warnings.push(`Skipped line without '=': ${badLine}`);
      }
      i++;
      continue;
    }

    const name = cleaned.slice(keyStart, i).trim();
    i++; // consume `=`

    if (!KEY_PATTERN.test(name)) {
      warnings.push(`Skipped invalid variable name: "${name}"`);
      while (i < len && cleaned[i] !== "\n") {
        i++;
      }
      continue;
    }

    // Skip horizontal whitespace after `=`
    while (i < len && (cleaned[i] === " " || cleaned[i] === "\t")) {
      i++;
    }

    let rawValue = "";
    let quoted: DotEnvEntry["quoted"] = "none";

    const quoteChar = cleaned[i];
    if (quoteChar === "'" || quoteChar === '"' || quoteChar === "`") {
      quoted = quoteChar === "'" ? "single" : quoteChar === '"' ? "double" : "backtick";
      i++; // consume opening quote
      let buf = "";
      let closed = false;

      while (i < len) {
        const ch = cleaned[i] ?? "";
        if (quoteChar === '"' && ch === "\\" && i + 1 < len) {
          buf += ch + (cleaned[i + 1] ?? "");
          i += 2;
          continue;
        }
        if (ch === quoteChar) {
          i++; // consume closing quote
          closed = true;
          break;
        }
        buf += ch;
        i++;
      }

      if (!closed) {
        warnings.push(`Unterminated quoted value for variable "${name}"`);
      }

      // Advance to end of line (skipping optional trailing spaces/comment)
      while (i < len && cleaned[i] !== "\n") {
        i++;
      }

      rawValue = quoted === "double" ? unescapeDoubleQuotedDotEnv(buf) : buf;
    } else {
      const valStart = i;
      while (i < len && cleaned[i] !== "\n") {
        i++;
      }
      const lineVal = cleaned.slice(valStart, i);
      rawValue = stripUnquotedInlineComment(lineVal).trim();
    }

    entries.push({
      name,
      rawValue,
      value: rawValue,
      quoted,
    });
  }

  return { entries, warnings };
}

/**
 * Expands `${VAR}`, `${VAR:-default}`, `${VAR-default}`, and `$VAR` references
 * with cycle detection and max recursion depth safety.
 */
function expandValue(
  keyName: string,
  rawMap: Map<string, DotEnvEntry>,
  resolvedCache: Map<string, string>,
  visiting: Set<string>,
  depth: number,
  warnings: string[],
  externalEnv?: Record<string, string | undefined>,
): string {
  const cached = resolvedCache.get(keyName);
  if (cached !== undefined) {
    return cached;
  }

  const entry = rawMap.get(keyName);
  if (!entry) {
    return externalEnv?.[keyName] ?? "";
  }

  // Single-quoted values are strictly literal (no interpolation)
  if (entry.quoted === "single") {
    resolvedCache.set(keyName, entry.rawValue);
    return entry.rawValue;
  }

  if (depth > MAX_VARIABLE_RECURSION_DEPTH) {
    warnings.push(`Maximum expansion depth exceeded for "${keyName}"`);
    return entry.rawValue;
  }

  visiting.add(keyName);
  const expanded = expandTemplateString(
    entry.rawValue,
    rawMap,
    resolvedCache,
    visiting,
    depth,
    warnings,
    externalEnv,
  );
  visiting.delete(keyName);

  resolvedCache.set(keyName, expanded);
  return expanded;
}

function expandTemplateString(
  text: string,
  rawMap: Map<string, DotEnvEntry>,
  resolvedCache: Map<string, string>,
  visiting: Set<string>,
  depth: number,
  warnings: string[],
  externalEnv?: Record<string, string | undefined>,
): string {
  let out = "";
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i] ?? "";

    // Escaped dollar `\$`
    if (ch === "\\" && text[i + 1] === "$") {
      out += "$";
      i += 2;
      continue;
    }

    if (ch === "$") {
      const next = text[i + 1] ?? "";
      if (next === "{") {
        // Find matching closing `}` supporting simple nested `${...}` in defaults
        let braceDepth = 1;
        let j = i + 2;
        while (j < len && braceDepth > 0) {
          if (text[j] === "\\" && j + 1 < len) {
            j += 2;
            continue;
          }
          if (text[j] === "$" && text[j + 1] === "{") {
            braceDepth++;
            j += 2;
            continue;
          }
          if (text[j] === "}") {
            braceDepth--;
            if (braceDepth === 0) break;
          }
          j++;
        }

        if (braceDepth === 0) {
          const expr = text.slice(i + 2, j);
          const originalToken = text.slice(i, j + 1);
          out += resolveBraceExpression(
            expr,
            originalToken,
            rawMap,
            resolvedCache,
            visiting,
            depth,
            warnings,
            externalEnv,
          );
          i = j + 1;
          continue;
        }
      } else if (/[A-Za-z_]/.test(next)) {
        let j = i + 1;
        while (j < len && /[A-Za-z0-9_]/.test(text[j] ?? "")) {
          j++;
        }
        const varName = text.slice(i + 1, j);
        const originalToken = text.slice(i, j);
        out += resolveVariableRef(
          varName,
          originalToken,
          undefined,
          false,
          rawMap,
          resolvedCache,
          visiting,
          depth,
          warnings,
          externalEnv,
        );
        i = j;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

function resolveBraceExpression(
  expr: string,
  originalToken: string,
  rawMap: Map<string, DotEnvEntry>,
  resolvedCache: Map<string, string>,
  visiting: Set<string>,
  depth: number,
  warnings: string[],
  externalEnv?: Record<string, string | undefined>,
): string {
  // A defined hyphenated name (`API-KEY`) wins over `-` fallback syntax.
  const defined =
    KEY_PATTERN.test(expr) &&
    (rawMap.has(expr) || (externalEnv !== undefined && externalEnv[expr] !== undefined));
  if (defined) {
    return resolveVariableRef(
      expr,
      originalToken,
      undefined,
      false,
      rawMap,
      resolvedCache,
      visiting,
      depth,
      warnings,
      externalEnv,
    );
  }

  // `:-` before bare `-`, and the name before the operator may itself contain `-`.
  const colonDashIdx = expr.indexOf(":-");
  if (colonDashIdx !== -1 && KEY_PATTERN.test(expr.slice(0, colonDashIdx))) {
    return resolveVariableRef(
      expr.slice(0, colonDashIdx),
      originalToken,
      expr.slice(colonDashIdx + 2),
      true,
      rawMap,
      resolvedCache,
      visiting,
      depth,
      warnings,
      externalEnv,
    );
  }

  const dashIdx = expr.indexOf("-");
  if (dashIdx > 0 && KEY_PATTERN.test(expr.slice(0, dashIdx))) {
    return resolveVariableRef(
      expr.slice(0, dashIdx),
      originalToken,
      expr.slice(dashIdx + 1),
      false,
      rawMap,
      resolvedCache,
      visiting,
      depth,
      warnings,
      externalEnv,
    );
  }

  if (!KEY_PATTERN.test(expr)) {
    return originalToken;
  }

  return resolveVariableRef(
    expr,
    originalToken,
    undefined,
    false,
    rawMap,
    resolvedCache,
    visiting,
    depth,
    warnings,
    externalEnv,
  );
}

function resolveVariableRef(
  varName: string,
  originalToken: string,
  fallback: string | undefined,
  useFallbackOnEmpty: boolean,
  rawMap: Map<string, DotEnvEntry>,
  resolvedCache: Map<string, string>,
  visiting: Set<string>,
  depth: number,
  warnings: string[],
  externalEnv?: Record<string, string | undefined>,
): string {
  if (visiting.has(varName)) {
    // `${VAR:-default}` while VAR is still being defined is a default, not a cycle.
    if (fallback !== undefined) {
      return expandTemplateString(
        fallback,
        rawMap,
        resolvedCache,
        visiting,
        depth + 1,
        warnings,
        externalEnv,
      );
    }
    warnings.push(`Circular variable reference detected involving "${varName}"`);
    return originalToken;
  }

  const hasLocal = rawMap.has(varName);
  const hasExternal = externalEnv !== undefined && externalEnv[varName] !== undefined;

  if (hasLocal) {
    const val = expandValue(
      varName,
      rawMap,
      resolvedCache,
      visiting,
      depth + 1,
      warnings,
      externalEnv,
    );
    if (useFallbackOnEmpty && val === "" && fallback !== undefined) {
      return expandTemplateString(
        fallback,
        rawMap,
        resolvedCache,
        visiting,
        depth + 1,
        warnings,
        externalEnv,
      );
    }
    return val;
  }

  if (hasExternal) {
    const extVal = externalEnv?.[varName] ?? "";
    if (useFallbackOnEmpty && extVal === "" && fallback !== undefined) {
      return expandTemplateString(
        fallback,
        rawMap,
        resolvedCache,
        visiting,
        depth + 1,
        warnings,
        externalEnv,
      );
    }
    return extVal;
  }

  if (fallback !== undefined) {
    return expandTemplateString(
      fallback,
      rawMap,
      resolvedCache,
      visiting,
      depth + 1,
      warnings,
      externalEnv,
    );
  }

  return "";
}

/**
 * Parses `.env` content with full metadata, preserving order, quoted multiline strings,
 * `export ` prefixes, comments, and cycle-safe nested `${VAR}` expansion.
 */
export function parseDotEnvDetailed(
  content: string,
  externalEnv?: Record<string, string | undefined>,
): DotEnvParseResult {
  const { entries, warnings } = parseRawEntries(content);

  // Deduplicate keeping last definition (standard dotenv precedence) while preserving final order
  const rawMap = new Map<string, DotEnvEntry>();
  const orderedNames: string[] = [];
  for (const entry of entries) {
    if (!rawMap.has(entry.name)) {
      orderedNames.push(entry.name);
    }
    rawMap.set(entry.name, entry);
  }

  const resolvedCache = new Map<string, string>();
  const values: Record<string, string> = {};
  const finalEntries: DotEnvEntry[] = [];

  for (const name of orderedNames) {
    const entry = rawMap.get(name);
    if (!entry) continue;
    const expanded = expandValue(
      name,
      rawMap,
      resolvedCache,
      new Set<string>(),
      0,
      warnings,
      externalEnv,
    );
    values[name] = expanded;
    finalEntries.push({
      ...entry,
      value: expanded,
    });
  }

  return { values, entries: finalEntries, warnings };
}

/**
 * Parses `.env` content into a key-value Record<string, string>.
 */
export function parseDotEnv(
  content: string,
  externalEnv?: Record<string, string | undefined>,
): Record<string, string> {
  return parseDotEnvDetailed(content, externalEnv).values;
}

/**
 * Imports `.env` content into a Tupã HTTP `Environment` object, optionally recording
 * `linkedEnvFilePath` for live `.env` file linking.
 */
export function importDotEnvToEnvironment(
  content: string,
  name: string,
  filePath?: string,
  options: DotEnvImportOptions = {},
): Environment {
  const { entries } = parseDotEnvDetailed(content, options.externalEnv);
  const now = new Date().toISOString();

  return {
    schemaVersion: SCHEMA_VERSION,
    id: generateId(),
    name: name.trim() || "Imported .env",
    kind: options.kind ?? "named",
    sortOrder: options.sortOrder ?? 0,
    ...(filePath ? { linkedEnvFilePath: filePath } : {}),
    variables: entries.map((entry) =>
      createEnvironmentVariable(entry.name, entry.value, true, false),
    ),
    createdAt: now,
    updatedAt: now,
  };
}
