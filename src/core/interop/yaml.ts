/**
 * Clean, self-contained YAML 1.2 subset parser and serializer.
 * Zero external dependencies. Designed for OpenAPI 3.0/3.1, Swagger 2.0,
 * and Insomnia v5 YAML documents.
 */

export interface YamlStringifyOptions {
  indent?: number;
}

interface RawLine {
  lineNumber: number;
  indent: number;
  raw: string;
  trimmed: string;
}

interface ParseContext {
  lines: RawLine[];
  pos: number;
  anchors: Map<string, unknown>;
}

/**
 * Strips an inline YAML comment (` #...`) outside single/double-quoted strings.
 * Per YAML 1.2, `#` starts a comment only at index 0 or when preceded by whitespace.
 */
function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") {
          i++;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < line.length) {
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "#") {
      const prev = i > 0 ? (line[i - 1] ?? "") : "";
      if (i === 0 || prev === " " || prev === "\t") {
        return line.slice(0, i).trimEnd();
      }
    }
  }
  return line;
}

function unescapeDoubleQuoted(raw: string): string {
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
        case "b":
          out += "\b";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "0":
          out += "\0";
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
        case "/":
          out += "/";
          i += 2;
          break;
        case "u": {
          const hex = raw.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 6;
          } else {
            out += next;
            i += 2;
          }
          break;
        }
        case "x": {
          const hex = raw.slice(i + 2, i + 4);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            out += next;
            i += 2;
          }
          break;
        }
        default:
          out += next;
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

function unescapeSingleQuoted(raw: string): string {
  return raw.replace(/''/g, "'");
}

function parsePlainScalar(token: string): unknown {
  const trimmed = token.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "Null" || trimmed === "NULL" || trimmed === "~") {
    return null;
  }
  if (trimmed === "true" || trimmed === "True" || trimmed === "TRUE") {
    return true;
  }
  if (trimmed === "false" || trimmed === "False" || trimmed === "FALSE") {
    return false;
  }
  if (/^[+-]?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) {
      return num;
    }
    return trimmed;
  }
  if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
    return parseInt(trimmed.slice(2), 16);
  }
  if (/^0o[0-7]+$/.test(trimmed)) {
    return parseInt(trimmed.slice(2), 8);
  }
  if (/^[+-]?(?:[0-9]+\.[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (/^[+-]?[0-9]+[eE][+-]?[0-9]+$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed === ".inf" || trimmed === ".Inf" || trimmed === ".INF") {
    return Infinity;
  }
  if (trimmed === "-.inf" || trimmed === "-.Inf" || trimmed === "-.INF") {
    return -Infinity;
  }
  if (trimmed === ".nan" || trimmed === ".NaN" || trimmed === ".NAN") {
    return Number.NaN;
  }
  return trimmed;
}

function parseScalarValue(raw: string, anchors: Map<string, unknown>): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Alias `*name`
  if (trimmed.startsWith("*")) {
    const aliasName = trimmed.slice(1).trim();
    if (anchors.has(aliasName)) {
      return cloneValue(anchors.get(aliasName));
    }
    return trimmed;
  }

  // Anchor `&name value`
  if (trimmed.startsWith("&")) {
    const spaceIdx = trimmed.search(/\s/);
    if (spaceIdx === -1) {
      return null;
    }
    const anchorName = trimmed.slice(1, spaceIdx);
    const rest = trimmed.slice(spaceIdx + 1).trim();
    const val = parseScalarValue(rest, anchors);
    anchors.set(anchorName, val);
    return val;
  }

  // Flow sequence or flow mapping
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return parseFlowValue(trimmed, anchors);
  }

  // Single-quoted string
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return unescapeSingleQuoted(trimmed.slice(1, -1));
  }

  // Double-quoted string
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1));
  }

  return parsePlainScalar(trimmed);
}

function cloneValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(cloneValue);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = cloneValue(v);
  }
  return out;
}

/**
 * Splits a flow collection interior by `,` at depth 0, respecting quotes and nested brackets.
 */
function splitFlowItems(interior: string): string[] {
  const items: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < interior.length; i++) {
    const ch = interior[i] ?? "";
    if (inSingle) {
      current += ch;
      if (ch === "'") {
        if (interior[i + 1] === "'") {
          current += "'";
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === "\\" && i + 1 < interior.length) {
        current += interior[i + 1] ?? "";
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth++;
      current += ch;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth--;
      current += ch;
      continue;
    }
    if (ch === "," && depth === 0) {
      if (current.trim() !== "") {
        items.push(current.trim());
      }
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() !== "") {
    items.push(current.trim());
  }
  return items;
}

function findKeyColonIndex(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth++;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth--;
      continue;
    }
    if (ch === ":" && depth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
      // In JSON/flow style `"key":value`, colon immediately after closing quote is valid
      const prev = i > 0 ? text[i - 1] : "";
      if (prev === '"' || prev === "'") {
        return i;
      }
    }
  }
  return -1;
}

