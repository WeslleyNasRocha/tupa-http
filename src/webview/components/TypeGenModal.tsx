import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type TypeGenLanguage = "typescript" | "go" | "rust" | "swift" | "kotlin" | "dart";

export interface TypeGenLanguageOption {
  id: TypeGenLanguage;
  label: string;
  extension: string;
  vscodeLanguageId: string;
}

export const TYPEGEN_LANGUAGE_OPTIONS: readonly TypeGenLanguageOption[] = [
  { id: "typescript", label: "TypeScript", extension: ".ts", vscodeLanguageId: "typescript" },
  { id: "go", label: "Go", extension: ".go", vscodeLanguageId: "go" },
  { id: "rust", label: "Rust", extension: ".rs", vscodeLanguageId: "rust" },
  { id: "swift", label: "Swift", extension: ".swift", vscodeLanguageId: "swift" },
  { id: "kotlin", label: "Kotlin", extension: ".kt", vscodeLanguageId: "kotlin" },
  { id: "dart", label: "Dart", extension: ".dart", vscodeLanguageId: "dart" },
] as const;

export interface TypeGenModalProps {
  open: boolean;
  onClose: () => void;
  jsonInput: string;
  initialLanguage?: TypeGenLanguage;
  initialRootName?: string;
  generatedCode?: string;
  onGenerateTypes?: (
    jsonInput: string,
    language: TypeGenLanguage,
    rootName: string,
  ) => string | Promise<string>;
  onCopy?: (code: string) => void | Promise<void>;
  onOpenInEditor?: (
    code: string,
    language: TypeGenLanguage,
    rootName: string,
  ) => void | Promise<void>;
  title?: string;
}

function validateJsonBody(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "Response body is empty. Send a request returning JSON first.";
  }
  try {
    JSON.parse(trimmed);
    return null;
  } catch (err) {
    return err instanceof Error ? `Invalid JSON: ${err.message}` : "Invalid JSON response body.";
  }
}

