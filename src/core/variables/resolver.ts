import { MAX_VARIABLE_RECURSION_DEPTH } from "../../shared/constants";
import type {
  Environment,
  EnvironmentVariable,
  ResolvedVariablePreview,
  VariableScope,
} from "../../shared/models";
import { evaluateDynamicVariable, type DynamicVarContext } from "./dynamicVars";
import { applyPipeFilters, splitPipeSegments } from "./filters";

export interface ScopedVariableEntry {
  name: string;
  value: string;
  scope: VariableScope;
  secret: boolean;
}

export interface VariableScopeInput {
  requestVars?: Record<string, string | number | boolean>;
  iterationVars?: Record<string, string | number | boolean>;
  collectionVars?: EnvironmentVariable[];
  localEnv?: Environment | null;
  activeEnv?: Environment | null;
  globalEnv?: Environment | null;
  localOverridesActive?: boolean;
}

export interface InterpolationWarning {
  variable: string;
  reason: "unresolved" | "cycle" | "maxDepth";
  message: string;
}

export interface InterpolationResult {
  value: string;
  warnings: InterpolationWarning[];
}

function normalizeScalarValue(val: string | number | boolean): string {
  return String(val);
}

/**
 * Builds the flat resolved variable table obeying Tupã HTTP's strict precedence:
 * 1. Request / Runtime variables
 * 2. Iteration Data variables
 * 3. Collection variables
 * 4. Local vs Active environment (controlled by `localOverridesActive`, default true)
 * 5. Global environment
 */
export function buildVariableMap(
  input: VariableScopeInput,
): Map<string, ScopedVariableEntry> {
  const map = new Map<string, ScopedVariableEntry>();
  const localOverridesActive = input.localOverridesActive ?? true;

  const applyEnvVars = (
    vars: EnvironmentVariable[] | undefined,
    scope: VariableScope,
  ): void => {
    if (!vars) return;
    for (const v of vars) {
      if (!v.enabled) continue;
      const key = v.name.trim();
      if (!key) continue;
      map.set(key, {
        name: key,
        value: v.value,
        scope,
        secret: Boolean(v.secret),
      });
    }
  };

  // Lowest to highest precedence (later writes override earlier ones)
  applyEnvVars(input.globalEnv?.variables, "global");

  if (localOverridesActive) {
    applyEnvVars(input.activeEnv?.variables, "active");
    applyEnvVars(input.localEnv?.variables, "local");
  } else {
    applyEnvVars(input.localEnv?.variables, "local");
    applyEnvVars(input.activeEnv?.variables, "active");
  }

  applyEnvVars(input.collectionVars, "collection");

  if (input.iterationVars) {
    for (const [key, rawVal] of Object.entries(input.iterationVars)) {
      if (rawVal === undefined || rawVal === null) continue;
      map.set(key, {
        name: key,
        value: normalizeScalarValue(rawVal),
        scope: "request",
        secret: false,
      });
    }
  }

  if (input.requestVars) {
    for (const [key, rawVal] of Object.entries(input.requestVars)) {
      if (rawVal === undefined || rawVal === null) continue;
      map.set(key, {
        name: key,
        value: normalizeScalarValue(rawVal),
        scope: "request",
        secret: false,
      });
    }
  }

  return map;
}

/**
 * Finds all `{{...}}` tokens cleanly without using String.prototype.replace
 * backreference pitfalls (`$&`, `$1`, `$$`).
 */
export function interpolateString(
  template: string,
  variables: Map<string, ScopedVariableEntry>,
  dynamicCtx: DynamicVarContext = {},
): InterpolationResult {
  const warnings: InterpolationWarning[] = [];
  const value = resolveText(template, variables, dynamicCtx, new Set<string>(), 0, warnings);
  return { value, warnings };
}