function parseFlowValue(text: string, anchors: Map<string, unknown>): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlowItems(inner).map((item) => parseScalarValue(item, anchors));
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return {};
    const obj: Record<string, unknown> = {};
    for (const pair of splitFlowItems(inner)) {
      const colonIdx = findKeyColonIndex(pair);
      if (colonIdx === -1) {
        const key = parseKeyName(pair);
        obj[key] = null;
      } else {
        const rawKey = pair.slice(0, colonIdx).trim();
        const rawVal = pair.slice(colonIdx + 1).trim();
        const key = parseKeyName(rawKey);
        const val = parseScalarValue(rawVal, anchors);
        if (key === "<<" && val && typeof val === "object" && !Array.isArray(val)) {
          Object.assign(obj, val);
        } else {
          obj[key] = val;
        }
      }
    }
    return obj;
  }
  return parseScalarValue(trimmed, anchors);
}

function parseKeyName(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return unescapeSingleQuoted(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1));
  }
  return trimmed;
}

function isFlowUnbalanced(text: string): boolean {
  let square = 0;
  let curly = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "[") square++;
    else if (ch === "]") square--;
    else if (ch === "{") curly++;
    else if (ch === "}") curly--;
  }
  return square > 0 || curly > 0;
}

function collectMultilineFlow(ctx: ParseContext, initial: string): string {
  let combined = initial;
  while (isFlowUnbalanced(combined) && ctx.pos < ctx.lines.length) {
    const nextLine = ctx.lines[ctx.pos];
    if (!nextLine) break;
    ctx.pos++;
    const stripped = stripInlineComment(nextLine.trimmed);
    if (stripped) {
      combined += " " + stripped;
    }
  }
  return combined;
}

function skipIgnorable(ctx: ParseContext): void {
  while (ctx.pos < ctx.lines.length) {
    const line = ctx.lines[ctx.pos];
    if (!line) break;
    const t = line.trimmed;
    if (t === "" || t.startsWith("#") || t === "---" || t === "...") {
      ctx.pos++;
      continue;
    }
    break;
  }
}

function parseBlockScalar(
  ctx: ParseContext,
  indicator: string,
  parentIndent: number,
): string {
  const style = indicator[0] === ">" ? "folded" : "literal";
  let chomp: "clip" | "strip" | "keep" = "clip";
  let explicitIndent = 0;

  for (let i = 1; i < indicator.length; i++) {
    const ch = indicator[i] ?? "";
    if (ch === "-") chomp = "strip";
    else if (ch === "+") chomp = "keep";
    else if (ch >= "1" && ch <= "9") explicitIndent = Number(ch);
  }

  const collected: Array<{ indent: number; raw: string; empty: boolean }> = [];
  let blockIndent = explicitIndent > 0 ? parentIndent + explicitIndent : -1;

  while (ctx.pos < ctx.lines.length) {
    const line = ctx.lines[ctx.pos];
    if (!line) break;

    if (line.trimmed === "") {
      collected.push({ indent: line.indent, raw: "", empty: true });
      ctx.pos++;
      continue;
    }

    if (blockIndent === -1) {
      if (line.indent <= parentIndent) {
        break;
      }
      blockIndent = line.indent;
    }

    if (line.indent < blockIndent) {
      break;
    }

    collected.push({
      indent: line.indent,
      raw: line.raw.slice(blockIndent),
      empty: false,
    });
    ctx.pos++;
  }

  // Count trailing empty lines
  let trailingEmpty = 0;
  while (collected.length > 0 && collected[collected.length - 1]?.empty) {
    collected.pop();
    trailingEmpty++;
  }

  if (collected.length === 0) {
    return chomp === "keep" ? "\n".repeat(trailingEmpty) : "";
  }

  let body: string;
  if (style === "literal") {
    body = collected.map((l) => (l.empty ? "" : l.raw)).join("\n");
  } else {
    // Folded scalar (`>`): join adjacent normal lines with spaces, preserve empty lines as newlines
    let result = "";
    for (let i = 0; i < collected.length; i++) {
      const curr = collected[i];
      if (!curr) continue;
      if (curr.empty) {
        result += "\n";
      } else {
        if (i > 0) {
          const prev = collected[i - 1];
          const prevMoreIndented = prev && !prev.empty && prev.raw.startsWith(" ");
          const currMoreIndented = curr.raw.startsWith(" ");
          if (prev?.empty) {
            // Paragraph break already added newline(s)
          } else if (prevMoreIndented || currMoreIndented) {
            result += "\n";
          } else {
            result += " ";
          }
        }
        result += curr.raw;
      }
    }
    body = result;
  }

  if (chomp === "strip") {
    return body;
  }
  if (chomp === "keep") {
    return body + "\n" + "\n".repeat(trailingEmpty);
  }
  return body + "\n";
}

