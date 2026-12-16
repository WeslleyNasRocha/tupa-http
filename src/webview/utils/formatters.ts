import { createKeyValueItem, type KeyValueItem } from "../../shared/models";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function stripJsonCommentsClient(input: string): string {
  let out = "";
  let i = 0;
  const len = input.length;
  let inString = false;
  let inSingle = false;
  let inMulti = false;

  while (i < len) {
    const ch = input[i] ?? "";
    const next = input[i + 1] ?? "";
    if (inSingle) {
      if (ch === "\n" || ch === "\r") {
        inSingle = false;
        out += ch;
      }
      i++;
      continue;
    }
    if (inMulti) {
      if (ch === "*" && next === "/") {
        inMulti = false;
        i += 2;
      } else {
        if (ch === "\n" || ch === "\r") out += ch;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      inSingle = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      inMulti = true;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function formatJsonClient(content: string, indent = 2): string {
  const noComments = stripJsonCommentsClient(content)
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  if (!noComments) return "";
  return JSON.stringify(JSON.parse(noComments), null, indent);
}

export function convertJsToJsonClient(content: string, indent = 2): string {
  const stripped = stripJsonCommentsClient(content).trim();
  if (!stripped) return "";
  try {
    return JSON.stringify(JSON.parse(stripped.replace(/,\s*([}\]])/g, "$1")), null, indent);
  } catch {
    // Convert single-quoted strings and unquoted keys
  }
  let normalized = "";
  let i = 0;
  while (i < stripped.length) {
    const ch = stripped[i] ?? "";
    if (ch === '"') {
      normalized += ch;
      i++;
      while (i < stripped.length) {
        const c = stripped[i] ?? "";
        normalized += c;
        if (c === "\\" && i + 1 < stripped.length) {
          normalized += stripped[i + 1] ?? "";
          i += 2;
          continue;
        }
        i++;
        if (c === '"') break;
      }
      continue;
    }
    if (ch === "'") {
      normalized += '"';
      i++;
      while (i < stripped.length) {
        const c = stripped[i] ?? "";
        if (c === "\\" && i + 1 < stripped.length) {
          const esc = stripped[i + 1] ?? "";
          normalized += esc === "'" ? "'" : `\\${esc}`;
          i += 2;
          continue;
        }
        if (c === '"') {
          normalized += '\\"';
          i++;
          continue;
        }
        if (c === "'") {
          normalized += '"';
          i++;
          break;
        }
        normalized += c;
        i++;
      }
      continue;
    }
    normalized += ch;
    i++;
  }
  normalized = normalized
    .replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$-]*)(\s*:)/g, '$1"$2"$3')
    .replace(/,\s*([}\]])/g, "$1");
  return JSON.stringify(JSON.parse(normalized), null, indent);
}

/**
 * Validates JSON/JSONC while tolerating unquoted `{{variable}}` placeholders.
 */
export function validateJsonWithTemplates(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const noComments = stripJsonCommentsClient(trimmed);
  // Replace unquoted {{var}} tokens with 0 for syntax checking
  const withPlaceholder = noComments.replace(/:\s*\{\{[^}]+\}\}/g, ": 0");
  try {
    JSON.parse(withPlaceholder);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid JSON";
  }
}

export function formatXmlClient(xml: string, indent = 2): string {
  const padStr = " ".repeat(indent);
  const formatted: string[] = [];
  const tokens = xml.replace(/>\s*</g, ">\n<").split("\n");
  let depth = 0;
  for (const raw of tokens) {
    const line = raw.trim();
    if (!line) continue;
    if (/^<\/\w/.test(line)) {
      depth = Math.max(0, depth - 1);
    }
    formatted.push(`${padStr.repeat(depth)}${line}`);
    if (/^<\w[^>]*[^/]>$/.test(line) && !/^<\w[^>]*>.*<\/\w+>$/.test(line)) {
      depth++;
    }
  }
  return formatted.join("\n");
}

