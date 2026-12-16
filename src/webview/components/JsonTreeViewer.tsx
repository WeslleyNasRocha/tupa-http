import React, { useEffect, useState } from "react";

interface JsonTreeViewerProps {
  data: unknown;
  searchQuery: string;
  expandSignal: { mode: "expand" | "collapse"; version: number };
  onOpenUrl: (url: string) => void;
}

function highlightMatch(text: string, query: string): React.ReactNode {
  if (!query.trim()) return text;
  const lower = text.toLowerCase();
  const q = query.trim().toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(q, cursor);
    if (idx === -1) {
      parts.push(text.slice(cursor));
      break;
    }
    if (idx > cursor) {
      parts.push(text.slice(cursor, idx));
    }
    parts.push(
      <mark key={idx} className="tupa-search-mark">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    cursor = idx + q.length;
  }
  return parts;
}

const URL_EXACT_REGEX = /^https?:\/\/[^\s"]+$/i;

interface JsonNodeProps {
  name?: string;
  value: unknown;
  depth: number;
  isLast: boolean;
  searchQuery: string;
  expandSignal: { mode: "expand" | "collapse"; version: number };
  onOpenUrl: (url: string) => void;
}

const JsonNode: React.FC<JsonNodeProps> = ({
  name,
  value,
  depth,
  isLast,
  searchQuery,
  expandSignal,
  onOpenUrl,
}) => {
  const [collapsed, setCollapsed] = useState(depth >= 4);

  useEffect(() => {
    if (expandSignal.version === 0) return;
    if (expandSignal.mode === "expand") {
      setCollapsed(false);
    } else {
      setCollapsed(depth > 0);
    }
  }, [expandSignal, depth]);

  const indentPx = depth * 14;
  const comma = isLast ? "" : ",";

  const keyEl =
    name !== undefined ? (
      <>
        <span className="tupa-json-key">"{highlightMatch(name, searchQuery)}"</span>
        <span>: </span>
      </>
    ) : null;

  if (value === null) {
    return (
      <div style={{ paddingLeft: indentPx }}>
        {keyEl}
        <span className="tupa-json-null">null</span>
        {comma}
      </div>
    );
  }

  if (typeof value === "boolean") {
    return (
      <div style={{ paddingLeft: indentPx }}>
        {keyEl}
        <span className="tupa-json-bool">{String(value)}</span>
        {comma}
      </div>
    );
  }

  if (typeof value === "number") {
    return (
      <div style={{ paddingLeft: indentPx }}>
        {keyEl}
        <span className="tupa-json-number">
          {highlightMatch(String(value), searchQuery)}
        </span>
        {comma}
      </div>
    );
  }

  if (typeof value === "string") {
    const isUrl = URL_EXACT_REGEX.test(value);
    return (
      <div style={{ paddingLeft: indentPx }}>
        {keyEl}
        <span className="tupa-json-string">
          "
          {isUrl ? (
            <span
              className="tupa-json-url"
              title="Ctrl/Cmd+Click to open in new Tupã HTTP request tab"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) {
                  e.preventDefault();
                  onOpenUrl(value);
                }
              }}
            >
              {highlightMatch(value, searchQuery)}
            </span>
          ) : (
            highlightMatch(value, searchQuery)
          )}
          "
        </span>
        {comma}
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const entries = isArray
    ? value.map((v, idx) => [String(idx), v] as const)
    : Object.entries(value as Record<string, unknown>);

  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";

  if (entries.length === 0) {
    return (
      <div style={{ paddingLeft: indentPx }}>
        {keyEl}
        <span>
          {openBracket}
          {closeBracket}
          {comma}
        </span>
      </div>
    );
  }

  if (collapsed) {
    return (
      <div style={{ paddingLeft: indentPx }}>
        <span
          className="tupa-json-toggle"
          onClick={() => setCollapsed(false)}
          title="Expand"
        >
          ▸
        </span>
        {keyEl}
        <span>
          {openBracket}{" "}
          <span style={{ color: "var(--tupa-muted)", fontSize: "11px" }}>
            {entries.length} {isArray ? "items" : "keys"}
          </span>{" "}
          {closeBracket}
          {comma}
        </span>
      </div>
    );
  }

  return (
    <div>
      <div style={{ paddingLeft: indentPx }}>
        <span
          className="tupa-json-toggle"
          onClick={() => setCollapsed(true)}
          title="Collapse"
        >
          ▾
        </span>
        {keyEl}
        <span>{openBracket}</span>
      </div>
      {entries.map(([k, v], i) => (
        <JsonNode
          key={k}
          name={isArray ? undefined : k}
          value={v}
          depth={depth + 1}
          isLast={i === entries.length - 1}
          searchQuery={searchQuery}
          expandSignal={expandSignal}
          onOpenUrl={onOpenUrl}
        />
      ))}
      <div style={{ paddingLeft: indentPx }}>
        {closeBracket}
        {comma}
      </div>
    </div>
  );
};

export const JsonTreeViewer: React.FC<JsonTreeViewerProps> = ({
  data,
  searchQuery,
  expandSignal,
  onOpenUrl,
}) => {
  return (
    <div className="tupa-json-tree">
      <JsonNode
        value={data}
        depth={0}
        isLast={true}
        searchQuery={searchQuery}
        expandSignal={expandSignal}
        onOpenUrl={onOpenUrl}
      />
    </div>
  );
};
