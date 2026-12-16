import { stripJsonComments, stripTrailingCommas } from "./body";

export class GraphqlPayloadError extends Error {
  readonly code: string;

  constructor(message: string, code = "ERR_GRAPHQL_PAYLOAD") {
    super(message);
    this.name = "GraphqlPayloadError";
    this.code = code;
  }
}

type GqlTokenKind =
  | "blockString"
  | "string"
  | "template"
  | "comment"
  | "spread"
  | "punctuator"
  | "comma"
  | "name"
  | "number";

interface GqlToken {
  kind: GqlTokenKind;
  value: string;
  line: number;
}

const SINGLE_CHAR_PUNCTUATORS = new Set([
  "{",
  "}",
  "(",
  ")",
  "[",
  "]",
  ":",
  "=",
  "!",
  "@",
  "$",
  "&",
  "|",
]);

const TOP_LEVEL_KEYWORDS = new Set([
  "query",
  "mutation",
  "subscription",
  "fragment",
  "type",
  "interface",
  "union",
  "enum",
  "input",
  "scalar",
  "directive",
  "schema",
  "extend",
]);

function tokenizeGraphql(source: string): GqlToken[] {
  const tokens: GqlToken[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  while (i < len) {
    const ch = source[i] ?? "";

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\uFEFF") {
      i++;
      continue;
    }
    if (ch === "\r") {
      if (source[i + 1] === "\n") {
        i += 2;
      } else {
        i++;
      }
      line++;
      continue;
    }
    if (ch === "\n") {
      i++;
      line++;
      continue;
    }

    // Comment (# ... until end of line)
    if (ch === "#") {
      const start = i;
      const tokenLine = line;
      while (i < len && source[i] !== "\n" && source[i] !== "\r") {
        i++;
      }
      tokens.push({
        kind: "comment",
        value: source.slice(start, i).trimEnd(),
        line: tokenLine,
      });
      continue;
    }

    // Template variable placeholder {{...}} (preserved atomically)
    if (ch === "{" && source[i + 1] === "{") {
      const closeIdx = source.indexOf("}}", i + 2);
      if (closeIdx !== -1) {
        const raw = source.slice(i, closeIdx + 2);
        const tokenLine = line;
        for (let k = 0; k < raw.length; k++) {
          if (raw[k] === "\n") line++;
        }
        tokens.push({ kind: "template", value: raw, line: tokenLine });
        i = closeIdx + 2;
        continue;
      }
    }

    // Block string """..."""
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      const start = i;
      const tokenLine = line;
      i += 3;
      while (i < len) {
        const c = source[i] ?? "";
        if (c === "\\" && source[i + 1] === '"' && source[i + 2] === '"' && source[i + 3] === '"') {
          i += 4;
          continue;
        }
        if (c === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3;
          break;
        }
        if (c === "\r") {
          if (source[i + 1] === "\n") i += 2;
          else i++;
          line++;
          continue;
        }
        if (c === "\n") {
          line++;
        }
        i++;
      }
      tokens.push({ kind: "blockString", value: source.slice(start, i), line: tokenLine });
      continue;
    }

    // Single-line string "..."
    if (ch === '"') {
      const start = i;
      const tokenLine = line;
      i++;
      while (i < len) {
        const c = source[i] ?? "";
        if (c === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          break;
        }
        if (c === "\n" || c === "\r") {
          break;
        }
        i++;
      }
      tokens.push({ kind: "string", value: source.slice(start, i), line: tokenLine });
      continue;
    }

    // Spread ...
    if (ch === "." && source[i + 1] === "." && source[i + 2] === ".") {
      tokens.push({ kind: "spread", value: "...", line });
      i += 3;
      continue;
    }

    // Comma
    if (ch === ",") {
      tokens.push({ kind: "comma", value: ",", line });
      i++;
      continue;
    }

    // Single-char punctuators
    if (SINGLE_CHAR_PUNCTUATORS.has(ch)) {
      tokens.push({ kind: "punctuator", value: ch, line });
      i++;
      continue;
    }

    // Numbers: -?digits(.digits)?([eE][+-]?digits)?
    if (
      (ch >= "0" && ch <= "9") ||
      (ch === "-" && i + 1 < len && (source[i + 1] ?? "") >= "0" && (source[i + 1] ?? "") <= "9")
    ) {
      const start = i;
      if (ch === "-") i++;
      while (i < len && (source[i] ?? "") >= "0" && (source[i] ?? "") <= "9") {
        i++;
      }
      if (source[i] === "." && (source[i + 1] ?? "") >= "0" && (source[i + 1] ?? "") <= "9") {
        i++;
        while (i < len && (source[i] ?? "") >= "0" && (source[i] ?? "") <= "9") {
          i++;
        }
      }
      if (source[i] === "e" || source[i] === "E") {
        i++;
        if (source[i] === "+" || source[i] === "-") i++;
        while (i < len && (source[i] ?? "") >= "0" && (source[i] ?? "") <= "9") {
          i++;
        }
      }
      tokens.push({ kind: "number", value: source.slice(start, i), line });
      continue;
    }

    // Names / identifiers
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[A-Za-z0-9_]/.test(source[i] ?? "")) {
        i++;
      }
      tokens.push({ kind: "name", value: source.slice(start, i), line });
      continue;
    }

    // Fallback: preserve any unrecognized character verbatim as name token
    tokens.push({ kind: "name", value: ch, line });
    i++;
  }

  return tokens;
}

