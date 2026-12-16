import type {
  ChainConditionOperator,
  ChainedRequestRule,
  EntityId,
  ExecutionResult,
  ScriptLogEntry,
} from "../../shared/models";

export const DEFAULT_MAX_CHAIN_DEPTH = 10;

export type ChainSource = "collection" | "folder" | "request";

export interface ResolvedChainRule extends ChainedRequestRule {
  source: ChainSource;
  folderIndex?: number;
}

export type ChainStepOutcome = "executed" | "skipped" | "failed" | "blocked";

export interface ChainTraceEntry {
  ruleId: EntityId;
  targetRequestId: EntityId;
  source?: ChainSource;
  depth: number;
  outcome: ChainStepOutcome;
  conditionEvaluated: boolean;
  conditionMatched: boolean;
  conditionDetail?: string;
  reason?: string;
  durationMs: number;
  status?: number;
  passedAssertions?: number;
  failedAssertions?: number;
  errorMessage?: string;
  result?: ExecutionResult;
  timestamp: string;
}

export interface ChildChainContext {
  callStack: readonly EntityId[];
  depth: number;
}

export interface ChainExecutionContext {
  /** ID of the request currently executing pre-request chains (guards against self-chaining). */
  currentRequestId?: EntityId;
  /** Active ancestor request ID stack (guards against transitive cycles A -> B -> A). */
  callStack?: readonly EntityId[];
  /** Current chain nesting depth (0 for top-level request). */
  depth?: number;
  /** Maximum allowed chain nesting depth (defaults to DEFAULT_MAX_CHAIN_DEPTH = 10). */
  maxDepth?: number;
  /** Optional live variable getter consulted on every rule so earlier chain mutations take immediate effect. */
  getVariable?: (name: string) => string | undefined;
  /** Live template interpolator (`{{var}}` and `{{$system}}` tokens). */
  interpolate: (template: string) => string;
  /** Callback that executes a chained target request and returns its ExecutionResult. */
  executeRequest: (
    targetRequestId: EntityId,
    childContext: ChildChainContext,
  ) => Promise<ExecutionResult>;
  /** Optional abort signal for user cancellation. */
  signal?: AbortSignal;
}

export interface ChainExecutionSummary {
  ok: boolean;
  aborted: boolean;
  abortCode?: "ERR_CHAIN_FAILED" | "ERR_CHAIN_CYCLE" | "ERR_CHAIN_MAX_DEPTH" | "ABORT_ERR";
  abortReason?: string;
  executedCount: number;
  skippedCount: number;
  failedCount: number;
  traces: ChainTraceEntry[];
  logs: ScriptLogEntry[];
}

