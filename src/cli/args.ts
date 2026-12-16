export type ReportFormat = "html" | "json" | "csv" | "junit";

export const VALID_REPORT_FORMATS: readonly ReportFormat[] = [
  "html",
  "json",
  "csv",
  "junit",
] as const;

export const DEFAULT_REPORT_DIR = "./tupa-reports";
export const DEFAULT_PARALLEL_CONCURRENCY = 4;

export interface VarOverride {
  key: string;
  value: string;
}

export interface RunCliOptions {
  command: "run";
  target?: string;
  all: boolean;
  dir?: string;
  env?: string;
  vars: VarOverride[];
  dataFile?: string;
  iterations: number;
  mode: "sequential" | "parallel";
  concurrency: number;
  delayMs: number;
  skip: string[];
  stopOnFail: boolean;
  reports: ReportFormat[];
  reportDir: string;
  redactSecrets?: boolean;
  timeoutMs?: number;
  insecure: boolean;
  debug: boolean;
}

export interface CurlCliOptions {
  command: "curl";
  curlArgs: string[];
  curlCommand: string;
  dir?: string;
  env?: string;
  vars: VarOverride[];
  redactSecrets?: boolean;
  timeoutMs?: number;
  insecure: boolean;
  debug: boolean;
}

export interface HelpCliOptions {
  command: "help";
  topic?: "run" | "curl";
}

export interface VersionCliOptions {
  command: "version";
}

export type ParsedCliArgs =
  | RunCliOptions
  | CurlCliOptions
  | HelpCliOptions
  | VersionCliOptions;

export class CliArgError extends Error {
  readonly exitCode = 2 as const;

  constructor(message: string) {
    super(message);
    this.name = "CliArgError";
  }
}

export function formatCliHelp(topic?: "run" | "curl"): string {
  if (topic === "run") {
    return [
      "Usage: tupa run [target] [options]",
      "",
      "Execute a collection, folder, request, or all collections.",
      "",
      "Targets:",
      "  <nameOrId>              Collection, folder, or request name/ID",
      "  <Collection/Folder>     Folder inside a collection",
      "  <Collection/Request>    Request inside a collection or folder",
      "  --all                   Run all collections in the workspace",
      "",
      "Options:",
      "  --dir <path>            Storage directory or workspace root (default: auto-detect .tupa-http)",
      "  --env <nameOrId>        Environment name or ID to activate for this run",
      "  --var <key=value>       Override variable value (repeatable)",
      "  --data <file>           CSV or JSON data file for data-driven iterations",
      "  --iterations <n>        Number of iterations (default: 1, or data row count)",
      "  --concurrent <n>        Run in parallel with concurrency <n>",
      "  --parallel [n]          Run in parallel (optional concurrency, default: 4)",
      "  --delay <ms>            Delay in ms between sequential requests (default: 0)",
      "  --skip <nameOrId>       Skip matching request/folder (repeatable or comma-separated)",
      "  --stop-on-fail          Stop execution on first failed request or assertion",
      "  --report <formats>      Comma-separated report formats: html,json,csv,junit",
      `  --report-dir <dir>      Directory for generated reports (default: ${DEFAULT_REPORT_DIR})`,
      "  --redact-secrets        Redact secret values and sensitive headers in output & reports",
      "  --no-redact-secrets     Disable CI default secret redaction in reports",
      "  --timeout <ms>          Request timeout override in milliseconds",
      "  -k, --insecure          Allow insecure/self-signed TLS certificates",
      "  --debug                 Print detailed headers, response body, and logs",
      "  -h, --help              Show help",
    ].join("\n");
  }

  if (topic === "curl") {
    return [
      "Usage: tupa curl [tupa-options] <curl-args...>",
      "",
      "Parse a cURL command and execute it immediately using the Tupã HTTP engine.",
      "",
      "Tupã Options:",
      "  --dir <path>            Optional storage directory for --env lookup",
      "  --env <nameOrId>        Optional environment for {{variable}} interpolation",
      "  --var <key=value>       Override variable value (repeatable)",
      "  --redact-secrets        Redact secret values and sensitive headers in output",
      "  --timeout <ms>          Request timeout in milliseconds",
      "  -k, --insecure          Allow insecure/self-signed TLS certificates",
      "  --debug                 Print request/response headers and diagnostics",
      "  -h, --help              Show help",
    ].join("\n");
  }

  return [
    "Tupã HTTP CLI (tupa) — Standalone HTTP & API collection runner",
    "",
    "Usage:",
    "  tupa run [target] [options]",
    "  tupa curl [options] <curl-command...>",
    "",
    "Commands:",
    "  run      Run a collection, folder, request, or all collections (--all)",
    "  curl     Parse and execute a cURL command directly",
    "",
    "Global Options:",
    "  -h, --help      Show help (use `tupa run --help` or `tupa curl --help` for details)",
    "  -v, --version   Show version",
    "",
    "Exit Codes:",
    "  0  All executed requests and assertions passed",
    "  1  One or more requests failed or an assertion failed",
    "  2  Invalid CLI arguments, missing target/env/file, or configuration error",
  ].join("\n");
}