function isValueToken(tok: GqlToken | undefined): boolean {
  if (!tok) return false;
  return (
    tok.kind === "name" ||
    tok.kind === "number" ||
    tok.kind === "string" ||
    tok.kind === "blockString" ||
    tok.kind === "template"
  );
}

/**
 * Formats a GraphQL query, mutation, subscription, or fragment document cleanly
 * and deterministically.
 *
 * Preserves strings, triple-quoted block strings (`"""..."""`), `#` comments,
 * nested `{}` selection sets, `(...)` argument lists (including nested input objects),
 * directives, fragments, and `{{var}}` template placeholders.
 */
export function formatGraphqlQuery(query: string, indentSize = 2): string {
  const trimmedInput = query.trim();
  if (!trimmedInput) {
    return "";
  }

  const step = Math.max(1, Math.floor(indentSize));
  const indentUnit = " ".repeat(step);
  const tokens = tokenizeGraphql(query);
  if (tokens.length === 0) {
    return "";
  }

  const lines: string[] = [];
  let currentLine = "";

  let selectionDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let inputObjDepth = 0;

  let prevNonComment: GqlToken | undefined;
  let prevToken: GqlToken | undefined;
  let pendingComma = false;
  let justClosedTopLevel = false;

  const makeIndent = (depth: number): string => indentUnit.repeat(Math.max(0, depth));

  const flushLine = (): void => {
    lines.push(currentLine.trimEnd());
    currentLine = "";
  };

  const ensureIndent = (depth: number): void => {
    if (currentLine.length === 0) {
      currentLine = makeIndent(depth);
    }
  };

  const nextNonCommentToken = (fromIdx: number): GqlToken | undefined => {
    for (let j = fromIdx + 1; j < tokens.length; j++) {
      const candidate = tokens[j];
      if (candidate && candidate.kind !== "comment" && candidate.kind !== "comma") {
        return candidate;
      }
    }
    return undefined;
  };

  const isInlineContext = (): boolean =>
    parenDepth > 0 || bracketDepth > 0 || inputObjDepth > 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;

    // Skip insignificant commas — record them in inline contexts so we emit ", " cleanly
    if (tok.kind === "comma") {
      if (isInlineContext()) {
        pendingComma = true;
      }
      prevToken = tok;
      continue;
    }

    // Handle comments
    if (tok.kind === "comment") {
      const isTrailingInline =
        prevToken !== undefined &&
        prevToken.kind !== "comment" &&
        tok.line === prevToken.line &&
        currentLine.trim().length > 0;

      if (isTrailingInline) {
        currentLine += ` ${tok.value}`;
        flushLine();
      } else {
        if (currentLine.trim().length > 0) {
          flushLine();
        }
        if (justClosedTopLevel && selectionDepth === 0 && !isInlineContext()) {
          lines.push("");
          justClosedTopLevel = false;
        }
        const commentDepth =
          selectionDepth + (parenDepth > 0 || bracketDepth > 0 || inputObjDepth > 0 ? 1 : 0);
        currentLine = `${makeIndent(commentDepth)}${tok.value}`;
        flushLine();
      }

      prevToken = tok;
      continue;
    }

    // ---- Inline context: inside (...), [...], or input object {...} ----
    if (isInlineContext()) {
      const nextTok = nextNonCommentToken(i);

      if (tok.kind === "punctuator" && tok.value === ")") {
        pendingComma = false;
        parenDepth = Math.max(0, parenDepth - 1);
        ensureIndent(selectionDepth);
        currentLine += ")";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "]") {
        pendingComma = false;
        bracketDepth = Math.max(0, bracketDepth - 1);
        ensureIndent(selectionDepth);
        currentLine += "]";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "}") {
        pendingComma = false;
        inputObjDepth = Math.max(0, inputObjDepth - 1);
        ensureIndent(selectionDepth);
        if (prevNonComment?.kind === "punctuator" && prevNonComment.value === "{") {
          currentLine += "}";
        } else if (currentLine.trim().length > 0) {
          currentLine += " }";
        } else {
          currentLine += "}";
        }
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "{") {
        ensureIndent(selectionDepth + 1);
        if (pendingComma) {
          if (currentLine.trim().length > 0) currentLine += ", ";
          pendingComma = false;
        } else if (
          prevNonComment &&
          (isValueToken(prevNonComment) ||
            prevNonComment.value === "]" ||
            prevNonComment.value === "}") &&
          currentLine.trim().length > 0
        ) {
          currentLine += ", ";
        }
        inputObjDepth++;
        if (nextTok?.kind === "punctuator" && nextTok.value === "}") {
          currentLine += "{";
        } else {
          currentLine += "{ ";
        }
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "(") {
        pendingComma = false;
        parenDepth++;
        ensureIndent(selectionDepth + 1);
        currentLine += "(";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "[") {
        ensureIndent(selectionDepth + 1);
        if (pendingComma) {
          if (currentLine.trim().length > 0) currentLine += ", ";
          pendingComma = false;
        } else if (
          prevNonComment &&
          (isValueToken(prevNonComment) ||
            prevNonComment.value === "]" ||
            prevNonComment.value === "}") &&
          currentLine.trim().length > 0
        ) {
          currentLine += ", ";
        }
        bracketDepth++;
        currentLine += "[";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === ":") {
        pendingComma = false;
        ensureIndent(selectionDepth + 1);
        currentLine += ": ";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "=") {
        pendingComma = false;
        ensureIndent(selectionDepth + 1);
        currentLine += " = ";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "!") {
        pendingComma = false;
        ensureIndent(selectionDepth + 1);
        currentLine += "!";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "@") {
        pendingComma = false;
        ensureIndent(selectionDepth + 1);
        if (currentLine.trim().length > 0 && !currentLine.endsWith(" ")) {
          currentLine += " ";
        }
        currentLine += "@";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      if (tok.kind === "punctuator" && tok.value === "$") {
        ensureIndent(selectionDepth + 1);
        const needsComma =
          pendingComma ||
          (prevNonComment !== undefined &&
            prevNonComment.value !== "(" &&
            prevNonComment.value !== ":" &&
            prevNonComment.value !== "=" &&
            prevNonComment.value !== "[" &&
            prevNonComment.value !== "{");
        pendingComma = false;
        if (needsComma && currentLine.trim().length > 0 && !currentLine.endsWith(" ")) {
          currentLine += ", ";
        } else if (needsComma && currentLine.endsWith(", ")) {
          // already spaced
        }
        currentLine += "$";
        prevNonComment = tok;
        prevToken = tok;
        continue;
      }

      // Value / name / argument key / directive name inside inline context
      ensureIndent(selectionDepth + 1);
      const isAfterColonOrEqOrOpen =
        prevNonComment === undefined ||
        prevNonComment.value === "(" ||
        prevNonComment.value === "[" ||
        prevNonComment.value === "{" ||
        prevNonComment.value === ":" ||
        prevNonComment.value === "=" ||
        prevNonComment.value === "$" ||
        prevNonComment.value === "@";

      if (!isAfterColonOrEqOrOpen && currentLine.trim().length > 0) {
        const isNextColon = nextTok?.kind === "punctuator" && nextTok.value === ":";
        if (pendingComma || isNextColon || bracketDepth > 0) {
          currentLine += ", ";
        } else {
          currentLine += " ";
        }
      }
      pendingComma = false;
      currentLine += tok.value;
      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    // ---- Block / Selection Set context ----
    if (tok.kind === "punctuator" && tok.value === "{") {
      const nextTok = nextNonCommentToken(i);

      if (justClosedTopLevel && selectionDepth === 0) {
        if (currentLine.trim().length > 0) flushLine();
        lines.push("");
        justClosedTopLevel = false;
      }

      if (currentLine.trim().length > 0) {
        currentLine += " {";
      } else {
        currentLine = `${makeIndent(selectionDepth)}{`;
      }

      // Keep empty selection set `{}` inline if no comment is inside
      const immediateNext = tokens[i + 1];
      if (immediateNext?.kind === "punctuator" && immediateNext.value === "}") {
        currentLine += "}";
        i++; // consume closing brace
        if (selectionDepth === 0) {
          flushLine();
          justClosedTopLevel = true;
        }
        prevNonComment = immediateNext;
        prevToken = immediateNext;
        continue;
      }

      selectionDepth++;
      flushLine();
      prevNonComment = tok;
      prevToken = tok;
      // Ignore unused nextTok lint warning if any
      void nextTok;
      continue;
    }

    if (tok.kind === "punctuator" && tok.value === "}") {
      if (currentLine.trim().length > 0) {
        flushLine();
      }
      selectionDepth = Math.max(0, selectionDepth - 1);
      currentLine = `${makeIndent(selectionDepth)}}`;
      // Check if an inline comment follows on the same source line
      const immediateNext = tokens[i + 1];
      if (immediateNext?.kind === "comment" && immediateNext.line === tok.line) {
        // Let the comment handler attach inline and flush
      } else {
        flushLine();
      }
      if (selectionDepth === 0) {
        justClosedTopLevel = true;
      }
      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    if (tok.kind === "punctuator" && tok.value === "(") {
      parenDepth++;
      ensureIndent(selectionDepth);
      currentLine += "(";
      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    if (tok.kind === "punctuator" && tok.value === ":") {
      ensureIndent(selectionDepth);
      currentLine += ": ";
      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    if (tok.kind === "punctuator" && tok.value === "@") {
      ensureIndent(selectionDepth);
      if (currentLine.trim().length > 0 && !currentLine.endsWith(" ")) {
        currentLine += " ";
      }
      currentLine += "@";
      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    if (tok.kind === "spread") {
      if (currentLine.trim().length > 0) {
        flushLine();
      }
      currentLine = `${makeIndent(selectionDepth)}...`;
      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    // Names, templates, strings, blockStrings, or other punctuators in selection/top-level context
    if (selectionDepth === 0) {
      if (justClosedTopLevel) {
        if (currentLine.trim().length > 0) flushLine();
        lines.push("");
        justClosedTopLevel = false;
      }

      if (currentLine.trim().length === 0) {
        currentLine = tok.value;
      } else if (prevNonComment?.kind === "punctuator" && prevNonComment.value === "@") {
        currentLine += tok.value;
      } else if (prevNonComment?.kind === "punctuator" && prevNonComment.value === ":") {
        currentLine += tok.value;
      } else if (
        tok.kind === "name" &&
        TOP_LEVEL_KEYWORDS.has(tok.value) &&
        prevNonComment?.kind === "punctuator" &&
        prevNonComment.value === "}"
      ) {
        flushLine();
        lines.push("");
        currentLine = tok.value;
      } else {
        currentLine += ` ${tok.value}`;
      }

      prevNonComment = tok;
      prevToken = tok;
      continue;
    }

    // Inside a selection set (`selectionDepth > 0`)
    const continuesSameLine =
      (prevNonComment?.kind === "punctuator" && prevNonComment.value === ":") ||
      (prevNonComment?.kind === "punctuator" && prevNonComment.value === "@") ||
      prevNonComment?.kind === "spread" ||
      (prevNonComment?.kind === "name" &&
        prevNonComment.value === "on" &&
        currentLine.trimStart().startsWith("..."));

    if (continuesSameLine && currentLine.trim().length > 0) {
      if (prevNonComment?.kind === "spread") {
        // `...UserFields` has no space; `... on User` has a single space
        if (tok.kind === "name" && tok.value === "on") {
          currentLine += " on";
        } else {
          currentLine += tok.value;
        }
      } else if (
        prevNonComment?.kind === "punctuator" &&
        (prevNonComment.value === ":" || prevNonComment.value === "@")
      ) {
        currentLine += tok.value;
      } else {
        currentLine += ` ${tok.value}`;
      }
    } else {
      if (currentLine.trim().length > 0) {
        flushLine();
      }
      currentLine = `${makeIndent(selectionDepth)}${tok.value}`;
    }

    prevNonComment = tok;
    prevToken = tok;
  }

  if (currentLine.trim().length > 0) {
    flushLine();
  }

  // Collapse any accidental trailing empty lines
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.join("\n");
}

export interface GraphqlPayloadOptions {
  operationName?: string;
  includeEmptyVariables?: boolean;
}

export interface ParsedGraphqlPayload {
  query: string;
  variables?: Record<string, unknown>;
  operationName?: string;
}

/**
 * Interpolates and parses GraphQL variables JSON (supporting JSONC comments & trailing commas).
 * Returns `undefined` when variablesText is empty/whitespace/comment-only.
 * Throws `GraphqlPayloadError` on invalid JSON or non-object variables.
 */
export function parseGraphqlVariables(
  variablesText: string,
  interpolateFn: (text: string) => string = (text) => text,
): Record<string, unknown> | undefined {
  const interpolated = interpolateFn(variablesText);
  const cleaned = stripTrailingCommas(stripJsonComments(interpolated)).trim();
  if (!cleaned) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new GraphqlPayloadError(
      `Invalid GraphQL variables JSON: ${detail}`,
      "ERR_GRAPHQL_VARIABLES_JSON",
    );
  }

  if (parsed === null) {
    return undefined;
  }

  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GraphqlPayloadError(
      "GraphQL variables must be a JSON object (e.g., { \"id\": 1 }).",
      "ERR_GRAPHQL_VARIABLES_TYPE",
    );
  }

  return parsed as Record<string, unknown>;
}

/**
 * Interpolates `{{var}}` in query & variables, parses/validates variables JSON
 * (handling empty & JSONC), and builds the structured payload object.
 */
export function buildGraphqlPayloadObject(
  query: string,
  variablesText = "",
  interpolateFn: (text: string) => string = (text) => text,
  options?: GraphqlPayloadOptions,
): ParsedGraphqlPayload {
  const interpolatedQuery = interpolateFn(query);
  const variables = parseGraphqlVariables(variablesText, interpolateFn);

  const payload: ParsedGraphqlPayload = {
    query: interpolatedQuery,
  };

  if (variables !== undefined) {
    payload.variables = variables;
  } else if (options?.includeEmptyVariables) {
    payload.variables = {};
  }

  if (options?.operationName?.trim()) {
    payload.operationName = interpolateFn(options.operationName).trim();
  }

  return payload;
}

/**
 * Interpolates `{{var}}` in query & variables, parses/validates variables JSON
 * (handling empty/JSONC), and serializes a clean `{"query":...,"variables":...}` JSON string.
 */
export function buildGraphqlPayload(
  query: string,
  variablesText = "",
  interpolateFn: (text: string) => string = (text) => text,
  options?: GraphqlPayloadOptions,
): string {
  const payload = buildGraphqlPayloadObject(query, variablesText, interpolateFn, options);
  return JSON.stringify(payload);
}
