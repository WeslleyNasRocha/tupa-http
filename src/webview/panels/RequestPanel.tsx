import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatBulkHeaders,
  parseBulkHeaders,
} from "../../core/http/headers";
import {
  buildUrlWithQueryParams,
  syncPathParams,
  syncQueryParamsFromUrl,
} from "../../core/http/url";
import {
  COMMON_HTTP_HEADERS,
  STANDARD_HTTP_METHODS,
  getMethodColorToken,
} from "../../shared/constants";
import {
  createMultipartField,
  type ExecutionResult,
  type HttpRequest,
  type KeyValueItem,
  type MultipartField,
  type RequestBody,
} from "../../shared/models";
import type { HostEventPayload, RequestPanelInitState } from "../../shared/protocol";
import { AuthEditor } from "../components/AuthEditor";
import { ChainingEditor } from "../components/ChainingEditor";
import { CodegenDrawer } from "../components/CodegenDrawer";
import { DocsEditor } from "../components/DocsEditor";
import { GraphqlEditor } from "../components/GraphqlEditor";
import { KeyValueTable } from "../components/KeyValueTable";
import { ResponseViewer } from "../components/ResponseViewer";
import { SplitPane } from "../components/SplitPane";
import { PreRequestEditor, TestsEditor } from "../components/TestsEditor";
import { VariableInput } from "../components/VariableInput";
import { rpcCall, useHostEvent } from "../hooks/useVsCodeRpc";
import {
  convertJsToJsonClient,
  formatJsonClient,
  formatXmlClient,
  parseQueryStringToRows,
  validateJsonWithTemplates,
} from "../utils/formatters";

type RequestTab = "query" | "headers" | "auth" | "body" | "preRequest" | "tests" | "docs";

interface RequestPanelProps {
  initialState: RequestPanelInitState;
}

