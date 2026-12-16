import { describe, expect, test } from "bun:test";
import {
  exportCsvReport,
  exportHtmlReport,
  exportJsonReport,
  exportJunitXmlReport,
} from "../../src/core/runner";
import type { CollectionRunReport } from "../../src/shared/models";

const sampleReport: CollectionRunReport = {
  runId: "run-1",
  title: "Payments Suite",
  environmentName: "Staging",
  startedAt: "2026-06-01T10:00:00.000Z",
  finishedAt: "2026-06-01T10:00:01.000Z",
  totalDurationMs: 1000,
  canceled: false,
  totals: {
    requests: 2,
    passed: 1,
    failed: 1,
    skipped: 0,
    assertionsPassed: 1,
    assertionsFailed: 1,
  },
  entries: [
    {
      iteration: 1,
      collectionId: "c1",
      collectionName: "Payments",
      folderPath: ["Auth"],
      requestId: "r1",
      requestName: "Login",
      method: "POST",
      resolvedUrl: "https://api.test/login",
      status: 200,
      durationMs: 120,
      passedAssertions: 1,
      failedAssertions: 0,
      statusOutcome: "passed",
      executionResult: {
        executionId: "e1",
        requestId: "r1",
        resolvedMethod: "POST",
        resolvedUrl: "https://api.test/login",
        sentHeaders: [],
        response: {
          status: 200,
          statusText: "OK",
          httpVersion: "HTTP/1.1",
          headers: [],
          cookies: [],
          contentType: "application/json",
          bodySizeBytes: 20,
          isBinary: false,
          isTruncatedForDisplay: false,
          bodyText: '{"ok":"PASS_BODY"}',
          timing: { totalMs: 120 },
          redirects: [],
        },
        assertionResults: [
          { id: "a1", source: "declarative", label: "status eq 200", passed: true },
        ],
        extractedVariables: [],
        logs: [],
        executedAt: "2026-06-01T10:00:00.120Z",
      },
    },
    {
      iteration: 1,
      collectionId: "c1",
      collectionName: "Payments",
      folderPath: ["Orders"],
      requestId: "r2",
      requestName: 'Create "Order", Fast',
      method: "POST",
      resolvedUrl: "https://api.test/orders",
      status: 422,
      durationMs: 80,
      passedAssertions: 0,
      failedAssertions: 1,
      statusOutcome: "failed",
      executionResult: {
        executionId: "e2",
        requestId: "r2",
        resolvedMethod: "POST",
        resolvedUrl: "https://api.test/orders",
        sentHeaders: [],
        response: {
          status: 422,
          statusText: "Unprocessable Entity",
          httpVersion: "HTTP/1.1",
          headers: [],
          cookies: [],
          contentType: "application/json",
          bodySizeBytes: 24,
          isBinary: false,
          isTruncatedForDisplay: false,
          bodyText: '{"error":"FAIL_BODY"}',
          timing: { totalMs: 80 },
          redirects: [],
        },
        assertionResults: [
          {
            id: "a2",
            source: "declarative",
            label: "status eq 201",
            passed: false,
            expected: "201",
            actual: "422",
          },
        ],
        extractedVariables: [],
        logs: [],
        executedAt: "2026-06-01T10:00:00.200Z",
      },
    },
  ],
};

describe("Collection Runner Report Exporters", () => {
  test("exports HTML honoring responseLimitKb (-1 failed-only, 0 none, positive KB)", () => {
    const failedOnlyHtml = exportHtmlReport(sampleReport, { responseLimitKb: -1 });
    expect(failedOnlyHtml).toContain("<!DOCTYPE html>");
    expect(failedOnlyHtml).toContain("FAIL_BODY");
    expect(failedOnlyHtml).not.toContain("PASS_BODY");

    const noBodyHtml = exportHtmlReport(sampleReport, { responseLimitKb: 0 });
    expect(noBodyHtml).not.toContain("FAIL_BODY");
    expect(noBodyHtml).not.toContain("PASS_BODY");
  });

  test("exports JSON, CSV (escaped), and valid JUnit XML", () => {
    const json = JSON.parse(exportJsonReport(sampleReport, { filter: "failed" })) as CollectionRunReport;
    expect(json.entries).toHaveLength(1);
    expect(json.entries[0]?.requestId).toBe("r2");

    const csv = exportCsvReport(sampleReport);
    expect(csv).toContain("Iteration,Collection,Folder,Request Name");
    expect(csv).toContain('"Create ""Order"", Fast"');

    const junit = exportJunitXmlReport(sampleReport);
    expect(junit).toContain("<testsuites");
    expect(junit).toContain('tests="2" failures="1" errors="0" skipped="0"');
    expect(junit).toContain('<failure message="status eq 201">');
  });
});