function isSequenceLine(trimmed: string): boolean {
  return trimmed === "-" || trimmed.startsWith("- ") || trimmed.startsWith("-\t");
}

function extractLeadingAnchor(text: string): { anchor?: string; rest: string } {
  const trimmed = text.trim();
  if (!trimmed.startsWith("&")) {
    return { rest: trimmed };
  }
  const match = trimmed.match(/^&([^\s,[\]{}]+)(?:\s+(.*))?$/);
  if (!match) {
    return { rest: trimmed };
  }
  return {
    anchor: match[1],
    rest: (match[2] ?? "").trim(),
  };
}

function parseNode(ctx: ParseContext, minIndent: number): unknown {
  skipIgnorable(ctx);
  const line = ctx.lines[ctx.pos];
  if (!line || line.indent < minIndent) {
    return null;
  }

  const content = stripInlineComment(line.trimmed);

  // Flow collection at document/node start
  if (content.startsWith("[") || content.startsWith("{")) {
    ctx.pos++;
    const full = collectMultilineFlow(ctx, content);
    return parseFlowValue(full, ctx.anchors);
  }

  if (isSequenceLine(content)) {
    return parseSequence(ctx, line.indent);
  }

  const colonIdx = findKeyColonIndex(content);
  if (colonIdx !== -1) {
    return parseMapping(ctx, line.indent);
  }

  ctx.pos++;
  return parseScalarValue(content, ctx.anchors);
}

function parseSequence(ctx: ParseContext, seqIndent: number): unknown[] {
  const items: unknown[] = [];

  while (ctx.pos < ctx.lines.length) {
    skipIgnorable(ctx);
    const line = ctx.lines[ctx.pos];
    if (!line || line.indent < seqIndent) {
      break;
    }
    if (line.indent > seqIndent) {
      break;
    }

    const stripped = stripInlineComment(line.trimmed);
    if (!isSequenceLine(stripped)) {
      break;
    }

    const afterDash = stripped.length > 1 ? stripped.slice(1).trimStart() : "";
    const itemOffset = stripped.length > 1 ? line.indent + (stripped.length - afterDash.length) : line.indent + 2;
    ctx.pos++;

    if (!afterDash) {
      // Value on following lines
      skipIgnorable(ctx);
      const next = ctx.lines[ctx.pos];
      if (!next || next.indent <= seqIndent) {
        items.push(null);
      } else {
        items.push(parseNode(ctx, next.indent));
      }
      continue;
    }

    // Check for leading anchor on sequence item
    const { anchor, rest } = extractLeadingAnchor(afterDash);
    if (anchor && !rest) {
      skipIgnorable(ctx);
      const next = ctx.lines[ctx.pos];
      const val = next && next.indent > seqIndent ? parseNode(ctx, next.indent) : null;
      ctx.anchors.set(anchor, val);
      items.push(val);
      continue;
    }

    const effective = rest || afterDash;

    // Block scalar directly after `- `
    if (/^[|>][+-]?[1-9]?$/.test(effective)) {
      const val = parseBlockScalar(ctx, effective, seqIndent);
      if (anchor) ctx.anchors.set(anchor, val);
      items.push(val);
      continue;
    }

    // Flow collection after `- `
    if (effective.startsWith("[") || effective.startsWith("{")) {
      const full = collectMultilineFlow(ctx, effective);
      const val = parseFlowValue(full, ctx.anchors);
      if (anchor) ctx.anchors.set(anchor, val);
      items.push(val);
      continue;
    }

    // Nested sequence on same line (`- - item`)
    if (isSequenceLine(effective)) {
      // Synthesize virtual line for nested sequence item
      ctx.lines.splice(ctx.pos, 0, {
        lineNumber: line.lineNumber,
        indent: itemOffset,
        raw: " ".repeat(itemOffset) + effective,
        trimmed: effective,
      });
      const val = parseSequence(ctx, itemOffset);
      if (anchor) ctx.anchors.set(anchor, val);
      items.push(val);
      continue;
    }

    // Inline mapping starting on the `- ` line (`- name: foo\n  in: query`)
    const colonIdx = findKeyColonIndex(effective);
    if (colonIdx !== -1) {
      // Push synthetic line at `itemOffset` and parse as mapping
      ctx.lines.splice(ctx.pos, 0, {
        lineNumber: line.lineNumber,
        indent: itemOffset,
        raw: " ".repeat(itemOffset) + effective,
        trimmed: effective,
      });
      const val = parseMapping(ctx, itemOffset);
      if (anchor) ctx.anchors.set(anchor, val);
      items.push(val);
      continue;
    }

    const val = parseScalarValue(effective, ctx.anchors);
    if (anchor) ctx.anchors.set(anchor, val);
    items.push(val);
  }

  return items;
}

