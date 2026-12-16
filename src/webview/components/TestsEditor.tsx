import React, { useState } from "react";
import {
  generateId,
  type AssertionOperator,
  type AssertionTarget,
  type DeclarativeAssertion,
  type RequestScripts,
  type VariableExtraction,
  type VariableScope,
} from "../../shared/models";

const ASSERTION_TARGETS: Array<{ value: AssertionTarget; label: string; needsProp: boolean }> = [
  { value: "status", label: "Status Code", needsProp: false },
  { value: "responseTime", label: "Response Time (ms)", needsProp: false },
  { value: "contentLength", label: "Content Length (B)", needsProp: false },
  { value: "bodyText", label: "Body Text", needsProp: false },
  { value: "jsonQuery", label: "JSON Query", needsProp: true },
  { value: "xmlQuery", label: "XML Query", needsProp: true },
  { value: "header", label: "Header", needsProp: true },
  { value: "cookie", label: "Cookie", needsProp: true },
  { value: "jsonSchema", label: "JSON Schema", needsProp: false },
];

const ASSERTION_OPERATORS: Array<{ value: AssertionOperator; label: string }> = [
  { value: "eq", label: "== (equals)" },
  { value: "neq", label: "!= (not equals)" },
  { value: "gt", label: "> (greater than)" },
  { value: "gte", label: ">= (at least)" },
  { value: "lt", label: "< (less than)" },
  { value: "lte", label: "<= (at most)" },
  { value: "contains", label: "contains" },
  { value: "notContains", label: "not contains" },
  { value: "startsWith", label: "starts with" },
  { value: "endsWith", label: "ends with" },
  { value: "matchesRegex", label: "matches regex" },
  { value: "isJson", label: "is JSON" },
  { value: "isType", label: "is type" },
  { value: "exists", label: "exists" },
  { value: "notExists", label: "not exists" },
  { value: "isNull", label: "is null" },
  { value: "notNull", label: "not null" },
  { value: "isEmail", label: "is email" },
  { value: "isUrl", label: "is URL" },
  { value: "count", label: "count ==" },
  { value: "includes", label: "array includes" },
  { value: "matchesSchema", label: "matches schema" },
];

const PRE_SNIPPETS: Array<{ label: string; code: string }> = [
  { label: "Set Env Variable", code: `tupa.env.set("token", "value", "active");\n` },
  { label: "Set Header", code: `tupa.request.setHeader("X-Request-Id", tupa.env.interpolate("{{$uuid}}"));\n` },
  { label: "Set Query Param", code: `tupa.request.setParam("ts", String(Date.now()));\n` },
  { label: "Run Request", code: `const login = await tupa.runRequest("Login");\n` },
  { label: "Skip Request", code: `if (!tupa.env.get("token")) tupa.skipRequest();\n` },
  { label: "Log", code: `console.log("Sending to:", tupa.request.url);\n` },
];

const POST_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "Assert Status 200",
    code: `tupa.test("Status is 200", () => {\n  expect(tupa.response.status).to.equal(200);\n});\n`,
  },
  {
    label: "Assert JSON Field",
    code: `tupa.test("Has data", () => {\n  expect(tupa.response.json).to.have.property("id");\n});\n`,
  },
  {
    label: "Save Token to Env",
    code: `if (tupa.response.json?.token) {\n  tupa.env.set("authToken", tupa.response.json.token, "active");\n}\n`,
  },
  {
    label: "Retry on Failure",
    code: `if (tupa.response.status === 503) {\n  await tupa.delay(500);\n  await tupa.retryRequest();\n}\n`,
  },
  {
    label: "Visualize HTML",
    code: `tupa.visualize(\`<h3>Status {{status}}</h3><pre>{{body}}</pre>\`, {\n  status: tupa.response.status,\n  body: tupa.response.text\n});\n`,
  },
];

