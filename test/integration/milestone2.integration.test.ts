import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { CookieJar } from "../../src/core/cookies";
import { executeHttpRequest } from "../../src/core/http";
import {
  exportCsvReport,
  exportHtmlReport,
  exportJsonReport,
  exportJunitXmlReport,
  runCollection,
} from "../../src/core/runner";
import { GlobalStorageRepository } from "../../src/core/storage";
import { DEFAULT_SETTINGS } from "../../src/shared/constants";
import {
  createDefaultRequest,
  createEnvironmentVariable,
  generateId,
} from "../../src/shared/models";

let server: http.Server;
let baseUrl: string;
let tmpDir: string;
let flakyAttempts = 0;
let abortTargetHits = 0;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-m2-int-"));

  server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");

    if (urlObj.pathname === "/login" && req.method === "POST") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": ".Tupa.Session=cookie-xyz-77; Path=/; HttpOnly",
      });
      res.end(JSON.stringify({ token: "jwt-secret-999", user: { role: "admin" } }));
      return;
    }

    if (urlObj.pathname === "/profile" && req.method === "GET") {
      const auth = req.headers.authorization;
      const cookie = req.headers.cookie ?? "";
      if (auth === "Bearer jwt-secret-999" && cookie.includes(".Tupa.Session=cookie-xyz-77")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ authenticated: true, role: "admin" }));
      } else {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ authenticated: false }));
      }
      return;
    }

    if (urlObj.pathname === "/flaky") {
      flakyAttempts++;
      if (flakyAttempts < 2) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, attempt: flakyAttempts }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, attempt: flakyAttempts }));
      }
      return;
    }

    if (urlObj.pathname === "/should-not-hit") {
      abortTargetHits++;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("hit");
      return;
    }

    if (urlObj.pathname === "/users") {
      const body = await readBody(req);
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      const status = parsed.fail === "yes" ? 400 : 201;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ created: status === 201, name: parsed.name ?? urlObj.searchParams.get("name") }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("Milestone 2 End-to-End Integration Tests", () => {
  test("executes multi-step login -> cookie & token extraction -> authenticated request -> assertions", async () => {
    const repo = new GlobalStorageRepository(path.join(tmpDir, "repo-auth"));
    await repo.load();
    const devEnv = await repo.createEnvironment("Dev");
    await repo.setActiveEnvironment(devEnv.id);
    const cookieJar = new CookieJar();

    const saveVar = async (name: string, value: string): Promise<void> => {
      const env = repo.getEnvironment(devEnv.id)!;
      const existing = env.variables.find((v) => v.name === name);
      if (existing) existing.value = value;
      else env.variables.push(createEnvironmentVariable(name, value, true, false));
      await repo.saveEnvironment(env);
    };

    // Step 1: Login extracts token & stores .Tupa.Session cookie
    const loginReq = createDefaultRequest({
      name: "Login",
      method: "POST",
      url: `${baseUrl}/login`,
      extractions: [
        {
          id: generateId(),
          enabled: true,
          source: "jsonQuery",
          expression: "$.token",
          variableName: "authToken",
          scope: "active",
          mode: "always",
        },
      ],
      assertions: [
        { id: generateId(), enabled: true, target: "status", operator: "eq", expected: "200" },
        { id: generateId(), enabled: true, target: "cookie", property: ".Tupa.Session", operator: "eq", expected: "cookie-xyz-77" },
      ],
    });

    const loginOut = await executeHttpRequest({
      request: loginReq,
      activeEnv: repo.getActiveEnvironment(),
      settings: DEFAULT_SETTINGS,
      cookieJar,
      variableCallbacks: { setVariable: (n, v) => saveVar(n, v) },
    });

    expect(loginOut.result.assertionResults.every((a) => a.passed)).toBe(true);
    expect(loginOut.cookiesChanged).toBe(true);
    expect(repo.getActiveEnvironment()?.variables.find((v) => v.name === "authToken")?.value).toBe(
      "jwt-secret-999",
    );

    // Step 2: Authenticated Profile uses extracted token + captured cookie automatically
    const profileReq = createDefaultRequest({
      name: "Profile",
      method: "GET",
      url: `${baseUrl}/profile`,
      auth: { type: "bearer", token: "{{authToken}}" },
      assertions: [
        { id: generateId(), enabled: true, target: "status", operator: "eq", expected: "200" },
        { id: generateId(), enabled: true, target: "jsonQuery", property: "$.authenticated", operator: "eq", expected: "true" },
      ],
    });

    const profileOut = await executeHttpRequest({
      request: profileReq,
      activeEnv: repo.getActiveEnvironment(),
      settings: DEFAULT_SETTINGS,
      cookieJar,
    });

    expect(profileOut.result.response?.status).toBe(200);
    expect(profileOut.result.assertionResults.every((a) => a.passed)).toBe(true);
  });

  test("aborts request on pre-request script throw and supports post-response retryRequest + visualize", async () => {
    abortTargetHits = 0;
    const abortReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/should-not-hit`,
      scripts: {
        preRequestScript: `throw new Error("missing prerequisite");`,
      },
    });
    const abortOut = await executeHttpRequest({
      request: abortReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(abortOut.result.error?.phase).toBe("preScript");
    expect(abortTargetHits).toBe(0);

    flakyAttempts = 0;
    const retryReq = createDefaultRequest({
      method: "GET",
      url: `${baseUrl}/flaky`,
      scripts: {
        postResponseScript: `
          if (tupa.response.status === 503) {
            await tupa.retryRequest();
          } else {
            tupa.test("Succeeded after retry", () => {
              expect(tupa.response.json.ok).to.be.true;
              expect(tupa.response.json.attempt).to.equal(2);
            });
            tupa.visualize("<div>Attempt {{attempt}}</div>", { attempt: tupa.response.json.attempt });
          }
        `,
      },
    });
    const retryOut = await executeHttpRequest({
      request: retryReq,
      settings: DEFAULT_SETTINGS,
    });
    expect(retryOut.result.response?.status).toBe(200);
    expect(retryOut.result.assertionResults.every((a) => a.passed)).toBe(true);
    expect(retryOut.result.visualization?.data).toEqual({ attempt: 2 });
  });

  test("runs data-driven Collection Runner with CSV & JSON across 3 iterations (sequential, parallel, skipFolder, stopOnFail) and exports reports", async () => {
    const repo = new GlobalStorageRepository(path.join(tmpDir, "repo-runner"));
    await repo.load();
    const col = await repo.createCollection("Users Suite");
    col.settings.baseUrl = baseUrl;
    await repo.saveCollection(col);

    const activeFolder = await repo.createFolder(col.id, "Active");
    const skippedFolder = await repo.createFolder(col.id, "Skipped");

    const createReq = await repo.createRequest(col.id, activeFolder.id, {
      name: "Create User",
      method: "POST",
      url: "/users",
      body: { type: "json", content: '{"name":"{{name}}","fail":"{{fail}}"}' },
      assertions: [
        { id: generateId(), enabled: true, target: "status", operator: "eq", expected: "201" },
        { id: generateId(), enabled: true, target: "jsonQuery", property: "$.name", operator: "eq", expected: "{{name}}" },
      ],
    });

    await repo.createRequest(col.id, skippedFolder.id, {
      name: "Skipped Endpoint",
      method: "GET",
      url: "/should-not-hit",
    });

    // Write CSV fixture (3 rows, all passing)
    const csvPath = path.join(tmpDir, "users.csv");
    await fs.writeFile(
      csvPath,
      "name,fail\nAlice,no\nBob,no\nCarol,no\n",
      "utf8",
    );

    const progressUpdates: number[] = [];
    const seqReport = await runCollection({
      config: {
        runId: "run-seq",
        targetKind: "collection",
        targetId: col.id,
        selectedRequestIds: [createReq.id], // Skips skippedFolder!
        iterations: 1,
        delayMs: 5,
        mode: "sequential",
        concurrency: 1,
        stopOnFail: false,
        dataFilePath: csvPath,
      },
      repo,
      settings: DEFAULT_SETTINGS,
      onProgress: (p) => progressUpdates.push(p.completed),
    });

    expect(seqReport.totals.requests).toBe(3);
    expect(seqReport.totals.passed).toBe(3);
    expect(seqReport.totals.failed).toBe(0);
    expect(seqReport.totals.assertionsPassed).toBe(6);
    expect(progressUpdates).toEqual([1, 2, 3]);

    // Verify all 4 report exporters produce valid artifacts
    expect(exportHtmlReport(seqReport)).toContain("Tupã HTTP — Users Suite");
    expect(JSON.parse(exportJsonReport(seqReport)).totals.passed).toBe(3);
    expect(exportCsvReport(seqReport).trim().split("\n")).toHaveLength(4);
    expect(exportJunitXmlReport(seqReport)).toContain('tests="3" failures="0"');

    // Parallel mode with JSON data file (3 rows)
    const jsonPath = path.join(tmpDir, "users.json");
    await fs.writeFile(
      jsonPath,
      JSON.stringify([
        { name: "Davi", fail: "no" },
        { name: "Eva", fail: "yes" },
        { name: "Fio", fail: "no" },
      ]),
      "utf8",
    );

    const parReport = await runCollection({
      config: {
        runId: "run-par",
        targetKind: "collection",
        targetId: col.id,
        selectedRequestIds: [createReq.id],
        iterations: 3,
        delayMs: 0,
        mode: "parallel",
        concurrency: 3,
        stopOnFail: false,
        dataFilePath: jsonPath,
      },
      repo,
      settings: DEFAULT_SETTINGS,
    });
    expect(parReport.totals.requests).toBe(3);
    expect(parReport.totals.passed).toBe(2);
    expect(parReport.totals.failed).toBe(1);

    // Stop on Fail halts at iteration 2 (Eva fails -> iteration 3 never runs)
    const stopReport = await runCollection({
      config: {
        runId: "run-stop",
        targetKind: "collection",
        targetId: col.id,
        selectedRequestIds: [createReq.id],
        iterations: 3,
        delayMs: 0,
        mode: "sequential",
        concurrency: 1,
        stopOnFail: true,
        dataFilePath: jsonPath,
      },
      repo,
      settings: DEFAULT_SETTINGS,
    });
    expect(stopReport.totals.requests).toBe(2);
    expect(stopReport.totals.passed).toBe(1);
    expect(stopReport.totals.failed).toBe(1);
  });
});
