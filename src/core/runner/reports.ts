import type { CollectionRunReport, RequestRunSummary } from "../../shared/models";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeCsvCell(val: string | number | undefined): string {
  const s = val === undefined ? "" : String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function filterEntries(
  entries: RequestRunSummary[],
  filter: "all" | "failed" = "all",
): RequestRunSummary[] {
  if (filter === "failed") {
    return entries.filter((e) => e.statusOutcome === "failed" || e.statusOutcome === "error");
  }
  return entries;
}

function selectResponseBodyForHtml(
  entry: RequestRunSummary,
  responseLimitKb: number,
): string | null {
  const body = entry.executionResult.response?.bodyText;
  if (!body) return null;
  if (responseLimitKb === 0) return null;
  if (
    responseLimitKb === -1 &&
    entry.statusOutcome !== "failed" &&
    entry.statusOutcome !== "error"
  ) {
    return null;
  }
  if (responseLimitKb > 0) {
    const maxChars = responseLimitKb * 1024;
    if (body.length > maxChars) {
      return `${body.slice(0, maxChars)}\n... [truncated to ${responseLimitKb} KB]`;
    }
  }
  return body;
}

/**
 * Generates a self-contained single-file HTML Collection Run Report with summary metrics,
 * interactive All/Failed filter, and expandable request/assertion/response details.
 */
export function exportHtmlReport(
  report: CollectionRunReport,
  options: { responseLimitKb?: number; filter?: "all" | "failed" } = {},
): string {
  const responseLimitKb = options.responseLimitKb ?? 100;
  const entries = filterEntries(report.entries, options.filter ?? "all");

  const rowsHtml = entries
    .map((entry, idx) => {
      const outcomeClass =
        entry.statusOutcome === "passed"
          ? "pass"
          : entry.statusOutcome === "skipped"
            ? "skip"
            : "fail";

      const assertionsHtml =
        entry.executionResult.assertionResults.length > 0
          ? `<ul class="assertions">${entry.executionResult.assertionResults
              .map(
                (a) =>
                  `<li class="${a.passed ? "a-pass" : "a-fail"}"><strong>${a.passed ? "PASS" : "FAIL"}</strong> ${escapeHtml(a.label)}${
                    !a.passed && (a.expected || a.actual || a.errorMessage)
                      ? `<div class="err-detail">${escapeHtml(
                          a.errorMessage || `Expected: ${a.expected ?? ""} | Actual: ${a.actual ?? ""}`,
                        )}</div>`
                      : ""
                  }</li>`,
              )
              .join("")}</ul>`
          : `<p class="muted">No assertions configured.</p>`;

      const errorHtml = entry.executionResult.error
        ? `<div class="err-box"><strong>${escapeHtml(entry.executionResult.error.code)}</strong>: ${escapeHtml(entry.executionResult.error.message)}</div>`
        : "";

      const bodySnippet = selectResponseBodyForHtml(entry, responseLimitKb);
      const bodyHtml =
        bodySnippet !== null
          ? `<h4>Response Body</h4><pre class="code">${escapeHtml(bodySnippet)}</pre>`
          : "";

      const folderLabel = entry.folderPath.length > 0 ? `${entry.folderPath.join(" / ")} / ` : "";

      return `<details class="entry ${outcomeClass}" data-outcome="${entry.statusOutcome}">
        <summary>
          <span class="badge ${outcomeClass}">${entry.statusOutcome.toUpperCase()}</span>
          <span class="iter">#${entry.iteration}</span>
          <span class="method">${escapeHtml(entry.method)}</span>
          <span class="name">${escapeHtml(folderLabel + entry.requestName)}</span>
          <span class="url">${escapeHtml(entry.resolvedUrl)}</span>
          <span class="meta">${entry.status ?? "ERR"} • ${entry.durationMs} ms • Tests ${entry.passedAssertions}/${entry.passedAssertions + entry.failedAssertions}</span>
        </summary>
        <div class="details-body" id="entry-${idx}">
          ${errorHtml}
          <h4>Assertions</h4>
          ${assertionsHtml}
          ${bodyHtml}
        </div>
      </details>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tupã HTTP Report — ${escapeHtml(report.title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 24px; background: #0d1117; color: #e6edf3; }
    header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; border-bottom: 1px solid #30363d; padding-bottom: 16px; margin-bottom: 20px; }
    h1 { margin: 0; font-size: 20px; }
    .subtitle { color: #8b949e; font-size: 13px; margin-top: 4px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; margin-bottom: 20px; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 12px; }
    .card-val { font-size: 22px; font-weight: 700; }
    .card-lbl { font-size: 12px; color: #8b949e; }
    .pass-c { color: #3fb950; } .fail-c { color: #f85149; } .skip-c { color: #d29922; }
    .entry { background: #161b22; border: 1px solid #30363d; border-radius: 6px; margin-bottom: 8px; }
    .entry summary { display: flex; align-items: center; gap: 8px; padding: 10px 12px; cursor: pointer; list-style: none; flex-wrap: wrap; }
    .badge { font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 4px; }
    .badge.pass { background: rgba(63,185,80,.18); color: #3fb950; }
    .badge.fail { background: rgba(248,81,73,.18); color: #f85149; }
    .badge.skip { background: rgba(210,153,34,.18); color: #d29922; }
    .method { font-family: monospace; font-weight: 700; color: #58a6ff; }
    .name { font-weight: 600; }
    .url { font-family: monospace; font-size: 12px; color: #8b949e; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta { font-size: 12px; color: #8b949e; }
    .details-body { padding: 12px 16px; border-top: 1px solid #30363d; }
    .assertions { list-style: none; padding: 0; margin: 0 0 12px; }
    .assertions li { padding: 4px 0; font-size: 13px; }
    .a-pass strong { color: #3fb950; } .a-fail strong { color: #f85149; }
    .err-detail, .err-box { margin-top: 4px; padding: 8px; border-radius: 4px; background: rgba(248,81,73,.12); color: #ffa198; font-family: monospace; font-size: 12px; white-space: pre-wrap; }
    .code { background: #0d1117; border: 1px solid #30363d; border-radius: 4px; padding: 10px; overflow: auto; max-height: 360px; font-size: 12px; }
    .muted { color: #8b949e; font-size: 12px; }
    select { background: #21262d; color: #e6edf3; border: 1px solid #30363d; border-radius: 4px; padding: 6px 10px; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Tupã HTTP — ${escapeHtml(report.title)}</h1>
      <div class="subtitle">Environment: ${escapeHtml(report.environmentName ?? "None")} • Started: ${escapeHtml(report.startedAt)} • Duration: ${report.totalDurationMs} ms</div>
    </div>
    <div>
      <label for="filterSel">Filter: </label>
      <select id="filterSel" onchange="filterRows(this.value)">
        <option value="all">All (${entries.length})</option>
        <option value="failed">Failed Only</option>
      </select>
    </div>
  </header>
  <section class="cards">
    <div class="card"><div class="card-val">${report.totals.requests}</div><div class="card-lbl">Total Requests</div></div>
    <div class="card"><div class="card-val pass-c">${report.totals.passed}</div><div class="card-lbl">Passed</div></div>
    <div class="card"><div class="card-val fail-c">${report.totals.failed}</div><div class="card-lbl">Failed</div></div>
    <div class="card"><div class="card-val skip-c">${report.totals.skipped}</div><div class="card-lbl">Skipped</div></div>
    <div class="card"><div class="card-val pass-c">${report.totals.assertionsPassed}</div><div class="card-lbl">Assertions Passed</div></div>
    <div class="card"><div class="card-val fail-c">${report.totals.assertionsFailed}</div><div class="card-lbl">Assertions Failed</div></div>
  </section>
  <main id="results">${rowsHtml}</main>
  <script>
    function filterRows(mode) {
      document.querySelectorAll('.entry').forEach(function (el) {
        var o = el.getAttribute('data-outcome');
        el.style.display = (mode === 'all' || o === 'failed' || o === 'error') ? '' : 'none';
      });
    }
  </script>
</body>
</html>`;
}

export function exportJsonReport(
  report: CollectionRunReport,
  options: { filter?: "all" | "failed" } = {},
): string {
  const filteredEntries = filterEntries(report.entries, options.filter ?? "all");
  return `${JSON.stringify({ ...report, entries: filteredEntries }, null, 2)}\n`;
}

export function exportCsvReport(
  report: CollectionRunReport,
  options: { filter?: "all" | "failed" } = {},
): string {
  const entries = filterEntries(report.entries, options.filter ?? "all");
  const header = [
    "Iteration",
    "Collection",
    "Folder",
    "Request Name",
    "Method",
    "URL",
    "Status",
    "Duration (ms)",
    "Passed Assertions",
    "Failed Assertions",
    "Result",
  ].join(",");

  const lines = entries.map((e) =>
    [
      e.iteration,
      e.collectionName,
      e.folderPath.join(" / "),
      e.requestName,
      e.method,
      e.resolvedUrl,
      e.status ?? "",
      e.durationMs,
      e.passedAssertions,
      e.failedAssertions,
      e.statusOutcome,
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  return `${[header, ...lines].join("\n")}\n`;
}

export function exportJunitXmlReport(report: CollectionRunReport): string {
  const totalTests = report.entries.length;
  const failures = report.entries.filter((e) => e.statusOutcome === "failed").length;
  const errors = report.entries.filter((e) => e.statusOutcome === "error").length;
  const skipped = report.entries.filter((e) => e.statusOutcome === "skipped").length;
  const timeSec = (report.totalDurationMs / 1000).toFixed(3);

  const testCases = report.entries
    .map((e) => {
      const className = [e.collectionName, ...e.folderPath].filter(Boolean).join(".");
      const caseName = `[#${e.iteration}] ${e.method} ${e.requestName}`;
      const durSec = (e.durationMs / 1000).toFixed(3);

      if (e.statusOutcome === "skipped") {
        return `    <testcase classname="${escapeXml(className)}" name="${escapeXml(caseName)}" time="${durSec}"><skipped /></testcase>`;
      }

      if (e.statusOutcome === "error" && e.executionResult.error) {
        return `    <testcase classname="${escapeXml(className)}" name="${escapeXml(caseName)}" time="${durSec}"><error message="${escapeXml(e.executionResult.error.message)}" type="${escapeXml(e.executionResult.error.code)}">${escapeXml(e.executionResult.error.message)}</error></testcase>`;
      }

      const failedAssertions = e.executionResult.assertionResults.filter((a) => !a.passed);
      if (failedAssertions.length > 0) {
        const failureNodes = failedAssertions
          .map((a) => {
            const detail =
              a.errorMessage ?? `Expected ${a.expected ?? ""} but received ${a.actual ?? ""}`;
            return `<failure message="${escapeXml(a.label)}">${escapeXml(detail)}</failure>`;
          })
          .join("");
        return `    <testcase classname="${escapeXml(className)}" name="${escapeXml(caseName)}" time="${durSec}">${failureNodes}</testcase>`;
      }

      return `    <testcase classname="${escapeXml(className)}" name="${escapeXml(caseName)}" time="${durSec}" />`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="${escapeXml(report.title)}" tests="${totalTests}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${timeSec}">
  <testsuite name="${escapeXml(report.title)}" tests="${totalTests}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${timeSec}" timestamp="${escapeXml(report.startedAt)}">
${testCases}
  </testsuite>
</testsuites>
`;
}