interface PreRequestEditorProps {
  scripts: RequestScripts;
  onChange: (next: RequestScripts) => void;
  showClearCookies?: boolean;
}

export const PreRequestEditor: React.FC<PreRequestEditorProps> = ({
  scripts,
  onChange,
  showClearCookies = true,
}) => {
  const appendSnippet = (snippet: string): void => {
    const current = scripts.preRequestScript ?? "";
    const sep = current && !current.endsWith("\n") ? "\n" : "";
    onChange({ ...scripts, preRequestScript: `${current}${sep}${snippet}` });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
      {showClearCookies && (
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={Boolean(scripts.clearCookiesBeforeSend)}
            onChange={(e) =>
              onChange({ ...scripts, clearCookiesBeforeSend: e.target.checked })
            }
          />
          Clear stored cookies for target host before sending
        </label>
      )}

      <div className="tupa-section-title">
        <span>Pre-Request JavaScript (async/await supported)</span>
      </div>

      <div className="tupa-pill-group">
        {PRE_SNIPPETS.map((s) => (
          <button
            key={s.label}
            type="button"
            className="tupa-pill"
            onClick={() => appendSnippet(s.code)}
          >
            + {s.label}
          </button>
        ))}
      </div>

      <textarea
        className="tupa-textarea"
        style={{ minHeight: 200 }}
        value={scripts.preRequestScript ?? ""}
        placeholder="// Runs before the HTTP request. Throw an error to abort."
        spellCheck={false}
        onChange={(e) => onChange({ ...scripts, preRequestScript: e.target.value })}
      />
    </div>
  );
};

interface TestsEditorProps {
  assertions: DeclarativeAssertion[];
  extractions: VariableExtraction[];
  scripts: RequestScripts;
  valueColumnWidthPct?: number;
  onChangeAssertions: (next: DeclarativeAssertion[]) => void;
  onChangeExtractions: (next: VariableExtraction[]) => void;
  onChangeScripts: (next: RequestScripts) => void;
}