export const TypeGenModal: React.FC<TypeGenModalProps> = ({
  open,
  onClose,
  jsonInput,
  initialLanguage = "typescript",
  initialRootName = "Root",
  generatedCode: controlledCode,
  onGenerateTypes,
  onCopy,
  onOpenInEditor,
  title = "Generate Types from JSON",
}) => {
  const [language, setLanguage] = useState<TypeGenLanguage>(initialLanguage);
  const [rootName, setRootName] = useState<string>(initialRootName);
  const [wrapLines, setWrapLines] = useState<boolean>(false);
  const [output, setOutput] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const copiedTimerRef = useRef<number | null>(null);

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

  const jsonValidationError = useMemo(() => validateJsonBody(jsonInput), [jsonInput]);
  const effectiveRootName = rootName.trim() || "Root";

  useEffect(() => {
    if (!open || !onGenerateTypes) return;
    if (jsonValidationError) {
      setOutput("");
      setGenError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setGenError(null);

    Promise.resolve()
      .then(() => onGenerateTypes(jsonInput, language, effectiveRootName))
      .then((result) => {
        if (!cancelled) {
          setOutput(result);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setGenError(err instanceof Error ? err.message : "Failed to generate types");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, jsonInput, language, effectiveRootName, jsonValidationError, onGenerateTypes]);

  const activeLang = useMemo(
    () => TYPEGEN_LANGUAGE_OPTIONS.find((opt) => opt.id === language) ?? TYPEGEN_LANGUAGE_OPTIONS[0],
    [language],
  );

  const displayedCode = onGenerateTypes ? output : (controlledCode ?? "");
  const codeLines = useMemo(
    () => (displayedCode ? displayedCode.split("\n") : []),
    [displayedCode],
  );

  const handleCopy = useCallback(async () => {
    if (!displayedCode) return;
    try {
      if (onCopy) {
        await onCopy(displayedCode);
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(displayedCode);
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
      setGenError(err instanceof Error ? err.message : "Failed to copy types to clipboard");
    }
  }, [displayedCode, onCopy]);

  const handleOpenInEditor = useCallback(() => {
    if (!displayedCode || !onOpenInEditor) return;
    void onOpenInEditor(displayedCode, language, effectiveRootName);
  }, [displayedCode, onOpenInEditor, language, effectiveRootName]);

  if (!open) return null;

  const activeError = jsonValidationError ?? genError;

  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 260,
        background: "rgba(0, 0, 0, 0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tupa-typegen-modal-title"
        style={{
          width: "min(740px, 94vw)",
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--vscode-editor-background, var(--tupa-bg))",
          border: "1px solid var(--vscode-widget-border, var(--tupa-widget-border))",
          borderRadius: 6,
          boxShadow: "0 12px 36px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.45))",
          overflow: "hidden",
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
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2
              id="tupa-typegen-modal-title"
              style={{
                margin: 0,
                fontSize: 13,
                fontWeight: 600,
                color: "var(--vscode-editor-foreground, var(--tupa-fg))",
              }}
            >
              {title}
            </h2>
            {activeLang && (
              <span className="tupa-scope-badge" style={{ textTransform: "none" }}>
                {effectiveRootName}
                {activeLang.extension}
              </span>
            )}
          </div>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={onClose}
            aria-label="Close type generator modal"
          >
            ×
          </button>
        </div>

        {/* Controls */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            padding: "12px 14px",
            borderBottom: "1px solid var(--vscode-panel-border, var(--tupa-border))",
            background: "var(--vscode-editorWidget-background, var(--tupa-elevated))",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div className="tupa-pill-group" role="radiogroup" aria-label="Target language">
              {TYPEGEN_LANGUAGE_OPTIONS.map((opt) => {
                const isActive = opt.id === language;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    className={`tupa-pill ${isActive ? "active" : ""}`}
                    onClick={() => {
                      setLanguage(opt.id);
                      setCopied(false);
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 220 }}>
              <label
                htmlFor="tupa-typegen-root-name"
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
                  whiteSpace: "nowrap",
                }}
              >
                Root Type Name
              </label>
              <input
                id="tupa-typegen-root-name"
                type="text"
                className="tupa-input mono"
                style={{ maxWidth: 240 }}
                value={rootName}
                placeholder="Root"
                spellCheck={false}
                onChange={(e) => {
                  setRootName(e.target.value);
                  setCopied(false);
                }}
              />
            </div>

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
        </div>

        {/* Code Output */}
        <div
          style={{
            flex: 1,
            minHeight: 220,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            padding: 14,
            gap: 8,
          }}
        >
          {activeError ? (
            <div className="tupa-banner error" role="alert">
              <span style={{ color: "var(--vscode-editorError-foreground, var(--tupa-error))" }}>
                {activeError}
              </span>
            </div>
          ) : loading ? (
            <div className="tupa-empty-state">Generating types…</div>
          ) : !displayedCode ? (
            <div className="tupa-empty-state">
              No type definitions generated yet.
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
                  {codeLines.map((line, index) => (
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

        {/* Footer */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "10px 14px",
            borderTop: "1px solid var(--vscode-panel-border, var(--tupa-border))",
            background: "var(--vscode-sideBar-background, var(--tupa-surface))",
            flexShrink: 0,
          }}
        >
          <span
            style={{
              fontSize: 11,
              color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
            }}
          >
            {codeLines.length > 0 ? `${codeLines.length} lines` : ""}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="tupa-btn tupa-btn-sm"
              disabled={!displayedCode || Boolean(activeError) || loading}
              onClick={() => void handleCopy()}
            >
              {copied ? "✓ Copied" : "Copy"}
            </button>
            {onOpenInEditor && (
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                disabled={!displayedCode || Boolean(activeError) || loading}
                onClick={handleOpenInEditor}
              >
                Open in Editor
              </button>
            )}
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
