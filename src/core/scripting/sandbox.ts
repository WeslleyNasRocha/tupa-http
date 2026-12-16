import * as nodeAssert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vm from "node:vm";
import {
  createKeyValueItem,
  generateId,
  type AssertionResult,
  type ExecutionResult,
  type HttpRequest,
  type HttpResponse,
  type ScriptLogEntry,
  type StoredCookie,
  type VariableScope,
} from "../../shared/models";
import type { CookieJar } from "../cookies";
import { createExpect } from "./expect";

export interface ScriptEnvBridge {
  activeName: string;
  get: (name: string) => string | undefined;
  set: (name: string, value: unknown, scope?: VariableScope) => void;
  unset: (name: string, scope?: VariableScope) => void;
  interpolate: (template: string) => string;
}

export interface RunScriptOptions {
  code: string;
  phase: "pre" | "post";
  request: HttpRequest;
  response?: HttpResponse;
  rawBodyBuffer?: Buffer;
  env: ScriptEnvBridge;
  cookieJar?: CookieJar;
  workspaceRoot?: string;
  timeoutMs?: number;
  onRunRequest?: (requestIdOrName: string) => Promise<ExecutionResult>;
  onRetryRequest?: () => Promise<ExecutionResult | undefined>;
}

export interface RunScriptOutput {
  tests: AssertionResult[];
  logs: ScriptLogEntry[];
  skipRequested: boolean;
  skippedRequestIds: string[];
  retryRequested: boolean;
  visualization?: {
    htmlTemplate: string;
    data: unknown;
  };
  error?: {
    message: string;
    timedOut: boolean;
  };
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.message;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export async function runSandboxedScript(
  options: RunScriptOptions,
): Promise<RunScriptOutput> {
  const code = options.code.trim();
  const tests: AssertionResult[] = [];
  const logs: ScriptLogEntry[] = [];
  const skippedRequestIds: string[] = [];
  let skipRequested = false;
  let retryRequested = false;
  let visualization: { htmlTemplate: string; data: unknown } | undefined;

  if (!code) {
    return { tests, logs, skipRequested, skippedRequestIds, retryRequested };
  }

  const timeoutMs = options.timeoutMs ?? 30_000;
  const req = options.request;

  const pushLog = (level: ScriptLogEntry["level"], args: unknown[]): void => {
    logs.push({
      timestamp: new Date().toISOString(),
      phase: options.phase,
      level,
      message: args.map(formatLogArg).join(" "),
    });
  };

  // Mutable request bridge
  const requestBridge = {
    get id() {
      return req.id;
    },
    get name() {
      return req.name;
    },
    get method() {
      return req.method;
    },
    set method(v: string) {
      req.method = String(v).toUpperCase();
    },
    get url() {
      return req.url;
    },
    set url(v: string) {
      req.url = String(v);
    },
    getHeader(name: string): string | undefined {
      const lower = name.toLowerCase();
      return req.headers.find((h) => h.enabled && h.name.toLowerCase() === lower)?.value;
    },
    setHeader(name: string, value: string): void {
      const lower = name.toLowerCase();
      const existing = req.headers.find((h) => h.name.toLowerCase() === lower);
      if (existing) {
        existing.value = String(value);
        existing.enabled = true;
      } else {
        req.headers.push(createKeyValueItem(name, String(value), true));
      }
    },
    removeHeader(name: string): void {
      const lower = name.toLowerCase();
      req.headers = req.headers.filter((h) => h.name.toLowerCase() !== lower);
    },
    getParam(name: string): string | undefined {
      return req.queryParams.find((p) => p.enabled && p.name === name)?.value;
    },
    setParam(name: string, value: string): void {
      const existing = req.queryParams.find((p) => p.name === name);
      if (existing) {
        existing.value = String(value);
        existing.enabled = true;
      } else {
        req.queryParams.push(createKeyValueItem(name, String(value), true));
      }
    },
    removeParam(name: string): void {
      req.queryParams = req.queryParams.filter((p) => p.name !== name);
    },
    get body(): unknown {
      if (req.body.type === "json" || req.body.type === "xml" || req.body.type === "text") {
        return req.body.content;
      }
      return req.body;
    },
    setBody(data: unknown): void {
      if (data === null || data === undefined) {
        req.body = { type: "none" };
      } else if (typeof data === "string") {
        req.body =
          req.body.type === "xml"
            ? { type: "xml", content: data }
            : req.body.type === "json"
              ? { type: "json", content: data }
              : { type: "text", content: data };
      } else {
        req.body = { type: "json", content: JSON.stringify(data, null, 2) };
      }
    },
  };

  // Post-response bridge
  const fullText =
    options.rawBodyBuffer !== undefined
      ? options.rawBodyBuffer.toString("utf8")
      : (options.response?.bodyText ?? "");

  let parsedJsonCache: { done: boolean; value: unknown } = { done: false, value: undefined };
  const responseBridge = options.response
    ? {
        status: options.response.status,
        statusText: options.response.statusText,
        timeMs: options.response.timing.totalMs,
        sizeBytes: options.response.bodySizeBytes,
        headers: options.response.headers.map((h) => ({ ...h })),
        getHeader(name: string): string | undefined {
          const lower = name.toLowerCase();
          return options.response!.headers.find((h) => h.name.toLowerCase() === lower)?.value;
        },
        cookies: options.response.cookies.map((c) => ({ ...c })),
        getCookie(name: string): string | undefined {
          return options.response!.cookies.find((c) => c.name === name)?.value;
        },
        get text(): string {
          return fullText;
        },
        get json(): unknown {
          if (!parsedJsonCache.done) {
            parsedJsonCache.done = true;
            try {
              parsedJsonCache.value = JSON.parse(fullText);
            } catch {
              parsedJsonCache.value = undefined;
            }
          }
          return parsedJsonCache.value;
        },
        get buffer(): Uint8Array {
          return options.rawBodyBuffer
            ? new Uint8Array(options.rawBodyBuffer)
            : new TextEncoder().encode(fullText);
        },
      }
    : undefined;

  // Cookie jar bridge
  const cookiesBridge = {
    async getAll(url?: string): Promise<StoredCookie[]> {
      if (!options.cookieJar) return [];
      return url ? options.cookieJar.getMatchingCookies(url) : options.cookieJar.getAll();
    },
    async set(url: string, name: string, value: string): Promise<void> {
      options.cookieJar?.setCookie(url, name, String(value));
    },
    async clear(url?: string, name?: string): Promise<void> {
      if (!options.cookieJar) return;
      if (url) {
        options.cookieJar.clearCookiesForUrl(url, name);
      } else {
        options.cookieJar.clearAll();
      }
    },
  };

  // Pending async test promises
  const pendingTestPromises: Array<Promise<void>> = [];

  const tupaApi = {
    request: requestBridge,
    response: responseBridge,
    env: options.env,
    cookies: cookiesBridge,
    log: (...args: unknown[]) => pushLog("log", args),
    test(name: string, fnOrBoolean: boolean | (() => void | Promise<void>)): void {
      const testId = generateId();
      if (typeof fnOrBoolean === "boolean") {
        tests.push({
          id: testId,
          source: "script",
          label: name,
          passed: fnOrBoolean,
          ...(fnOrBoolean ? {} : { errorMessage: "Assertion evaluated to false" }),
        });
        return;
      }

      if (typeof fnOrBoolean === "function") {
        const entry: AssertionResult = {
          id: testId,
          source: "script",
          label: name,
          passed: true,
        };
        tests.push(entry);
        try {
          const maybePromise = fnOrBoolean();
          if (
            maybePromise &&
            typeof (maybePromise as Promise<void>).then === "function"
          ) {
            const wrapped = (maybePromise as Promise<void>).catch((err: unknown) => {
              entry.passed = false;
              entry.errorMessage = err instanceof Error ? err.message : String(err);
            });
            pendingTestPromises.push(wrapped);
          }
        } catch (err) {
          entry.passed = false;
          entry.errorMessage = err instanceof Error ? err.message : String(err);
        }
      }
    },
    delay(ms: number): Promise<void> {
      const clamped = Math.max(0, Math.min(ms, timeoutMs));
      return new Promise((resolve) => setTimeout(resolve, clamped));
    },
    async runRequest(requestIdOrName: string): Promise<ExecutionResult> {
      if (!options.onRunRequest) {
        throw new Error("tupa.runRequest() is not available in this execution context.");
      }
      return options.onRunRequest(requestIdOrName);
    },
    async retryRequest(): Promise<ExecutionResult | undefined> {
      retryRequested = true;
      if (options.onRetryRequest) {
        return options.onRetryRequest();
      }
      return undefined;
    },
    skipRequest(requestId?: string): void {
      if (requestId) {
        skippedRequestIds.push(requestId);
      } else {
        skipRequested = true;
      }
    },
    async readFile(
      filePath: string,
      encoding: BufferEncoding = "utf8",
    ): Promise<string> {
      const resolved =
        path.isAbsolute(filePath) || !options.workspaceRoot
          ? filePath
          : path.resolve(options.workspaceRoot, filePath);
      return fs.readFile(resolved, { encoding });
    },
    visualize(htmlTemplate: string, data?: unknown): void {
      visualization = {
        htmlTemplate: String(htmlTemplate),
        data: data ?? null,
      };
    },
  };

  const sandboxConsole = {
    log: (...args: unknown[]) => pushLog("log", args),
    info: (...args: unknown[]) => pushLog("info", args),
    warn: (...args: unknown[]) => pushLog("warn", args),
    error: (...args: unknown[]) => pushLog("error", args),
  };

  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  const contextObj = {
    tupa: tupaApi,
    expect: createExpect,
    assert: nodeAssert,
    console: sandboxConsole,
    atob: (b64: string) => Buffer.from(String(b64), "base64").toString("binary"),
    btoa: (str: string) => Buffer.from(String(str), "binary").toString("base64"),
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    setTimeout: (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle = setTimeout(() => {
        activeTimers.delete(handle);
        fn(...args);
      }, ms);
      activeTimers.add(handle);
      return handle;
    },
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => {
      activeTimers.delete(handle);
      clearTimeout(handle);
    },
  };

  const vmContext = vm.createContext(contextObj);

  const wrappedSource = `(async () => {\n${code}\n})()`;

  let timerHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const script = new vm.Script(wrappedSource, {
      filename: `tupa-${options.phase}-script.js`,
    });

    const executionPromise = script.runInContext(vmContext, {
      timeout: timeoutMs,
    }) as Promise<unknown>;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timerHandle = setTimeout(() => {
        reject(new Error(`Script execution timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });

    await Promise.race([executionPromise, timeoutPromise]);
    if (pendingTestPromises.length > 0) {
      await Promise.race([Promise.all(pendingTestPromises), timeoutPromise]);
    }

    return {
      tests,
      logs,
      skipRequested,
      skippedRequestIds,
      retryRequested,
      ...(visualization ? { visualization } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut =
      message.includes("Script execution timed out") ||
      (err instanceof Error && err.name === "ERR_SCRIPT_EXECUTION_TIMEOUT");
    pushLog("error", [message]);
    return {
      tests,
      logs,
      skipRequested,
      skippedRequestIds,
      retryRequested,
      ...(visualization ? { visualization } : {}),
      error: { message, timedOut },
    };
  } finally {
    if (timerHandle !== undefined) {
      clearTimeout(timerHandle);
    }
    for (const handle of activeTimers) {
      clearTimeout(handle);
    }
    activeTimers.clear();
  }
}
