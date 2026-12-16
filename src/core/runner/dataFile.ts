import * as fs from "node:fs/promises";
import * as path from "node:path";

export type DataRow = Record<string, string | number | boolean>;

/**
 * RFC 4180 CSV parser supporting quoted fields, embedded commas/newlines,
 * escaped double quotes (`""`), and UTF-8 BOM.
 */
export function parseCsvRows(rawCsv: string): DataRow[] {
  const text = rawCsv.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i] ?? "";
    const next = text[i + 1] ?? "";

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (ch === '"') {
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }

    if (ch === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }

    if (ch === "\r" && next === "\n") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      i += 2;
      continue;
    }

    if (ch === "\n" || ch === "\r") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      i++;
      continue;
    }

    field += ch;
    i++;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  // Drop empty trailing lines
  const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length < 2) return [];

  const headers = nonEmpty[0]!.map((h) => h.trim());
  const out: DataRow[] = [];

  for (let r = 1; r < nonEmpty.length; r++) {
    const cells = nonEmpty[r]!;
    const obj: DataRow = {};
    for (let c = 0; c < headers.length; c++) {
      const header = headers[c];
      if (!header) continue;
      obj[header] = cells[c] ?? "";
    }
    out.push(obj);
  }

  return out;
}

/**
 * Parses a JSON array-of-objects data file into `DataRow[]`.
 * Nested objects/arrays are JSON-serialized cleanly so `{{obj}}` and `{{obj | prop 'x'}}` work.
 */
export function parseJsonDataRows(rawJson: string): DataRow[] {
  const parsed: unknown = JSON.parse(rawJson.replace(/^\uFEFF/, ""));
  if (!Array.isArray(parsed)) {
    throw new Error("JSON data file must contain a top-level array of objects.");
  }

  const out: DataRow[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row: DataRow = {};
    for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
      if (v === null || v === undefined) {
        row[k] = "";
      } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        row[k] = v;
      } else {
        row[k] = JSON.stringify(v);
      }
    }
    out.push(row);
  }

  return out;
}

export async function loadRunnerDataFile(
  filePath: string,
  workspaceRoot?: string,
): Promise<DataRow[]> {
  const trimmed = filePath.trim();
  if (!trimmed) return [];
  const resolved =
    path.isAbsolute(trimmed) || !workspaceRoot
      ? trimmed
      : path.resolve(workspaceRoot, trimmed);
  const content = await fs.readFile(resolved, "utf8");
  if (resolved.toLowerCase().endsWith(".json")) {
    return parseJsonDataRows(content);
  }
  return parseCsvRows(content);
}