function parseMapping(ctx: ParseContext, mapIndent: number): Record<string, unknown> {
  const obj: Record<string, unknown> = {};

  while (ctx.pos < ctx.lines.length) {
    skipIgnorable(ctx);
    const line = ctx.lines[ctx.pos];
    if (!line || line.indent < mapIndent) {
      break;
    }
    if (line.indent > mapIndent) {
      break;
    }

    const stripped = stripInlineComment(line.trimmed);
    if (isSequenceLine(stripped)) {
      break;
    }

    const colonIdx = findKeyColonIndex(stripped);
    if (colonIdx === -1) {
      break;
    }

    const rawKey = stripped.slice(0, colonIdx).trim();
    const rawVal = stripped.slice(colonIdx + 1).trim();
    const key = parseKeyName(rawKey);
    ctx.pos++;

    let value: unknown;
    const { anchor, rest } = extractLeadingAnchor(rawVal);

    if (rawVal === "" || (anchor && rest === "")) {
      skipIgnorable(ctx);
      const next = ctx.lines[ctx.pos];
      if (!next) {
        value = null;
      } else if (next.indent > mapIndent) {
        value = parseNode(ctx, next.indent);
      } else if (next.indent === mapIndent && isSequenceLine(stripInlineComment(next.trimmed))) {
        // YAML allows block sequence at same indent as mapping key
        value = parseSequence(ctx, next.indent);
      } else {
        value = null;
      }
      if (anchor) ctx.anchors.set(anchor, value);
    } else {
      const effective = rest || rawVal;
      if (/^[|>][+-]?[1-9]?$/.test(effective)) {
        value = parseBlockScalar(ctx, effective, mapIndent);
      } else if (effective.startsWith("[") || effective.startsWith("{")) {
        const full = collectMultilineFlow(ctx, effective);
        value = parseFlowValue(full, ctx.anchors);
      } else {
        value = parseScalarValue(effective, ctx.anchors);
      }
      if (anchor) ctx.anchors.set(anchor, value);
    }

    // Handle YAML merge key `<<`
    if (key === "<<") {
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (entry && typeof entry === "object" && !Array.isArray(entry)) {
            for (const [mk, mv] of Object.entries(entry as Record<string, unknown>)) {
              if (!(mk in obj)) {
                obj[mk] = mv;
              }
            }
          }
        }
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const [mk, mv] of Object.entries(value as Record<string, unknown>)) {
          if (!(mk in obj)) {
            obj[mk] = mv;
          }
        }
      }
    } else {
      obj[key] = value;
    }
  }

  return obj;
}

/**
 * Parses a YAML (or JSON) document string into JavaScript values.
 */
export function parseYaml(input: string): unknown {
  const cleaned = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmed = cleaned.trim();
  if (!trimmed) {
    return null;
  }

  // Fast path for strict JSON (valid YAML 1.2 subset)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // Fall through to full YAML parser (e.g., flow YAML with unquoted keys)
    }
  }

  const rawLines = cleaned.split("\n");
  const lines: RawLine[] = rawLines.map((raw, idx) => {
    let indent = 0;
    while (indent < raw.length && raw[indent] === " ") {
      indent++;
    }
    return {
      lineNumber: idx + 1,
      indent,
      raw,
      trimmed: raw.slice(indent).trimEnd(),
    };
  });

  const ctx: ParseContext = {
    lines,
    pos: 0,
    anchors: new Map<string, unknown>(),
  };

  return parseNode(ctx, 0);
}

