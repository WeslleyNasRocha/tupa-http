import type { ExtensionSettings, StandardHttpMethod } from "./models";

export const SCHEMA_VERSION = 1 as const;

export const STANDARD_HTTP_METHODS: readonly StandardHttpMethod[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
] as const;

export const DEFAULT_HEADERS: ReadonlyArray<{ name: string; value: string }> = [
  { name: "Accept", value: "*/*" },
  { name: "User-Agent", value: "TupaHTTP/1.0" },
];

export const DEFAULT_SETTINGS: ExtensionSettings = {
  defaultUrl: "",
  customMethods: [],
  defaultHeaders: [
    { name: "Accept", value: "*/*" },
    { name: "User-Agent", value: "TupaHTTP/1.0" },
  ],
  autoContentType: true,
  httpVersion: "HTTP/1.1",
  followRedirects: true,
  requestTimeoutMs: 0,
  saveRequestOnSend: true,
  deleteWithoutPrompt: false,
  requestLayout: "horizontal",
  editorFontSize: 0,
  editorIndentSize: 2,
  editorVariableHighlight: true,
  testValueColumnWidth: 30,
  responseDisplayLimitMb: 2,
  htmlReportResponseLimitKb: 100,
  localOverridesActive: true,
  sidebarLayout: "standard",
  includeCollectionRunsInHistory: false,
  historyMaxEntries: 200,
  rejectUnauthorized: true,
  loggingLevel: "basic",
};

export const COMMON_HTTP_HEADERS: readonly string[] = [
  "Accept",
  "Accept-Charset",
  "Accept-Encoding",
  "Accept-Language",
  "Authorization",
  "Cache-Control",
  "Connection",
  "Content-Disposition",
  "Content-Encoding",
  "Content-Language",
  "Content-Length",
  "Content-Type",
  "Cookie",
  "Date",
  "ETag",
  "Expect",
  "Forwarded",
  "From",
  "Host",
  "If-Match",
  "If-Modified-Since",
  "If-None-Match",
  "If-Range",
  "If-Unmodified-Since",
  "Origin",
  "Pragma",
  "Range",
  "Referer",
  "TE",
  "User-Agent",
  "X-Api-Key",
  "X-Correlation-Id",
  "X-Forwarded-For",
  "X-Forwarded-Host",
  "X-Forwarded-Proto",
  "X-Requested-With",
  "X-Request-Id",
];

export interface DynamicVariableDescriptor {
  token: string;
  label: string;
  description: string;
}

export const DYNAMIC_VARIABLES_CATALOG: readonly DynamicVariableDescriptor[] = [
  { token: "$uuid", label: "{{$uuid}}", description: "RFC 4122 UUID v4" },
  { token: "$guid", label: "{{$guid}}", description: "Alias for UUID v4" },
  { token: "$timestamp", label: "{{$timestamp}}", description: "Unix timestamp in seconds" },
  { token: "$timestampMs", label: "{{$timestampMs}}", description: "Unix timestamp in milliseconds" },
  { token: "$isoDate", label: "{{$isoDate}}", description: "UTC ISO-8601 date (supports +1d, -2h)" },
  { token: "$date 'YYYY-MM-DD'", label: "{{$date 'YYYY-MM-DD'}}", description: "Formatted UTC date string" },
  { token: "$randomInt", label: "{{$randomInt}}", description: "Random integer (0..1000 or min max)" },
  { token: "$randomString", label: "{{$randomString}}", description: "Random alphanumeric string (default 16 chars)" },
  { token: "$randomEmail", label: "{{$randomEmail}}", description: "Random syntactically valid email" },
  { token: "$randomName", label: "{{$randomName}}", description: "Random full name" },
  { token: "$randomBool", label: "{{$randomBool}}", description: "Random 'true' or 'false'" },
  { token: "$randomEnum 'a' 'b'", label: "{{$randomEnum 'a' 'b'}}", description: "Random choice from values" },
  { token: "$env.", label: "{{$env.VAR}}", description: "OS environment variable value" },
  { token: "$requestName", label: "{{$requestName}}", description: "Current request display name" },
  { token: "$collectionName", label: "{{$collectionName}}", description: "Parent collection display name" },
];

export function getShortMethodLabel(method: string): string {
  const upper = method.toUpperCase();
  if (upper === "DELETE") return "DEL";
  if (upper === "OPTIONS") return "OPT";
  if (upper === "PATCH") return "PTCH";
  if (upper.length <= 4) return upper;
  return upper.slice(0, 4);
}

export function getMethodColorToken(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "var(--vscode-charts-green, #3fb950)";
    case "POST":
      return "var(--vscode-charts-yellow, #e3b341)";
    case "PUT":
      return "var(--vscode-charts-blue, #58a6ff)";
    case "PATCH":
      return "var(--vscode-charts-purple, #bc8cff)";
    case "DELETE":
      return "var(--vscode-charts-red, #ff7b72)";
    case "HEAD":
      return "var(--vscode-charts-green, #56d364)";
    case "OPTIONS":
      return "var(--vscode-descriptionForeground, #8b949e)";
    default:
      return "var(--vscode-charts-lines, #79c0ff)";
  }
}

export const GLOBAL_ENV_ID = "global-env";
export const LOCAL_ENV_ID = "local-env";
export const MAX_REDIRECT_HOPS = 10;
export const MAX_VARIABLE_RECURSION_DEPTH = 10;
