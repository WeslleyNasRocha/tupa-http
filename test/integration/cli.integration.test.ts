import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { GlobalStorageRepository } from "../../src/core/storage/globalRepository";
import { WorkspaceStorageRepository } from "../../src/core/storage/workspaceRepository";
import {
  createEnvironmentVariable,
  createKeyValueItem,
  generateId,
} from "../../src/shared/models";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const CLI_TS_ENTRY = path.join(REPO_ROOT, "src/cli/index.ts");
const CLI_DIST_ENTRY = path.join(REPO_ROOT, "dist/cli.js");

const SECRET_TOKEN = "tupa-ultra-secret-987654";

interface SubprocessResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runSubprocess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): Promise<SubprocessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? REPO_ROOT,
      env: {
        ...process.env,
        CI: "",
        ...(options.env ?? {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

let server: http.Server;
let baseUrl: string;
let tmpRoot: string;
let workspaceDir: string;
let nestedCwd: string;
let globalDir: string;
let csvDataPath: string;

beforeAll(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-cli-int-"));
  workspaceDir = path.join(tmpRoot, "project");
  nestedCwd = path.join(workspaceDir, "packages", "api");
  globalDir = path.join(tmpRoot, "global-store");
  await fs.mkdir(nestedCwd, { recursive: true });
  await fs.mkdir(globalDir, { recursive: true });

  server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");

    if (urlObj.pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          tag: urlObj.searchParams.get("tag") ?? "default",
          envHeader: req.headers["x-env"] ?? null,
        }),
      );
      return;
    }

    if (urlObj.pathname === "/secret-echo" && req.method === "GET") {
      const auth = req.headers.authorization ?? "";
      const echoedSecret = req.headers["x-secret"] ?? "";
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `session=${SECRET_TOKEN}; Path=/; HttpOnly`,
      });
      res.end(
        JSON.stringify({
          ok: true,
          receivedAuth: auth,
          receivedSecret: echoedSecret,
        }),
      );
      return;
    }

    if (urlObj.pathname === "/fail" && req.method === "GET") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "boom" }));
      return;
    }

    if (urlObj.pathname === "/users" && req.method === "POST") {
      const body = await readBody(req);
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ created: true, user: parsed.user ?? null }));
      return;
    }

    if (urlObj.pathname === "/echo") {
      const body = await readBody(req);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          customHeader: req.headers["x-cli-test"] ?? null,
          body: body ? JSON.parse(body) : null,
        }),
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind mock HTTP server");
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Seed `.tupa-http/` workspace using WorkspaceStorageRepository
  const wsRepo = new WorkspaceStorageRepository({
    workspacePath: workspaceDir,
    activeEnvironmentPersistence: "file",
  });
  await wsRepo.load();

  const stagingEnv = await wsRepo.createEnvironment("staging");
  stagingEnv.variables = [
    createEnvironmentVariable("baseUrl", baseUrl, true, false),
    createEnvironmentVariable("envName", "staging", true, false),
    createEnvironmentVariable("apiSecret", SECRET_TOKEN, true, true),
  ];
  await wsRepo.saveEnvironment(stagingEnv);
  await wsRepo.setActiveEnvironment(stagingEnv.id);

  // Collection 1: Passing Suite
  const passingCol = await wsRepo.createCollection("Passing Suite");
  passingCol.settings.baseUrl = "{{baseUrl}}";
  await wsRepo.saveCollection(passingCol);

  const healthReq = await wsRepo.createRequest(passingCol.id, null, {
    name: "Health Check",
    method: "GET",
    url: "/health?tag={{runTag}}",
    headers: [createKeyValueItem("X-Env", "{{envName}}", true)],
    assertions: [
      {
        id: generateId(),
        enabled: true,
        target: "status",
        operator: "eq",
        expected: "200",
      },
      {
        id: generateId(),
        enabled: true,
        target: "jsonQuery",
        property: "$.ok",
        operator: "eq",
        expected: "true",
      },
      {
        id: generateId(),
        enabled: true,
        target: "jsonQuery",
        property: "$.tag",
        operator: "eq",
        expected: "{{runTag}}",
      },
    ],
  });
  expect(healthReq.id).toBeTruthy();

  const secretFolder = await wsRepo.createFolder(passingCol.id, "Security");
  await wsRepo.createRequest(passingCol.id, secretFolder.id, {
    name: "Secret Echo",
    method: "GET",
    url: "/secret-echo",
    auth: { type: "bearer", token: "{{apiSecret}}" },
    headers: [createKeyValueItem("X-Secret", "{{apiSecret}}", true)],
    assertions: [
      {
        id: generateId(),
        enabled: true,
        target: "status",
        operator: "eq",
        expected: "200",
      },
      {
        id: generateId(),
        enabled: true,
        target: "jsonQuery",
        property: "$.ok",
        operator: "eq",
        expected: "true",
      },
    ],
  });

  // Collection 2: Failing Suite
  const failingCol = await wsRepo.createCollection("Failing Suite");
  failingCol.settings.baseUrl = "{{baseUrl}}";
  await wsRepo.saveCollection(failingCol);

  await wsRepo.createRequest(failingCol.id, null, {
    name: "Broken Endpoint",
    method: "GET",
    url: "/fail",
    assertions: [
      {
        id: generateId(),
        enabled: true,
        target: "status",
        operator: "eq",
        expected: "200",
      },
    ],
  });

  // Collection 3: Data-Driven Suite
  const dataCol = await wsRepo.createCollection("Data Suite");
  dataCol.settings.baseUrl = "{{baseUrl}}";
  await wsRepo.saveCollection(dataCol);

  await wsRepo.createRequest(dataCol.id, null, {
    name: "Create User",
    method: "POST",
    url: "/users",
    body: {
      type: "json",
      content: '{"user":"{{username}}"}',
    },
    assertions: [
      {
        id: generateId(),
        enabled: true,
        target: "status",
        operator: "eq",
        expected: "201",
      },
      {
        id: generateId(),
        enabled: true,
        target: "jsonQuery",
        property: "$.user",
        operator: "eq",
        expected: "{{username}}",
      },
    ],
  });

  csvDataPath = path.join(tmpRoot, "users.csv");
  await fs.writeFile(csvDataPath, "username\nalice\nbob\n", "utf8");

  // Seed GlobalStorageRepository fallback directory
  const globalRepo = new GlobalStorageRepository(globalDir);
  await globalRepo.load();
  const gCol = await globalRepo.createCollection("Global API");
  await globalRepo.createRequest(gCol.id, null, {
    name: "Global Ping",
    method: "GET",
    url: `${baseUrl}/health`,
    assertions: [
      {
        id: generateId(),
        enabled: true,
        target: "status",
        operator: "eq",
        expected: "200",
      },
    ],
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe("Tupã CLI subprocess integration tests", () => {
  test("bun src/cli/index.ts: runs passing collection (auto-detected .tupa-http) and writes junit/html/json/csv reports", async () => {
    const reportDir = path.join(tmpRoot, "reports-bun");
    const res = await runSubprocess(
      "bun",
      [
        CLI_TS_ENTRY,
        "run",
        "Passing Suite",
        "--env",
        "staging",
        "--var",
        "runTag=ci-build-42",
        "--report",
        "junit,html,json,csv",
        "--report-dir",
        reportDir,
      ],
      { cwd: nestedCwd },
    );

    expect(res.stderr).toBe("");
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Passing Suite");
    expect(res.stdout).toContain("2 passed, 0 failed");

    const junitXml = await fs.readFile(path.join(reportDir, "junit.xml"), "utf8");
    const htmlReport = await fs.readFile(path.join(reportDir, "report.html"), "utf8");
    const jsonReport = await fs.readFile(path.join(reportDir, "report.json"), "utf8");
    const csvReport = await fs.readFile(path.join(reportDir, "report.csv"), "utf8");

    expect(junitXml).toContain("<testsuites");
    expect(junitXml).toContain('failures="0"');
    expect(htmlReport).toContain("<!DOCTYPE html>");
    expect(htmlReport).toContain("Passing Suite");

    const parsedJson = JSON.parse(jsonReport) as {
      totals: { passed: number; failed: number };
      entries: Array<{ requestName: string }>;
    };
    expect(parsedJson.totals.passed).toBe(2);
    expect(parsedJson.totals.failed).toBe(0);
    expect(parsedJson.entries.map((e) => e.requestName)).toEqual([
      "Health Check",
      "Secret Echo",
    ]);

    expect(csvReport).toContain("Iteration,Collection,Folder,Request Name");
    expect(csvReport).toContain("Health Check");
    expect(csvReport).toContain("Secret Echo");
  });

  test("redacts secret variable values and sensitive headers in stdout & reports with --redact-secrets", async () => {
    const reportDir = path.join(tmpRoot, "reports-redacted");
    const res = await runSubprocess(
      "bun",
      [
        CLI_TS_ENTRY,
        "run",
        "Passing Suite/Security",
        "--dir",
        workspaceDir,
        "--env",
        "staging",
        "--redact-secrets",
        "--debug",
        "--report",
        "json,html,junit",
        "--report-dir",
        reportDir,
      ],
    );

    expect(res.code).toBe(0);
    expect(res.stdout).toContain("••••••••");
    expect(res.stdout).not.toContain(SECRET_TOKEN);
    expect(res.stderr).not.toContain(SECRET_TOKEN);

    const jsonText = await fs.readFile(path.join(reportDir, "report.json"), "utf8");
    const htmlText = await fs.readFile(path.join(reportDir, "report.html"), "utf8");
    const junitText = await fs.readFile(path.join(reportDir, "junit.xml"), "utf8");

    expect(jsonText).not.toContain(SECRET_TOKEN);
    expect(htmlText).not.toContain(SECRET_TOKEN);
    expect(junitText).not.toContain(SECRET_TOKEN);
    expect(jsonText).toContain("••••••••");
  });

  test("returns exit code 1 on failing assertion", async () => {
    const res = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Failing Suite",
      "--dir",
      workspaceDir,
      "--env",
      "staging",
    ]);

    expect(res.code).toBe(1);
    expect(res.stdout).toContain("FAIL");
    expect(res.stdout).toContain("Broken Endpoint");
    expect(res.stdout).toContain("0 passed, 1 failed");
  });

  test("returns exit code 2 on unknown collection, unknown env, missing data file, or invalid args", async () => {
    const unknownCol = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Does Not Exist",
      "--dir",
      workspaceDir,
    ]);
    expect(unknownCol.code).toBe(2);
    expect(unknownCol.stderr).toContain("not found");

    const unknownEnv = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Passing Suite",
      "--dir",
      workspaceDir,
      "--env",
      "nonexistent-env",
    ]);
    expect(unknownEnv.code).toBe(2);
    expect(unknownEnv.stderr).toContain("Environment");

    const missingData = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Data Suite",
      "--dir",
      workspaceDir,
      "--data",
      path.join(tmpRoot, "missing.csv"),
    ]);
    expect(missingData.code).toBe(2);
    expect(missingData.stderr).toContain("Data file not found");

    const badFlag = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Passing Suite",
      "--not-a-flag",
    ]);
    expect(badFlag.code).toBe(2);
    expect(badFlag.stderr).toContain("Unknown option");
  });

  test("supports --skip and CSV --data data-driven runs", async () => {
    const skipRes = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Passing Suite",
      "--dir",
      workspaceDir,
      "--var",
      "runTag=skip-test",
      "--skip",
      "Secret Echo",
    ]);
    expect(skipRes.code).toBe(0);
    expect(skipRes.stdout).toContain("1 passed, 0 failed, 1 skipped");

    const dataRes = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Data Suite",
      "--dir",
      workspaceDir,
      "--data",
      csvDataPath,
    ]);
    expect(dataRes.code).toBe(0);
    expect(dataRes.stdout).toContain("2 passed, 0 failed");
  });

  test("supports GlobalStorageRepository fallback directory via --dir", async () => {
    const res = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "run",
      "Global API",
      "--dir",
      globalDir,
    ]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Global Ping");
    expect(res.stdout).toContain("1 passed, 0 failed");
  });

  test("executes `tupa curl` against local mock server and returns exit code 0", async () => {
    const res = await runSubprocess("bun", [
      CLI_TS_ENTRY,
      "curl",
      "-X",
      "POST",
      "-H",
      "Content-Type: application/json",
      "-H",
      "X-Cli-Test: tupa-ok",
      "-d",
      '{"hello":"curl"}',
      `${baseUrl}/echo`,
    ]);

    expect(res.stderr).toBe("");
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("POST");
    expect(res.stdout).toContain("200");
    expect(res.stdout).toContain('"customHeader": "tupa-ok"');
    expect(res.stdout).toContain('"hello": "curl"');
  });

  test("bundled `node dist/cli.js` executes collection run + reports + curl end-to-end", async () => {
    // Verify dist/cli.js exists (built by `bun run build:ext`)
    const stat = await fs.stat(CLI_DIST_ENTRY);
    expect(stat.isFile()).toBe(true);

    const reportDir = path.join(tmpRoot, "reports-node-dist");
    const runRes = await runSubprocess("node", [
      CLI_DIST_ENTRY,
      "run",
      "Passing Suite",
      "--dir",
      workspaceDir,
      "--env",
      "staging",
      "--var",
      "runTag=node-dist",
      "--redact-secrets",
      "--report",
      "junit,html,json,csv",
      "--report-dir",
      reportDir,
    ]);

    expect(runRes.stderr).toBe("");
    expect(runRes.code).toBe(0);
    expect(runRes.stdout).toContain("2 passed, 0 failed");
    expect(runRes.stdout).not.toContain(SECRET_TOKEN);

    for (const file of ["junit.xml", "report.html", "report.json", "report.csv"]) {
      const content = await fs.readFile(path.join(reportDir, file), "utf8");
      expect(content.length).toBeGreaterThan(0);
      expect(content).not.toContain(SECRET_TOKEN);
    }

    const curlRes = await runSubprocess("node", [
      CLI_DIST_ENTRY,
      "curl",
      "-X",
      "POST",
      "-H",
      "Content-Type: application/json",
      "-H",
      "X-Cli-Test: from-node-bundle",
      "-d",
      '{"bundled":true}',
      `${baseUrl}/echo`,
    ]);
    expect(curlRes.stderr).toBe("");
    expect(curlRes.code).toBe(0);
    expect(curlRes.stdout).toContain('"customHeader": "from-node-bundle"');
    expect(curlRes.stdout).toContain('"bundled": true');
  });
});
