import React, { useId, useMemo } from "react";
import {
  generateId,
  type ChainConditionOperator,
  type ChainedRequestRule,
  type EntityId,
  type HttpMethod,
  type ResolvedVariablePreview,
} from "../../shared/models";
import { MethodBadge } from "./MethodBadge";

export interface ChainableRequestOption {
  id: EntityId;
  name: string;
  method: HttpMethod;
  url?: string;
  collectionName?: string;
  folderPath?: string[];
}

export interface InheritedChainPreview {
  sourceLabel: string;
  rule: ChainedRequestRule;
}

export interface ChainingEditorProps {
  chains: ChainedRequestRule[];
  availableRequests: readonly ChainableRequestOption[];
  currentRequestId?: EntityId;
  resolvedVariables?: Record<string, ResolvedVariablePreview>;
  inheritedChains?: readonly InheritedChainPreview[];
  onChange: (next: ChainedRequestRule[]) => void;
  readOnly?: boolean;
}

export const CHAIN_CONDITION_OPERATORS: ReadonlyArray<{
  value: ChainConditionOperator;
  label: string;
  description: string;
}> = [
  { value: "*", label: "* (Always)", description: "Always run before the main request" },
  { value: "=", label: "= (Equals)", description: "Run when variable equals expected value" },
  { value: "!=", label: "!= (Not equals)", description: "Run when variable does not equal expected value" },
  { value: "<", label: "< (Less than)", description: "Run when numeric variable is less than value" },
  { value: "<=", label: "<= (Less or equal)", description: "Run when numeric variable is less than or equal" },
  { value: ">", label: "> (Greater than)", description: "Run when numeric variable is greater than value" },
  { value: ">=", label: ">= (Greater or equal)", description: "Run when numeric variable is greater than or equal" },
  { value: "*=", label: "*= (Contains)", description: "Run when variable contains substring" },
  { value: "^=", label: "^= (Starts with)", description: "Run when variable starts with prefix" },
  { value: "$=", label: "$= (Ends with)", description: "Run when variable ends with suffix" },
] as const;

function formatRequestOptionLabel(req: ChainableRequestOption): string {
  const pathParts: string[] = [];
  if (req.collectionName) pathParts.push(req.collectionName);
  if (req.folderPath && req.folderPath.length > 0) {
    pathParts.push(...req.folderPath);
  }
  const prefix = pathParts.length > 0 ? `${pathParts.join(" / ")} / ` : "";
  return `[${req.method.toUpperCase()}] ${prefix}${req.name}`;
}

