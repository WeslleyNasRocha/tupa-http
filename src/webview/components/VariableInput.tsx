import React, { useMemo, useRef, useState } from "react";
import { DYNAMIC_VARIABLES_CATALOG } from "../../shared/constants";
import type { ResolvedVariablePreview } from "../../shared/models";

interface AutocompleteCandidate {
  insertText: string;
  displayKey: string;
  valuePreview: string;
  scope: string;
}

interface VariableInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  resolvedVariables: Record<string, ResolvedVariablePreview>;
  highlightVariables?: boolean;
  highlightPathParams?: boolean;
  compact?: boolean;
  recentUrls?: string[];
  onSubmit?: () => void;
  ariaLabel?: string;
}

function renderHighlightedSegments(
  text: string,
  resolvedVariables: Record<string, ResolvedVariablePreview>,
  highlightPathParams: boolean,
): React.ReactNode[] {
  const regex = /(\{\{[^}]*\}\}|(?<=\/):[A-Za-z_][A-Za-z0-9_-]*)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("{{") && token.endsWith("}}")) {
      const inner = token.slice(2, -2).trim();
      const isDynamic = inner.startsWith("$");
      const isResolved = isDynamic || Object.prototype.hasOwnProperty.call(resolvedVariables, inner);
      nodes.push(
        <span
          key={`${match.index}-${token}`}
          className={isResolved ? "tupa-token-resolved" : "tupa-token-unresolved"}
        >
          {token}
        </span>,
      );
    } else if (highlightPathParams && token.startsWith(":")) {
      nodes.push(
        <span key={`${match.index}-${token}`} className="tupa-token-pathparam">
          {token}
        </span>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export const VariableInput: React.FC<VariableInputProps> = ({
  value,
  onChange,
  placeholder,
  resolvedVariables,
  highlightVariables = true,
  highlightPathParams = false,
  compact = false,
  recentUrls,
  onSubmit,
  ariaLabel,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const [cursorPos, setCursorPos] = useState(0);
  const [acOpen, setAcOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [hoverInfo, setHoverInfo] = useState<{
    name: string;
    value: string;
    scope: string;
  } | null>(null);

  // Detect active `{{query` right before cursor
  const activeVarTrigger = useMemo(() => {
    const before = value.slice(0, cursorPos);
    const openIdx = before.lastIndexOf("{{");
    if (openIdx === -1) return null;
    const closeIdx = before.lastIndexOf("}}");
    if (closeIdx > openIdx) return null;
    return {
      startIndex: openIdx,
      query: before.slice(openIdx + 2),
    };
  }, [value, cursorPos]);

  const candidates = useMemo<AutocompleteCandidate[]>(() => {
    if (!activeVarTrigger) return [];
    const q = activeVarTrigger.query.trim().toLowerCase();
    const list: AutocompleteCandidate[] = [];

    for (const [name, info] of Object.entries(resolvedVariables)) {
      if (!q || name.toLowerCase().includes(q)) {
        list.push({
          insertText: `{{${name}}}`,
          displayKey: `{{${name}}}`,
          valuePreview: info.secret ? "••••••••" : info.value,
          scope: info.scope,
        });
      }
    }

    for (const dyn of DYNAMIC_VARIABLES_CATALOG) {
      if (!q || dyn.token.toLowerCase().includes(q) || dyn.description.toLowerCase().includes(q)) {
        list.push({
          insertText: dyn.label,
          displayKey: dyn.label,
          valuePreview: dyn.description,
          scope: "dynamic",
        });
      }
    }

    return list.slice(0, 20);
  }, [activeVarTrigger, resolvedVariables]);

  const syncScroll = (): void => {
    if (inputRef.current && backdropRef.current) {
      backdropRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  };

  const applyCandidate = (candidate: AutocompleteCandidate): void => {
    if (!activeVarTrigger) return;
    const before = value.slice(0, activeVarTrigger.startIndex);
    const after = value.slice(cursorPos);
    const cleanAfter = after.startsWith("}}") ? after.slice(2) : after;
    const nextValue = `${before}${candidate.insertText}${cleanAfter}`;
    onChange(nextValue);
    setAcOpen(false);
    setSelectedIdx(0);
    const nextCursor = before.length + candidate.insertText.length;
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextCursor, nextCursor);
        setCursorPos(nextCursor);
      }
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (acOpen && candidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % candidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (i - 1 + candidates.length) % candidates.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const chosen = candidates[selectedIdx];
        if (chosen) {
          e.preventDefault();
          applyCandidate(chosen);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAcOpen(false);
        return;
      }
    }

    if (recentOpen && recentUrls && recentUrls.length > 0) {
      if (e.key === "Escape") {
        e.preventDefault();
        setRecentOpen(false);
        return;
      }
    }

    if (e.key === "ArrowDown" && !acOpen && recentUrls && recentUrls.length > 0 && !value.trim()) {
      e.preventDefault();
      setRecentOpen(true);
      return;
    }

    if (e.key === "Enter" && onSubmit) {
      e.preventDefault();
      setAcOpen(false);
      setRecentOpen(false);
      onSubmit();
    }
  };

  const updateHoverPreview = (): void => {
    const tokens = Array.from(value.matchAll(/\{\{([^}]+)\}\}/g));
    if (tokens.length === 0) {
      setHoverInfo(null);
      return;
    }
    // Show first variable found in input for clean quick inspection on hover
    const first = tokens[0]?.[1]?.trim();
    if (!first) return;
    if (first.startsWith("$")) {
      setHoverInfo({ name: first, value: "Dynamic system variable", scope: "dynamic" });
      return;
    }
    const found = resolvedVariables[first];
    if (found) {
      setHoverInfo({
        name: first,
        value: found.secret ? "••••••••" : found.value || '(empty string "")',
        scope: found.scope,
      });
    } else {
      setHoverInfo({
        name: first,
        value: "Unresolved variable",
        scope: "missing",
      });
    }
  };

  const showOverlay = highlightVariables && value.length > 0;

  return (
    <div
      className={`tupa-var-input-container ${compact ? "compact" : ""}`}
      onMouseEnter={updateHoverPreview}
      onMouseLeave={() => setHoverInfo(null)}
    >
      {showOverlay && (
        <div ref={backdropRef} className="tupa-var-backdrop" aria-hidden="true">
          {renderHighlightedSegments(value, resolvedVariables, highlightPathParams)}
        </div>
      )}
      <input
        ref={inputRef}
        type="text"
        className={`tupa-var-input ${showOverlay ? "" : "no-highlight"}`}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          const next = e.target.value;
          const pos = e.target.selectionStart ?? next.length;
          onChange(next);
          setCursorPos(pos);
          setRecentOpen(false);
          const before = next.slice(0, pos);
          const openIdx = before.lastIndexOf("{{");
          const closeIdx = before.lastIndexOf("}}");
          if (openIdx !== -1 && openIdx > closeIdx) {
            setAcOpen(true);
            setSelectedIdx(0);
          } else {
            setAcOpen(false);
          }
        }}
        onSelect={(e) => {
          setCursorPos(e.currentTarget.selectionStart ?? 0);
          syncScroll();
        }}
        onScroll={syncScroll}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          setTimeout(() => {
            setAcOpen(false);
            setRecentOpen(false);
          }, 160);
        }}
      />

      {acOpen && candidates.length > 0 && (
        <div className="tupa-autocomplete" role="listbox">
          {candidates.map((c, idx) => (
            <div
              key={`${c.scope}-${c.displayKey}`}
              role="option"
              aria-selected={idx === selectedIdx}
              className={`tupa-autocomplete-item ${idx === selectedIdx ? "active" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                applyCandidate(c);
              }}
            >
              <span className="tupa-autocomplete-key">{c.displayKey}</span>
              <span className="tupa-autocomplete-meta">
                <span className="tupa-autocomplete-val">{c.valuePreview}</span>
                <span className="tupa-scope-badge">{c.scope}</span>
              </span>
            </div>
          ))}
        </div>
      )}

      {!acOpen && recentOpen && recentUrls && recentUrls.length > 0 && (
        <div className="tupa-autocomplete" role="listbox">
          {recentUrls.map((url) => (
            <div
              key={url}
              className="tupa-autocomplete-item"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(url);
                setRecentOpen(false);
              }}
            >
              <span className="tupa-autocomplete-key">{url}</span>
              <span className="tupa-scope-badge">recent</span>
            </div>
          ))}
        </div>
      )}

      {!acOpen && !recentOpen && hoverInfo && (
        <div className="tupa-hover-popover">
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
            <strong style={{ fontFamily: "var(--tupa-font-code)" }}>
              {`{{${hoverInfo.name}}}`}
            </strong>
            <span className="tupa-scope-badge">{hoverInfo.scope}</span>
          </div>
          <div style={{ fontFamily: "var(--tupa-font-code)", color: "var(--tupa-muted)" }}>
            {hoverInfo.value}
          </div>
        </div>
      )}
    </div>
  );
};
