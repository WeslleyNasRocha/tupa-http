import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionResult } from "../../shared/models";
import { rpcCall } from "../hooks/useVsCodeRpc";
import {
  base64ToHexPreview,
  evaluateJsonPathFilter,
  formatBytes,
  formatDuration,
  formatXmlClient,
} from "../utils/formatters";
import { JsonTreeViewer } from "./JsonTreeViewer";
import {
  TYPEGEN_LANGUAGE_OPTIONS,
  TypeGenModal,
  type TypeGenLanguage,
} from "./TypeGenModal";

interface ResponseViewerProps {
  execution: ExecutionResult | null;
  loading: boolean;
  indentSize: 2 | 4;
  onCopyBody: (text: string) => void;
  onSaveToFile: (executionId: string) => void;
  onOpenInEditor: (executionId: string) => void;
  onForceLoadFull: (executionId: string) => Promise<string>;
  onOpenUrl: (url: string) => void;
  onGenerateTypes?: (json: string, language: TypeGenLanguage, rootName: string) => Promise<string>;
  onOpenCodeInEditor?: (content: string, languageId: string, title?: string) => void;
}

type ResponseTab = "body" | "headers" | "cookies" | "tests" | "console" | "timeline";
type BodyViewMode = "pretty" | "raw" | "preview" | "visualize";

function renderVisualizationHtml(
  viz: { htmlTemplate: string; data: unknown } | undefined,
): string {
  if (!viz) return "";
  let html = viz.htmlTemplate;
  if (viz.data && typeof viz.data === "object" && !Array.isArray(viz.data)) {
    for (const [key, val] of Object.entries(viz.data as Record<string, unknown>)) {
      const safeStr =
        val === null || val === undefined
          ? ""
          : typeof val === "string"
            ? val
            : typeof val === "number" || typeof val === "boolean"
              ? String(val)
              : JSON.stringify(val, null, 2);
      const escaped = safeStr
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      html = html.split(`{{${key}}}`).join(escaped);
    }
  }
  return html;
}

function statusClass(status: number): string {
  if (status >= 200 && status < 300) return "tupa-status-2xx";
  if (status >= 300 && status < 400) return "tupa-status-3xx";
  if (status >= 400 && status < 500) return "tupa-status-4xx";
  return "tupa-status-5xx";
}

function detectContentKind(
  contentType: string,
  bodyText: string | undefined,
  isBinary: boolean,
): "json" | "xml" | "html" | "image" | "binary" | "text" {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return "image";
  if (isBinary) return "binary";
  if (mime === "application/json" || mime.endsWith("+json")) return "json";
  if (mime === "text/html") return "html";
  if (mime === "application/xml" || mime === "text/xml" || mime.endsWith("+xml")) return "xml";
  if (mime === "image/svg+xml") return "image";

  // Fallback content sniffing
  if (bodyText) {
    const trimmed = bodyText.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        JSON.parse(trimmed);
        return "json";
      } catch {
        // not valid json
      }
    }
    if (trimmed.startsWith("<!DOCTYPE html") || trimmed.toLowerCase().startsWith("<html")) {
      return "html";
    }
    if (trimmed.startsWith("<?xml") || (trimmed.startsWith("<") && trimmed.endsWith(">"))) {
      return "xml";
    }
  }
  return "text";
}

function renderTextWithUrlsAndSearch(
  text: string,
  searchQuery: string,
  onOpenUrl: (url: string) => void,
): React.ReactNode {
  const urlRegex = /(https?:\/\/[^\s"'<>)\]]+)/g;
  const segments = text.split(urlRegex);
  const q = searchQuery.trim().toLowerCase();

  const highlightPiece = (piece: string, keyPrefix: string): React.ReactNode => {
    if (!q) return piece;
    const lower = piece.toLowerCase();
    const out: React.ReactNode[] = [];
    let cursor = 0;
    while (cursor < piece.length) {
      const idx = lower.indexOf(q, cursor);
      if (idx === -1) {
        out.push(piece.slice(cursor));
        break;
      }
      if (idx > cursor) out.push(piece.slice(cursor, idx));
      out.push(
        <mark key={`${keyPrefix}-${idx}`} className="tupa-search-mark">
          {piece.slice(idx, idx + q.length)}
        </mark>,
      );
      cursor = idx + q.length;
    }
    return out;
  };

  return segments.map((seg, i) => {
    if (/^https?:\/\//.test(seg)) {
      return (
        <span
          key={i}
          className="tupa-json-url"
          title="Ctrl/Cmd+Click to open in new Tupã HTTP request tab"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) {
              e.preventDefault();
              onOpenUrl(seg);
            }
          }}
        >
          {highlightPiece(seg, `u-${i}`)}
        </span>
      );
    }
    return <React.Fragment key={i}>{highlightPiece(seg, `t-${i}`)}</React.Fragment>;
  });
}