export const ChainingEditor: React.FC<ChainingEditorProps> = ({
  chains,
  availableRequests,
  currentRequestId,
  resolvedVariables = {},
  inheritedChains,
  onChange,
  readOnly = false,
}) => {
  const varDatalistId = useId();

  const selectableRequests = useMemo(
    () =>
      currentRequestId
        ? availableRequests.filter((r) => r.id !== currentRequestId)
        : availableRequests,
    [availableRequests, currentRequestId],
  );

  const requestById = useMemo(() => {
    const map = new Map<EntityId, ChainableRequestOption>();
    for (const req of availableRequests) {
      map.set(req.id, req);
    }
    return map;
  }, [availableRequests]);

  const variableNames = useMemo(
    () => Object.keys(resolvedVariables).sort((a, b) => a.localeCompare(b)),
    [resolvedVariables],
  );

  const enabledCount = useMemo(() => chains.filter((c) => c.enabled).length, [chains]);

  const addRule = (): void => {
    const firstTarget = selectableRequests[0]?.id ?? "";
    const newRule: ChainedRequestRule = {
      id: generateId(),
      enabled: true,
      targetRequestId: firstTarget,
      conditionVariable: "",
      conditionOperator: "*",
      conditionValue: "",
      stopOnFail: true,
    };
    onChange([...chains, newRule]);
  };

  const updateRule = (index: number, patch: Partial<ChainedRequestRule>): void => {
    onChange(chains.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const removeRule = (index: number): void => {
    onChange(chains.filter((_, idx) => idx !== index));
  };

  const moveRule = (index: number, direction: -1 | 1): void => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= chains.length) return;
    const copy = [...chains];
    const current = copy[index];
    const neighbor = copy[targetIdx];
    if (!current || !neighbor) return;
    copy[index] = neighbor;
    copy[targetIdx] = current;
    onChange(copy);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Header */}
      <div className="tupa-section-title" style={{ margin: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span>Chained Pre-Requests</span>
          <span className="tupa-tab-count">
            {enabledCount}/{chains.length}
          </span>
        </div>
        {!readOnly && (
          <button
            type="button"
            className="tupa-btn tupa-btn-secondary tupa-btn-sm"
            onClick={addRule}
          >
            + Add Chained Request
          </button>
        )}
      </div>

      {/* Variable autocomplete datalist */}
      {variableNames.length > 0 && (
        <datalist id={varDatalistId}>
          {variableNames.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      )}

      {/* Rules list */}
      {chains.length === 0 ? (
        <div
          style={{
            padding: "14px 12px",
            border: "1px dashed var(--vscode-panel-border, var(--tupa-border))",
            borderRadius: 4,
            color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
            fontSize: 12,
            lineHeight: 1.5,
          }}
        >
          No chained pre-requests configured. Add a rule to run another saved request first
          (for example, run <strong>Login</strong> when{" "}
          <code style={{ fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))" }}>
            authToken = &quot;&quot;
          </code>
          ).
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {chains.map((rule, idx) => {
            const target = requestById.get(rule.targetRequestId);
            const isSelfReference =
              currentRequestId !== undefined && rule.targetRequestId === currentRequestId;
            const isMissingTarget = Boolean(rule.targetRequestId) && !target;
            const isAlways = rule.conditionOperator === "*";

            return (
              <div
                key={rule.id}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: "8px 10px",
                  border: `1px solid ${
                    isSelfReference || isMissingTarget
                      ? "var(--vscode-editorWarning-foreground, var(--tupa-warning))"
                      : "var(--vscode-panel-border, var(--tupa-border))"
                  }`,
                  borderRadius: 4,
                  background: "var(--vscode-editorWidget-background, var(--tupa-elevated))",
                  opacity: rule.enabled ? 1 : 0.6,
                }}
              >
                {/* Top row: index, enabled, target request picker, reorder, delete */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
                      minWidth: 22,
                    }}
                  >
                    #{idx + 1}
                  </span>

                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    disabled={readOnly}
                    aria-label={`Enable chained request #${idx + 1}`}
                    onChange={(e) => updateRule(idx, { enabled: e.target.checked })}
                  />

                  {target && <MethodBadge method={target.method} compact />}

                  <select
                    aria-label={`Target request for chain #${idx + 1}`}
                    className="tupa-input"
                    style={{ flex: 1, minWidth: 200 }}
                    disabled={readOnly}
                    value={rule.targetRequestId}
                    onChange={(e) => updateRule(idx, { targetRequestId: e.target.value })}
                  >
                    <option value="">
                      {selectableRequests.length === 0
                        ? "No saved requests available"
                        : "Select target request…"}
                    </option>
                    {isMissingTarget && (
                      <option value={rule.targetRequestId}>
                        [Missing request: {rule.targetRequestId}]
                      </option>
                    )}
                    {isSelfReference && target && (
                      <option value={target.id}>
                        [Self] {formatRequestOptionLabel(target)}
                      </option>
                    )}
                    {selectableRequests.map((req) => (
                      <option key={req.id} value={req.id}>
                        {formatRequestOptionLabel(req)}
                      </option>
                    ))}
                  </select>

                  {!readOnly && (
                    <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                      <button
                        type="button"
                        className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                        disabled={idx === 0}
                        title="Move up"
                        aria-label={`Move chained request #${idx + 1} up`}
                        onClick={() => moveRule(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                        disabled={idx === chains.length - 1}
                        title="Move down"
                        aria-label={`Move chained request #${idx + 1} down`}
                        onClick={() => moveRule(idx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                        title="Delete chained request"
                        aria-label={`Delete chained request #${idx + 1}`}
                        onClick={() => removeRule(idx)}
                      >
                        ×
                      </button>
                    </div>
                  )}
                </div>

                {/* Condition row */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(130px, 1fr) minmax(145px, 175px) minmax(130px, 1fr) auto",
                    gap: 6,
                    alignItems: "center",
                  }}
                >
                  <input
                    type="text"
                    className="tupa-input mono"
                    list={variableNames.length > 0 ? varDatalistId : undefined}
                    disabled={readOnly || isAlways}
                    value={rule.conditionVariable ?? ""}
                    placeholder={isAlways ? "Always runs (no variable)" : "Variable (e.g. authToken)"}
                    aria-label={`Condition variable for chain #${idx + 1}`}
                    onChange={(e) => updateRule(idx, { conditionVariable: e.target.value })}
                  />

                  <select
                    className="tupa-input mono"
                    disabled={readOnly}
                    value={rule.conditionOperator}
                    aria-label={`Condition operator for chain #${idx + 1}`}
                    onChange={(e) =>
                      updateRule(idx, {
                        conditionOperator: e.target.value as ChainConditionOperator,
                      })
                    }
                  >
                    {CHAIN_CONDITION_OPERATORS.map((op) => (
                      <option key={op.value} value={op.value} title={op.description}>
                        {op.label}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    className="tupa-input mono"
                    disabled={readOnly || isAlways}
                    value={rule.conditionValue ?? ""}
                    placeholder={isAlways ? "—" : 'Expected value (empty = "")'}
                    aria-label={`Expected value for chain #${idx + 1}`}
                    onChange={(e) => updateRule(idx, { conditionValue: e.target.value })}
                  />

                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: 11,
                      whiteSpace: "nowrap",
                      cursor: readOnly ? "default" : "pointer",
                      color: "var(--vscode-editor-foreground, var(--tupa-fg))",
                    }}
                    title="Abort main request if this chained request fails"
                  >
                    <input
                      type="checkbox"
                      checked={rule.stopOnFail}
                      disabled={readOnly}
                      onChange={(e) => updateRule(idx, { stopOnFail: e.target.checked })}
                    />
                    Stop on fail
                  </label>
                </div>

                {/* Validation warnings */}
                {isSelfReference && (
                  <div
                    role="alert"
                    style={{
                      fontSize: 11,
                      color: "var(--vscode-editorWarning-foreground, var(--tupa-warning))",
                    }}
                  >
                    Warning: A request cannot chain to itself. Select a different target request.
                  </div>
                )}
                {isMissingTarget && (
                  <div
                    role="alert"
                    style={{
                      fontSize: 11,
                      color: "var(--vscode-editorWarning-foreground, var(--tupa-warning))",
                    }}
                  >
                    Warning: Target request no longer exists in the collection. Pick a valid request
                    or remove this rule.
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Optional read-only inherited chains summary */}
      {inheritedChains && inheritedChains.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            paddingTop: 6,
            borderTop: "1px solid var(--vscode-panel-border, var(--tupa-border))",
          }}
        >
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
              textTransform: "uppercase",
              letterSpacing: "0.04em",
            }}
          >
            Inherited Pre-Request Chains ({inheritedChains.length})
          </div>
          {inheritedChains.map(({ sourceLabel, rule }) => {
            const target = requestById.get(rule.targetRequestId);
            return (
              <div
                key={`${sourceLabel}-${rule.id}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "5px 8px",
                  borderRadius: 3,
                  border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                  background: "var(--vscode-sideBar-background, var(--tupa-surface))",
                  fontSize: 11,
                  opacity: rule.enabled ? 0.9 : 0.5,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  {target && <MethodBadge method={target.method} compact />}
                  <span style={{ fontWeight: 600 }}>
                    {target ? target.name : `Missing (${rule.targetRequestId})`}
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
                      color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
                    }}
                  >
                    {rule.conditionOperator === "*"
                      ? "always"
                      : `if ${rule.conditionVariable || "(var)"} ${rule.conditionOperator} ${rule.conditionValue ?? '""'}`}
                  </span>
                </div>
                <span className="tupa-scope-badge" style={{ textTransform: "none" }}>
                  {sourceLabel}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