function splitFlagToken(token: string): { flag: string; inlineValue?: string } {
  if (token.startsWith("--")) {
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      return {
        flag: token.slice(0, eqIdx),
        inlineValue: token.slice(eqIdx + 1),
      };
    }
  }
  return { flag: token };
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new CliArgError(`Invalid value for ${flagName}: "${raw}". Expected a positive integer.`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CliArgError(`Invalid value for ${flagName}: "${raw}". Expected an integer >= 1.`);
  }
  return value;
}

function parseNonNegativeInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new CliArgError(
      `Invalid value for ${flagName}: "${raw}". Expected a non-negative integer.`,
    );
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CliArgError(
      `Invalid value for ${flagName}: "${raw}". Expected an integer >= 0.`,
    );
  }
  return value;
}

function parseVarOverride(raw: string): VarOverride {
  const eqIdx = raw.indexOf("=");
  if (eqIdx === -1) {
    throw new CliArgError(`Invalid --var value "${raw}". Expected format: key=value.`);
  }
  const key = raw.slice(0, eqIdx).trim();
  const value = raw.slice(eqIdx + 1);
  if (!key) {
    throw new CliArgError(`Invalid --var value "${raw}". Variable key cannot be empty.`);
  }
  return { key, value };
}

function parseReportFormats(raw: string, target: ReportFormat[]): void {
  const parts = raw
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0);

  if (parts.length === 0) {
    throw new CliArgError(
      `Invalid --report value "${raw}". Expected one or more of: ${VALID_REPORT_FORMATS.join(", ")}.`,
    );
  }

  for (const part of parts) {
    if (!VALID_REPORT_FORMATS.includes(part as ReportFormat)) {
      throw new CliArgError(
        `Unsupported report format "${part}". Supported formats: ${VALID_REPORT_FORMATS.join(", ")}.`,
      );
    }
    const fmt = part as ReportFormat;
    if (!target.includes(fmt)) {
      target.push(fmt);
    }
  }
}

function parseSkipItems(raw: string, target: string[]): void {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new CliArgError(`Invalid --skip value "${raw}". Expected a request or folder name/ID.`);
  }
  for (const part of parts) {
    if (!target.includes(part)) {
      target.push(part);
    }
  }
}

function posixSingleQuote(token: string): string {
  return `'${token.replace(/'/g, "'\\''")}'`;
}

/**
 * Reconstructs a shell-safe cURL command string from raw CLI tokens.
 * - A single token (e.g. `"curl -X GET https://..."` or `"https://..."`) is preserved as-is so
 *   `parseCurlCommand` can tokenize embedded flags/quotes directly.
 * - Multiple tokens (already split by the user's shell) are POSIX single-quoted so spaces and
 *   special characters inside headers/bodies survive tokenization verbatim.
 */
export function buildCurlCommandFromArgs(curlArgs: readonly string[]): string {
  if (curlArgs.length === 0) {
    return "";
  }
  if (curlArgs.length === 1) {
    return curlArgs[0] ?? "";
  }
  return curlArgs.map(posixSingleQuote).join(" ");
}

function parseCurlArgs(
  tokens: readonly string[],
  shared: {
    dir?: string;
    env?: string;
    vars: VarOverride[];
    redactSecrets?: boolean;
    timeoutMs?: number;
    insecure: boolean;
    debug: boolean;
  },
): ParsedCliArgs {
  const curlArgs: string[] = [];
  let passthroughOnly = false;

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i] ?? "";

    if (passthroughOnly) {
      curlArgs.push(raw);
      continue;
    }

    if (raw === "--") {
      passthroughOnly = true;
      continue;
    }

    const { flag, inlineValue } = splitFlagToken(raw);
    const consumeValue = (flagName: string): string => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }
      i++;
      const next = tokens[i];
      if (next === undefined) {
        throw new CliArgError(`Missing value for ${flagName}.`);
      }
      return next;
    };

    if ((flag === "-h" || flag === "--help") && curlArgs.length === 0 && inlineValue === undefined) {
      return { command: "help", topic: "curl" };
    }

    switch (flag) {
      case "--dir": {
        const val = consumeValue("--dir").trim();
        if (!val) throw new CliArgError("Value for --dir cannot be empty.");
        shared.dir = val;
        break;
      }
      case "--env": {
        const val = consumeValue("--env").trim();
        if (!val) throw new CliArgError("Value for --env cannot be empty.");
        shared.env = val;
        break;
      }
      case "--var": {
        shared.vars.push(parseVarOverride(consumeValue("--var")));
        break;
      }
      case "--timeout": {
        shared.timeoutMs = parseNonNegativeInt(consumeValue("--timeout"), "--timeout");
        break;
      }
      case "--redact-secrets": {
        shared.redactSecrets = true;
        break;
      }
      case "--no-redact-secrets": {
        shared.redactSecrets = false;
        break;
      }
      case "--debug": {
        shared.debug = true;
        break;
      }
      case "-k":
      case "--insecure": {
        shared.insecure = true;
        break;
      }
      default: {
        curlArgs.push(raw);
        break;
      }
    }
  }

  const curlCommand = buildCurlCommandFromArgs(curlArgs).trim();
  if (!curlCommand) {
    throw new CliArgError('Missing cURL command for "curl". Example: tupa curl https://example.com');
  }

  return {
    command: "curl",
    curlArgs,
    curlCommand,
    ...(shared.dir !== undefined ? { dir: shared.dir } : {}),
    ...(shared.env !== undefined ? { env: shared.env } : {}),
    vars: shared.vars,
    ...(shared.redactSecrets !== undefined ? { redactSecrets: shared.redactSecrets } : {}),
    ...(shared.timeoutMs !== undefined ? { timeoutMs: shared.timeoutMs } : {}),
    insecure: shared.insecure,
    debug: shared.debug,
  };
}

