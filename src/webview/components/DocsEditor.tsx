import React, { useMemo, useRef, useState } from "react";
import { SplitPane } from "./SplitPane";

export type DocsViewMode = "write" | "preview" | "split";

export interface DocsEditorProps {
  value: string;
  onChange: (value: string) => void;
  entityKind?: "request" | "folder" | "collection";
  entityName?: string;
  initialMode?: DocsViewMode;
  placeholder?: string;
  readOnly?: boolean;
  onOpenLink?: (url: string) => void;
}

export interface MarkdownPreviewProps {
  markdown: string;
  onOpenLink?: (url: string) => void;
  emptyMessage?: string;
}

/**
 * Strictly validates that a URL uses only http: or https: protocols.
 * Rejects javascript:, data:, vbscript:, file:, protocol-relative, and malformed URLs.
 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("//")) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

type TableAlign = "left" | "center" | "right";

type MarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { kind: "code"; language: string; content: string }
  | { kind: "hr" }
  | { kind: "blockquote"; content: string }
  | { kind: "table"; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | {
      kind: "list";
      ordered: boolean;
      items: Array<{ text: string; checked?: boolean }>;
    }
  | { kind: "paragraph"; text: string };

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return null;
  const cells = splitTableCells(trimmed);
  if (cells.length === 0) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) {
      alignments.push("center");
    } else if (cell.endsWith(":")) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^(```|~~~)/.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^[-*+]\s+/.test(trimmed)) return true;
  if (/^\d+\.\s+/.test(trimmed)) return true;
  const nextLine = lines[idx + 1];
  if (nextLine !== undefined && trimmed.includes("|") && parseTableSeparator(nextLine) !== null) {
    return true;
  }
  return false;
}

function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = /^(```|~~~)(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const language = (fenceMatch[2] ?? "").trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const current = lines[i] ?? "";
        if (current.trim().startsWith(fence)) {
          i++;
          break;
        }
        codeLines.push(current);
        i++;
      }
      blocks.push({ kind: "code", language, content: codeLines.join("\n") });
      continue;
    }

    // ATX Heading (# to ######)
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? "#";
      const level = Math.min(6, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ kind: "heading", level, text: headingMatch[2] ?? "" });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        if (!/^>\s?/.test(cur)) break;
        quoteLines.push(cur.replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ kind: "blockquote", content: quoteLines.join("\n") });
      continue;
    }

    // GFM Table
    const nextLine = lines[i + 1];
    if (nextLine !== undefined && trimmed.includes("|")) {
      const alignments = parseTableSeparator(nextLine);
      if (alignments !== null) {
        const headers = splitTableCells(trimmed);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = (lines[i] ?? "").trim();
          if (!rowLine || !rowLine.includes("|")) break;
          rows.push(splitTableCells(rowLine));
          i++;
        }
        blocks.push({ kind: "table", headers, alignments, rows });
        continue;
      }
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        const m = /^[-*+]\s+(.*)$/.exec(cur);
        if (!m) break;
        const body = m[1] ?? "";
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(body);
        if (taskMatch) {
          items.push({
            text: taskMatch[2] ?? "",
            checked: (taskMatch[1] ?? "").toLowerCase() === "x",
          });
        } else {
          items.push({ text: body });
        }
        i++;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        const m = /^\d+\.\s+(.*)$/.exec(cur);
        if (!m) break;
        items.push({ text: m[1] ?? "" });
        i++;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [rawLine];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i] ?? "");
      i++;
    }
    blocks.push({ kind: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

/**
 * Pure React inline Markdown renderer. Emits only React elements & text nodes;
 * never injects HTML or unsafe href protocols.
 */