const YAML_SPECIAL_KEYWORDS = new Set([
  "null",
  "Null",
  "NULL",
  "~",
  "true",
  "True",
  "TRUE",
  "false",
  "False",
  "FALSE",
  "yes",
  "Yes",
  "YES",
  "no",
  "No",
  "NO",
  "on",
  "On",
  "ON",
  "off",
  "Off",
  "OFF",
]);

function needsQuoting(str: string): boolean {
  if (str === "") return true;
  if (YAML_SPECIAL_KEYWORDS.has(str)) return true;
  if (/^\s|\s$/.test(str)) return true;
  if (/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(str)) return true;
  if (/^0[xo][0-9a-fA-F]+$/.test(str)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(str)) return true;
  if (/:(?:\s|$)/.test(str)) return true;
  if (/\s#/.test(str)) return true;
  if (/[\t\r\0\x00-\x1f]/.test(str)) return true;
  return false;
}

function escapeDoubleQuotedString(str: string): string {
  return (
    '"' +
    str
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t") +
    '"'
  );
}

function formatKey(key: string): string {
  if (
    key === "" ||
    needsQuoting(key) ||
    key.includes("\n") ||
    key.includes(":") ||
    key.includes("{") ||
    key.includes("}") ||
    key.includes("[") ||
    key.includes("]")
  ) {
    return escapeDoubleQuotedString(key);
  }
  return key;
}

function stringifyValue(value: unknown, level: number, indentSize: number): string {
  const indent = " ".repeat(level * indentSize);
  const childIndent = " ".repeat((level + 1) * indentSize);

  if (value === null || value === undefined) {
    return "null";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      if (Number.isNaN(value)) return ".nan";
      return value > 0 ? ".inf" : "-.inf";
    }
    return String(value);
  }

  if (typeof value === "string") {
    if (value.includes("\n")) {
      const normalized = value.replace(/\r\n/g, "\n");
      const hasTrailingNewline = normalized.endsWith("\n");
      const indicator = hasTrailingNewline ? "|" : "|-";
      const content = hasTrailingNewline ? normalized.slice(0, -1) : normalized;
      const blockLines = content
        .split("\n")
        .map((l) => (l === "" ? "" : `${childIndent}${l}`))
        .join("\n");
      return `${indicator}\n${blockLines}`;
    }
    if (needsQuoting(value)) {
      return escapeDoubleQuotedString(value);
    }
    return value;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    const lines: string[] = [];
    for (const item of value) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const entries = Object.entries(item as Record<string, unknown>).filter(
          ([, v]) => v !== undefined,
        );
        if (entries.length === 0) {
          lines.push(`${indent}- {}`);
        } else {
          const itemIndent = " ".repeat(level * indentSize + 2);
          entries.forEach(([k, v], idx) => {
            const prefix = idx === 0 ? `${indent}- ` : itemIndent;
            const formattedKey = formatKey(k);
            if (isComplexNonEmpty(v)) {
              const nested = stringifyValue(v, level + 2, indentSize);
              lines.push(`${prefix}${formattedKey}:\n${nested}`);
            } else {
              const scalar = stringifyValue(v, level + 1, indentSize);
              lines.push(`${prefix}${formattedKey}: ${scalar}`);
            }
          });
        }
      } else if (Array.isArray(item) && item.length > 0) {
        const nested = stringifyValue(item, level + 1, indentSize);
        lines.push(`${indent}-\n${nested}`);
      } else {
        const scalar = stringifyValue(item, level + 1, indentSize);
        lines.push(`${indent}- ${scalar}`);
      }
    }
    return lines.join("\n");
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    if (entries.length === 0) {
      return "{}";
    }
    const lines: string[] = [];
    for (const [k, v] of entries) {
      const formattedKey = formatKey(k);
      if (isComplexNonEmpty(v)) {
        const nested = stringifyValue(v, level + 1, indentSize);
        lines.push(`${indent}${formattedKey}:\n${nested}`);
      } else {
        const scalar = stringifyValue(v, level, indentSize);
        lines.push(`${indent}${formattedKey}: ${scalar}`);
      }
    }
    return lines.join("\n");
  }

  return escapeDoubleQuotedString(String(value));
}

function isComplexNonEmpty(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((v) => v !== undefined);
  }
  return false;
}

/**
 * Serializes a JavaScript value to clean YAML 1.2 text.
 */
export function stringifyYaml(
  value: unknown,
  options: YamlStringifyOptions = {},
): string {
  const indentSize = options.indent ?? 2;
  return stringifyValue(value, 0, indentSize) + "\n";
}