function resolveText(
  input: string,
  variables: Map<string, ScopedVariableEntry>,
  dynamicCtx: DynamicVarContext,
  visiting: Set<string>,
  depth: number,
  warnings: InterpolationWarning[],
): string {
  if (!input.includes("{{")) {
    return input;
  }

  if (depth > MAX_VARIABLE_RECURSION_DEPTH) {
    warnings.push({
      variable: input,
      reason: "maxDepth",
      message: `Maximum variable interpolation depth (${MAX_VARIABLE_RECURSION_DEPTH}) exceeded.`,
    });
    return input;
  }

  let output = "";
  let cursor = 0;

  while (cursor < input.length) {
    const start = input.indexOf("{{", cursor);
    if (start === -1) {
      output += input.slice(cursor);
      break;
    }

    output += input.slice(cursor, start);

    const end = input.indexOf("}}", start + 2);
    if (end === -1) {
      output += input.slice(start);
      break;
    }

    const rawToken = input.slice(start, end + 2);
    const expr = input.slice(start + 2, end).trim();

    if (!expr) {
      output += rawToken;
      cursor = end + 2;
      continue;
    }

    const pipeSegments = splitPipeSegments(expr);
    const baseExpr = pipeSegments[0] ?? "";
    const filterSegments = pipeSegments.slice(1);

    let resolvedBase: string | undefined;

    // Quoted literal base e.g. {{'hello world' | upper}}
    const quotedBase = baseExpr.match(/^(['"])(.*)\1$/);
    if (quotedBase) {
      resolvedBase = quotedBase[2] ?? "";
    } else if (baseExpr.startsWith("$")) {
      // Dynamic system variable (`{{$...}}`)
      const dynamicVal = evaluateDynamicVariable(baseExpr, dynamicCtx);
      if (dynamicVal !== undefined) {
        resolvedBase = dynamicVal;
      } else {
        warnings.push({
          variable: baseExpr,
          reason: "unresolved",
          message: `Unresolved dynamic variable: ${rawToken}`,
        });
        output += rawToken;
        cursor = end + 2;
        continue;
      }
    } else {
      // Standard scoped variable lookup
      const entry = variables.get(baseExpr);
      if (entry === undefined) {
        warnings.push({
          variable: baseExpr,
          reason: "unresolved",
          message: `Unresolved variable: ${rawToken}`,
        });
        output += rawToken;
        cursor = end + 2;
        continue;
      }

      if (visiting.has(baseExpr)) {
        warnings.push({
          variable: baseExpr,
          reason: "cycle",
          message: `Circular variable reference detected for "${baseExpr}".`,
        });
        output += rawToken;
        cursor = end + 2;
        continue;
      }

      const nextVisiting = new Set(visiting);
      nextVisiting.add(baseExpr);
      resolvedBase = resolveText(
        entry.value,
        variables,
        dynamicCtx,
        nextVisiting,
        depth + 1,
        warnings,
      );
    }

    if (filterSegments.length > 0) {
      try {
        const filtered = applyPipeFilters(resolvedBase, filterSegments, {
          workspaceRoot: dynamicCtx.workspaceRoot,
          resolveVar: (varName) => {
            const found = variables.get(varName);
            if (!found) return undefined;
            return resolveText(
              found.value,
              variables,
              dynamicCtx,
              new Set(visiting),
              depth + 1,
              warnings,
            );
          },
        });
        output += filtered;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        warnings.push({
          variable: expr,
          reason: "unresolved",
          message: `Filter error in ${rawToken}: ${detail}`,
        });
        output += rawToken;
      }
    } else {
      output += resolvedBase;
    }

    cursor = end + 2;
  }

  return output;
}

/**
 * Extracts all non-empty secret values (resolved) so logs/UI can mask them reliably.
 */
export function collectSecretValues(
  variables: Map<string, ScopedVariableEntry>,
  dynamicCtx: DynamicVarContext = {},
): string[] {
  const secrets = new Set<string>();
  for (const entry of variables.values()) {
    if (!entry.secret) continue;
    if (entry.value.length > 0) {
      secrets.add(entry.value);
      const resolved = interpolateString(entry.value, variables, dynamicCtx).value;
      if (resolved.length > 0) {
        secrets.add(resolved);
      }
    }
  }
  // Sort longest-first to avoid partial masking collisions
  return Array.from(secrets).sort((a, b) => b.length - a.length);
}

/**
 * Replaces any occurrence of secret values in `text` with `••••••••`.
 */
export function redactSecrets(text: string, secretValues: readonly string[]): string {
  let result = text;
  for (const secret of secretValues) {
    if (!secret) continue;
    if (result.includes(secret)) {
      result = result.split(secret).join("••••••••");
    }
  }
  return result;
}

/**
 * Builds the UI preview map for Webview hover popovers & autocomplete.
 * Secret values are masked before crossing the Extension Host -> Webview boundary.
 */
export function buildResolvedPreviewMap(
  variables: Map<string, ScopedVariableEntry>,
  dynamicCtx: DynamicVarContext = {},
): Record<string, ResolvedVariablePreview> {
  const out: Record<string, ResolvedVariablePreview> = {};
  for (const [name, entry] of variables.entries()) {
    const resolved = entry.secret
      ? "••••••••"
      : interpolateString(entry.value, variables, dynamicCtx).value;
    out[name] = {
      value: resolved,
      scope: entry.scope,
      secret: entry.secret,
    };
  }
  return out;
}