export function parseQueryStringToRows(raw: string): KeyValueItem[] {
  const cleaned = raw.trim().replace(/^\?/, "");
  if (!cleaned) return [];
  const params = new URLSearchParams(cleaned);
  const items: KeyValueItem[] = [];
  for (const [k, v] of params.entries()) {
    items.push(createKeyValueItem(k, v, true));
  }
  return items;
}

/**
 * Lightweight JSONPath / dot-bracket query filter for live response filtering.
 * Supports `$.items[*].name`, `data.users[0].email`, `items[-1]`, `items[role=admin].id`.
 */
export function evaluateJsonPathFilter(root: unknown, query: string): unknown {
  const trimmed = query.trim();
  if (!trimmed || trimmed === "$") return root;

  const normalized = trimmed.startsWith("$.")
    ? trimmed.slice(2)
    : trimmed.startsWith("$")
      ? trimmed.slice(1)
      : trimmed;

  // Tokenize segments: property, [index], [*], [key=value], ['prop']
  const tokens: string[] = [];
  const regex = /([^.[\]]+)|\[([^\]]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(normalized)) !== null) {
    if (match[1]) tokens.push(match[1]);
    else if (match[2]) tokens.push(`[${match[2]}]`);
  }

  let current: unknown[] = [root];

  for (const token of tokens) {
    const next: unknown[] = [];
    if (token.startsWith("[") && token.endsWith("]")) {
      const inner = token.slice(1, -1).trim();
      for (const item of current) {
        if (inner === "*") {
          if (Array.isArray(item)) {
            next.push(...item);
          } else if (item && typeof item === "object") {
            next.push(...Object.values(item as Record<string, unknown>));
          }
        } else if (/^-?\d+$/.test(inner)) {
          if (Array.isArray(item)) {
            const idx = Number.parseInt(inner, 10);
            const resolved = idx < 0 ? item.length + idx : idx;
            if (resolved >= 0 && resolved < item.length) {
              next.push(item[resolved]);
            }
          }
        } else if (inner.includes("=")) {
          const eq = inner.indexOf("=");
          const k = inner.slice(0, eq).trim().replace(/^['"]|['"]$/g, "");
          const v = inner.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
          if (Array.isArray(item)) {
            for (const elem of item) {
              if (
                elem &&
                typeof elem === "object" &&
                String((elem as Record<string, unknown>)[k]) === v
              ) {
                next.push(elem);
              }
            }
          }
        } else {
          const key = inner.replace(/^['"]|['"]$/g, "");
          if (item && typeof item === "object" && key in (item as Record<string, unknown>)) {
            next.push((item as Record<string, unknown>)[key]);
          }
        }
      }
    } else {
      for (const item of current) {
        if (item && typeof item === "object" && token in (item as Record<string, unknown>)) {
          next.push((item as Record<string, unknown>)[token]);
        }
      }
    }
    current = next;
  }

  if (current.length === 0) return undefined;
  return current.length === 1 ? current[0] : current;
}

export function base64ToHexPreview(base64: string, maxBytes = 512): string {
  try {
    const raw = atob(base64);
    const len = Math.min(raw.length, maxBytes);
    const lines: string[] = [];
    for (let offset = 0; offset < len; offset += 16) {
      const hexParts: string[] = [];
      let ascii = "";
      for (let i = 0; i < 16; i++) {
        if (offset + i < len) {
          const code = raw.charCodeAt(offset + i);
          hexParts.push(code.toString(16).padStart(2, "0"));
          ascii += code >= 32 && code <= 126 ? String.fromCharCode(code) : ".";
        } else {
          hexParts.push("  ");
          ascii += " ";
        }
      }
      lines.push(
        `${offset.toString(16).padStart(6, "0")}  ${hexParts.join(" ")}  |${ascii}|`,
      );
    }
    return lines.join("\n");
  } catch {
    return "";
  }
}