export const TestsEditor: React.FC<TestsEditorProps> = ({
  assertions,
  extractions,
  scripts,
  valueColumnWidthPct = 30,
  onChangeAssertions,
  onChangeExtractions,
  onChangeScripts,
}) => {
  const [subTab, setSubTab] = useState<"declarative" | "script">("declarative");
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const addAssertion = (): void => {
    onChangeAssertions([
      ...assertions,
      {
        id: generateId(),
        enabled: true,
        target: "status",
        property: "",
        operator: "eq",
        expected: "200",
      },
    ]);
  };

  const updateAssertion = (index: number, patch: Partial<DeclarativeAssertion>): void => {
    onChangeAssertions(
      assertions.map((a, i) => (i === index ? { ...a, ...patch } : a)),
    );
  };

  const addExtraction = (): void => {
    onChangeExtractions([
      ...extractions,
      {
        id: generateId(),
        enabled: true,
        source: "jsonQuery",
        expression: "$.token",
        variableName: "",
        scope: "active",
        mode: "always",
      },
    ]);
  };

  const updateExtraction = (index: number, patch: Partial<VariableExtraction>): void => {
    onChangeExtractions(
      extractions.map((e, i) => (i === index ? { ...e, ...patch } : e)),
    );
  };

  const handleDropAssertion = (targetIdx: number): void => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null);
      return;
    }
    const next = [...assertions];
    const [moved] = next.splice(dragIdx, 1);
    if (moved) {
      next.splice(targetIdx, 0, moved);
      onChangeAssertions(next);
    }
    setDragIdx(null);
  };

  const appendPostSnippet = (snippet: string): void => {
    const current = scripts.postResponseScript ?? "";
    const sep = current && !current.endsWith("\n") ? "\n" : "";
    onChangeScripts({ ...scripts, postResponseScript: `${current}${sep}${snippet}` });
  };

  const expectedWidth = `${Math.max(10, Math.min(50, valueColumnWidthPct))}%`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
      <div className="tupa-pill-group">
        <button
          type="button"
          className={`tupa-pill ${subTab === "declarative" ? "active" : ""}`}
          onClick={() => setSubTab("declarative")}
        >
          Assertions &amp; Extractions ({assertions.length + extractions.length})
        </button>
        <button
          type="button"
          className={`tupa-pill ${subTab === "script" ? "active" : ""}`}
          onClick={() => setSubTab("script")}
        >
          Post-Response Script {scripts.postResponseScript?.trim() ? "•" : ""}
        </button>
      </div>

      {subTab === "declarative" && (
        <>
          <div className="tupa-section-title">
            <span>Declarative Assertions</span>
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={addAssertion}
            >
              + Add Assertion
            </button>
          </div>

          {assertions.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--tupa-muted)" }}>
              No declarative assertions yet. Click &ldquo;+ Add Assertion&rdquo; to assert status,
              JSONPath, XML, headers, cookies, or JSON Schema without writing code.
            </div>
          ) : (
            <table className="tupa-kv-table">
              <thead>
                <tr>
                  <th style={{ width: 22 }} />
                  <th style={{ width: 28 }} />
                  <th style={{ width: "19%" }}>Target</th>
                  <th style={{ width: "22%" }}>Property / Query</th>
                  <th style={{ width: "18%" }}>Operator</th>
                  <th style={{ width: expectedWidth }}>Expected Value</th>
                  <th style={{ width: 32 }} />
                </tr>
              </thead>
              <tbody>
                {assertions.map((a, idx) => {
                  const targetMeta = ASSERTION_TARGETS.find((t) => t.value === a.target);
                  return (
                    <tr
                      key={a.id}
                      className={`tupa-kv-row ${!a.enabled ? "disabled" : ""}`}
                      draggable
                      onDragStart={() => setDragIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => handleDropAssertion(idx)}
                    >
                      <td className="tupa-drag-handle">⋮⋮</td>
                      <td style={{ textAlign: "center" }}>
                        <input
                          type="checkbox"
                          checked={a.enabled}
                          onChange={(e) => updateAssertion(idx, { enabled: e.target.checked })}
                        />
                      </td>
                      <td>
                        <select
                          className="tupa-input"
                          value={a.target}
                          onChange={(e) => {
                            const nextTarget = e.target.value as AssertionTarget;
                            updateAssertion(idx, {
                              target: nextTarget,
                              ...(nextTarget === "jsonSchema"
                                ? { operator: "matchesSchema" }
                                : {}),
                            });
                          }}
                        >
                          {ASSERTION_TARGETS.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          type="text"
                          className="tupa-input mono"
                          value={a.property ?? ""}
                          disabled={!targetMeta?.needsProp}
                          placeholder={
                            a.target === "jsonQuery"
                              ? "$.data.id"
                              : a.target === "xmlQuery"
                                ? "root.item[0].@id"
                                : a.target === "header"
                                  ? "content-type"
                                  : a.target === "cookie"
                                    ? "sessionId"
                                    : "—"
                          }
                          onChange={(e) => updateAssertion(idx, { property: e.target.value })}
                        />
                      </td>
                      <td>
                        <select
                          className="tupa-input"
                          value={a.operator}
                          onChange={(e) =>
                            updateAssertion(idx, {
                              operator: e.target.value as AssertionOperator,
                            })
                          }
                        >
                          {ASSERTION_OPERATORS.map((op) => (
                            <option key={op.value} value={op.value}>
                              {op.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          type="text"
                          className="tupa-input mono"
                          value={a.expected}
                          placeholder={
                            a.target === "jsonSchema" ? '{"type":"object",...}' : "expected"
                          }
                          onChange={(e) => updateAssertion(idx, { expected: e.target.value })}
                        />
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          type="button"
                          className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                          onClick={() =>
                            onChangeAssertions(assertions.filter((_, i) => i !== idx))
                          }
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <div
            className="tupa-section-title"
            style={{ marginTop: 12, color: "var(--tupa-success)" }}
          >
            <span>Set Variable Extractions</span>
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={addExtraction}
            >
              + Add Set Variable
            </button>
          </div>

          {extractions.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--tupa-muted)" }}>
              Extract JSON, XML, header, cookie, or regex values directly into an environment
              variable.
            </div>
          ) : (
            <table className="tupa-kv-table">
              <thead>
                <tr>
                  <th style={{ width: 28 }} />
                  <th style={{ width: "16%" }}>Source</th>
                  <th style={{ width: "26%" }}>Query / Header / Regex</th>
                  <th style={{ width: "22%" }}>Variable Name</th>
                  <th style={{ width: "14%" }}>Scope</th>
                  <th style={{ width: "15%" }}>Mode</th>
                  <th style={{ width: 32 }} />
                </tr>
              </thead>
              <tbody>
                {extractions.map((ext, idx) => (
                  <tr
                    key={ext.id}
                    className={`tupa-kv-row ${!ext.enabled ? "disabled" : ""}`}
                  >
                    <td style={{ textAlign: "center" }}>
                      <input
                        type="checkbox"
                        checked={ext.enabled}
                        onChange={(e) => updateExtraction(idx, { enabled: e.target.checked })}
                      />
                    </td>
                    <td>
                      <select
                        className="tupa-input"
                        value={ext.source}
                        onChange={(e) =>
                          updateExtraction(idx, {
                            source: e.target.value as VariableExtraction["source"],
                          })
                        }
                      >
                        <option value="jsonQuery">JSON Query</option>
                        <option value="xmlQuery">XML Query</option>
                        <option value="header">Header</option>
                        <option value="cookie">Cookie</option>
                        <option value="bodyText">Body Regex</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="text"
                        className="tupa-input mono"
                        value={ext.expression}
                        placeholder="$.access_token"
                        onChange={(e) => updateExtraction(idx, { expression: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        className="tupa-input mono"
                        value={ext.variableName}
                        placeholder="authToken"
                        onChange={(e) => updateExtraction(idx, { variableName: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        className="tupa-input"
                        value={ext.scope}
                        onChange={(e) =>
                          updateExtraction(idx, { scope: e.target.value as VariableScope })
                        }
                      >
                        <option value="active">Active Env</option>
                        <option value="local">Local Env</option>
                        <option value="global">Global Env</option>
                        <option value="collection">Collection</option>
                        <option value="request">Request</option>
                      </select>
                    </td>
                    <td>
                      <select
                        className="tupa-input"
                        value={ext.mode}
                        onChange={(e) =>
                          updateExtraction(idx, {
                            mode: e.target.value as VariableExtraction["mode"],
                          })
                        }
                      >
                        <option value="always">Always</option>
                        <option value="ifPresent">If Present</option>
                        <option value="setNull">Set Null</option>
                      </select>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <button
                        type="button"
                        className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                        onClick={() =>
                          onChangeExtractions(extractions.filter((_, i) => i !== idx))
                        }
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {subTab === "script" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
          <div className="tupa-pill-group">
            {POST_SNIPPETS.map((s) => (
              <button
                key={s.label}
                type="button"
                className="tupa-pill"
                onClick={() => appendPostSnippet(s.code)}
              >
                + {s.label}
              </button>
            ))}
          </div>
          <textarea
            className="tupa-textarea"
            style={{ minHeight: 200 }}
            value={scripts.postResponseScript ?? ""}
            placeholder="// Runs after receiving response. Use tupa.test(), expect(), tupa.response, tupa.env, tupa.visualize()."
            spellCheck={false}
            onChange={(e) =>
              onChangeScripts({ ...scripts, postResponseScript: e.target.value })
            }
          />
        </div>
      )}
    </div>
  );
};
