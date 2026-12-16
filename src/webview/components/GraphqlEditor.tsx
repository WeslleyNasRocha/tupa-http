import React, { useCallback, useMemo, useRef, useState } from "react";
import type { ResolvedVariablePreview } from "../../shared/models";
import { formatJsonClient, validateJsonWithTemplates } from "../utils/formatters";
import { SplitPane } from "./SplitPane";

export interface GraphqlEditorProps {
  query: string;
  variables: string;
  onChangeQuery: (query: string) => void;
  onChangeVariables: (variables: string) => void;
  onFormatQuery?: (query: string, indentSize: number) => string;
  onFormatVariables?: (variables: string, indentSize: number) => string;
  indentSize?: 2 | 4;
  resolvedVariables?: Record<string, ResolvedVariablePreview>;
  highlightVariables?: boolean;
  readOnly?: boolean;
}

interface DetectedTemplateVar {
  raw: string;
  name: string;
  resolved: boolean;
  preview?: string;
}

/**
 * Lightweight client-side fallback GraphQL formatter used only when
 * the caller does not pass `onFormatQuery`.
 */
function fallbackFormatGraphqlQuery(source: string, indentSize: number): string {
  const trimmed = source.trim();
  if (!trimmed) return "";

  const unit = " ".repeat(indentSize);
  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let depth = 0;
  let inBlockString = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (out.length > 0 && out[out.length - 1] !== "") {
        out.push("");
      }
      continue;
    }

    if (inBlockString) {
      out.push(`${unit.repeat(depth)}${line}`);
      const tripleMatches = line.match(/"""/g);
      if (tripleMatches && tripleMatches.length % 2 === 1) {
        inBlockString = false;
      }
      continue;
    }

    const leadingCloses = line.match(/^}+/)?.[0].length ?? 0;
    const effectiveDepth = Math.max(0, depth - leadingCloses);
    out.push(`${unit.repeat(effectiveDepth)}${line}`);

    // Track brace delta outside strings and comments
    let inString = false;
    let delta = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i] ?? "";
      const next = line[i + 1] ?? "";
      const next2 = line[i + 2] ?? "";

      if (!inString && ch === "#") {
        break;
      }
      if (!inString && ch === '"' && next === '"' && next2 === '"') {
        inBlockString = !inBlockString;
        i += 2;
        continue;
      }
      if (inString) {
        if (ch === "\\") {
          i++;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        delta++;
      } else if (ch === "}") {
        delta--;
      }
    }

    depth = Math.max(0, depth + delta);
  }

  return out.join("\n").trim();
}

function extractTemplateVariables(
  text: string,
  resolvedVariables: Record<string, ResolvedVariablePreview>,
): DetectedTemplateVar[] {
  const regex = /\{\{([^}]+)\}\}/g;
  const seen = new Set<string>();
  const results: DetectedTemplateVar[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const inner = (match[1] ?? "").trim();
    if (!inner || seen.has(inner)) continue;
    seen.add(inner);

    const baseName = (inner.split("|")[0] ?? "").trim();
    const isDynamic = baseName.startsWith("$");
    const entry = Object.prototype.hasOwnProperty.call(resolvedVariables, baseName)
      ? resolvedVariables[baseName]
      : undefined;

    results.push({
      raw: `{{${inner}}}`,
      name: baseName,
      resolved: isDynamic || entry !== undefined,
      preview: entry ? (entry.secret ? "••••••••" : entry.value) : isDynamic ? "dynamic" : undefined,
    });
  }

  return results;
}

function validateVariablesJson(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  const basicErr = validateJsonWithTemplates(trimmed);
  if (basicErr) return basicErr;

  // GraphQL variables must be a JSON object when non-empty
  const sanitized = trimmed
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/:\s*\{\{[^}]+\}\}/g, ": 0")
    .trim();
  if (!sanitized) return null;

  try {
    const parsed: unknown = JSON.parse(sanitized);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "GraphQL variables must be a JSON object (e.g. { \"id\": 1 }).";
    }
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid JSON";
  }
}

interface LineNumberedTextareaProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  indentSize: 2 | 4;
  invalid?: boolean;
  readOnly?: boolean;
}

const LineNumberedTextarea: React.FC<LineNumberedTextareaProps> = ({
  value,
  onChange,
  placeholder,
  ariaLabel,
  indentSize,
  invalid = false,
  readOnly = false,
}) => {
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const lineCount = useMemo(() => Math.max(1, value.split("\n").length), [value]);

  const handleScroll = (): void => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (readOnly || e.key !== "Tab") return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const spaces = " ".repeat(indentSize);
    const nextValue = `${value.slice(0, start)}${spaces}${value.slice(end)}`;
    onChange(nextValue);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.selectionStart = start + spaces.length;
        textareaRef.current.selectionEnd = start + spaces.length;
      }
    });
  };

  return (
    <div
      style={{
        display: "flex",
        flex: 1,
        minHeight: 0,
        border: `1px solid ${
          invalid
            ? "var(--vscode-editorError-foreground, var(--tupa-error))"
            : "var(--vscode-input-border, var(--tupa-input-border))"
        }`,
        borderRadius: 3,
        background: "var(--vscode-input-background, var(--tupa-input-bg))",
        overflow: "hidden",
      }}
    >
      <div
        ref={gutterRef}
        aria-hidden="true"
        style={{
          width: 36,
          flexShrink: 0,
          overflow: "hidden",
          padding: "8px 6px 8px 4px",
          textAlign: "right",
          userSelect: "none",
          fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
          fontSize: "var(--vscode-editor-font-size, var(--tupa-font-code-size))",
          lineHeight: 1.5,
          color: "var(--vscode-editorLineNumber-foreground, var(--tupa-muted))",
          background: "var(--vscode-sideBar-background, var(--tupa-surface))",
          borderRight: "1px solid var(--vscode-panel-border, var(--tupa-border))",
        }}
      >
        {Array.from({ length: lineCount }, (_, idx) => (
          <div key={idx + 1}>{idx + 1}</div>
        ))}
      </div>
      <textarea
        ref={textareaRef}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={value}
        readOnly={readOnly}
        spellCheck={false}
        placeholder={placeholder}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
        onChange={(e) => onChange(e.target.value)}
        style={{
          flex: 1,
          minHeight: 0,
          width: "100%",
          padding: "8px 10px",
          border: "none",
          outline: "none",
          resize: "none",
          background: "transparent",
          color: "var(--vscode-input-foreground, var(--tupa-input-fg))",
          fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
          fontSize: "var(--vscode-editor-font-size, var(--tupa-font-code-size))",
          lineHeight: 1.5,
          tabSize: indentSize,
          whiteSpace: "pre",
          overflowWrap: "normal",
          overflow: "auto",
        }}
      />
    </div>
  );
};

export const GraphqlEditor: React.FC<GraphqlEditorProps> = ({
  query,
  variables,
  onChangeQuery,
  onChangeVariables,
  onFormatQuery,
  onFormatVariables,
  indentSize = 2,
  resolvedVariables = {},
  highlightVariables = true,
  readOnly = false,
}) => {
  const [queryFormatError, setQueryFormatError] = useState<string | null>(null);
  const [varsFormatError, setVarsFormatError] = useState<string | null>(null);

  const variablesJsonError = useMemo(() => validateVariablesJson(variables), [variables]);

  const queryTemplateVars = useMemo(
    () => (highlightVariables ? extractTemplateVariables(query, resolvedVariables) : []),
    [query, resolvedVariables, highlightVariables],
  );

  const variablesTemplateVars = useMemo(
    () => (highlightVariables ? extractTemplateVariables(variables, resolvedVariables) : []),
    [variables, resolvedVariables, highlightVariables],
  );

  const handleFormatQuery = useCallback(() => {
    setQueryFormatError(null);
    if (!query.trim()) return;
    try {
      const formatted = onFormatQuery
        ? onFormatQuery(query, indentSize)
        : fallbackFormatGraphqlQuery(query, indentSize);
      onChangeQuery(formatted);
    } catch (err) {
      setQueryFormatError(err instanceof Error ? err.message : "Failed to format GraphQL query");
    }
  }, [query, indentSize, onFormatQuery, onChangeQuery]);

  const handleFormatVariables = useCallback(() => {
    setVarsFormatError(null);
    if (!variables.trim()) return;
    try {
      const formatted = onFormatVariables
        ? onFormatVariables(variables, indentSize)
        : formatJsonClient(variables, indentSize);
      onChangeVariables(formatted);
    } catch (err) {
      setVarsFormatError(
        err instanceof Error ? err.message : "Cannot format invalid JSON variables",
      );
    }
  }, [variables, indentSize, onFormatVariables, onChangeVariables]);

  const renderVarChips = (vars: DetectedTemplateVar[]): React.ReactNode => {
    if (vars.length === 0) return null;
    return (
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 5,
          fontSize: 11,
        }}
      >
        <span style={{ color: "var(--vscode-descriptionForeground, var(--tupa-muted))" }}>
          Variables:
        </span>
        {vars.map((v) => (
          <span
            key={v.raw}
            title={
              v.resolved
                ? `${v.raw} → ${v.preview ?? "resolved"}`
                : `${v.raw} is not defined in active environment`
            }
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "1px 6px",
              borderRadius: 3,
              fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
              fontSize: 11,
              border: `1px solid ${
                v.resolved
                  ? "var(--vscode-charts-blue, var(--tupa-info))"
                  : "var(--vscode-editorWarning-foreground, var(--tupa-warning))"
              }`,
              color: v.resolved
                ? "var(--vscode-charts-blue, var(--tupa-info))"
                : "var(--vscode-editorWarning-foreground, var(--tupa-warning))",
              background: "var(--vscode-editorWidget-background, var(--tupa-elevated))",
            }}
          >
            {v.raw}
          </span>
        ))}
      </div>
    );
  };

  const queryPane = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        flex: 1,
        minHeight: 0,
        paddingBottom: 6,
      }}
    >
      <div className="tupa-section-title" style={{ margin: 0 }}>
        <span>GraphQL Query / Mutation</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="tupa-btn tupa-btn-secondary tupa-btn-sm"
            disabled={readOnly || !query.trim()}
            onClick={handleFormatQuery}
          >
            Format Query
          </button>
        </div>
      </div>

      {queryFormatError && (
        <div className="tupa-banner error" role="alert" style={{ padding: "5px 8px" }}>
          <span>{queryFormatError}</span>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={() => setQueryFormatError(null)}
            aria-label="Dismiss query format error"
          >
            ×
          </button>
        </div>
      )}

      <LineNumberedTextarea
        value={query}
        onChange={(next) => {
          setQueryFormatError(null);
          onChangeQuery(next);
        }}
        placeholder={
          "query GetUser($id: ID!) {\n  user(id: $id) {\n    id\n    name\n    email\n  }\n}"
        }
        ariaLabel="GraphQL Query"
        indentSize={indentSize}
        readOnly={readOnly}
      />

      {renderVarChips(queryTemplateVars)}
    </div>
  );

  const hasVariablesText = variables.trim().length > 0;
  const activeVarsError = varsFormatError ?? variablesJsonError;

  const variablesPane = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        flex: 1,
        minHeight: 0,
        paddingTop: 6,
      }}
    >
      <div className="tupa-section-title" style={{ margin: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span>GraphQL Variables (JSON)</span>
          {hasVariablesText && variablesJsonError && (
            <span
              role="status"
              style={{
                fontSize: 10,
                fontWeight: 600,
                textTransform: "none",
                letterSpacing: 0,
                padding: "1px 6px",
                borderRadius: 3,
                border: "1px solid var(--vscode-editorError-foreground, var(--tupa-error))",
                color: "var(--vscode-editorError-foreground, var(--tupa-error))",
              }}
            >
              Invalid JSON
            </span>
          )}
          {hasVariablesText && !variablesJsonError && (
            <span
              role="status"
              style={{
                fontSize: 10,
                fontWeight: 600,
                textTransform: "none",
                letterSpacing: 0,
                padding: "1px 6px",
                borderRadius: 3,
                border: "1px solid var(--vscode-testing-iconPassed, var(--tupa-success))",
                color: "var(--vscode-testing-iconPassed, var(--tupa-success))",
              }}
            >
              Valid JSON
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="tupa-btn tupa-btn-secondary tupa-btn-sm"
            disabled={readOnly || !hasVariablesText}
            onClick={handleFormatVariables}
          >
            Format Variables JSON
          </button>
        </div>
      </div>

      {activeVarsError && (
        <div className="tupa-banner error" role="alert" style={{ padding: "5px 8px" }}>
          <span
            style={{
              color: "var(--vscode-editorError-foreground, var(--tupa-error))",
              fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
              fontSize: 11,
            }}
          >
            {activeVarsError}
          </span>
          {varsFormatError && (
            <button
              type="button"
              className="tupa-btn tupa-btn-ghost tupa-btn-sm"
              onClick={() => setVarsFormatError(null)}
              aria-label="Dismiss variables format error"
            >
              ×
            </button>
          )}
        </div>
      )}

      <LineNumberedTextarea
        value={variables}
        onChange={(next) => {
          setVarsFormatError(null);
          onChangeVariables(next);
        }}
        placeholder={'{\n  "id": "{{userId}}"\n}'}
        ariaLabel="GraphQL Variables JSON"
        indentSize={indentSize}
        invalid={Boolean(variablesJsonError)}
        readOnly={readOnly}
      />

      {renderVarChips(variablesTemplateVars)}
    </div>
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 340,
        height: "100%",
      }}
    >
      <SplitPane
        orientation="vertical"
        initialRatio={0.62}
        first={queryPane}
        second={variablesPane}
      />
    </div>
  );
};
