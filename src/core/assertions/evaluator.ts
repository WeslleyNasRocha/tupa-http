import * as fs from "node:fs";
import * as path from "node:path";
import type {
  AssertionResult,
  Collection,
  DeclarativeAssertion,
  Folder,
  HttpRequest,
  HttpResponse,
  VariableExtraction,
  VariableScope,
} from "../../shared/models";
import { validateJsonSchema } from "./jsonSchema";
import { evaluateJsonQuery, parseXmlToJson } from "./query";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function assertionSignature(a: DeclarativeAssertion): string {
  return `${a.target}::${(a.property ?? "").trim().toLowerCase()}::${a.operator}`;
}

/**
 * Merges assertions hierarchically (`Request -> Inner Folder -> Outer Folder -> Collection`).
 * More specific assertions override ancestor assertions with the same (target, property, operator).
 */
export function mergeInheritedAssertions(
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
  request: HttpRequest,
): DeclarativeAssertion[] {
  const layers: DeclarativeAssertion[][] = [
    request.assertions,
    ...[...foldersOuterToInner].reverse().map((f) => f.settings.assertions),
    ...(collection ? [collection.settings.assertions] : []),
  ];

  const seenSignatures = new Set<string>();
  const merged: DeclarativeAssertion[] = [];

  for (const layer of layers) {
    for (const assertion of layer) {
      if (!assertion.enabled) continue;
      const sig = assertionSignature(assertion);
      if (seenSignatures.has(sig)) continue;
      seenSignatures.add(sig);
      merged.push(assertion);
    }
  }

  return merged;
}

/**
 * Merges variable extractions (`Request -> Inner Folder -> Outer Folder -> Collection`).
 */
export function mergeInheritedExtractions(
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
  request: HttpRequest,
): VariableExtraction[] {
  const layers: VariableExtraction[][] = [
    request.extractions,
    ...[...foldersOuterToInner].reverse().map((f) => f.settings.extractions),
    ...(collection ? [collection.settings.extractions] : []),
  ];

  const out: VariableExtraction[] = [];
  for (const layer of layers) {
    for (const ext of layer) {
      if (ext.enabled && ext.variableName.trim()) {
        out.push(ext);
      }
    }
  }
  return out;
}

function formatValueForDisplay(val: unknown): string {
  if (val === undefined) return "undefined";
  if (val === null) return "null";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
}

