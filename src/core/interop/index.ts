export * from "./yaml";
export * from "./curl";
export * from "./postman";
export * from "./openapi";
export * from "./insomnia";
export * from "./hoppscotch";
export * from "./dotenv";
export * from "./native";

import { NATIVE_BUNDLE_FORMAT } from "./native";
import { parseYaml } from "./yaml";

export type ImportFormat =
  | "curl"
  | "postman-collection"
  | "postman-environment"
  | "openapi-json"
  | "openapi-yaml"
  | "insomnia-v4"
  | "insomnia-v5"
  | "hoppscotch-collection"
  | "hoppscotch-environment"
  | "tupa-native"
  | "dotenv"
  | "unknown";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function detectFromParsedObject(
  parsed: unknown,
  wasJson: boolean,
): ImportFormat | null {
  // Handle array exports (Hoppscotch collections/environments or bulk native bundles)
  if (Array.isArray(parsed)) {
    const first = parsed[0];
    if (!isRecord(first)) return null;
    if (
      first.format === NATIVE_BUNDLE_FORMAT ||
      (first.schemaVersion === 1 &&
        (isRecord(first.collection) ||
          isRecord(first.settings) ||
          first.kind === "named" ||
          first.kind === "global" ||
          first.kind === "local"))
    ) {
      return "tupa-native";
    }
    if (Array.isArray(first.folders) || Array.isArray(first.requests)) {
      return "hoppscotch-collection";
    }
    if (typeof first.name === "string" && Array.isArray(first.variables)) {
      return "hoppscotch-environment";
    }
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  // Native Tupã HTTP format
  if (
    parsed.format === NATIVE_BUNDLE_FORMAT ||
    (parsed.schemaVersion === 1 &&
      (isRecord(parsed.collection) ||
        isRecord(parsed.settings) ||
        parsed.kind === "named" ||
        parsed.kind === "global" ||
        parsed.kind === "local" ||
        (Array.isArray(parsed.queryParams) && Array.isArray(parsed.pathParams))))
  ) {
    return "tupa-native";
  }

  // OpenAPI 3.x / Swagger 2.0
  if (
    (typeof parsed.openapi === "string" && parsed.openapi.startsWith("3.")) ||
    parsed.swagger === "2.0"
  ) {
    return wasJson ? "openapi-json" : "openapi-yaml";
  }

  // Insomnia v4
  if (parsed._type === "export" && Array.isArray(parsed.resources)) {
    return "insomnia-v4";
  }

  // Insomnia v5 (YAML or JSON)
  if (
    typeof parsed.type === "string" &&
    parsed.type.toLowerCase().includes("insomnia.rest")
  ) {
    return "insomnia-v5";
  }

  // Postman Collection (v2.0 / v2.1)
  if (isRecord(parsed.info)) {
    const schema = typeof parsed.info.schema === "string" ? parsed.info.schema : "";
    if (
      schema.includes("getpostman.com") ||
      (typeof parsed.info.name === "string" && Array.isArray(parsed.item))
    ) {
      return "postman-collection";
    }
  }

  // Postman Environment / Globals
  if (
    typeof parsed._postman_variable_scope === "string" ||
    (typeof parsed.name === "string" &&
      Array.isArray(parsed.values) &&
      !Array.isArray(parsed.variables))
  ) {
    return "postman-environment";
  }

  // Hoppscotch Collection
  if (
    typeof parsed.name === "string" &&
    (Array.isArray(parsed.folders) || Array.isArray(parsed.requests))
  ) {
    return "hoppscotch-collection";
  }

  // Hoppscotch Environment
  if (
    typeof parsed.name === "string" &&
    Array.isArray(parsed.variables) &&
    !isRecord(parsed.settings)
  ) {
    return "hoppscotch-environment";
  }

  return null;
}

function looksLikeDotEnv(content: string): boolean {
  const lines = content
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

  if (lines.length === 0) return false;

  let assignments = 0;
  for (const line of lines) {
    if (/^(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=/.test(line)) {
      assignments++;
    }
  }

  // At least one assignment and majority of non-continuation lines look like assignments
  return assignments > 0 && assignments >= Math.ceil(lines.length / 2);
}

/**
 * Automatically detects the import format of raw text content (cURL, Postman,
 * OpenAPI JSON/YAML, Insomnia v4/v5, Hoppscotch, Tupã native JSON, or `.env`).
 */
export function detectImportFormat(content: string): ImportFormat {
  const trimmed = content.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    return "unknown";
  }

  // 1. cURL command (including optional leading `$ ` prompt or `curl.exe`)
  if (/^(?:\$\s+)?(?:[^\s]*[/\\])?curl(?:\.exe)?(?:\s+|$)/i.test(trimmed)) {
    return "curl";
  }

  // 2. JSON formats
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const detected = detectFromParsedObject(parsed, true);
      if (detected) return detected;
    } catch {
      // Not valid JSON; continue to YAML / dotenv heuristics
    }
  }

  // 3. YAML formats (OpenAPI 3.x / Swagger 2.0 / Insomnia v5)
  if (
    /^(?:---\s*\n)?\s*(?:openapi|swagger|type)\s*:/m.test(trimmed)
  ) {
    try {
      const parsed = parseYaml(trimmed);
      const detected = detectFromParsedObject(parsed, false);
      if (detected) return detected;
    } catch {
      // Fall through
    }
  }

  // 4. `.env` format
  if (looksLikeDotEnv(trimmed)) {
    return "dotenv";
  }

  return "unknown";
}
