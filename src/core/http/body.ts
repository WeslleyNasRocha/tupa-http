import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  createKeyValueItem,
  type KeyValueItem,
  type RequestBody,
} from "../../shared/models";
import { inferMimeFromFileName } from "./headers";
import { buildGraphqlPayload } from "./graphql";

/**
 * Strips `//` line comments and `/* ... *\/` block comments from JSONC content
 * without ever corrupting string literals (such as `"https://example.com"` or `\"`).
 */
export function stripJsonComments(input: string): string {
  let out = "";
  let i = 0;
  const len = input.length;

  let inString = false;
  let inSingleLineComment = false;
  let inMultiLineComment = false;

  while (i < len) {
    const ch = input[i] ?? "";
    const next = input[i + 1] ?? "";

    if (inSingleLineComment) {
      if (ch === "\n" || ch === "\r") {
        inSingleLineComment = false;
        out += ch;
      }
      i++;
      continue;
    }

    if (inMultiLineComment) {
      if (ch === "*" && next === "/") {
        inMultiLineComment = false;
        i += 2;
      } else {
        // Preserve newlines so line numbers stay aligned
        if (ch === "\n" || ch === "\r") {
          out += ch;
        }
        i++;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === "\\") {
        if (i + 1 < len) {
          out += next;
          i += 2;
          continue;
        }
      } else if (ch === '"') {
        inString = false;
      }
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
      inSingleLineComment = true;
      i += 2;
      continue;
    }

    if (ch === "/" && next === "*") {
      inMultiLineComment = true;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Strips trailing commas before `}` or `]` outside strings (helper for JSONC / JS object formatting).
 */
export function stripTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i] ?? "";
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += input[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < len && /\s/.test(input[j] ?? "")) {
        j++;
      }
      const nextNonWs = input[j];
      if (nextNonWs === "}" || nextNonWs === "]") {
        // Skip trailing comma
        i++;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Formats JSON or JSONC cleanly using the configured indent size.
 */
export function formatJson(content: string, indent = 2): string {
  const cleaned = stripTrailingCommas(stripJsonComments(content)).trim();
  if (!cleaned) return "";
  const parsed: unknown = JSON.parse(cleaned);
  return JSON.stringify(parsed, null, indent);
}

/**
 * Converts a JavaScript object literal (unquoted keys, single-quoted strings,
 * trailing commas, comments) into strict formatted JSON.
 */
export function convertJsObjectToJson(content: string, indent = 2): string {
  const noComments = stripJsonComments(content).trim();
  if (!noComments) return "";

  // First try direct JSON parse
  try {
    return JSON.stringify(JSON.parse(stripTrailingCommas(noComments)), null, indent);
  } catch {
    // Convert single-quoted strings to double-quoted and quote unquoted identifier keys
  }

  let normalized = "";
  let i = 0;
  const len = noComments.length;

  while (i < len) {
    const ch = noComments[i] ?? "";

    // Double-quoted string literal — copy verbatim
    if (ch === '"') {
      normalized += ch;
      i++;
      while (i < len) {
        const c = noComments[i] ?? "";
        normalized += c;
        if (c === "\\" && i + 1 < len) {
          normalized += noComments[i + 1] ?? "";
          i += 2;
          continue;
        }
        i++;
        if (c === '"') break;
      }
      continue;
    }

    // Single-quoted string literal -> convert to double-quoted
    if (ch === "'") {
      normalized += '"';
      i++;
      while (i < len) {
        const c = noComments[i] ?? "";
        if (c === "\\" && i + 1 < len) {
          const escaped = noComments[i + 1] ?? "";
          if (escaped === "'") {
            normalized += "'";
          } else {
            normalized += `\\${escaped}`;
          }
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

  // Quote unquoted object keys: `{ foo: 1, bar_2: "x" }` -> `{ "foo": 1, "bar_2": "x" }`
  normalized = normalized.replace(
    /([{,]\s*)([A-Za-z_$][A-Za-z0-9_$-]*)(\s*:)/g,
    '$1"$2"$3',
  );

  const cleaned = stripTrailingCommas(normalized);
  const parsed: unknown = JSON.parse(cleaned);
  return JSON.stringify(parsed, null, indent);
}

/**
 * Parses a raw `a=1&b=2` query string into `KeyValueItem[]` for Form URL-Encoded bodies.
 */
export function parseQueryStringToFormFields(raw: string): KeyValueItem[] {
  const cleaned = raw.trim().replace(/^\?/, "");
  if (!cleaned) return [];
  const params = new URLSearchParams(cleaned);
  const result: KeyValueItem[] = [];
  for (const [name, value] of params.entries()) {
    result.push(createKeyValueItem(name, value, true));
  }
  return result;
}

export interface BuiltRequestBody {
  buffer: Buffer | null;
  autoContentType?: string;
  multipartBoundary?: string;
}

export interface BuildBodyOptions {
  workspaceRoot?: string;
  interpolate: (text: string) => string;
}

function resolveLocalFilePath(rawPath: string, workspaceRoot?: string): string {
  const trimmed = rawPath.trim();
  if (path.isAbsolute(trimmed) || !workspaceRoot) {
    return trimmed;
  }
  return path.resolve(workspaceRoot, trimmed);
}

function escapeMultipartHeaderValue(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r|\n/g, "");
}

/**
 * Builds the outgoing HTTP body Buffer and automatic Content-Type metadata
 * for all Milestone 1 body formats (`none`, `json`, `xml`, `text`,
 * `formUrlEncoded`, `multipart`, `binary`).
 */
export async function buildRequestBody(
  body: RequestBody,
  options: BuildBodyOptions,
): Promise<BuiltRequestBody> {
  const { interpolate, workspaceRoot } = options;

  switch (body.type) {
    case "none":
      return { buffer: null };

    case "json": {
      const interpolated = interpolate(body.content);
      const stripped = stripJsonComments(interpolated);
      return {
        buffer: Buffer.from(stripped, "utf8"),
        autoContentType: "application/json",
      };
    }

    case "xml": {
      const interpolated = interpolate(body.content);
      return {
        buffer: Buffer.from(interpolated, "utf8"),
        autoContentType: "application/xml",
      };
    }

    case "text": {
      const interpolated = interpolate(body.content);
      return {
        buffer: Buffer.from(interpolated, "utf8"),
        autoContentType: "text/plain",
      };
    }

    case "formUrlEncoded": {
      const params = new URLSearchParams();
      for (const field of body.fields) {
        if (!field.enabled) continue;
        const name = interpolate(field.name);
        if (name === "" && field.value === "") continue;
        const value = interpolate(field.value);
        params.append(name, value);
      }
      return {
        buffer: Buffer.from(params.toString(), "utf8"),
        autoContentType: "application/x-www-form-urlencoded",
      };
    }

    case "multipart": {
      const boundary = `----TupaHttpBoundary${crypto.randomBytes(12).toString("hex")}`;
      const chunks: Buffer[] = [];
      const crlf = Buffer.from("\r\n", "utf8");

      for (const field of body.fields) {
        if (!field.enabled) continue;
        const name = interpolate(field.name);
        if (!name && !field.value) continue;

        chunks.push(Buffer.from(`--${boundary}\r\n`, "utf8"));

        if (field.kind === "file") {
          const rawPath = interpolate(field.value);
          if (!rawPath) {
            throw new Error(`Multipart file field "${name}" has no file path selected.`);
          }
          const resolvedPath = resolveLocalFilePath(rawPath, workspaceRoot);
          let fileBytes: Buffer;
          try {
            fileBytes = await fs.readFile(resolvedPath);
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new Error(
              `Multipart file not found or unreadable for field "${name}": ${resolvedPath} (${detail})`,
            );
          }
          const filename = path.basename(resolvedPath);
          const partContentType =
            (field.contentType ? interpolate(field.contentType).trim() : "") ||
            inferMimeFromFileName(filename);

          chunks.push(
            Buffer.from(
              `Content-Disposition: form-data; name="${escapeMultipartHeaderValue(name)}"; filename="${escapeMultipartHeaderValue(filename)}"\r\n`,
              "utf8",
            ),
          );
          chunks.push(Buffer.from(`Content-Type: ${partContentType}\r\n\r\n`, "utf8"));
          chunks.push(fileBytes);
          chunks.push(crlf);
        } else {
          const value = interpolate(field.value);
          const partContentType = field.contentType
            ? interpolate(field.contentType).trim()
            : "";
          chunks.push(
            Buffer.from(
              `Content-Disposition: form-data; name="${escapeMultipartHeaderValue(name)}"\r\n`,
              "utf8",
            ),
          );
          if (partContentType) {
            chunks.push(Buffer.from(`Content-Type: ${partContentType}\r\n`, "utf8"));
          }
          chunks.push(crlf);
          chunks.push(Buffer.from(value, "utf8"));
          chunks.push(crlf);
        }
      }

      chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
      return {
        buffer: Buffer.concat(chunks),
        autoContentType: `multipart/form-data; boundary=${boundary}`,
        multipartBoundary: boundary,
      };
    }

    case "binary": {
      const rawPath = interpolate(body.filePath);
      if (!rawPath) {
        return {
          buffer: Buffer.alloc(0),
          autoContentType: "application/octet-stream",
        };
      }
      const resolvedPath = resolveLocalFilePath(rawPath, workspaceRoot);
      let fileBytes: Buffer;
      try {
        fileBytes = await fs.readFile(resolvedPath);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Binary body file not found or unreadable: ${resolvedPath} (${detail})`);
      }
      return {
        buffer: fileBytes,
        autoContentType: inferMimeFromFileName(body.fileName ?? path.basename(resolvedPath)),
      };
    }

    case "graphql": {
      const serialized = buildGraphqlPayload(body.query, body.variables, interpolate);
      return {
        buffer: Buffer.from(serialized, "utf8"),
        autoContentType: "application/json",
      };
    }
  }
}