export const ResponseViewer: React.FC<ResponseViewerProps> = ({
  execution,
  loading,
  indentSize,
  onCopyBody,
  onSaveToFile,
  onOpenInEditor,
  onForceLoadFull,
  onOpenUrl,
  onGenerateTypes,
  onOpenCodeInEditor,
}) => {
  const [activeTab, setActiveTab] = useState<ResponseTab>("body");
  const [viewMode, setViewMode] = useState<BodyViewMode>("pretty");
  const [wrapLines, setWrapLines] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [jsonPathQuery, setJsonPathQuery] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [typeGenOpen, setTypeGenOpen] = useState(false);
  const [expandSignal, setExpandSignal] = useState<{
    mode: "expand" | "collapse";
    version: number;
  }>({ mode: "expand", version: 0 });
  const [forcedBodyText, setForcedBodyText] = useState<string | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const handleGenerateTypes = useCallback(
    async (json: string, language: TypeGenLanguage, rootName: string): Promise<string> => {
      if (onGenerateTypes) {
        return onGenerateTypes(json, language, rootName);
      }
      const res = await rpcCall<{ code: string; languageId: string }>({
        type: "codegen/types",
        json,
        language,
        rootName,
      });
      return res.code;
    },
    [onGenerateTypes],
  );

  const handleOpenGeneratedTypesInEditor = useCallback(
    (code: string, language: TypeGenLanguage, rootName: string): void => {
      const meta = TYPEGEN_LANGUAGE_OPTIONS.find((opt) => opt.id === language);
      const languageId = meta?.vscodeLanguageId ?? "plaintext";
      const title = `${rootName}${meta?.extension ?? ""}`;
      if (onOpenCodeInEditor) {
        onOpenCodeInEditor(code, languageId, title);
      } else {
        void rpcCall({
          type: "editor/openContent",
          content: code,
          languageId,
          title,
        });
      }
    },
    [onOpenCodeInEditor],
  );

  useEffect(() => {
    setForcedBodyText(null);
    setJsonPathQuery("");
    if (execution?.response) {
      const kind = detectContentKind(
        execution.response.contentType,
        execution.response.bodyText,
        execution.response.isBinary,
      );
      if (kind === "image" || kind === "binary") {
        setViewMode("preview");
      } else {
        setViewMode("pretty");
      }
    }
  }, [execution?.executionId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && fullscreen) {
        setFullscreen(false);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && execution?.response) {
        if (document.activeElement?.closest(".tupa-response-root")) {
          e.preventDefault();
          searchInputRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen, execution]);

  const response = execution?.response;
  const effectiveBodyText = forcedBodyText ?? response?.bodyText ?? "";

  const contentKind = useMemo(() => {
    if (!response) return "text";
    return detectContentKind(response.contentType, effectiveBodyText, response.isBinary);
  }, [response, effectiveBodyText]);

  const parsedJson = useMemo(() => {
    if (contentKind !== "json" || !effectiveBodyText) return { ok: false as const, value: null };
    try {
      const val: unknown = JSON.parse(effectiveBodyText);
      return { ok: true as const, value: val };
    } catch {
      return { ok: false as const, value: null };
    }
  }, [contentKind, effectiveBodyText]);

  const filteredJsonData = useMemo(() => {
    if (!parsedJson.ok) return undefined;
    if (!jsonPathQuery.trim()) return parsedJson.value;
    return evaluateJsonPathFilter(parsedJson.value, jsonPathQuery);
  }, [parsedJson, jsonPathQuery]);

  const formattedPrettyText = useMemo(() => {
    if (contentKind === "xml" && effectiveBodyText) {
      return formatXmlClient(effectiveBodyText, indentSize);
    }
    if (contentKind === "json" && parsedJson.ok) {
      return JSON.stringify(filteredJsonData, null, indentSize);
    }
    return effectiveBodyText;
  }, [contentKind, effectiveBodyText, indentSize, parsedJson.ok, filteredJsonData]);

  const handleCopy = (): void => {
    const toCopy =
      contentKind === "json" && jsonPathQuery.trim() && parsedJson.ok
        ? JSON.stringify(filteredJsonData, null, indentSize)
        : effectiveBodyText;
    onCopyBody(toCopy);
    setCopiedFeedback(true);
    setTimeout(() => setCopiedFeedback(false), 1200);
  };

  if (loading && !execution) {
    return (
      <div className="tupa-empty-state">
        <div>Sending HTTP request…</div>
        <div style={{ fontSize: 11 }}>Click Cancel in the top bar to abort.</div>
      </div>
    );
  }

  if (!execution) {
    return (
      <div className="tupa-empty-state">
        <div style={{ fontSize: 15, fontWeight: 600, color: "var(--tupa-fg)" }}>
          Tupã HTTP
        </div>
        <div>Enter a URL and press Send to inspect the HTTP response.</div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center" }}>
          <span>
            Send: <span className="tupa-kbd">Ctrl/Cmd + Enter</span>
          </span>
          <span>
            Save: <span className="tupa-kbd">Ctrl/Cmd + S</span>
          </span>
          <span>
            Import cURL: <span className="tupa-kbd">Ctrl/Cmd + U</span>
          </span>
          <span>
            Switch Env: <span className="tupa-kbd">Ctrl/Cmd + E</span>
          </span>
        </div>
      </div>
    );
  }

  if (execution.error && !response) {
    return (
      <div className="tupa-shell tupa-response-root">
        <div className="tupa-response-bar">
          <span className="tupa-status-badge tupa-status-5xx">
            {execution.error.canceled ? "CANCELED" : execution.error.code}
          </span>
          <span style={{ fontSize: 12, color: "var(--tupa-muted)" }}>
            {execution.resolvedMethod} {execution.resolvedUrl}
          </span>
        </div>
        <div className="tupa-tab-body">
          <div className="tupa-banner error">
            <div>
              <strong>
                {execution.error.canceled ? "Request Canceled" : "Request Failed"}
              </strong>
              <div style={{ marginTop: 4 }}>{execution.error.message}</div>
            </div>
          </div>
          {execution.logs.length > 0 && (
            <div>
              <div className="tupa-section-title">Diagnostics</div>
              {execution.logs.map((log, i) => (
                <div key={i} style={{ fontSize: 12, color: "var(--tupa-warning)" }}>
                  [{log.level}] {log.message}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!response) return null;

  const timingTooltip = [
    `Total: ${response.timing.totalMs} ms`,
    response.timing.dnsLookupMs !== undefined ? `DNS: ${response.timing.dnsLookupMs} ms` : null,
    response.timing.tcpConnectMs !== undefined ? `TCP: ${response.timing.tcpConnectMs} ms` : null,
    response.timing.tlsHandshakeMs !== undefined
      ? `TLS: ${response.timing.tlsHandshakeMs} ms`
      : null,
    response.timing.firstByteMs !== undefined ? `TTFB: ${response.timing.firstByteMs} ms` : null,
    response.timing.contentDownloadMs !== undefined
      ? `Download: ${response.timing.contentDownloadMs} ms`
      : null,
  ]
    .filter(Boolean)
    .join(" | ");

  const content = (
    <div className="tupa-shell tupa-response-root">
      <div className="tupa-response-bar">
        <div className="tupa-metrics">
          <span className={`tupa-status-badge ${statusClass(response.status)}`}>
            {response.status} {response.statusText}
          </span>
          <span title={timingTooltip} style={{ cursor: "help" }}>
            {formatDuration(response.timing.totalMs)}
          </span>
          <span
            title={
              response.wireSizeBytes !== undefined
                ? `Uncompressed: ${formatBytes(response.bodySizeBytes)} (Wire: ${formatBytes(response.wireSizeBytes)})`
                : `Size: ${response.bodySizeBytes} bytes`
            }
          >
            {formatBytes(response.bodySizeBytes)}
            {response.wireSizeBytes !== undefined && (
              <span style={{ color: "var(--tupa-muted)", marginLeft: 4 }}>
                ({formatBytes(response.wireSizeBytes)} wire)
              </span>
            )}
          </span>
          {loading && <span style={{ color: "var(--tupa-info)" }}>Sending…</span>}
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={handleCopy}
            title="Copy response body"
          >
            {copiedFeedback ? "Copied!" : "Copy"}
          </button>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={() => onSaveToFile(execution.executionId)}
            title="Save response to file"
          >
            Save
          </button>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={() => onOpenInEditor(execution.executionId)}
            title="Open response in VS Code Editor"
          >
            Editor
          </button>
          {contentKind === "json" && parsedJson.ok && (
            <button
              type="button"
              className="tupa-btn tupa-btn-ghost tupa-btn-sm"
              onClick={() => setTypeGenOpen(true)}
              title="Generate TypeScript, Go, Rust, Swift, Kotlin, or Dart types from JSON"
            >
              Generate Types
            </button>
          )}
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            onClick={() => setFullscreen((f) => !f)}
            title={fullscreen ? "Exit Fullscreen (Esc)" : "Fullscreen"}
          >
            {fullscreen ? "Exit Full" : "Full"}
          </button>
        </div>
      </div>

      <div className="tupa-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "body"}
          className={`tupa-tab ${activeTab === "body" ? "active" : ""}`}
          onClick={() => setActiveTab("body")}
        >
          Response
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "headers"}
          className={`tupa-tab ${activeTab === "headers" ? "active" : ""}`}
          onClick={() => setActiveTab("headers")}
        >
          Headers <span className="tupa-tab-count">{response.headers.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "cookies"}
          className={`tupa-tab ${activeTab === "cookies" ? "active" : ""}`}
          onClick={() => setActiveTab("cookies")}
        >
          Cookies
          {response.cookies.length > 0 && (
            <span className="tupa-tab-count">{response.cookies.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tests"}
          className={`tupa-tab ${activeTab === "tests" ? "active" : ""}`}
          onClick={() => setActiveTab("tests")}
        >
          Tests
          {execution.assertionResults.length > 0 && (
            <span
              className="tupa-tab-count"
              style={{
                background: execution.assertionResults.every((a) => a.passed)
                  ? "var(--tupa-success)"
                  : "var(--tupa-error)",
                color: "#ffffff",
              }}
            >
              {execution.assertionResults.filter((a) => a.passed).length}/
              {execution.assertionResults.length}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "console"}
          className={`tupa-tab ${activeTab === "console" ? "active" : ""}`}
          onClick={() => setActiveTab("console")}
        >
          Console
          {execution.logs.length > 0 && (
            <span className="tupa-tab-count">{execution.logs.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "timeline"}
          className={`tupa-tab ${activeTab === "timeline" ? "active" : ""}`}
          onClick={() => setActiveTab("timeline")}
        >
          Timeline
          {response.redirects.length > 0 && (
            <span className="tupa-tab-count">{response.redirects.length}</span>
          )}
        </button>
      </div>

      {activeTab === "body" && (
        <>
          {response.isTruncatedForDisplay && forcedBodyText === null && (
            <div className="tupa-banner warning" style={{ margin: "8px 10px 0" }}>
              <span>
                Response size ({formatBytes(response.bodySizeBytes)}) exceeds the inline display
                limit.
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                  onClick={() => onSaveToFile(execution.executionId)}
                >
                  Save to File
                </button>
                <button
                  type="button"
                  className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                  onClick={() => onOpenInEditor(execution.executionId)}
                >
                  Open in Editor
                </button>
                <button
                  type="button"
                  className="tupa-btn tupa-btn-sm"
                  onClick={() => {
                    void onForceLoadFull(execution.executionId).then((fullText) => {
                      setForcedBodyText(fullText);
                    });
                  }}
                >
                  Force Render
                </button>
              </div>
            </div>
          )}

          <div className="tupa-response-toolbar">
            <div className="tupa-pill-group">
              <button
                type="button"
                className={`tupa-pill ${viewMode === "pretty" ? "active" : ""}`}
                onClick={() => setViewMode("pretty")}
              >
                Pretty
              </button>
              <button
                type="button"
                className={`tupa-pill ${viewMode === "raw" ? "active" : ""}`}
                onClick={() => setViewMode("raw")}
              >
                Raw
              </button>
              <button
                type="button"
                className={`tupa-pill ${viewMode === "preview" ? "active" : ""}`}
                onClick={() => setViewMode("preview")}
              >
                Preview
              </button>
              {execution.visualization && (
                <button
                  type="button"
                  className={`tupa-pill ${viewMode === "visualize" ? "active" : ""}`}
                  onClick={() => setViewMode("visualize")}
                >
                  Visualize
                </button>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {viewMode === "pretty" && contentKind === "json" && parsedJson.ok && (
                <>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                    onClick={() =>
                      setExpandSignal((s) => ({ mode: "expand", version: s.version + 1 }))
                    }
                  >
                    Expand All
                  </button>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                    onClick={() =>
                      setExpandSignal((s) => ({ mode: "collapse", version: s.version + 1 }))
                    }
                  >
                    Collapse All
                  </button>
                </>
              )}
              <button
                type="button"
                className={`tupa-pill ${wrapLines ? "active" : ""}`}
                onClick={() => setWrapLines((w) => !w)}
              >
                Wrap
              </button>
              <input
                ref={searchInputRef}
                type="text"
                className="tupa-input"
                style={{ width: 140, height: 24 }}
                value={searchQuery}
                placeholder="Search body…"
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {contentKind === "json" && parsedJson.ok && (
                <input
                  type="text"
                  className="tupa-input mono"
                  style={{ width: 165, height: 24 }}
                  value={jsonPathQuery}
                  placeholder="JSONPath $.items[*]"
                  onChange={(e) => setJsonPathQuery(e.target.value)}
                />
              )}
            </div>
          </div>

          {viewMode === "pretty" && (
            <div className={`tupa-code-view ${wrapLines ? "wrap" : ""}`}>
              {contentKind === "json" && parsedJson.ok ? (
                filteredJsonData === undefined ? (
                  <span style={{ color: "var(--tupa-muted)" }}>
                    No matches for JSONPath "{jsonPathQuery}".
                  </span>
                ) : (
                  <JsonTreeViewer
                    data={filteredJsonData}
                    searchQuery={searchQuery}
                    expandSignal={expandSignal}
                    onOpenUrl={onOpenUrl}
                  />
                )
              ) : contentKind === "binary" ? (
                <div style={{ color: "var(--tupa-muted)" }}>
                  Binary response ({formatBytes(response.bodySizeBytes)}). Switch to Preview or
                  Save to File.
                </div>
              ) : (
                renderTextWithUrlsAndSearch(formattedPrettyText, searchQuery, onOpenUrl)
              )}
            </div>
          )}

          {viewMode === "raw" && (
            <pre className={`tupa-code-view ${wrapLines ? "wrap" : ""}`}>
              {renderTextWithUrlsAndSearch(effectiveBodyText, searchQuery, onOpenUrl)}
            </pre>
          )}

          {viewMode === "preview" && (
            <div className="tupa-tab-body">
              {contentKind === "html" ? (
                <iframe
                  title="Sandboxed HTML Response Preview"
                  className="tupa-iframe-preview"
                  sandbox=""
                  srcDoc={effectiveBodyText}
                />
              ) : contentKind === "image" ? (
                <div className="tupa-image-preview-wrap">
                  <img
                    alt={response.suggestedFileName ?? "Response image"}
                    src={
                      response.contentType.includes("svg")
                        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(effectiveBodyText)}`
                        : `data:${(response.contentType.split(";")[0] ?? "image/png").trim()};base64,${response.bodyBase64Preview ?? ""}`
                    }
                  />
                  <div style={{ fontSize: 12, color: "var(--tupa-muted)" }}>
                    {response.contentType} • {formatBytes(response.bodySizeBytes)}
                  </div>
                </div>
              ) : contentKind === "binary" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="tupa-banner">
                    <span>
                      Binary payload: <strong>{response.suggestedFileName ?? "file.bin"}</strong> (
                      {response.contentType || "application/octet-stream"},{" "}
                      {formatBytes(response.bodySizeBytes)})
                    </span>
                    <button
                      type="button"
                      className="tupa-btn tupa-btn-sm"
                      onClick={() => onSaveToFile(execution.executionId)}
                    >
                      Save to File
                    </button>
                  </div>
                  {response.bodyBase64Preview && (
                    <pre className="tupa-code-view" style={{ border: "1px solid var(--tupa-border)" }}>
                      {base64ToHexPreview(response.bodyBase64Preview)}
                    </pre>
                  )}
                </div>
              ) : (
                <pre className={`tupa-code-view ${wrapLines ? "wrap" : ""}`}>
                  {effectiveBodyText}
                </pre>
              )}
            </div>
          )}

          {viewMode === "visualize" && execution.visualization && (
            <div className="tupa-tab-body">
              <iframe
                title="Sandboxed Script Visualization"
                className="tupa-iframe-preview"
                sandbox=""
                srcDoc={renderVisualizationHtml(execution.visualization)}
              />
            </div>
          )}
        </>
      )}

      {activeTab === "headers" && (
        <div className="tupa-tab-body">
          <table className="tupa-kv-table">
            <thead>
              <tr>
                <th style={{ width: "36%" }}>Header</th>
                <th>Value</th>
                <th style={{ width: 52 }} />
              </tr>
            </thead>
            <tbody>
              {response.headers.map((h, i) => (
                <tr key={`${h.name}-${i}`} className="tupa-kv-row">
                  <td style={{ fontFamily: "var(--tupa-font-code)", fontWeight: 600 }}>{h.name}</td>
                  <td style={{ fontFamily: "var(--tupa-font-code)", wordBreak: "break-all" }}>
                    {h.value}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      type="button"
                      className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                      onClick={() => onCopyBody(h.value)}
                      title="Copy header value"
                    >
                      Copy
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === "cookies" && (
        <div className="tupa-tab-body">
          {response.cookies.length === 0 ? (
            <div style={{ color: "var(--tupa-muted)" }}>No cookies returned by this response.</div>
          ) : (
            <table className="tupa-kv-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Value</th>
                  <th>Domain / Path</th>
                  <th>Flags</th>
                </tr>
              </thead>
              <tbody>
                {response.cookies.map((c, idx) => (
                  <tr key={`${c.name}-${idx}`} className="tupa-kv-row">
                    <td style={{ fontFamily: "var(--tupa-font-code)", fontWeight: 600 }}>
                      {c.name}
                    </td>
                    <td style={{ fontFamily: "var(--tupa-font-code)", wordBreak: "break-all" }}>
                      {c.value}
                    </td>
                    <td style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                      {c.domain ?? "(host)"}
                      {c.path ?? "/"}
                    </td>
                    <td style={{ fontSize: 11 }}>
                      {[
                        c.httpOnly ? "HttpOnly" : null,
                        c.secure ? "Secure" : null,
                        c.sameSite ? `SameSite=${c.sameSite}` : null,
                      ]
                        .filter(Boolean)
                        .join(", ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {activeTab === "tests" && (
        <div className="tupa-tab-body">
          {execution.error && (
            <div className="tupa-banner error">
              <span>
                <strong>{execution.error.code}</strong>: {execution.error.message}
              </span>
            </div>
          )}

          {execution.assertionResults.length === 0 ? (
            <div style={{ color: "var(--tupa-muted)" }}>
              No assertions or script tests ran for this request.
            </div>
          ) : (
            <>
              <div
                className={`tupa-banner ${
                  execution.assertionResults.every((a) => a.passed) ? "" : "error"
                }`}
              >
                <strong>
                  {execution.assertionResults.filter((a) => a.passed).length} /{" "}
                  {execution.assertionResults.length} Assertions Passed
                </strong>
                <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                  {execution.assertionResults.filter((a) => !a.passed).length} failed
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {execution.assertionResults.map((a) => (
                  <div
                    key={a.id}
                    className={`tupa-banner ${a.passed ? "" : "error"}`}
                    style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span
                        className={`tupa-status-badge ${
                          a.passed ? "tupa-status-2xx" : "tupa-status-5xx"
                        }`}
                      >
                        {a.passed ? "PASS" : "FAIL"}
                      </span>
                      <strong style={{ fontSize: 12 }}>{a.label}</strong>
                      <span className="tupa-scope-badge" style={{ marginLeft: "auto" }}>
                        {a.source}
                      </span>
                    </div>
                    {!a.passed && (
                      <div
                        style={{
                          fontFamily: "var(--tupa-font-code)",
                          fontSize: 11,
                          color: "var(--tupa-error)",
                          whiteSpace: "pre-wrap",
                        }}
                      >
                        {a.errorMessage ??
                          `Expected: ${a.expected ?? ""} | Actual: ${a.actual ?? ""}`}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {execution.extractedVariables.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div className="tupa-section-title">Extracted Variables</div>
              <table className="tupa-kv-table">
                <thead>
                  <tr>
                    <th style={{ width: "30%" }}>Variable</th>
                    <th style={{ width: "20%" }}>Scope</th>
                    <th>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {execution.extractedVariables.map((v, idx) => (
                    <tr key={`${v.name}-${idx}`}>
                      <td style={{ fontFamily: "var(--tupa-font-code)", fontWeight: 600 }}>
                        {v.name}
                      </td>
                      <td>
                        <span className="tupa-scope-badge">{v.scope}</span>
                      </td>
                      <td style={{ fontFamily: "var(--tupa-font-code)" }}>
                        {v.masked ? "••••••••" : v.valuePreview}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === "console" && (
        <div className="tupa-tab-body">
          {execution.logs.length === 0 ? (
            <div style={{ color: "var(--tupa-muted)" }}>
              No script console output captured.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {execution.logs.map((log, i) => (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: 8,
                    fontFamily: "var(--tupa-font-code)",
                    fontSize: 12,
                    padding: "3px 6px",
                    borderBottom: "1px solid var(--tupa-border)",
                    color:
                      log.level === "error"
                        ? "var(--tupa-error)"
                        : log.level === "warn"
                          ? "var(--tupa-warning)"
                          : "var(--tupa-fg)",
                  }}
                >
                  <span className="tupa-scope-badge">{log.phase}</span>
                  <span className="tupa-scope-badge">{log.level}</span>
                  <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {log.message}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === "timeline" && (
        <div className="tupa-tab-body">
          <div>
            <div className="tupa-section-title">Resolved Request</div>
            <div style={{ fontFamily: "var(--tupa-font-code)", wordBreak: "break-all" }}>
              <strong>{execution.resolvedMethod}</strong> {execution.resolvedUrl} (
              {response.httpVersion})
            </div>
          </div>

          <div>
            <div className="tupa-section-title">Timing Breakdown</div>
            <div style={{ fontSize: 12 }}>{timingTooltip}</div>
          </div>

          {response.redirects.length > 0 && (
            <div>
              <div className="tupa-section-title">
                Redirect Hops ({response.redirects.length})
              </div>
              {response.redirects.map((hop, idx) => (
                <div
                  key={idx}
                  style={{
                    fontFamily: "var(--tupa-font-code)",
                    fontSize: 12,
                    padding: "3px 0",
                  }}
                >
                  <strong>{hop.status}</strong> {hop.fromUrl} → {hop.toUrl} ({hop.durationMs} ms)
                </div>
              ))}
            </div>
          )}

          <div>
            <div className="tupa-section-title">Sent Headers (secrets masked)</div>
            <table className="tupa-kv-table">
              <tbody>
                {execution.sentHeaders.map((h, idx) => (
                  <tr key={`${h.name}-${idx}`}>
                    <td style={{ width: "36%", fontFamily: "var(--tupa-font-code)", fontWeight: 600 }}>
                      {h.name}
                    </td>
                    <td style={{ fontFamily: "var(--tupa-font-code)", wordBreak: "break-all" }}>
                      {h.value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {execution.logs.length > 0 && (
            <div>
              <div className="tupa-section-title">Warnings & Logs</div>
              {execution.logs.map((l, idx) => (
                <div key={idx} style={{ fontSize: 12, color: "var(--tupa-warning)" }}>
                  [{l.level}] {l.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const modal = (
    <TypeGenModal
      open={typeGenOpen}
      onClose={() => setTypeGenOpen(false)}
      jsonInput={effectiveBodyText}
      onGenerateTypes={handleGenerateTypes}
      onCopy={onCopyBody}
      onOpenInEditor={handleOpenGeneratedTypesInEditor}
    />
  );

  if (fullscreen) {
    return (
      <>
        <div className="tupa-fullscreen-overlay">{content}</div>
        {modal}
      </>
    );
  }

  return (
    <>
      {content}
      {modal}
    </>
  );
};