export const RequestPanel: React.FC<RequestPanelProps> = ({ initialState }) => {
  const [request, setRequest] = useState<HttpRequest>(() => initialState.request);
  const [isPersisted, setIsPersisted] = useState(initialState.isPersisted);
  const [isDirty, setIsDirty] = useState(false);
  const [settings, setSettings] = useState(initialState.settings);
  const [environments, setEnvironments] = useState(initialState.environments);
  const [activeEnvId, setActiveEnvId] = useState(initialState.activeEnvironmentId);
  const [resolvedVars, setResolvedVars] = useState(initialState.resolvedPreviewMap);
  const [inheritedBaseUrl, setInheritedBaseUrl] = useState(initialState.inheritedBaseUrl);
  const [inheritedAuth, setInheritedAuth] = useState(initialState.inheritedAuth);
  const [inheritedHeaders, setInheritedHeaders] = useState(initialState.inheritedHeaders);

  const [activeTab, setActiveTab] = useState<RequestTab>(() => {
    const m = initialState.request.method.toUpperCase();
    if (
      (m === "POST" || m === "PUT" || m === "PATCH") &&
      initialState.request.body.type !== "none"
    ) {
      return "body";
    }
    return "query";
  });

  const [headersBulkMode, setHeadersBulkMode] = useState(false);
  const [headersBulkText, setHeadersBulkText] = useState("");
  const [showInheritedHeaders, setShowInheritedHeaders] = useState(false);

  const [execution, setExecution] = useState<ExecutionResult | null>(
    initialState.lastExecution ?? null,
  );
  const [inFlightId, setInFlightId] = useState<string | null>(null);
  const [bodyFormatError, setBodyFormatError] = useState<string | null>(null);
  const [formImportOpen, setFormImportOpen] = useState(false);
  const [formImportText, setFormImportText] = useState("");
  const [codegenOpen, setCodegenOpen] = useState(false);

  const requestRef = useRef(request);
  requestRef.current = request;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  const markDirty = useCallback((nextReq: HttpRequest) => {
    setIsDirty(true);
    void rpcCall({
      type: "request/dirtyChanged",
      isDirty: true,
      method: nextReq.method,
      name: nextReq.name,
    });
  }, []);

  const updateRequest = useCallback(
    (updater: (prev: HttpRequest) => HttpRequest) => {
      setRequest((prev) => {
        const next = updater(prev);
        markDirty(next);
        return next;
      });
    },
    [markDirty],
  );

  const handleUrlChange = useCallback(
    (nextUrl: string) => {
      updateRequest((prev) => ({
        ...prev,
        url: nextUrl,
        queryParams: syncQueryParamsFromUrl(nextUrl, prev.queryParams),
        pathParams: syncPathParams(nextUrl, prev.pathParams),
      }));
    },
    [updateRequest],
  );

  const handleQueryParamsChange = useCallback(
    (nextParams: KeyValueItem[]) => {
      updateRequest((prev) => ({
        ...prev,
        queryParams: nextParams,
        url: buildUrlWithQueryParams(prev.url, nextParams),
      }));
    },
    [updateRequest],
  );

  const handleSave = useCallback(async () => {
    const res = await rpcCall<{ saved: boolean; request: HttpRequest }>({
      type: "request/save",
      request: requestRef.current,
    });
    if (res.saved) {
      setRequest(res.request);
      setIsPersisted(true);
      setIsDirty(false);
    }
  }, []);

  const handleSend = useCallback(async () => {
    if (inFlightId) {
      await rpcCall({ type: "request/cancel", executionId: inFlightId });
      return;
    }
    try {
      const result = await rpcCall<ExecutionResult>({
        type: "request/send",
        request: requestRef.current,
      });
      setExecution(result);
      setInFlightId(null);
      if (settings.saveRequestOnSend && requestRef.current.collectionId && isPersisted) {
        setIsDirty(false);
      }
    } catch {
      setInFlightId(null);
    }
  }, [inFlightId, settings.saveRequestOnSend, isPersisted]);

  const handleHostEvent = useCallback(
    (event: HostEventPayload) => {
      switch (event.type) {
        case "state/settingsChanged":
          setSettings(event.settings);
          break;
        case "state/environmentsChanged":
          setEnvironments(event.environments);
          setActiveEnvId(event.activeEnvironmentId);
          setResolvedVars(event.resolvedPreviewMap);
          break;
        case "state/inheritanceChanged":
          setInheritedBaseUrl(event.inheritedBaseUrl);
          setInheritedAuth(event.inheritedAuth);
          setInheritedHeaders(event.inheritedHeaders);
          break;
        case "state/entityUpdated":
          if (event.kind === "request") {
            const updated = event.entity as HttpRequest;
            if (!isDirtyRef.current) {
              setRequest(updated);
            } else {
              setRequest((prev) => ({ ...prev, name: updated.name }));
            }
          }
          break;
        case "request/executionStarted":
          setInFlightId(event.executionId);
          break;
        case "request/executionCompleted":
          setExecution(event.result);
          setInFlightId(null);
          break;
        case "command/triggerAction":
          if (event.action === "send") {
            void handleSend();
          } else if (event.action === "save") {
            void handleSave();
          }
          break;
      }
    },
    [handleSend, handleSave],
  );

  useHostEvent(handleHostEvent);

  // Panel keyboard shortcuts: Ctrl/Cmd+Enter to Send, Ctrl/Cmd+S to Save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void handleSend();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSend, handleSave]);

  const allMethods = useMemo(
    () => [...STANDARD_HTTP_METHODS, ...settings.customMethods],
    [settings.customMethods],
  );

  const activeEnvName = useMemo(() => {
    const found = environments.find((e) => e.id === activeEnvId);
    return found ? found.name : "No Env";
  }, [environments, activeEnvId]);

  const jsonValidationError = useMemo(() => {
    if (request.body.type !== "json") return null;
    return validateJsonWithTemplates(request.body.content);
  }, [request.body]);

  const enabledQueryCount = request.queryParams.filter((q) => q.enabled && q.name).length;
  const enabledHeadersCount = request.headers.filter((h) => h.enabled && h.name).length;
  const enabledTestsCount =
    request.assertions.filter((a) => a.enabled).length +
    request.extractions.filter((e) => e.enabled && e.variableName).length;
  const hasPreRequest = Boolean(
    request.scripts.clearCookiesBeforeSend ||
      request.scripts.preRequestScript?.trim() ||
      (request.scripts.chainedRequests?.length ?? 0) > 0,
  );
  const hasDocs = Boolean(request.docs?.trim());

  const handleGenerateSnippet = useCallback(
    async (targetId: string, options: { resolveVariables: boolean }): Promise<string> => {
      const res = await rpcCall<{ snippet: string; languageId: string }>({
        type: "codegen/snippet",
        request: requestRef.current,
        targetId,
        resolveVariables: options.resolveVariables,
      });
      return res.snippet;
    },
    [],
  );

  const handleUrlPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const text = e.clipboardData.getData("text/plain").trim();
      if (!/^(?:\$\s+)?(?:[^\s]*[/\\])?curl(?:\.exe)?(?:\s+|$)/i.test(text)) {
        return;
      }
      e.preventDefault();
      void rpcCall<{ request: HttpRequest; warnings: string[] }>({
        type: "interop/importCurl",
        curlCommand: text,
        mode: "update",
      })
        .then(({ request: imported }) => {
          updateRequest((prev) => ({
            ...prev,
            name: isPersisted ? prev.name : imported.name || prev.name,
            method: imported.method,
            url: imported.url,
            queryParams: imported.queryParams,
            pathParams: imported.pathParams,
            headers: imported.headers,
            auth: imported.auth,
            body: imported.body,
          }));
        })
        .catch(() => {
          // ignore invalid cURL paste
        });
    },
    [isPersisted, updateRequest],
  );

  const setBodyType = (nextType: RequestBody["type"]): void => {
    setBodyFormatError(null);
    updateRequest((prev) => {
      if (prev.body.type === nextType) return prev;
      switch (nextType) {
        case "none":
          return { ...prev, body: { type: "none" } };
        case "json":
          return {
            ...prev,
            body: {
              type: "json",
              content:
                prev.body.type === "text" || prev.body.type === "xml"
                  ? prev.body.content
                  : "{\n  \n}",
            },
          };
        case "xml":
          return {
            ...prev,
            body: {
              type: "xml",
              content:
                prev.body.type === "text" || prev.body.type === "json"
                  ? prev.body.content
                  : "",
            },
          };
        case "text":
          return {
            ...prev,
            body: {
              type: "text",
              content:
                prev.body.type === "json" || prev.body.type === "xml"
                  ? prev.body.content
                  : "",
            },
          };
        case "formUrlEncoded":
          return { ...prev, body: { type: "formUrlEncoded", fields: [] } };
        case "multipart":
          return {
            ...prev,
            body: { type: "multipart", fields: [createMultipartField("text", "", "", true)] },
          };
        case "binary":
          return { ...prev, body: { type: "binary", filePath: "" } };
        case "graphql":
          return { ...prev, body: { type: "graphql", query: "", variables: "" } };
        default:
          return prev;
      }
    });
  };

  const toggleHeadersBulkMode = (): void => {
    if (!headersBulkMode) {
      setHeadersBulkText(formatBulkHeaders(request.headers));
      setHeadersBulkMode(true);
    } else {
      const parsed = parseBulkHeaders(headersBulkText);
      updateRequest((prev) => ({ ...prev, headers: parsed }));
      setHeadersBulkMode(false);
    }
  };

  const toggleLayout = (): void => {
    const next = settings.requestLayout === "horizontal" ? "vertical" : "horizontal";
    setSettings((s) => ({ ...s, requestLayout: next }));
    void rpcCall({ type: "ui/updateLayout", layout: next });
  };

  const updateMultipartField = (index: number, patch: Partial<MultipartField>): void => {
    updateRequest((prev) => {
      if (prev.body.type !== "multipart") return prev;
      const fields = prev.body.fields.map((f, i) => (i === index ? { ...f, ...patch } : f));
      return { ...prev, body: { type: "multipart", fields } };
    });
  };

  const pickFileForMultipart = async (index: number): Promise<void> => {
    const res = await rpcCall<{ paths: string[] }>({ type: "request/pickFile" });
    const chosen = res.paths[0];
    if (chosen) {
      updateMultipartField(index, { kind: "file", value: chosen });
    }
  };

  const pickBinaryFile = async (): Promise<void> => {
    const res = await rpcCall<{ paths: string[] }>({ type: "request/pickFile" });
    const chosen = res.paths[0];
    if (chosen) {
      const fileName = chosen.split(/[\\/]/).pop();
      updateRequest((prev) => ({
        ...prev,
        body: { type: "binary", filePath: chosen, fileName },
      }));
    }
  };

  const requestPane = (
    <div className="tupa-shell">
      <div className="tupa-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "query"}
          className={`tupa-tab ${activeTab === "query" ? "active" : ""}`}
          onClick={() => setActiveTab("query")}
        >
          Query
          {(enabledQueryCount > 0 || request.pathParams.length > 0) && (
            <span className="tupa-tab-count">
              {enabledQueryCount + request.pathParams.length}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "headers"}
          className={`tupa-tab ${activeTab === "headers" ? "active" : ""}`}
          onClick={() => setActiveTab("headers")}
        >
          Headers
          {enabledHeadersCount > 0 && (
            <span className="tupa-tab-count">{enabledHeadersCount}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "auth"}
          className={`tupa-tab ${activeTab === "auth" ? "active" : ""}`}
          onClick={() => setActiveTab("auth")}
        >
          Auth
          {request.auth.type !== "none" && request.auth.type !== "inherit" && (
            <span className="tupa-tab-count">•</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "body"}
          className={`tupa-tab ${activeTab === "body" ? "active" : ""}`}
          onClick={() => setActiveTab("body")}
        >
          Body
          {request.body.type !== "none" && <span className="tupa-tab-count">•</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "preRequest"}
          className={`tupa-tab ${activeTab === "preRequest" ? "active" : ""}`}
          onClick={() => setActiveTab("preRequest")}
        >
          Pre-Request
          {hasPreRequest && <span className="tupa-tab-count">•</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tests"}
          className={`tupa-tab ${activeTab === "tests" ? "active" : ""}`}
          onClick={() => setActiveTab("tests")}
        >
          Tests
          {(enabledTestsCount > 0 || request.scripts.postResponseScript?.trim()) && (
            <span className="tupa-tab-count">
              {enabledTestsCount > 0 ? enabledTestsCount : "•"}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "docs"}
          className={`tupa-tab ${activeTab === "docs" ? "active" : ""}`}
          onClick={() => setActiveTab("docs")}
        >
          Docs
          {hasDocs && <span className="tupa-tab-count">•</span>}
        </button>
      </div>

      <div className="tupa-tab-body">
        {activeTab === "query" && (
          <>
            {inheritedBaseUrl && (
              <div className="tupa-banner" style={{ padding: "5px 9px", fontSize: 11 }}>
                <span>
                  Inherited Base URL (for relative paths):{" "}
                  <code style={{ fontFamily: "var(--tupa-font-code)" }}>{inheritedBaseUrl}</code>
                </span>
              </div>
            )}

            <div className="tupa-section-title">Query Parameters</div>
            <KeyValueTable
              items={request.queryParams}
              onChange={handleQueryParamsChange}
              keyPlaceholder="Parameter"
              valuePlaceholder="Value"
              showEncodeDecode={true}
              resolvedVariables={resolvedVars}
            />

            {request.pathParams.length > 0 && (
              <>
                <div className="tupa-section-title" style={{ marginTop: 10 }}>
                  Path Parameters (:param)
                </div>
                <KeyValueTable
                  items={request.pathParams}
                  onChange={(nextPath) =>
                    updateRequest((prev) => ({ ...prev, pathParams: nextPath }))
                  }
                  keyPlaceholder="Path Param"
                  valuePlaceholder="Value"
                  readOnlyKeys={true}
                  allowAddRemove={false}
                  resolvedVariables={resolvedVars}
                />
              </>
            )}
          </>
        )}

        {activeTab === "headers" && (
          <>
            <div className="tupa-section-title">
              <span>Request Headers</span>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                onClick={toggleHeadersBulkMode}
              >
                {headersBulkMode ? "Table View" : "Bulk Raw Edit"}
              </button>
            </div>

            {headersBulkMode ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                <div style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                  Format: <code>Header-Name: Value</code> per line. Prefix disabled headers with{" "}
                  <code>//</code> or <code>#</code>.
                </div>
                <textarea
                  className="tupa-textarea"
                  value={headersBulkText}
                  spellCheck={false}
                  onChange={(e) => {
                    const nextText = e.target.value;
                    setHeadersBulkText(nextText);
                    updateRequest((prev) => ({
                      ...prev,
                      headers: parseBulkHeaders(nextText),
                    }));
                  }}
                />
              </div>
            ) : (
              <KeyValueTable
                items={request.headers}
                onChange={(nextHeaders) =>
                  updateRequest((prev) => ({ ...prev, headers: nextHeaders }))
                }
                keyPlaceholder="Header"
                valuePlaceholder="Value"
                keySuggestions={COMMON_HTTP_HEADERS}
                resolvedVariables={resolvedVars}
              />
            )}

            {inheritedHeaders.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                  onClick={() => setShowInheritedHeaders((s) => !s)}
                >
                  {showInheritedHeaders ? "▾" : "▸"} Inherited & Default Headers (
                  {inheritedHeaders.length})
                </button>
                {showInheritedHeaders && (
                  <table className="tupa-kv-table" style={{ marginTop: 4 }}>
                    <thead>
                      <tr>
                        <th style={{ width: "34%" }}>Header</th>
                        <th>Value</th>
                        <th style={{ width: 120 }}>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inheritedHeaders.map((h, i) => (
                        <tr
                          key={`${h.name}-${i}`}
                          className={h.overridden ? "tupa-inherited-overridden" : ""}
                        >
                          <td style={{ fontFamily: "var(--tupa-font-code)" }}>{h.name}</td>
                          <td style={{ fontFamily: "var(--tupa-font-code)" }}>{h.value}</td>
                          <td style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                            {h.source}
                            {h.overridden ? " (overridden)" : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </>
        )}

        {activeTab === "auth" && (
          <AuthEditor
            auth={request.auth}
            onChange={(nextAuth) => updateRequest((prev) => ({ ...prev, auth: nextAuth }))}
            allowInherit={Boolean(request.collectionId)}
            inheritedSummary={inheritedAuth}
            ownerId={request.id}
            collectionId={request.collectionId}
            onOpenInheritedSettings={(kind, entityId) => {
              void rpcCall({ type: "request/openSettings", kind, entityId });
            }}
          />
        )}

        {activeTab === "body" && (
          <>
            <div className="tupa-pill-group" role="radiogroup" aria-label="Request Body Format">
              {(
                [
                  ["none", "None"],
                  ["json", "JSON"],
                  ["xml", "XML"],
                  ["text", "Text"],
                  ["formUrlEncoded", "Form-Encoded"],
                  ["multipart", "Multipart"],
                  ["binary", "Binary"],
                  ["graphql", "GraphQL"],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={request.body.type === kind}
                  className={`tupa-pill ${request.body.type === kind ? "active" : ""}`}
                  onClick={() => setBodyType(kind)}
                >
                  {label}
                </button>
              ))}
            </div>

            {request.body.type === "none" && (
              <div style={{ color: "var(--tupa-muted)", fontSize: 12 }}>
                This request does not have a body.
              </div>
            )}

            {request.body.type === "json" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() => {
                      if (request.body.type !== "json") return;
                      try {
                        const formatted = formatJsonClient(
                          request.body.content,
                          settings.editorIndentSize,
                        );
                        setBodyFormatError(null);
                        updateRequest((prev) => ({
                          ...prev,
                          body: { type: "json", content: formatted },
                        }));
                      } catch (err) {
                        setBodyFormatError(
                          err instanceof Error ? err.message : "Failed to format JSON",
                        );
                      }
                    }}
                  >
                    Format JSON
                  </button>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() => {
                      if (request.body.type !== "json") return;
                      try {
                        const converted = convertJsToJsonClient(
                          request.body.content,
                          settings.editorIndentSize,
                        );
                        setBodyFormatError(null);
                        updateRequest((prev) => ({
                          ...prev,
                          body: { type: "json", content: converted },
                        }));
                      } catch (err) {
                        setBodyFormatError(
                          err instanceof Error ? err.message : "Failed to convert JS object",
                        );
                      }
                    }}
                  >
                    Convert JS to JSON
                  </button>
                  <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                    JSONC comments (<code>//</code>, <code>/* */</code>) stripped on send
                  </span>
                </div>
                {(bodyFormatError || jsonValidationError) && (
                  <div className="tupa-banner warning" style={{ padding: "5px 8px", fontSize: 11 }}>
                    {bodyFormatError ?? jsonValidationError}
                  </div>
                )}
                <textarea
                  className="tupa-textarea"
                  value={request.body.content}
                  placeholder='{ "hello": "{{name}}" }'
                  spellCheck={false}
                  onChange={(e) => {
                    setBodyFormatError(null);
                    updateRequest((prev) => ({
                      ...prev,
                      body: { type: "json", content: e.target.value },
                    }));
                  }}
                />
              </div>
            )}

            {request.body.type === "xml" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                <div>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() => {
                      if (request.body.type !== "xml") return;
                      const formatted = formatXmlClient(
                        request.body.content,
                        settings.editorIndentSize,
                      );
                      updateRequest((prev) => ({
                        ...prev,
                        body: { type: "xml", content: formatted },
                      }));
                    }}
                  >
                    Format XML
                  </button>
                </div>
                <textarea
                  className="tupa-textarea"
                  value={request.body.content}
                  placeholder="<root><item>value</item></root>"
                  spellCheck={false}
                  onChange={(e) =>
                    updateRequest((prev) => ({
                      ...prev,
                      body: { type: "xml", content: e.target.value },
                    }))
                  }
                />
              </div>
            )}

            {request.body.type === "text" && (
              <textarea
                className="tupa-textarea"
                value={request.body.content}
                placeholder="Plain text request body…"
                spellCheck={false}
                onChange={(e) =>
                  updateRequest((prev) => ({
                    ...prev,
                    body: { type: "text", content: e.target.value },
                  }))
                }
              />
            )}

            {request.body.type === "formUrlEncoded" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() => setFormImportOpen((v) => !v)}
                  >
                    Import Query String
                  </button>
                </div>
                {formImportOpen && (
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      type="text"
                      className="tupa-input mono"
                      value={formImportText}
                      placeholder="a=1&b=hello+world"
                      onChange={(e) => setFormImportText(e.target.value)}
                    />
                    <button
                      type="button"
                      className="tupa-btn tupa-btn-sm"
                      onClick={() => {
                        const rows = parseQueryStringToRows(formImportText);
                        updateRequest((prev) => ({
                          ...prev,
                          body: {
                            type: "formUrlEncoded",
                            fields:
                              prev.body.type === "formUrlEncoded"
                                ? [...prev.body.fields, ...rows]
                                : rows,
                          },
                        }));
                        setFormImportText("");
                        setFormImportOpen(false);
                      }}
                    >
                      Add Rows
                    </button>
                  </div>
                )}
                <KeyValueTable
                  items={request.body.fields}
                  onChange={(fields) =>
                    updateRequest((prev) => ({
                      ...prev,
                      body: { type: "formUrlEncoded", fields },
                    }))
                  }
                  keyPlaceholder="Field"
                  valuePlaceholder="Value"
                  resolvedVariables={resolvedVars}
                />
              </div>
            )}

            {request.body.type === "multipart" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <table className="tupa-kv-table">
                  <thead>
                    <tr>
                      <th style={{ width: 28 }} />
                      <th style={{ width: 72 }}>Type</th>
                      <th style={{ width: "24%" }}>Field</th>
                      <th>Value / File</th>
                      <th style={{ width: "20%" }}>Content-Type</th>
                      <th style={{ width: 32 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {request.body.fields.map((field, idx) => (
                      <tr
                        key={field.id}
                        className={`tupa-kv-row ${!field.enabled ? "disabled" : ""}`}
                      >
                        <td style={{ textAlign: "center" }}>
                          <input
                            type="checkbox"
                            checked={field.enabled}
                            onChange={(e) =>
                              updateMultipartField(idx, { enabled: e.target.checked })
                            }
                          />
                        </td>
                        <td>
                          <select
                            className="tupa-input"
                            value={field.kind}
                            onChange={(e) =>
                              updateMultipartField(idx, {
                                kind: e.target.value === "file" ? "file" : "text",
                                value: "",
                              })
                            }
                          >
                            <option value="text">Text</option>
                            <option value="file">File</option>
                          </select>
                        </td>
                        <td>
                          <input
                            type="text"
                            className="tupa-input mono"
                            value={field.name}
                            placeholder="name"
                            onChange={(e) => updateMultipartField(idx, { name: e.target.value })}
                          />
                        </td>
                        <td>
                          {field.kind === "file" ? (
                            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                              <button
                                type="button"
                                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                                onClick={() => void pickFileForMultipart(idx)}
                              >
                                Choose File
                              </button>
                              <span
                                style={{
                                  fontFamily: "var(--tupa-font-code)",
                                  fontSize: 11,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                                title={field.value}
                              >
                                {field.value || "(no file)"}
                              </span>
                            </div>
                          ) : (
                            <input
                              type="text"
                              className="tupa-input mono"
                              value={field.value}
                              placeholder="value"
                              onChange={(e) =>
                                updateMultipartField(idx, { value: e.target.value })
                              }
                            />
                          )}
                        </td>
                        <td>
                          <input
                            type="text"
                            className="tupa-input mono"
                            value={field.contentType ?? ""}
                            placeholder="auto"
                            onChange={(e) =>
                              updateMultipartField(idx, { contentType: e.target.value })
                            }
                          />
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            type="button"
                            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                            onClick={() =>
                              updateRequest((prev) => {
                                if (prev.body.type !== "multipart") return prev;
                                return {
                                  ...prev,
                                  body: {
                                    type: "multipart",
                                    fields: prev.body.fields.filter((_, i) => i !== idx),
                                  },
                                };
                              })
                            }
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() =>
                      updateRequest((prev) => ({
                        ...prev,
                        body: {
                          type: "multipart",
                          fields:
                            prev.body.type === "multipart"
                              ? [...prev.body.fields, createMultipartField("text")]
                              : [createMultipartField("text")],
                        },
                      }))
                    }
                  >
                    + Text Field
                  </button>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() =>
                      updateRequest((prev) => ({
                        ...prev,
                        body: {
                          type: "multipart",
                          fields:
                            prev.body.type === "multipart"
                              ? [...prev.body.fields, createMultipartField("file")]
                              : [createMultipartField("file")],
                        },
                      }))
                    }
                  >
                    + File Field
                  </button>
                </div>
              </div>
            )}

            {request.body.type === "binary" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary"
                    onClick={() => void pickBinaryFile()}
                  >
                    Select Binary File…
                  </button>
                  {request.body.filePath && (
                    <button
                      type="button"
                      className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                      onClick={() =>
                        updateRequest((prev) => ({
                          ...prev,
                          body: { type: "binary", filePath: "" },
                        }))
                      }
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div style={{ fontFamily: "var(--tupa-font-code)", fontSize: 12 }}>
                  {request.body.filePath || "No file selected."}
                </div>
              </div>
            )}

            {request.body.type === "graphql" && (
              <GraphqlEditor
                query={request.body.query}
                variables={request.body.variables}
                onChangeQuery={(query) =>
                  updateRequest((prev) =>
                    prev.body.type === "graphql"
                      ? { ...prev, body: { ...prev.body, query } }
                      : prev,
                  )
                }
                onChangeVariables={(variables) =>
                  updateRequest((prev) =>
                    prev.body.type === "graphql"
                      ? { ...prev, body: { ...prev.body, variables } }
                      : prev,
                  )
                }
                onFormatQuery={(q, indent) => {
                  void rpcCall<{ formatted: string }>({
                    type: "graphql/format",
                    query: q,
                    indentSize: indent,
                  })
                    .then((res) => {
                      updateRequest((prev) =>
                        prev.body.type === "graphql"
                          ? { ...prev, body: { ...prev.body, query: res.formatted } }
                          : prev,
                      );
                    })
                    .catch(() => {
                      // ignore formatting error
                    });
                  return q;
                }}
                indentSize={settings.editorIndentSize}
                resolvedVariables={resolvedVars}
                highlightVariables={settings.editorVariableHighlight}
              />
            )}
          </>
        )}

        {activeTab === "preRequest" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <ChainingEditor
              chains={request.scripts.chainedRequests ?? []}
              availableRequests={initialState.availableRequests ?? []}
              currentRequestId={request.id}
              resolvedVariables={resolvedVars}
              inheritedChains={initialState.inheritedChains}
              onChange={(chainedRequests) =>
                updateRequest((prev) => ({
                  ...prev,
                  scripts: { ...prev.scripts, chainedRequests },
                }))
              }
            />
            <PreRequestEditor
              scripts={request.scripts}
              showClearCookies={true}
              onChange={(scripts) => updateRequest((prev) => ({ ...prev, scripts }))}
            />
          </div>
        )}

        {activeTab === "tests" && (
          <TestsEditor
            assertions={request.assertions}
            extractions={request.extractions}
            scripts={request.scripts}
            valueColumnWidthPct={settings.testValueColumnWidth}
            onChangeAssertions={(assertions) =>
              updateRequest((prev) => ({ ...prev, assertions }))
            }
            onChangeExtractions={(extractions) =>
              updateRequest((prev) => ({ ...prev, extractions }))
            }
            onChangeScripts={(scripts) => updateRequest((prev) => ({ ...prev, scripts }))}
          />
        )}

        {activeTab === "docs" && (
          <DocsEditor
            value={request.docs ?? ""}
            onChange={(docs) => updateRequest((prev) => ({ ...prev, docs }))}
            entityKind="request"
            entityName={request.name}
            onOpenLink={(url) => {
              void rpcCall({ type: "request/openNewFromUrl", url });
            }}
          />
        )}
      </div>
    </div>
  );

  const responsePane = (
    <ResponseViewer
      execution={execution}
      loading={Boolean(inFlightId)}
      indentSize={settings.editorIndentSize}
      onCopyBody={(text) => {
        void rpcCall({ type: "ui/copyToClipboard", text });
      }}
      onSaveToFile={(executionId) => {
        void rpcCall({ type: "response/saveToFile", executionId });
      }}
      onOpenInEditor={(executionId) => {
        void rpcCall({ type: "response/openInEditor", executionId });
      }}
      onForceLoadFull={async (executionId) => {
        const res = await rpcCall<{ bodyText: string }>({
          type: "response/forceLoadFull",
          executionId,
        });
        return res.bodyText;
      }}
      onOpenUrl={(url) => {
        void rpcCall({ type: "request/openNewFromUrl", url });
      }}
    />
  );

  return (
    <div className="tupa-shell">
      <div className="tupa-topbar">
        <select
          className="tupa-method-select"
          aria-label="HTTP Method"
          value={request.method}
          style={{ color: getMethodColorToken(request.method) }}
          onChange={(e) =>
            updateRequest((prev) => ({ ...prev, method: e.target.value }))
          }
        >
          {allMethods.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        <div className="tupa-url-wrap" onPaste={handleUrlPaste}>
          <VariableInput
            value={request.url}
            onChange={handleUrlChange}
            placeholder={
              inheritedBaseUrl
                ? `${inheritedBaseUrl}/endpoint or https://api.example.com`
                : "https://api.example.com/v1/users/:id"
            }
            resolvedVariables={resolvedVars}
            highlightVariables={settings.editorVariableHighlight}
            highlightPathParams={true}
            recentUrls={initialState.recentUrls}
            onSubmit={() => void handleSend()}
            ariaLabel="Request URL"
          />
        </div>

        <button
          type="button"
          className={`tupa-btn ${inFlightId ? "tupa-btn-danger" : ""}`}
          onClick={() => void handleSend()}
        >
          {inFlightId ? "Cancel" : "Send"}
        </button>

        <button
          type="button"
          className="tupa-btn tupa-btn-secondary"
          title="Save Request (Ctrl/Cmd+S)"
          onClick={() => void handleSave()}
        >
          {isDirty && <span className="tupa-dirty-dot" />}
          {isPersisted ? "Save" : "Save As"}
        </button>

        <button
          type="button"
          className="tupa-env-pill"
          title="Switch Active Environment (Ctrl/Cmd+E)"
          onClick={() => void rpcCall({ type: "env/openQuickPick" })}
        >
          <span>Env: {activeEnvName}</span>
        </button>

        <button
          type="button"
          className="tupa-btn tupa-btn-secondary"
          title="Generate Code Snippet"
          onClick={() => setCodegenOpen(true)}
        >
          {"</>"} Code
        </button>

        <button
          type="button"
          className="tupa-btn tupa-btn-secondary"
          title={`Switch to ${settings.requestLayout === "horizontal" ? "Vertical" : "Horizontal"} Split`}
          onClick={toggleLayout}
        >
          {settings.requestLayout === "horizontal" ? "⬓" : "⬒"}
        </button>
      </div>

      <SplitPane
        orientation={settings.requestLayout}
        first={requestPane}
        second={responsePane}
      />

      <CodegenDrawer
        open={codegenOpen}
        onClose={() => setCodegenOpen(false)}
        onGenerateSnippet={handleGenerateSnippet}
        onCopy={(code) => {
          void rpcCall({ type: "ui/copyToClipboard", text: code });
        }}
        onOpenInEditor={(code, languageId, targetId) => {
          void rpcCall({
            type: "editor/openContent",
            content: code,
            languageId,
            title: `${request.name}-${targetId}`,
          });
        }}
      />
    </div>
  );
};
