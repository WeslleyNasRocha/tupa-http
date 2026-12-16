import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface CodegenTargetOption {
  id: string;
  label: string;
  group: string;
  languageId: string;
}

export interface CodegenGenerateOptions {
  resolveVariables: boolean;
}

export const DEFAULT_CODEGEN_TARGETS: readonly CodegenTargetOption[] = [
  { id: "curl", label: "cURL (POSIX)", group: "Shell", languageId: "shellscript" },
  { id: "httpie", label: "HTTPie", group: "Shell", languageId: "shellscript" },
  { id: "powershell", label: "PowerShell (Invoke-RestMethod)", group: "Shell", languageId: "powershell" },
  { id: "js-fetch", label: "JavaScript (fetch)", group: "JavaScript / TypeScript", languageId: "javascript" },
  { id: "js-axios", label: "JavaScript (axios)", group: "JavaScript / TypeScript", languageId: "javascript" },
  { id: "node-http", label: "Node.js (fetch / http)", group: "JavaScript / TypeScript", languageId: "javascript" },
  { id: "python-requests", label: "Python (requests)", group: "Python", languageId: "python" },
  { id: "python-http-client", label: "Python (http.client)", group: "Python", languageId: "python" },
  { id: "python-httpx", label: "Python (httpx)", group: "Python", languageId: "python" },
  { id: "go-http", label: "Go (net/http)", group: "Go", languageId: "go" },
  { id: "csharp-httpclient", label: "C# (HttpClient)", group: "C#", languageId: "csharp" },
  { id: "java-httpclient", label: "Java (java.net.http.HttpClient)", group: "Java", languageId: "java" },
  { id: "php-curl", label: "PHP (cURL)", group: "PHP", languageId: "php" },
  { id: "php-guzzle", label: "PHP (Guzzle)", group: "PHP", languageId: "php" },
  { id: "ruby-net-http", label: "Ruby (Net::HTTP)", group: "Ruby", languageId: "ruby" },
  { id: "swift-urlsession", label: "Swift (URLSession)", group: "Swift", languageId: "swift" },
  { id: "kotlin-okhttp", label: "Kotlin (OkHttp)", group: "Kotlin", languageId: "kotlin" },
  { id: "dart-http", label: "Dart (http)", group: "Dart", languageId: "dart" },
] as const;

export interface CodegenDrawerProps {
  open: boolean;
  onClose: () => void;
  targets?: readonly CodegenTargetOption[];
  initialTargetId?: string;
  snippet?: string;
  onGenerateSnippet?: (
    targetId: string,
    options: CodegenGenerateOptions,
  ) => string | Promise<string>;
  onCopy?: (code: string) => void | Promise<void>;
  onOpenInEditor?: (code: string, languageId: string, targetId: string) => void | Promise<void>;
  defaultResolveVariables?: boolean;
  showResolveVariablesToggle?: boolean;
  title?: string;
}