function renderInlineMarkdown(
  text: string,
  keyPrefix: string,
  onOpenLink?: (url: string) => void,
  depth = 0,
): React.ReactNode[] {
  if (!text || depth > 8) return [text];

  const nodes: React.ReactNode[] = [];
  // Matches: inline code, markdown link, bold+italic, bold, strikethrough, italic, or bare http(s) URL
  const tokenRegex =
    /(`[^`\n]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*\*([^*]+)\*\*\*)|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(~~([^~]+)~~)|(\*([^*\n]+)\*)|((?:^|(?<=\s))_([^_\n]+)_(?=\s|[.,!?;:]|$))|(https?:\/\/[^\s<>()[\]"']+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const k = `${keyPrefix}-${tokenIdx++}`;

    if (match[1] !== undefined) {
      // Inline code
      const codeText = match[1].slice(1, -1);
      nodes.push(
        <code
          key={k}
          style={{
            padding: "1px 5px",
            borderRadius: 3,
            fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
            fontSize: "0.92em",
            background: "var(--vscode-textCodeBlock-background, var(--tupa-surface))",
            border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
          }}
        >
          {codeText}
        </code>,
      );
    } else if (match[2] !== undefined) {
      // Link [label](url)
      const label = match[3] ?? "";
      const rawUrl = match[4] ?? "";
      if (isSafeHttpUrl(rawUrl)) {
        const safeUrl = rawUrl.trim();
        nodes.push(
          <a
            key={k}
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (onOpenLink) {
                e.preventDefault();
                onOpenLink(safeUrl);
              }
            }}
            style={{
              color: "var(--vscode-textLink-foreground, var(--tupa-link))",
              textDecoration: "underline",
              cursor: "pointer",
            }}
          >
            {renderInlineMarkdown(label, k, onOpenLink, depth + 1)}
          </a>,
        );
      } else {
        // Unsafe protocol (e.g. javascript:, data:) — render label strictly as plain text
        nodes.push(
          <span key={k} title="Blocked unsafe link">
            {label}
          </span>,
        );
      }
    } else if (match[5] !== undefined) {
      nodes.push(
        <strong key={k}>
          <em>{renderInlineMarkdown(match[6] ?? "", k, onOpenLink, depth + 1)}</em>
        </strong>,
      );
    } else if (match[7] !== undefined) {
      nodes.push(
        <strong key={k}>
          {renderInlineMarkdown(match[8] ?? "", k, onOpenLink, depth + 1)}
        </strong>,
      );
    } else if (match[9] !== undefined) {
      nodes.push(
        <strong key={k}>
          {renderInlineMarkdown(match[10] ?? "", k, onOpenLink, depth + 1)}
        </strong>,
      );
    } else if (match[11] !== undefined) {
      nodes.push(
        <del key={k}>
          {renderInlineMarkdown(match[12] ?? "", k, onOpenLink, depth + 1)}
        </del>,
      );
    } else if (match[13] !== undefined) {
      nodes.push(
        <em key={k}>
          {renderInlineMarkdown(match[14] ?? "", k, onOpenLink, depth + 1)}
        </em>,
      );
    } else if (match[15] !== undefined) {
      nodes.push(
        <em key={k}>
          {renderInlineMarkdown(match[16] ?? "", k, onOpenLink, depth + 1)}
        </em>,
      );
    } else if (match[17] !== undefined) {
      const bareUrl = match[17];
      if (isSafeHttpUrl(bareUrl)) {
        nodes.push(
          <a
            key={k}
            href={bareUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (onOpenLink) {
                e.preventDefault();
                onOpenLink(bareUrl);
              }
            }}
            style={{
              color: "var(--vscode-textLink-foreground, var(--tupa-link))",
              textDecoration: "underline",
              cursor: "pointer",
            }}
          >
            {bareUrl}
          </a>,
        );
      } else {
        nodes.push(bareUrl);
      }
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderBlocks(
  blocks: MarkdownBlock[],
  keyPrefix: string,
  onOpenLink?: (url: string) => void,
): React.ReactNode {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b${idx}`;
    switch (block.kind) {
      case "heading": {
        const sizes: Record<1 | 2 | 3 | 4 | 5 | 6, number> = {
          1: 20,
          2: 17,
          3: 15,
          4: 13.5,
          5: 12.5,
          6: 12,
        };
        const style: React.CSSProperties = {
          margin: idx === 0 ? "0 0 8px 0" : "14px 0 8px 0",
          fontSize: sizes[block.level],
          fontWeight: 700,
          lineHeight: 1.3,
          color: "var(--vscode-editor-foreground, var(--tupa-fg))",
          paddingBottom: block.level <= 2 ? 4 : undefined,
          borderBottom:
            block.level <= 2
              ? "1px solid var(--vscode-panel-border, var(--tupa-border))"
              : undefined,
        };
        const content = renderInlineMarkdown(block.text, key, onOpenLink);
        if (block.level === 1) return <h1 key={key} style={style}>{content}</h1>;
        if (block.level === 2) return <h2 key={key} style={style}>{content}</h2>;
        if (block.level === 3) return <h3 key={key} style={style}>{content}</h3>;
        if (block.level === 4) return <h4 key={key} style={style}>{content}</h4>;
        if (block.level === 5) return <h5 key={key} style={style}>{content}</h5>;
        return <h6 key={key} style={style}>{content}</h6>;
      }

      case "code":
        return (
          <div
            key={key}
            style={{
              margin: "8px 0",
              border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
              borderRadius: 4,
              background: "var(--vscode-textCodeBlock-background, var(--tupa-surface))",
              overflow: "hidden",
            }}
          >
            {block.language && (
              <div
                style={{
                  padding: "3px 10px",
                  fontSize: 10,
                  fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
                  color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
                  borderBottom: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                  textTransform: "lowercase",
                }}
              >
                {block.language}
              </div>
            )}
            <pre
              style={{
                margin: 0,
                padding: "8px 10px",
                overflowX: "auto",
                fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
                fontSize: "var(--vscode-editor-font-size, var(--tupa-font-code-size))",
                lineHeight: 1.5,
                color: "var(--vscode-editor-foreground, var(--tupa-fg))",
              }}
            >
              <code>{block.content}</code>
            </pre>
          </div>
        );

      case "hr":
        return (
          <hr
            key={key}
            style={{
              border: "none",
              borderTop: "1px solid var(--vscode-panel-border, var(--tupa-border))",
              margin: "12px 0",
            }}
          />
        );

      case "blockquote": {
        const innerBlocks = parseMarkdownBlocks(block.content);
        return (
          <blockquote
            key={key}
            style={{
              margin: "8px 0",
              padding: "6px 12px",
              borderLeft:
                "3px solid var(--vscode-textBlockQuote-border, var(--vscode-focusBorder, var(--tupa-focus)))",
              background: "var(--vscode-textBlockQuote-background, var(--tupa-surface))",
              color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
              borderRadius: "0 3px 3px 0",
            }}
          >
            {renderBlocks(innerBlocks, `${key}-q`, onOpenLink)}
          </blockquote>
        );
      }

      case "table":
        return (
          <div key={key} style={{ overflowX: "auto", margin: "8px 0" }}>
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: 12,
                border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
              }}
            >
              <thead>
                <tr
                  style={{
                    background: "var(--vscode-sideBar-background, var(--tupa-surface))",
                  }}
                >
                  {block.headers.map((header, colIdx) => (
                    <th
                      key={`${key}-h-${colIdx}`}
                      style={{
                        textAlign: block.alignments[colIdx] ?? "left",
                        padding: "6px 8px",
                        fontWeight: 600,
                        borderBottom: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                        borderRight: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                        color: "var(--vscode-editor-foreground, var(--tupa-fg))",
                      }}
                    >
                      {renderInlineMarkdown(header, `${key}-h-${colIdx}`, onOpenLink)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIdx) => (
                  <tr key={`${key}-r-${rowIdx}`}>
                    {block.headers.map((_, colIdx) => (
                      <td
                        key={`${key}-r-${rowIdx}-c-${colIdx}`}
                        style={{
                          textAlign: block.alignments[colIdx] ?? "left",
                          padding: "5px 8px",
                          borderBottom: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                          borderRight: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                          color: "var(--vscode-editor-foreground, var(--tupa-fg))",
                        }}
                      >
                        {renderInlineMarkdown(
                          row[colIdx] ?? "",
                          `${key}-r-${rowIdx}-c-${colIdx}`,
                          onOpenLink,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );

      case "list": {
        const listStyle: React.CSSProperties = {
          margin: "6px 0 8px 0",
          paddingLeft: 22,
          lineHeight: 1.55,
        };
        const renderedItems = block.items.map((item, itemIdx) => (
          <li
            key={`${key}-li-${itemIdx}`}
            style={{
              margin: "2px 0",
              listStyleType: item.checked !== undefined ? "none" : undefined,
            }}
          >
            {item.checked !== undefined && (
              <input
                type="checkbox"
                checked={item.checked}
                readOnly
                disabled
                style={{ marginRight: 6, verticalAlign: "middle" }}
              />
            )}
            {renderInlineMarkdown(item.text, `${key}-li-${itemIdx}`, onOpenLink)}
          </li>
        ));
        return block.ordered ? (
          <ol key={key} style={listStyle}>
            {renderedItems}
          </ol>
        ) : (
          <ul key={key} style={listStyle}>
            {renderedItems}
          </ul>
        );
      }

      case "paragraph": {
        const pLines = block.text.split("\n");
        return (
          <p
            key={key}
            style={{
              margin: "6px 0 8px 0",
              lineHeight: 1.55,
              color: "var(--vscode-editor-foreground, var(--tupa-fg))",
              wordBreak: "break-word",
            }}
          >
            {pLines.map((line, lineIdx) => (
              <React.Fragment key={`${key}-pl-${lineIdx}`}>
                {lineIdx > 0 && <br />}
                {renderInlineMarkdown(line, `${key}-pl-${lineIdx}`, onOpenLink)}
              </React.Fragment>
            ))}
          </p>
        );
      }
    }
  });
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  markdown,
  onOpenLink,
  emptyMessage = "No documentation yet. Switch to Write or Split mode to add Markdown notes.",
}) => {
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);

  if (!markdown.trim()) {
    return (
      <div className="tupa-empty-state" style={{ padding: 20 }}>
        <span>{emptyMessage}</span>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        padding: "10px 14px",
        fontSize: 13,
        color: "var(--vscode-editor-foreground, var(--tupa-fg))",
      }}
    >
      {renderBlocks(blocks, "md", onOpenLink)}
    </div>
  );
};

const QUICK_INSERTS: ReadonlyArray<{ label: string; title: string; snippet: string }> = [
  { label: "H2", title: "Insert heading", snippet: "## Heading\n" },
  { label: "B", title: "Insert bold text", snippet: "**bold**" },
  { label: "I", title: "Insert italic text", snippet: "*italic*" },
  { label: "</>", title: "Insert code block", snippet: "```json\n{\n  \"ok\": true\n}\n```\n" },
  { label: "Link", title: "Insert HTTPS link", snippet: "[Docs](https://example.com)" },
  {
    label: "Table",
    title: "Insert Markdown table",
    snippet: "| Field | Type | Description |\n| --- | --- | --- |\n| id | string | Unique ID |\n",
  },
];

