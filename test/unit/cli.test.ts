import { describe, expect, test } from "bun:test";
import {
  buildCurlCommandFromArgs,
  CliArgError,
  DEFAULT_PARALLEL_CONCURRENCY,
  DEFAULT_REPORT_DIR,
  parseCliArgs,
} from "../../src/cli/args";
import { CLI_VERSION, runCli } from "../../src/cli/index";
import { parseCurlCommand } from "../../src/core/interop/curl";

describe("CLI argument parser (src/cli/args.ts)", () => {
  test("parses basic `run <target>` with defaults", () => {
    const parsed = parseCliArgs(["run", "Users API"]);
    expect(parsed).toEqual({
      command: "run",
      target: "Users API",
      all: false,
      vars: [],
      iterations: 1,
      mode: "sequential",
      concurrency: 1,
      delayMs: 0,
      skip: [],
      stopOnFail: false,
      reports: [],
      reportDir: DEFAULT_REPORT_DIR,
      insecure: false,
      debug: false,
    });
  });

  test("parses Collection/Folder and Collection/Request targets", () => {
    const folderTarget = parseCliArgs(["run", "Users API/Admin"]);
    expect(folderTarget.command).toBe("run");
    if (folderTarget.command === "run") {
      expect(folderTarget.target).toBe("Users API/Admin");
    }

    const reqTarget = parseCliArgs(["run", "Users API/Admin/Create User"]);
    expect(reqTarget.command).toBe("run");
    if (reqTarget.command === "run") {
      expect(reqTarget.target).toBe("Users API/Admin/Create User");
    }
  });

  test("parses `run --all` with full flag matrix", () => {
    const parsed = parseCliArgs([
      "run",
      "--all",
      "--dir",
      "/tmp/my-workspace",
      "--env",
      "staging",
      "--var",
      "baseUrl=http://127.0.0.1:8080",
      "--var=token=abc=def==",
      "--data",
      "./fixtures/users.csv",
      "--iterations",
      "3",
      "--concurrent",
      "5",
      "--delay",
      "250",
      "--skip",
      "Slow Test,Health Check",
      "--skip",
      "Cleanup",
      "--stop-on-fail",
      "--report",
      "html,json",
      "--report",
      "CSV,junit,json",
      "--report-dir",
      "./ci-out",
      "--redact-secrets",
      "--timeout",
      "15000",
      "-k",
      "--debug",
    ]);

    expect(parsed).toEqual({
      command: "run",
      all: true,
      dir: "/tmp/my-workspace",
      env: "staging",
      vars: [
        { key: "baseUrl", value: "http://127.0.0.1:8080" },
        { key: "token", value: "abc=def==" },
      ],
      dataFile: "./fixtures/users.csv",
      iterations: 3,
      mode: "parallel",
      concurrency: 5,
      delayMs: 250,
      skip: ["Slow Test", "Health Check", "Cleanup"],
      stopOnFail: true,
      reports: ["html", "json", "csv", "junit"],
      reportDir: "./ci-out",
      redactSecrets: true,
      timeoutMs: 15000,
      insecure: true,
      debug: true,
    });
  });

  test("supports `--parallel` bare, with numeric argument, and with inline `=n`", () => {
    const bare = parseCliArgs(["run", "--parallel", "MyCol"]);
    expect(bare.command).toBe("run");
    if (bare.command === "run") {
      expect(bare.mode).toBe("parallel");
      expect(bare.concurrency).toBe(DEFAULT_PARALLEL_CONCURRENCY);
      expect(bare.target).toBe("MyCol");
    }

    const withCount = parseCliArgs(["run", "MyCol", "--parallel", "6"]);
    expect(withCount.command).toBe("run");
    if (withCount.command === "run") {
      expect(withCount.mode).toBe("parallel");
      expect(withCount.concurrency).toBe(6);
    }

    const withInline = parseCliArgs(["run", "MyCol", "--parallel=3"]);
    expect(withInline.command).toBe("run");
    if (withInline.command === "run") {
      expect(withInline.mode).toBe("parallel");
      expect(withInline.concurrency).toBe(3);
    }
  });

  test("supports leading global options before subcommand", () => {
    const parsed = parseCliArgs([
      "--dir",
      "./repo",
      "--env=dev",
      "--var",
      "k=v",
      "--insecure",
      "--debug",
      "run",
      "API",
    ]);
    expect(parsed.command).toBe("run");
    if (parsed.command === "run") {
      expect(parsed.dir).toBe("./repo");
      expect(parsed.env).toBe("dev");
      expect(parsed.vars).toEqual([{ key: "k", value: "v" }]);
      expect(parsed.insecure).toBe(true);
      expect(parsed.debug).toBe(true);
      expect(parsed.target).toBe("API");
    }
  });

  test("parses `curl` with multi-token shell arguments preserving spaces and quotes", () => {
    const parsed = parseCliArgs([
      "curl",
      "--debug",
      "--timeout",
      "5000",
      "--var",
      "apiKey=xyz",
      "-X",
      "POST",
      "-H",
      "Content-Type: application/json",
      "-H",
      "X-Greeting: hello world",
      "-d",
      '{"name":"Tupã","note":"it\'s fast"}',
      "http://127.0.0.1:4000/items",
    ]);

    expect(parsed.command).toBe("curl");
    if (parsed.command === "curl") {
      expect(parsed.debug).toBe(true);
      expect(parsed.timeoutMs).toBe(5000);
      expect(parsed.vars).toEqual([{ key: "apiKey", value: "xyz" }]);

      const req = parseCurlCommand(parsed.curlCommand);
      expect(req.method).toBe("POST");
      expect(req.url).toBe("http://127.0.0.1:4000/items");
      expect(req.headers.find((h) => h.name === "X-Greeting")?.value).toBe("hello world");
      expect(req.body).toEqual({
        type: "json",
        content: '{"name":"Tupã","note":"it\'s fast"}',
      });
    }
  });

  test("parses `curl` with a single embedded curl command string", () => {
    const cmd = `curl -X PUT -H "X-Mode: direct" -d '{"ok":true}' http://127.0.0.1:3000/put`;
    const parsed = parseCliArgs(["curl", cmd]);
    expect(parsed.command).toBe("curl");
    if (parsed.command === "curl") {
      expect(parsed.curlCommand).toBe(cmd);
      const req = parseCurlCommand(parsed.curlCommand);
      expect(req.method).toBe("PUT");
      expect(req.url).toBe("http://127.0.0.1:3000/put");
    }
  });

  test("buildCurlCommandFromArgs handles empty, single, and multi-token inputs", () => {
    expect(buildCurlCommandFromArgs([])).toBe("");
    expect(buildCurlCommandFromArgs(["https://example.com"])).toBe("https://example.com");
    expect(buildCurlCommandFromArgs(["-X", "POST", "https://example.com"])).toBe(
      "'-X' 'POST' 'https://example.com'",
    );
  });

  test("handles help and version flags", async () => {
    expect(parseCliArgs(["--help"])).toEqual({ command: "help" });
    expect(parseCliArgs(["-h"])).toEqual({ command: "help" });
    expect(parseCliArgs(["help", "run"])).toEqual({ command: "help", topic: "run" });
    expect(parseCliArgs(["run", "--help"])).toEqual({ command: "help", topic: "run" });
    expect(parseCliArgs(["curl", "-h"])).toEqual({ command: "help", topic: "curl" });
    expect(parseCliArgs(["--version"])).toEqual({ command: "version" });
    expect(parseCliArgs(["-v"])).toEqual({ command: "version" });

    let out = "";
    const codeHelp = await runCli(["--help"], { stdout: (s) => (out += s), stderr: () => {} });
    expect(codeHelp).toBe(0);
    expect(out).toContain("tupa run");
    expect(out).toContain("tupa curl");

    let verOut = "";
    const codeVer = await runCli(["-v"], { stdout: (s) => (verOut += s), stderr: () => {} });
    expect(codeVer).toBe(0);
    expect(verOut.trim()).toBe(`tupa-http ${CLI_VERSION}`);
  });

  test("rejects invalid arguments with CliArgError (exit code 2)", () => {
    const invalidCases: string[][] = [
      [],
      ["unknown-cmd"],
      ["run"],
      ["run", "MyCol", "--all"],
      ["run", "ColA", "ColB"],
      ["run", "MyCol", "--bogus-flag"],
      ["run", "MyCol", "--env"],
      ["run", "MyCol", "--dir"],
      ["run", "MyCol", "--var"],
      ["run", "MyCol", "--var", "missing-equals"],
      ["run", "MyCol", "--var", "=empty-key"],
      ["run", "MyCol", "--iterations", "0"],
      ["run", "MyCol", "--iterations", "abc"],
      ["run", "MyCol", "--concurrent", "0"],
      ["run", "MyCol", "--delay", "-10"],
      ["run", "MyCol", "--timeout", "fast"],
      ["run", "MyCol", "--report", "pdf"],
      ["run", "MyCol", "--report", ","],
      ["run", "MyCol", "--skip", ""],
      ["curl"],
      ["curl", "--debug"],
    ];

    for (const argv of invalidCases) {
      expect(() => parseCliArgs(argv)).toThrow(CliArgError);
    }
  });

  test("runCli returns exit code 2 and writes error to stderr on invalid args", async () => {
    let stderr = "";
    const code = await runCli(["run", "MyCol", "--report", "yaml"], {
      stdout: () => {},
      stderr: (s) => (stderr += s),
    });
    expect(code).toBe(2);
    expect(stderr).toContain("Unsupported report format");

    let curlErr = "";
    const curlCode = await runCli(["curl", "-X", "GET"], {
      stdout: () => {},
      stderr: (s) => (curlErr += s),
    });
    expect(curlCode).toBe(2);
    expect(curlErr).toContain("missing URL");
  });
});