export const CodegenDrawer: React.FC<CodegenDrawerProps> = ({
  open,
  onClose,
  targets = DEFAULT_CODEGEN_TARGETS,
  initialTargetId,
  snippet: controlledSnippet,
  onGenerateSnippet,
  onCopy,
  onOpenInEditor,
  defaultResolveVariables = true,
  showResolveVariablesToggle = true,
  title = "Code Snippet",
}) => {
  const defaultTargetId = useMemo(() => {
    if (initialTargetId && targets.some((t) => t.id === initialTargetId)) {
      return initialTargetId;
    }
    return targets[0]?.id ?? "curl";
  }, [initialTargetId, targets]);

  const [selectedTargetId, setSelectedTargetId] = useState<string>(defaultTargetId);
  const [resolveVariables, setResolveVariables] = useState<boolean>(defaultResolveVariables);
  const [wrapLines, setWrapLines] = useState<boolean>(false);
  const [generatedSnippet, setGeneratedSnippet] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!targets.some((t) => t.id === selectedTargetId) && targets[0]) {
      setSelectedTargetId(targets[0].id);
    }
  }, [targets, selectedTargetId]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !onGenerateSnippet) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.resolve()
      .then(() => onGenerateSnippet(selectedTargetId, { resolveVariables }))
      .then((result) => {
        if (!cancelled) {
          setGeneratedSnippet(result);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to generate code snippet");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, selectedTargetId, resolveVariables, onGenerateSnippet]);

  const activeTarget = useMemo(
    () => targets.find((t) => t.id === selectedTargetId) ?? targets[0],
    [targets, selectedTargetId],
  );

  const groupedTargets = useMemo(() => {
    const groups = new Map<string, CodegenTargetOption[]>();
    for (const target of targets) {
      const existing = groups.get(target.group);
      if (existing) {
        existing.push(target);
      } else {
        groups.set(target.group, [target]);
      }
    }
    return Array.from(groups.entries());
  }, [targets]);

  const displayedSnippet = onGenerateSnippet ? generatedSnippet : (controlledSnippet ?? "");
  const snippetLines = useMemo(
    () => (displayedSnippet ? displayedSnippet.split("\n") : []),
    [displayedSnippet],
  );

  const handleCopy = useCallback(async () => {
    if (!displayedSnippet) return;
    try {
      if (onCopy) {
        await onCopy(displayedSnippet);
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(displayedSnippet);
      }
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to copy snippet to clipboard");
    }
  }, [displayedSnippet, onCopy]);

  const handleOpenInEditor = useCallback(() => {
    if (!displayedSnippet || !onOpenInEditor) return;
    const langId = activeTarget?.languageId ?? "plaintext";
    void onOpenInEditor(displayedSnippet, langId, selectedTargetId);
  }, [displayedSnippet, onOpenInEditor, activeTarget, selectedTargetId]);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 250,
        background: "rgba(0, 0, 0, 0.35)",
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{
          width: "min(560px, 92vw)",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "var(--vscode-editor-background, var(--tupa-bg))",
          borderLeft: "1px solid var(--vscode-widget-border, var(--tupa-widget-border))",
          boxShadow: "-6px 0 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.35))",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "10px 14px",
            borderBottom: "1px solid var(--vscode-panel-border, var(--tupa-border))",
            background: "var(--vscode-sideBar-background, var(--tupa-surface))",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span
              style={{
                fontWeight: 600,
                fontSize: 13,
                color: "var(--vscode-editor-foreground, var(--tupa-fg))",
              }}
            >
              {title}
            </span>
            {activeTarget && (
              <span className="tupa-scope-badge" style={{ textTransform: "none" }}>
                {activeTarget.group}
              </span>
            )}
          </div>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={onClose}
            aria-label="Close code snippet drawer"
          >
            ×
          </button>
        </div>

        {/* Controls */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            padding: "10px 14px",
            borderBottom: "1px solid var(--vscode-panel-border, var(--tupa-border))",
            background: "var(--vscode-editorWidget-background, var(--tupa-elevated))",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <label
              htmlFor="tupa-codegen-target"
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
              }}
            >
              Target
            </label>
            <select
              id="tupa-codegen-target"
              aria-label="Code snippet language and library"
              className="tupa-input"
              style={{ flex: 1, minWidth: 180, height: 28 }}
              value={selectedTargetId}
              onChange={(e) => {
                setSelectedTargetId(e.target.value);
                setCopied(false);
              }}
            >
              {groupedTargets.map(([groupName, groupItems]) => (
                <optgroup key={groupName} label={groupName}>
                  {groupItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              {showResolveVariablesToggle && onGenerateSnippet && (
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    fontSize: 11,
                    color: "var(--vscode-editor-foreground, var(--tupa-fg))",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={resolveVariables}
                    onChange={(e) => setResolveVariables(e.target.checked)}
                  />
                  Resolve {"{{variables}}"}
                </label>
              )}
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11,
                  color: "var(--vscode-editor-foreground, var(--tupa-fg))",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={wrapLines}
                  onChange={(e) => setWrapLines(e.target.checked)}
                />
                Wrap lines
              </label>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="tupa-btn tupa-btn-sm"
                disabled={!displayedSnippet || loading}
                onClick={() => void handleCopy()}
              >
                {copied ? "✓ Copied" : "Copy"}
              </button>
              {onOpenInEditor && (
                <button
                  type="button"
                  className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                  disabled={!displayedSnippet || loading}
                  onClick={handleOpenInEditor}
                >
                  Open in Editor
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            padding: 12,
            gap: 8,
          }}
        >
          {error && (
            <div className="tupa-banner error" role="alert">
              <span style={{ color: "var(--vscode-editorError-foreground, var(--tupa-error))" }}>
                {error}
              </span>
            </div>
          )}

          {loading ? (
            <div className="tupa-empty-state">Generating snippet…</div>
          ) : !displayedSnippet ? (
            <div className="tupa-empty-state">
              No snippet available for the current request.
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflow: "auto",
                border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                borderRadius: 4,
                background: "var(--vscode-textCodeBlock-background, var(--tupa-surface))",
              }}
            >
              <pre
                style={{
                  margin: 0,
                  padding: "10px 12px",
                  fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
                  fontSize: "var(--vscode-editor-font-size, var(--tupa-font-code-size))",
                  lineHeight: 1.55,
                  color: "var(--vscode-editor-foreground, var(--tupa-fg))",
                  whiteSpace: wrapLines ? "pre-wrap" : "pre",
                  wordBreak: wrapLines ? "break-word" : "normal",
                }}
              >
                <code>
                  {snippetLines.map((line, index) => (
                    <div key={index} style={{ display: "flex", gap: 12 }}>
                      <span
                        aria-hidden="true"
                        style={{
                          minWidth: 26,
                          textAlign: "right",
                          userSelect: "none",
                          color: "var(--vscode-editorLineNumber-foreground, var(--tupa-muted))",
                          flexShrink: 0,
                        }}
                      >
                        {index + 1}
                      </span>
                      <span style={{ flex: 1 }}>{line || "\u200B"}</span>
                    </div>
                  ))}
                </code>
              </pre>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