function parseRunArgs(
  tokens: readonly string[],
  shared: {
    dir?: string;
    env?: string;
    vars: VarOverride[];
    redactSecrets?: boolean;
    timeoutMs?: number;
    insecure: boolean;
    debug: boolean;
  },
): ParsedCliArgs {
  let target: string | undefined;
  let all = false;
  let dataFile: string | undefined;
  let iterations = 1;
  let mode: "sequential" | "parallel" = "sequential";
  let concurrency = 1;
  let delayMs = 0;
  const skip: string[] = [];
  let stopOnFail = false;
  const reports: ReportFormat[] = [];
  let reportDir = DEFAULT_REPORT_DIR;
  let positionalOnly = false;

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i] ?? "";

    if (!positionalOnly && raw === "--") {
      positionalOnly = true;
      continue;
    }

    if (positionalOnly || !raw.startsWith("-") || raw === "-") {
      if (target !== undefined) {
        throw new CliArgError(
          `Unexpected extra positional argument "${raw}". Only one target is supported.`,
        );
      }
      target = raw;
      continue;
    }

    const { flag, inlineValue } = splitFlagToken(raw);
    const consumeValue = (flagName: string): string => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }
      i++;
      const next = tokens[i];
      if (next === undefined) {
        throw new CliArgError(`Missing value for ${flagName}.`);
      }
      return next;
    };

    switch (flag) {
      case "-h":
      case "--help":
        return { command: "help", topic: "run" };
      case "-v":
      case "--version":
        return { command: "version" };
      case "--all":
        all = true;
        break;
      case "--dir": {
        const val = consumeValue("--dir").trim();
        if (!val) throw new CliArgError("Value for --dir cannot be empty.");
        shared.dir = val;
        break;
      }
      case "--env": {
        const val = consumeValue("--env").trim();
        if (!val) throw new CliArgError("Value for --env cannot be empty.");
        shared.env = val;
        break;
      }
      case "--var": {
        shared.vars.push(parseVarOverride(consumeValue("--var")));
        break;
      }
      case "--data": {
        const val = consumeValue("--data").trim();
        if (!val) throw new CliArgError("Value for --data cannot be empty.");
        dataFile = val;
        break;
      }
      case "--iterations": {
        iterations = parsePositiveInt(consumeValue("--iterations"), "--iterations");
        break;
      }
      case "--concurrent": {
        concurrency = parsePositiveInt(consumeValue("--concurrent"), "--concurrent");
        mode = "parallel";
        break;
      }
      case "--parallel": {
        mode = "parallel";
        if (inlineValue !== undefined) {
          concurrency = parsePositiveInt(inlineValue, "--parallel");
        } else {
          const next = tokens[i + 1];
          if (next !== undefined && /^\d+$/.test(next.trim())) {
            i++;
            concurrency = parsePositiveInt(next, "--parallel");
          } else if (concurrency < 2) {
            concurrency = DEFAULT_PARALLEL_CONCURRENCY;
          }
        }
        break;
      }
      case "--delay": {
        delayMs = parseNonNegativeInt(consumeValue("--delay"), "--delay");
        break;
      }
      case "--skip": {
        parseSkipItems(consumeValue("--skip"), skip);
        break;
      }
      case "--stop-on-fail": {
        stopOnFail = true;
        break;
      }
      case "--report": {
        parseReportFormats(consumeValue("--report"), reports);
        break;
      }
      case "--report-dir": {
        const val = consumeValue("--report-dir").trim();
        if (!val) throw new CliArgError("Value for --report-dir cannot be empty.");
        reportDir = val;
        break;
      }
      case "--redact-secrets": {
        shared.redactSecrets = true;
        break;
      }
      case "--no-redact-secrets": {
        shared.redactSecrets = false;
        break;
      }
      case "--timeout": {
        shared.timeoutMs = parseNonNegativeInt(consumeValue("--timeout"), "--timeout");
        break;
      }
      case "-k":
      case "--insecure": {
        shared.insecure = true;
        break;
      }
      case "--debug": {
        shared.debug = true;
        break;
      }
      default:
        throw new CliArgError(`Unknown option: ${flag}`);
    }
  }

  if (all && target !== undefined) {
    throw new CliArgError('Cannot specify both a target and "--all".');
  }
  if (!all && target === undefined) {
    throw new CliArgError(
      'Missing target for "run". Specify a collection/folder/request or pass --all.',
    );
  }

  return {
    command: "run",
    ...(target !== undefined ? { target } : {}),
    all,
    ...(shared.dir !== undefined ? { dir: shared.dir } : {}),
    ...(shared.env !== undefined ? { env: shared.env } : {}),
    vars: shared.vars,
    ...(dataFile !== undefined ? { dataFile } : {}),
    iterations,
    mode,
    concurrency: mode === "parallel" ? Math.max(1, concurrency) : 1,
    delayMs,
    skip,
    stopOnFail,
    reports,
    reportDir,
    ...(shared.redactSecrets !== undefined ? { redactSecrets: shared.redactSecrets } : {}),
    ...(shared.timeoutMs !== undefined ? { timeoutMs: shared.timeoutMs } : {}),
    insecure: shared.insecure,
    debug: shared.debug,
  };
}