export const DocsEditor: React.FC<DocsEditorProps> = ({
  value,
  onChange,
  entityKind = "request",
  entityName,
  initialMode = "split",
  placeholder,
  readOnly = false,
  onOpenLink,
}) => {
  const [mode, setMode] = useState<DocsViewMode>(readOnly ? "preview" : initialMode);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const entityLabel =
    entityKind === "collection"
      ? "Collection Documentation"
      : entityKind === "folder"
        ? "Folder Documentation"
        : "Request Documentation";

  const defaultPlaceholder =
    placeholder ??
    `# ${entityName || "Endpoint"} Documentation\n\nDescribe request contracts, headers, status codes, and example payloads in Markdown.`;

  const insertSnippet = (snippet: string): void => {
    if (readOnly) return;
    const el = textareaRef.current;
    if (!el) {
      const sep = value && !value.endsWith("\n") ? "\n" : "";
      onChange(`${value}${sep}${snippet}`);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const nextValue = `${value.slice(0, start)}${snippet}${value.slice(end)}`;
    onChange(nextValue);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const cursor = start + snippet.length;
        textareaRef.current.focus();
        textareaRef.current.selectionStart = cursor;
        textareaRef.current.selectionEnd = cursor;
      }
    });
  };

  const editorPane = (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <textarea
        ref={textareaRef}
        aria-label={`${entityLabel} Markdown editor`}
        className="tupa-textarea"
        readOnly={readOnly}
        value={value}
        placeholder={defaultPlaceholder}
        onChange={(e) => onChange(e.target.value)}
        style={{
          flex: 1,
          minHeight: 220,
          resize: "none",
          borderRadius: 3,
          border: "1px solid var(--vscode-input-border, var(--tupa-input-border))",
        }}
      />
    </div>
  );

  const previewPane = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 220,
        border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
        borderRadius: 3,
        background: "var(--vscode-editor-background, var(--tupa-bg))",
        overflow: "hidden",
      }}
    >
      <MarkdownPreview markdown={value} onOpenLink={onOpenLink} />
    </div>
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        flex: 1,
        minHeight: 280,
        height: "100%",
      }}
    >
      {/* Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="tupa-pill-group" role="tablist" aria-label="Documentation view mode">
            {(["write", "split", "preview"] as const).map((m) => {
              const label = m === "write" ? "Write" : m === "split" ? "Split" : "Preview";
              const isActive = mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  disabled={readOnly && m !== "preview"}
                  className={`tupa-pill ${isActive ? "active" : ""}`}
                  onClick={() => setMode(m)}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <span
            style={{
              fontSize: 11,
              color: "var(--vscode-descriptionForeground, var(--tupa-muted))",
            }}
          >
            {entityLabel}
            {entityName ? ` — ${entityName}` : ""}
          </span>
        </div>

        {!readOnly && mode !== "preview" && (
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            {QUICK_INSERTS.map((item) => (
              <button
                key={item.label}
                type="button"
                title={item.title}
                className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                style={{
                  border: "1px solid var(--vscode-panel-border, var(--tupa-border))",
                  fontFamily: "var(--vscode-editor-font-family, var(--tupa-font-code))",
                }}
                onClick={() => insertSnippet(item.snippet)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Content */}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        {mode === "write" && editorPane}
        {mode === "preview" && previewPane}
        {mode === "split" && (
          <SplitPane
            orientation="horizontal"
            initialRatio={0.5}
            first={<div style={{ display: "flex", flex: 1, paddingRight: 6, minHeight: 0 }}>{editorPane}</div>}
            second={<div style={{ display: "flex", flex: 1, paddingLeft: 6, minHeight: 0 }}>{previewPane}</div>}
          />
        )}
      </div>
    </div>
  );
};