function isUrlString(val: string): boolean {
  try {
    const parsed = new URL(val);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function detectValueType(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

function parseJsonSafe(text: string): { ok: true; data: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" };
  }
}

function resolveSchemaObject(
  expectedRaw: string,
  workspaceRoot?: string,
): Record<string, unknown> {
  const trimmed = expectedRaw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  // Treat as file path reference
  const filePath =
    path.isAbsolute(trimmed) || !workspaceRoot
      ? trimmed
      : path.resolve(workspaceRoot, trimmed);
  const content = fs.readFileSync(filePath, "utf8");
  return JSON.parse(content) as Record<string, unknown>;
}

export function evaluateSingleAssertion(
  assertion: DeclarativeAssertion,
  response: HttpResponse,
  fullBodyText: string,
  interpolate: (template: string) => string,
  workspaceRoot?: string,
): AssertionResult {
  const expected = interpolate(assertion.expected ?? "");
  const prop = assertion.property ? interpolate(assertion.property).trim() : "";
  const label = prop
    ? `${assertion.target}(${prop}) ${assertion.operator} ${expected}`.trim()
    : `${assertion.target} ${assertion.operator} ${expected}`.trim();

  // Extract actual value & existence flag based on target
  let found = true;
  let actual: unknown;

  switch (assertion.target) {
    case "status":
      actual = response.status;
      break;
    case "responseTime":
      actual = response.timing.totalMs;
      break;
    case "contentLength":
      actual = response.bodySizeBytes;
      break;
    case "bodyText":
      actual = fullBodyText;
      break;
    case "header": {
      const lower = prop.toLowerCase();
      const match = response.headers.find((h) => h.name.toLowerCase() === lower);
      found = match !== undefined;
      actual = match?.value;
      break;
    }
    case "cookie": {
      const match = response.cookies.find((c) => c.name === prop);
      found = match !== undefined;
      actual = match?.value;
      break;
    }
    case "jsonQuery": {
      const parsed = parseJsonSafe(fullBodyText);
      if (!parsed.ok) {
        if (assertion.operator === "notExists") {
          return {
            id: assertion.id,
            source: "declarative",
            label,
            passed: true,
            expected,
            actual: "undefined",
          };
        }
        return {
          id: assertion.id,
          source: "declarative",
          label,
          passed: false,
          expected,
          actual: "(non-JSON response)",
          errorMessage: `Response body is not valid JSON: ${parsed.error}`,
        };
      }
      const qr = evaluateJsonQuery(parsed.data, prop || "$");
      found = qr.found;
      actual = qr.value;
      break;
    }
    case "xmlQuery": {
      try {
        const xmlObj = parseXmlToJson(fullBodyText);
        const qr = evaluateJsonQuery(xmlObj, prop || "$");
        found = qr.found;
        actual = qr.value;
      } catch (err) {
        return {
          id: assertion.id,
          source: "declarative",
          label,
          passed: false,
          expected,
          actual: "(invalid XML)",
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
      break;
    }
    case "jsonSchema": {
      const parsed = parseJsonSafe(fullBodyText);
      if (!parsed.ok) {
        return {
          id: assertion.id,
          source: "declarative",
          label: `jsonSchema matchesSchema`,
          passed: false,
          expected: "(JSON Schema)",
          actual: "(non-JSON response)",
          errorMessage: `Response body is not valid JSON: ${parsed.error}`,
        };
      }
      try {
        const schema = resolveSchemaObject(expected, workspaceRoot);
        const validation = validateJsonSchema(parsed.data, schema);
        return {
          id: assertion.id,
          source: "declarative",
          label: `jsonSchema matchesSchema`,
          passed: validation.valid,
          expected: "Valid JSON Schema",
          actual: validation.valid ? "Valid" : `${validation.errors.length} schema error(s)`,
          ...(validation.valid ? {} : { errorMessage: validation.errors.join("\n") }),
        };
      } catch (err) {
        return {
          id: assertion.id,
          source: "declarative",
          label: `jsonSchema matchesSchema`,
          passed: false,
          errorMessage: `Invalid JSON Schema: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }

  const actualStr = formatValueForDisplay(actual);
  let passed = false;
  let errorMessage: string | undefined;

  switch (assertion.operator) {
    case "exists":
      passed = found && actual !== undefined;
      break;
    case "notExists":
      passed = !found || actual === undefined;
      break;
    case "isNull":
      passed = found && actual === null;
      break;
    case "notNull":
      passed = found && actual !== null && actual !== undefined;
      break;
    case "eq":
      if (!found) {
        passed = false;
      } else if (typeof actual === "number" && expected !== "" && !Number.isNaN(Number(expected))) {
        passed = actual === Number(expected);
      } else if (typeof actual === "boolean") {
        passed = String(actual) === expected.toLowerCase();
      } else {
        passed = actualStr === expected;
      }
      break;
    case "neq":
      if (!found) {
        passed = true;
      } else if (typeof actual === "number" && expected !== "" && !Number.isNaN(Number(expected))) {
        passed = actual !== Number(expected);
      } else {
        passed = actualStr !== expected;
      }
      break;
    case "gt":
      passed = found && !Number.isNaN(Number(actual)) && !Number.isNaN(Number(expected)) && Number(actual) > Number(expected);
      break;
    case "gte":
      passed = found && !Number.isNaN(Number(actual)) && !Number.isNaN(Number(expected)) && Number(actual) >= Number(expected);
      break;
    case "lt":
      passed = found && !Number.isNaN(Number(actual)) && !Number.isNaN(Number(expected)) && Number(actual) < Number(expected);
      break;
    case "lte":
      passed = found && !Number.isNaN(Number(actual)) && !Number.isNaN(Number(expected)) && Number(actual) <= Number(expected);
      break;
    case "contains":
      passed = found && actualStr.includes(expected);
      break;
    case "notContains":
      passed = !found || !actualStr.includes(expected);
      break;
    case "startsWith":
      passed = found && actualStr.startsWith(expected);
      break;
    case "endsWith":
      passed = found && actualStr.endsWith(expected);
      break;
    case "matchesRegex": {
      try {
        const regex = new RegExp(expected);
        passed = found && regex.test(actualStr);
        if (!passed) {
          errorMessage = `Value "${actualStr}" did not match regex /${expected}/`;
        }
      } catch (err) {
        passed = false;
        errorMessage = `Invalid regex /${expected}/: ${err instanceof Error ? err.message : String(err)}`;
      }
      break;
    }
    case "isJson": {
      const wantJson = expected.trim().toLowerCase() !== "false";
      const parsed = parseJsonSafe(typeof actual === "string" ? actual : actualStr);
      passed = parsed.ok === wantJson;
      break;
    }
    case "isType":
      passed = found && detectValueType(actual) === expected.trim().toLowerCase();
      break;
    case "isEmail":
      passed = found && typeof actual === "string" && EMAIL_RE.test(actual);
      break;
    case "isUrl":
      passed = found && typeof actual === "string" && isUrlString(actual);
      break;
    case "count": {
      const targetLen = Number.parseInt(expected, 10);
      if (Number.isNaN(targetLen)) {
        passed = false;
        errorMessage = `Expected count "${expected}" is not a valid integer`;
      } else if (Array.isArray(actual) || typeof actual === "string") {
        passed = actual.length === targetLen;
      } else if (actual && typeof actual === "object") {
        passed = Object.keys(actual as Record<string, unknown>).length === targetLen;
      } else {
        passed = false;
      }
      break;
    }
    case "includes": {
      if (Array.isArray(actual)) {
        passed = actual.some((item) => formatValueForDisplay(item) === expected);
      } else {
        passed = found && actualStr.includes(expected);
      }
      break;
    }
    case "matchesSchema": {
      try {
        const schema = resolveSchemaObject(expected, workspaceRoot);
        const targetVal =
          typeof actual === "string" && parseJsonSafe(actual).ok
            ? (parseJsonSafe(actual) as { ok: true; data: unknown }).data
            : actual;
        const validation = validateJsonSchema(targetVal, schema);
        passed = validation.valid;
        if (!validation.valid) {
          errorMessage = validation.errors.join("\n");
        }
      } catch (err) {
        passed = false;
        errorMessage = `Invalid JSON Schema: ${err instanceof Error ? err.message : String(err)}`;
      }
      break;
    }
  }

  return {
    id: assertion.id,
    source: "declarative",
    label,
    passed,
    expected,
    actual: actualStr,
    ...(errorMessage ? { errorMessage } : {}),
  };
}

export function evaluateAssertions(
  assertions: DeclarativeAssertion[],
  response: HttpResponse,
  fullBodyText: string,
  interpolate: (template: string) => string,
  workspaceRoot?: string,
): AssertionResult[] {
  return assertions
    .filter((a) => a.enabled)
    .map((a) =>
      evaluateSingleAssertion(a, response, fullBodyText, interpolate, workspaceRoot),
    );
}

export interface EvaluatedExtraction {
  name: string;
  scope: VariableScope;
  value: string;
  shouldSet: boolean;
}

export function evaluateExtractions(
  extractions: VariableExtraction[],
  response: HttpResponse,
  fullBodyText: string,
  interpolate: (template: string) => string,
): EvaluatedExtraction[] {
  const results: EvaluatedExtraction[] = [];
  let cachedJson: { parsed: boolean; ok: boolean; data: unknown } = {
    parsed: false,
    ok: false,
    data: undefined,
  };
  let cachedXml: { parsed: boolean; data: Record<string, unknown> | null } = {
    parsed: false,
    data: null,
  };

  for (const ext of extractions) {
    if (!ext.enabled || !ext.variableName.trim()) continue;
    const varName = ext.variableName.trim();
    const expr = interpolate(ext.expression).trim();

    if (ext.mode === "setNull") {
      results.push({ name: varName, scope: ext.scope, value: "", shouldSet: true });
      continue;
    }

    let found = false;
    let rawVal: unknown;

    switch (ext.source) {
      case "jsonQuery": {
        if (!cachedJson.parsed) {
          const res = parseJsonSafe(fullBodyText);
          cachedJson = { parsed: true, ok: res.ok, data: res.ok ? res.data : undefined };
        }
        if (cachedJson.ok) {
          const qr = evaluateJsonQuery(cachedJson.data, expr || "$");
          found = qr.found;
          rawVal = qr.value;
        }
        break;
      }
      case "xmlQuery": {
        if (!cachedXml.parsed) {
          try {
            cachedXml = { parsed: true, data: parseXmlToJson(fullBodyText) };
          } catch {
            cachedXml = { parsed: true, data: null };
          }
        }
        if (cachedXml.data) {
          const qr = evaluateJsonQuery(cachedXml.data, expr || "$");
          found = qr.found;
          rawVal = qr.value;
        }
        break;
      }
      case "header": {
        const match = response.headers.find((h) => h.name.toLowerCase() === expr.toLowerCase());
        if (match) {
          found = true;
          rawVal = match.value;
        }
        break;
      }
      case "cookie": {
        const match = response.cookies.find((c) => c.name === expr);
        if (match) {
          found = true;
          rawVal = match.value;
        }
        break;
      }
      case "bodyText": {
        if (!expr) {
          found = true;
          rawVal = fullBodyText;
        } else {
          try {
            const re = new RegExp(expr);
            const m = re.exec(fullBodyText);
            if (m) {
              found = true;
              rawVal = m[1] !== undefined ? m[1] : m[0];
            }
          } catch {
            found = false;
          }
        }
        break;
      }
    }

    // Preserve falsy values (0, false, "") accurately!
    const isPresent = found && rawVal !== undefined && rawVal !== null;
    if (ext.mode === "ifPresent" && (!isPresent || rawVal === "")) {
      continue;
    }

    const stringValue =
      rawVal === undefined || rawVal === null
        ? ""
        : typeof rawVal === "string"
          ? rawVal
          : typeof rawVal === "number" || typeof rawVal === "boolean"
            ? String(rawVal)
            : JSON.stringify(rawVal);

    if (ext.mode === "always" || isPresent) {
      results.push({
        name: varName,
        scope: ext.scope,
        value: stringValue,
        shouldSet: true,
      });
    }
  }

  return results;
}