/**
 * Parses raw CLI arguments (without node/script prefix, i.e. `process.argv.slice(2)`).
 * Throws `CliArgError` (exitCode = 2) on invalid commands, flags, or values.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  if (argv.length === 0) {
    throw new CliArgError('Missing command. Use "tupa run <target>" or "tupa curl <args...>".');
  }

  const shared: {
    dir?: string;
    env?: string;
    vars: VarOverride[];
    redactSecrets?: boolean;
    timeoutMs?: number;
    insecure: boolean;
    debug: boolean;
  } = {
    vars: [],
    insecure: false,
    debug: false,
  };

  let i = 0;
  while (i < argv.length) {
    const raw = argv[i] ?? "";
    const { flag, inlineValue } = splitFlagToken(raw);

    if (flag === "-h" || flag === "--help") {
      return { command: "help" };
    }
    if (flag === "-v" || flag === "--version") {
      return { command: "version" };
    }

    // Support leading global flags before subcommand
    if (raw.startsWith("-")) {
      const consumeValue = (flagName: string): string => {
        if (inlineValue !== undefined) {
          return inlineValue;
        }
        i++;
        const next = argv[i];
        if (next === undefined) {
          throw new CliArgError(`Missing value for ${flagName}.`);
        }
        return next;
      };

      switch (flag) {
        case "--dir": {
          const val = consumeValue("--dir").trim();
          if (!val) throw new CliArgError("Value for --dir cannot be empty.");
          shared.dir = val;
          i++;
          continue;
        }
        case "--env": {
          const val = consumeValue("--env").trim();
          if (!val) throw new CliArgError("Value for --env cannot be empty.");
          shared.env = val;
          i++;
          continue;
        }
        case "--var": {
          shared.vars.push(parseVarOverride(consumeValue("--var")));
          i++;
          continue;
        }
        case "--timeout": {
          shared.timeoutMs = parseNonNegativeInt(consumeValue("--timeout"), "--timeout");
          i++;
          continue;
        }
        case "--redact-secrets": {
          shared.redactSecrets = true;
          i++;
          continue;
        }
        case "--no-redact-secrets": {
          shared.redactSecrets = false;
          i++;
          continue;
        }
        case "-k":
        case "--insecure": {
          shared.insecure = true;
          i++;
          continue;
        }
        case "--debug": {
          shared.debug = true;
          i++;
          continue;
        }
        default:
          throw new CliArgError(`Unknown option: ${flag}`);
      }
    }

    const rest = argv.slice(i + 1);
    if (raw === "help") {
      const topic = rest[0] === "run" || rest[0] === "curl" ? rest[0] : undefined;
      return { command: "help", ...(topic ? { topic } : {}) };
    }
    if (raw === "run") {
      return parseRunArgs(rest, shared);
    }
    if (raw === "curl") {
      return parseCurlArgs(rest, shared);
    }

    throw new CliArgError(`Unknown command "${raw}". Expected "run" or "curl".`);
  }

  throw new CliArgError('Missing command. Use "tupa run <target>" or "tupa curl <args...>".');
}