function normalizeConditionValue(
  value: string | number | boolean | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function parseStrictFiniteNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function compareOrdered(actual: string, expected: string): number {
  const actualNum = parseStrictFiniteNumber(actual);
  const expectedNum = parseStrictFiniteNumber(expected);
  if (actualNum !== null && expectedNum !== null) {
    if (actualNum < expectedNum) return -1;
    if (actualNum > expectedNum) return 1;
    return 0;
  }
  if (actual < expected) return -1;
  if (actual > expected) return 1;
  return 0;
}

/**
 * Evaluates a declarative request chaining condition across all supported operators:
 * `*` (always), `=`, `!=`, `<`, `<=`, `>`, `>=`, `*=` (contains), `^=` (startsWith), `$=` (endsWith).
 */
export function evaluateChainCondition(
  actualValue: string | number | boolean | null | undefined,
  operator: ChainConditionOperator,
  expectedValue?: string | number | boolean | null,
): boolean {
  const actual = normalizeConditionValue(actualValue);
  const expected = normalizeConditionValue(expectedValue);

  switch (operator) {
    case "*":
      return true;
    case "=":
      return actual === expected;
    case "!=":
      return actual !== expected;
    case "<":
      return compareOrdered(actual, expected) < 0;
    case "<=":
      return compareOrdered(actual, expected) <= 0;
    case ">":
      return compareOrdered(actual, expected) > 0;
    case ">=":
      return compareOrdered(actual, expected) >= 0;
    case "*=":
      return actual.includes(expected);
    case "^=":
      return actual.startsWith(expected);
    case "$=":
      return actual.endsWith(expected);
    default: {
      const exhaustive: never = operator;
      throw new Error(`Unsupported chain condition operator: ${String(exhaustive)}`);
    }
  }
}

/**
 * Resolves the deterministic pre-request chain sequence across hierarchy scopes:
 * `Collection -> Outer Folder -> ... -> Inner Folder -> Request`.
 *
 * Accepts `folderChains` as either a flat array of rules or an outer-to-inner array
 * of per-folder rule arrays. Filters out disabled rules and rules missing a `targetRequestId`.
 */
export function resolveChainSequence(
  collectionChains?: readonly ChainedRequestRule[],
  folderChains?: readonly (ChainedRequestRule | readonly ChainedRequestRule[])[],
  requestChains?: readonly ChainedRequestRule[],
): ResolvedChainRule[] {
  const resolved: ResolvedChainRule[] = [];

  if (collectionChains) {
    for (const rule of collectionChains) {
      if (!rule.enabled || !rule.targetRequestId.trim()) continue;
      resolved.push({ ...rule, source: "collection" });
    }
  }

  if (folderChains) {
    for (let idx = 0; idx < folderChains.length; idx++) {
      const entry = folderChains[idx];
      if (!entry) continue;
      if (Array.isArray(entry)) {
        for (const rule of entry as readonly ChainedRequestRule[]) {
          if (!rule.enabled || !rule.targetRequestId.trim()) continue;
          resolved.push({ ...rule, source: "folder", folderIndex: idx });
        }
      } else {
        const rule = entry as ChainedRequestRule;
        if (!rule.enabled || !rule.targetRequestId.trim()) continue;
        resolved.push({ ...rule, source: "folder", folderIndex: 0 });
      }
    }
  }

  if (requestChains) {
    for (const rule of requestChains) {
      if (!rule.enabled || !rule.targetRequestId.trim()) continue;
      resolved.push({ ...rule, source: "request" });
    }
  }

  return resolved;
}

function resolveConditionActual(
  rawVar: string | undefined,
  context: ChainExecutionContext,
): string {
  const trimmed = (rawVar ?? "").trim();
  if (!trimmed) return "";

  if (trimmed.includes("{{")) {
    const interpolated = context.interpolate(trimmed);
    // If a single `{{varName}}` placeholder was left unresolved by the interpolator,
    // check `getVariable` and otherwise treat as empty string so `{{token}} == ""` matches!
    const singleToken = trimmed.match(/^\{\{\s*([^}|]+?)\s*\}\}$/);
    if (singleToken?.[1]) {
      const varName = singleToken[1].trim();
      if (!varName.startsWith("$") && interpolated === trimmed) {
        return context.getVariable ? (context.getVariable(varName) ?? "") : "";
      }
    }
    return interpolated;
  }

  if (context.getVariable) {
    return context.getVariable(trimmed) ?? "";
  }

  const template = `{{${trimmed}}}`;
  const interpolated = context.interpolate(template);
  return interpolated === template ? "" : interpolated;
}

function formatConditionDetail(
  rule: ChainedRequestRule,
  actual: string,
  expected: string,
): string {
  if (rule.conditionOperator === "*") {
    return "always (*)";
  }
  const lhsLabel = (rule.conditionVariable ?? "").trim() || "(empty)";
  return `${lhsLabel} (${JSON.stringify(actual)}) ${rule.conditionOperator} ${JSON.stringify(expected)}`;
}

function getSource(rule: ChainedRequestRule | ResolvedChainRule): ChainSource | undefined {
  return "source" in rule ? rule.source : undefined;
}

/**
 * Executes an ordered sequence of declarative pre-request chain rules with:
 * - Live condition evaluation (`*`, `=`, `!=`, `<`, `<=`, `>`, `>=`, `*=`, `^=`, `$=`)
 * - Immediate visibility of variables updated by earlier chained requests
 * - Configurable `stopOnFail` abort on network error or failed assertions
 * - Direct and transitive cycle protection + max recursion depth guard
 * - Structured trace entries and `ScriptLogEntry[]` for logging and UI display
 */
