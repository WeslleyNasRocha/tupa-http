import React, { useCallback, useMemo, useState } from "react";
import type {
  CollectionRunConfig,
  CollectionRunReport,
  RequestRunSummary,
} from "../../shared/models";
import type {
  HostEventPayload,
  RunnerPanelInitState,
  RunnerTreeRequestItem,
} from "../../shared/protocol";
import { MethodBadge } from "../components/MethodBadge";
import { SplitPane } from "../components/SplitPane";
import { rpcCall, useHostEvent } from "../hooks/useVsCodeRpc";
import { formatDuration } from "../utils/formatters";

interface RunnerPanelProps {
  initialState: RunnerPanelInitState;
}

export const RunnerPanel: React.FC<RunnerPanelProps> = ({ initialState }) => {
  const [environments, setEnvironments] = useState(initialState.environments);
  const [selectedEnvId, setSelectedEnvId] = useState<string>(
    initialState.activeEnvironmentId ?? "",
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(initialState.requests.map((r) => r.id)),
  );
  const [iterations, setIterations] = useState(1);
  const [delayMs, setDelayMs] = useState(0);
  const [mode, setMode] = useState<"sequential" | "parallel">("sequential");
  const [concurrency, setConcurrency] = useState(4);
  const [stopOnFail, setStopOnFail] = useState(false);
  const [dataFilePath, setDataFilePath] = useState("");
  const [dataFileMeta, setDataFileMeta] = useState<{
    rowCount: number;
    sampleKeys: string[];
  } | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ completed: number; total: number }>({
    completed: 0,
    total: 0,
  });
  const [entries, setEntries] = useState<RequestRunSummary[]>([]);
  const [report, setReport] = useState<CollectionRunReport | null>(null);
  const [resultFilter, setResultFilter] = useState<"all" | "passed" | "failed">("all");
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const [rerunningKey, setRerunningKey] = useState<string | null>(null);

  const handleHostEvent = useCallback(
    (event: HostEventPayload) => {
      if (event.type === "state/environmentsChanged") {
        setEnvironments(event.environments);
      } else if (event.type === "runner/progress" && event.runId === initialState.runId) {
        setProgress({ completed: event.completed, total: event.total });
        setEntries((prev) => [...prev, event.entry]);
      } else if (event.type === "runner/finished" && event.report.runId === initialState.runId) {
        setReport(event.report);
        setEntries(event.report.entries);
        setRunning(false);
      }
    },
    [initialState.runId],
  );

  useHostEvent(handleHostEvent);

  // Group requests by Collection / Folder for Skip Folder checkboxes
  const groupedRequests = useMemo(() => {
    const groups = new Map<string, { label: string; items: RunnerTreeRequestItem[] }>();
    for (const item of initialState.requests) {
      const groupKey = [item.collectionName, ...item.folderPath].join(" / ");
      const existing = groups.get(groupKey);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(groupKey, { label: groupKey, items: [item] });
      }
    }
    return Array.from(groups.values());
  }, [initialState.requests]);

  const toggleRequest = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleGroup = (items: RunnerTreeRequestItem[]): void => {
    const allSelected = items.every((i) => selectedIds.has(i.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (allSelected) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const selectAll = (): void => {
    setSelectedIds(new Set(initialState.requests.map((r) => r.id)));
  };

  const skipAll = (): void => {
    setSelectedIds(new Set());
  };

  const pickDataFile = async (): Promise<void> => {
    const picked = await rpcCall<{ paths: string[] }>({
      type: "request/pickFile",
      filters: { "Data Files": ["json", "csv"] },
    });
    const chosen = picked.paths[0];
    if (!chosen) return;
    setDataFilePath(chosen);
    try {
      const meta = await rpcCall<{ rowCount: number; sampleKeys: string[] }>({
        type: "runner/previewDataFile",
        filePath: chosen,
      });
      setDataFileMeta(meta);
      if (meta.rowCount > 0) {
        setIterations(meta.rowCount);
      }
    } catch {
      setDataFileMeta(null);
    }
  };

  const startRun = async (): Promise<void> => {
    if (selectedIds.size === 0) return;
    setRunning(true);
    setEntries([]);
    setReport(null);
    setProgress({ completed: 0, total: selectedIds.size * Math.max(1, iterations) });

    const config: CollectionRunConfig = {
      runId: initialState.runId,
      targetKind: initialState.targetKind,
      targetId: initialState.targetId,
      environmentId: selectedEnvId || null,
      selectedRequestIds: initialState.requests
        .filter((r) => selectedIds.has(r.id))
        .map((r) => r.id),
      iterations: Math.max(1, iterations),
      delayMs: Math.max(0, delayMs),
      mode,
      concurrency: Math.max(1, Math.min(20, concurrency)),
      stopOnFail,
      ...(dataFilePath ? { dataFilePath } : {}),
    };

    try {
      const finalReport = await rpcCall<CollectionRunReport>({
        type: "runner/start",
        config,
      });
      setReport(finalReport);
      setEntries(finalReport.entries);
    } finally {
      setRunning(false);
    }
  };

  const stopRun = async (): Promise<void> => {
    await rpcCall({ type: "runner/stop", runId: initialState.runId });
  };

  const handleRerunSingle = async (entry: RequestRunSummary): Promise<void> => {
    const rowKey = `${entry.iteration}:${entry.requestId}`;
    setRerunningKey(rowKey);
    try {
      const res = await rpcCall<{
        entry: RequestRunSummary | null;
        report?: CollectionRunReport;
      }>({
        type: "runner/rerunSingle",
        runId: initialState.runId,
        requestId: entry.requestId,
        iteration: entry.iteration,
      });
      if (res.report) {
        setReport(res.report);
        setEntries([...res.report.entries]);
      } else if (res.entry) {
        setEntries((prev) =>
          prev.map((item) =>
            item.requestId === entry.requestId && item.iteration === entry.iteration
              ? res.entry!
              : item,
          ),
        );
      }
    } finally {
      setRerunningKey(null);
    }
  };

  const exportReport = (format: "html" | "json" | "csv" | "junit"): void => {
    void rpcCall({
      type: "runner/exportReport",
      runId: initialState.runId,
      format,
      filter: resultFilter === "failed" ? "failed" : "all",
    });
  };

  const liveTotals = useMemo(() => {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let assertionsPassed = 0;
    let assertionsFailed = 0;
    for (const e of entries) {
      assertionsPassed += e.passedAssertions;
      assertionsFailed += e.failedAssertions;
      if (e.statusOutcome === "passed") passed++;
      else if (e.statusOutcome === "skipped") skipped++;
      else failed++;
    }
    return { passed, failed, skipped, assertionsPassed, assertionsFailed };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    if (resultFilter === "passed") {
      return entries.filter((e) => e.statusOutcome === "passed");
    }
    if (resultFilter === "failed") {
      return entries.filter((e) => e.statusOutcome === "failed" || e.statusOutcome === "error");
    }
    return entries;
  }, [entries, resultFilter]);

  const namedEnvs = environments.filter((e) => e.kind === "named");

  const configPane = (
    <div className="tupa-tab-body">
      <div className="tupa-section-title">Run Configuration</div>
      <div className="tupa-form-grid" style={{ gridTemplateColumns: "110px 1fr" }}>
        <label className="tupa-form-label">Environment</label>
        <select
          className="tupa-input"
          value={selectedEnvId}
          disabled={running}
          onChange={(e) => setSelectedEnvId(e.target.value)}
        >
          <option value="">No Active Environment</option>
          {namedEnvs.map((env) => (
            <option key={env.id} value={env.id}>
              {env.name}
            </option>
          ))}
        </select>

        <label className="tupa-form-label">Mode</label>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <select
            className="tupa-input"
            value={mode}
            disabled={running}
            onChange={(e) =>
              setMode(e.target.value === "parallel" ? "parallel" : "sequential")
            }
          >
            <option value="sequential">Sequential</option>
            <option value="parallel">Parallel</option>
          </select>
          {mode === "parallel" && (
            <>
              <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>Concurrency</span>
              <input
                type="number"
                min={1}
                max={20}
                className="tupa-input mono"
                style={{ width: 64 }}
                value={concurrency}
                disabled={running}
                onChange={(e) => setConcurrency(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
              />
            </>
          )}
        </div>

        <label className="tupa-form-label">Iterations</label>
        <input
          type="number"
          min={1}
          className="tupa-input mono"
          value={iterations}
          disabled={running}
          onChange={(e) => setIterations(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
        />

        {mode === "sequential" && (
          <>
            <label className="tupa-form-label">Delay (ms)</label>
            <input
              type="number"
              min={0}
              className="tupa-input mono"
              value={delayMs}
              disabled={running}
              onChange={(e) => setDelayMs(Math.max(0, Number.parseInt(e.target.value, 10) || 0))}
            />
          </>
        )}

        <label className="tupa-form-label">Data File</label>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <button
            type="button"
            className="tupa-btn tupa-btn-secondary tupa-btn-sm"
            disabled={running}
            onClick={() => void pickDataFile()}
          >
            Choose JSON/CSV
          </button>
          {dataFilePath && (
            <>
              <span style={{ fontFamily: "var(--tupa-font-code)", fontSize: 11 }}>
                {dataFilePath.split(/[\\/]/).pop()}
                {dataFileMeta ? ` (${dataFileMeta.rowCount} rows)` : ""}
              </span>
              <button
                type="button"
                className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                onClick={() => {
                  setDataFilePath("");
                  setDataFileMeta(null);
                }}
              >
                Clear
              </button>
            </>
          )}
        </div>

        <label className="tupa-form-label">Options</label>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={stopOnFail}
            disabled={running}
            onChange={(e) => setStopOnFail(e.target.checked)}
          />
          Stop run on first failure
        </label>
      </div>

      <div className="tupa-section-title" style={{ marginTop: 10 }}>
        <span>
          Requests ({selectedIds.size} / {initialState.requests.length})
        </span>
        <div style={{ display: "flex", gap: 4 }}>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            disabled={running}
            onClick={selectAll}
          >
            Select All
          </button>
          <button
            type="button"
            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
            disabled={running}
            onClick={skipAll}
          >
            Skip All
          </button>
        </div>
      </div>

      {groupedRequests.map((group) => {
        const allChecked = group.items.every((i) => selectedIds.has(i.id));
        return (
          <div
            key={group.label}
            style={{
              border: "1px solid var(--tupa-border)",
              borderRadius: 4,
              padding: "6px 8px",
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={allChecked}
                disabled={running}
                onChange={() => toggleGroup(group.items)}
              />
              <span>{group.label}</span>
            </label>
            <div style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 3 }}>
              {group.items.map((req) => (
                <label
                  key={req.id}
                  style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.has(req.id)}
                    disabled={running}
                    onChange={() => toggleRequest(req.id)}
                  />
                  <MethodBadge method={req.method} compact />
                  <span>{req.name}</span>
                </label>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  const resultsPane = (
    <div className="tupa-shell">
      <div className="tupa-response-bar">
        <div className="tupa-metrics">
          <span>
            {running
              ? `Running ${progress.completed} / ${progress.total}`
              : report
                ? `${report.canceled ? "Canceled • " : ""}${entries.length} executed (${formatDuration(report.totalDurationMs)})`
                : "Ready to run"}
          </span>
          <span className="tupa-status-badge tupa-status-2xx">Pass: {liveTotals.passed}</span>
          <span className="tupa-status-badge tupa-status-5xx">Fail: {liveTotals.failed}</span>
          {liveTotals.skipped > 0 && (
            <span className="tupa-status-badge tupa-status-4xx">Skip: {liveTotals.skipped}</span>
          )}
          <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
            Assertions: {liveTotals.assertionsPassed}✓ / {liveTotals.assertionsFailed}✗
          </span>
        </div>

        <div className="tupa-pill-group">
          {(["all", "passed", "failed"] as const).map((f) => (
            <button
              key={f}
              type="button"
              className={`tupa-pill ${resultFilter === f ? "active" : ""}`}
              onClick={() => setResultFilter(f)}
            >
              {f[0]!.toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="tupa-tab-body">
        {filteredEntries.length === 0 ? (
          <div className="tupa-empty-state">
            {running ? "Executing requests…" : "Click Run to execute the selected requests."}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {filteredEntries.map((entry, idx) => {
              const rowKey = `${entry.iteration}:${entry.requestId}:${idx}`;
              const expanded = expandedRows.has(rowKey);
              const badgeCls =
                entry.statusOutcome === "passed"
                  ? "tupa-status-2xx"
                  : entry.statusOutcome === "skipped"
                    ? "tupa-status-4xx"
                    : "tupa-status-5xx";

              return (
                <div
                  key={rowKey}
                  style={{
                    border: "1px solid var(--tupa-border)",
                    borderRadius: 4,
                    background: "var(--tupa-surface)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 8px",
                      cursor: "pointer",
                      flexWrap: "wrap",
                    }}
                    onClick={() =>
                      setExpandedRows((prev) => {
                        const next = new Set(prev);
                        if (next.has(rowKey)) next.delete(rowKey);
                        else next.add(rowKey);
                        return next;
                      })
                    }
                  >
                    <span className={`tupa-status-badge ${badgeCls}`}>
                      {entry.statusOutcome.toUpperCase()}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                      #{entry.iteration}
                    </span>
                    <MethodBadge method={entry.method} compact />
                    <button
                      type="button"
                      className="tupa-link-btn"
                      style={{ fontWeight: 600 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        void rpcCall({
                          type: "request/openRequestById",
                          requestId: entry.requestId,
                        });
                      }}
                    >
                      {entry.requestName}
                    </button>
                    <span
                      style={{
                        fontFamily: "var(--tupa-font-code)",
                        fontSize: 11,
                        color: "var(--tupa-muted)",
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {entry.resolvedUrl}
                    </span>
                    <span style={{ fontSize: 11 }}>
                      {entry.status ?? "ERR"} • {entry.durationMs} ms • Tests{" "}
                      {entry.passedAssertions}/{entry.passedAssertions + entry.failedAssertions}
                    </span>
                    <button
                      type="button"
                      className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                      disabled={running || rerunningKey === `${entry.iteration}:${entry.requestId}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRerunSingle(entry);
                      }}
                    >
                      Re-run
                    </button>
                  </div>

                  {expanded && (
                    <div
                      style={{
                        borderTop: "1px solid var(--tupa-border)",
                        padding: 10,
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      {entry.executionResult.error && (
                        <div className="tupa-banner error">
                          <span>
                            <strong>{entry.executionResult.error.code}</strong>:{" "}
                            {entry.executionResult.error.message}
                          </span>
                        </div>
                      )}
                      {entry.executionResult.assertionResults.map((a) => (
                        <div key={a.id} style={{ fontSize: 12 }}>
                          <strong
                            style={{
                              color: a.passed ? "var(--tupa-success)" : "var(--tupa-error)",
                              marginRight: 6,
                            }}
                          >
                            {a.passed ? "PASS" : "FAIL"}
                          </strong>
                          <span>{a.label}</span>
                          {!a.passed && (
                            <div
                              style={{
                                fontFamily: "var(--tupa-font-code)",
                                fontSize: 11,
                                color: "var(--tupa-error)",
                                paddingLeft: 16,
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
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="tupa-shell">
      <div className="tupa-panel-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong style={{ fontSize: 15 }}>Runner: {initialState.title}</strong>
          <span className="tupa-scope-badge">{selectedIds.size} selected</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {running ? (
            <button type="button" className="tupa-btn tupa-btn-danger" onClick={() => void stopRun()}>
              Stop Run
            </button>
          ) : (
            <button
              type="button"
              className="tupa-btn"
              disabled={selectedIds.size === 0}
              onClick={() => void startRun()}
            >
              Run Collection
            </button>
          )}

          {report && (
            <>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                onClick={() => exportReport("html")}
              >
                Export HTML
              </button>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                onClick={() => exportReport("json")}
              >
                JSON
              </button>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                onClick={() => exportReport("csv")}
              >
                CSV
              </button>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                onClick={() => exportReport("junit")}
              >
                JUnit XML
              </button>
            </>
          )}
        </div>
      </div>

      <SplitPane
        orientation="horizontal"
        initialRatio={0.36}
        first={configPane}
        second={resultsPane}
      />
    </div>
  );
};