export async function executePreRequestChains(
  chains: readonly (ChainedRequestRule | ResolvedChainRule)[],
  context: ChainExecutionContext,
): Promise<ChainExecutionSummary> {
  const traces: ChainTraceEntry[] = [];
  const logs: ScriptLogEntry[] = [];

  const currentDepth = context.depth ?? 0;
  const maxDepth = context.maxDepth ?? DEFAULT_MAX_CHAIN_DEPTH;

  const activeStack: EntityId[] = [...(context.callStack ?? [])];
  if (
    context.currentRequestId &&
    activeStack[activeStack.length - 1] !== context.currentRequestId
  ) {
    activeStack.push(context.currentRequestId);
  }

  let executedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const rule of chains) {
    const timestamp = new Date().toISOString();
    const source = getSource(rule);

    if (context.signal?.aborted) {
      const abortReason = "Pre-request chain execution canceled.";
      logs.push({
        timestamp,
        phase: "pre",
        level: "warn",
        message: abortReason,
      });
      return {
        ok: false,
        aborted: true,
        abortCode: "ABORT_ERR",
        abortReason,
        executedCount,
        skippedCount,
        failedCount,
        traces,
        logs,
      };
    }

    // Handle disabled rules gracefully if passed directly without resolveChainSequence
    if (!rule.enabled) {
      skippedCount++;
      traces.push({
        ruleId: rule.id,
        targetRequestId: rule.targetRequestId,
        ...(source ? { source } : {}),
        depth: currentDepth,
        outcome: "skipped",
        conditionEvaluated: false,
        conditionMatched: false,
        reason: "disabled",
        durationMs: 0,
        timestamp,
      });
      continue;
    }

    if (!rule.targetRequestId.trim()) {
      skippedCount++;
      traces.push({
        ruleId: rule.id,
        targetRequestId: rule.targetRequestId,
        ...(source ? { source } : {}),
        depth: currentDepth,
        outcome: "skipped",
        conditionEvaluated: false,
        conditionMatched: false,
        reason: "missing-target",
        durationMs: 0,
        timestamp,
      });
      continue;
    }

    // Evaluate condition against current live variable state
    const actualVal =
      rule.conditionOperator === "*"
        ? ""
        : resolveConditionActual(rule.conditionVariable, context);
    const expectedVal =
      rule.conditionOperator === "*"
        ? ""
        : context.interpolate(rule.conditionValue ?? "");
    const conditionDetail = formatConditionDetail(rule, actualVal, expectedVal);
    const matched = evaluateChainCondition(actualVal, rule.conditionOperator, expectedVal);

    if (!matched) {
      skippedCount++;
      traces.push({
        ruleId: rule.id,
        targetRequestId: rule.targetRequestId,
        ...(source ? { source } : {}),
        depth: currentDepth,
        outcome: "skipped",
        conditionEvaluated: true,
        conditionMatched: false,
        conditionDetail,
        reason: "condition-not-met",
        durationMs: 0,
        timestamp,
      });
      logs.push({
        timestamp,
        phase: "pre",
        level: "info",
        message: `Skipped chained request "${rule.targetRequestId}": condition not met (${conditionDetail}).`,
      });
      continue;
    }

    // Max recursion depth guard
    if (currentDepth >= maxDepth) {
      failedCount++;
      const errorMessage = `Maximum request chain recursion depth (${maxDepth}) exceeded before invoking "${rule.targetRequestId}".`;
      traces.push({
        ruleId: rule.id,
        targetRequestId: rule.targetRequestId,
        ...(source ? { source } : {}),
        depth: currentDepth,
        outcome: "blocked",
        conditionEvaluated: true,
        conditionMatched: true,
        conditionDetail,
        reason: "max-depth-exceeded",
        durationMs: 0,
        errorMessage,
        timestamp,
      });
      logs.push({
        timestamp,
        phase: "pre",
        level: "error",
        message: errorMessage,
      });
      return {
        ok: false,
        aborted: true,
        abortCode: "ERR_CHAIN_MAX_DEPTH",
        abortReason: errorMessage,
        executedCount,
        skippedCount,
        failedCount,
        traces,
        logs,
      };
    }

    // Cycle detection guard (direct A -> A or transitive A -> B -> A)
    if (activeStack.includes(rule.targetRequestId)) {
      failedCount++;
      const cyclePath = [...activeStack, rule.targetRequestId].join(" -> ");
      const errorMessage = `Request chain cycle detected: ${cyclePath}`;
      traces.push({
        ruleId: rule.id,
        targetRequestId: rule.targetRequestId,
        ...(source ? { source } : {}),
        depth: currentDepth,
        outcome: "blocked",
        conditionEvaluated: true,
        conditionMatched: true,
        conditionDetail,
        reason: "cycle-detected",
        durationMs: 0,
        errorMessage,
        timestamp,
      });
      logs.push({
        timestamp,
        phase: "pre",
        level: "error",
        message: errorMessage,
      });
      return {
        ok: false,
        aborted: true,
        abortCode: "ERR_CHAIN_CYCLE",
        abortReason: errorMessage,
        executedCount,
        skippedCount,
        failedCount,
        traces,
        logs,
      };
    }

    // Execute the chained target request
    const startMs = performance.now();
    const childContext: ChildChainContext = {
      callStack: [...activeStack, rule.targetRequestId],
      depth: currentDepth + 1,
    };

    let result: ExecutionResult | undefined;
    let thrownError: string | undefined;

    try {
      result = await context.executeRequest(rule.targetRequestId, childContext);
    } catch (err) {
      thrownError = err instanceof Error ? err.message : String(err);
    }

    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    const passedAssertions = result
      ? result.assertionResults.filter((a) => a.passed).length
      : 0;
    const failedAssertionsList = result
      ? result.assertionResults.filter((a) => !a.passed)
      : [];
    const failedAssertions = failedAssertionsList.length;

    const hasError = Boolean(thrownError) || Boolean(result?.error) || failedAssertions > 0;

    if (hasError) {
      failedCount++;
      const errorMessage =
        thrownError ??
        result?.error?.message ??
        `${failedAssertions} assertion(s) failed: ${failedAssertionsList
          .map((a) => a.label)
          .join(", ")}`;

      traces.push({
        ruleId: rule.id,
        targetRequestId: rule.targetRequestId,
        ...(source ? { source } : {}),
        depth: currentDepth,
        outcome: "failed",
        conditionEvaluated: true,
        conditionMatched: true,
        conditionDetail,
        reason: thrownError || result?.error ? "request-error" : "assertion-failed",
        durationMs,
        ...(result?.response?.status !== undefined ? { status: result.response.status } : {}),
        passedAssertions,
        failedAssertions,
        errorMessage,
        ...(result ? { result } : {}),
        timestamp: new Date().toISOString(),
      });

      logs.push({
        timestamp: new Date().toISOString(),
        phase: "pre",
        level: "error",
        message: `Chained request "${rule.targetRequestId}" failed: ${errorMessage}`,
      });

      if (rule.stopOnFail) {
        return {
          ok: false,
          aborted: true,
          abortCode: "ERR_CHAIN_FAILED",
          abortReason: `Chained request "${rule.targetRequestId}" failed (stopOnFail=true): ${errorMessage}`,
          executedCount,
          skippedCount,
          failedCount,
          traces,
          logs,
        };
      }
      continue;
    }

    executedCount++;
    traces.push({
      ruleId: rule.id,
      targetRequestId: rule.targetRequestId,
      ...(source ? { source } : {}),
      depth: currentDepth,
      outcome: "executed",
      conditionEvaluated: true,
      conditionMatched: true,
      conditionDetail,
      durationMs,
      ...(result?.response?.status !== undefined ? { status: result.response.status } : {}),
      passedAssertions,
      failedAssertions,
      ...(result ? { result } : {}),
      timestamp: new Date().toISOString(),
    });

    logs.push({
      timestamp: new Date().toISOString(),
      phase: "pre",
      level: "info",
      message: `Executed chained request "${rule.targetRequestId}" (${result?.response?.status ?? "ok"}, ${durationMs} ms) [${conditionDetail}].`,
    });
  }

  return {
    ok: failedCount === 0,
    aborted: false,
    executedCount,
    skippedCount,
    failedCount,
    traces,
    logs,
  };
}
