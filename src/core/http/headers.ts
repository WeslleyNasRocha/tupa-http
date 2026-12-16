import {
  createKeyValueItem,
  type InheritedHeaderPreview,
  type KeyValueItem,
  type RequestBody,
} from "../../shared/models";

export interface HeaderPair {
  name: string;
  value: string;
}

export interface HeaderLayer {
  source: string;
  headers: HeaderPair[];
}

/**
 * Merges header layers from lowest to highest precedence (e.g. Default -> Collection ->
 * Outer Folder -> Inner Folder -> Request -> Auto Content-Type -> Auth).
 *
 * Case-insensitive override across layers while preserving original header casing
 * and preserving duplicate headers explicitly defined within the same layer.
 */
export function mergeHeaderLayers(layers: HeaderLayer[]): HeaderPair[] {
  const result: HeaderPair[] = [];

  for (const layer of layers) {
    // Group incoming layer headers by lowercase name to support multi-header same-layer definitions
    const layerGroups = new Map<string, HeaderPair[]>();
    for (const h of layer.headers) {
      const trimmedName = h.name.trim();
      if (!trimmedName) continue;
      const key = trimmedName.toLowerCase();
      const list = layerGroups.get(key) ?? [];
      list.push({ name: trimmedName, value: h.value });
      layerGroups.set(key, list);
    }

    for (const [lowerKey, entries] of layerGroups.entries()) {
      // Remove any existing headers from lower-precedence layers with the same lowercase name
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i]?.name.toLowerCase() === lowerKey) {
          result.splice(i, 1);
        }
      }
      for (const entry of entries) {
        result.push(entry);
      }
    }
  }

  return result;
}

/**
 * Determines the automatic `Content-Type` header for a request body when `autoContentType`
 * is enabled and no explicit `Content-Type` header has been provided by user/ancestors.
 */
export function getAutoContentType(
  body: RequestBody,
  multipartBoundary?: string,
): string | undefined {
  switch (body.type) {
    case "none":
      return undefined;
    case "json":
    case "graphql":
      return "application/json";
    case "xml":
      return "application/xml";
    case "text":
      return "text/plain";
    case "formUrlEncoded":
      return "application/x-www-form-urlencoded";
    case "multipart":
      return multipartBoundary
        ? `multipart/form-data; boundary=${multipartBoundary}`
        : "multipart/form-data";
    case "binary":
      return inferMimeFromFileName(body.fileName ?? body.filePath);
  }
}

export function hasExplicitHeader(
  headers: ReadonlyArray<{ name: string }>,
  targetName: string,
): boolean {
  const lower = targetName.toLowerCase();
  return headers.some((h) => h.name.trim().toLowerCase() === lower);
}

export function inferMimeFromFileName(fileName?: string): string {
  if (!fileName) return "application/octet-stream";
  const ext = fileName.toLowerCase().split(".").pop();
  switch (ext) {
    case "json":
      return "application/json";
    case "xml":
      return "application/xml";
    case "txt":
    case "log":
      return "text/plain";
    case "html":
    case "htm":
      return "text/html";
    case "css":
      return "text/css";
    case "js":
    case "mjs":
      return "application/javascript";
    case "csv":
      return "text/csv";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "pdf":
      return "application/pdf";
    case "zip":
      return "application/zip";
    case "gz":
      return "application/gzip";
    default:
      return "application/octet-stream";
  }
}

/**
 * Formats structured header rows into Bulk/Raw text (`Header: Value`).
 * Disabled rows are prefixed with `// ` so they round-trip without loss.
 */
export function formatBulkHeaders(headers: KeyValueItem[]): string {
  return headers
    .filter((h) => h.name.trim() !== "" || h.value !== "")
    .map((h) => {
      const line = `${h.name}: ${h.value}`;
      return h.enabled ? line : `// ${line}`;
    })
    .join("\n");
}

/**
 * Parses Bulk/Raw header text back into structured `KeyValueItem[]`.
 * Lines starting with `//` or `#` are parsed as disabled headers when they contain `:`.
 */
export function parseBulkHeaders(raw: string): KeyValueItem[] {
  const lines = raw.split(/\r?\n/);
  const items: KeyValueItem[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let enabled = true;
    let content = trimmed;

    if (content.startsWith("//")) {
      enabled = false;
      content = content.slice(2).trim();
    } else if (content.startsWith("#")) {
      enabled = false;
      content = content.slice(1).trim();
    }

    const colonIdx = content.indexOf(":");
    if (colonIdx === -1) {
      continue;
    }

    const name = content.slice(0, colonIdx).trim();
    const value = content.slice(colonIdx + 1).trim();
    if (!name) continue;

    items.push(createKeyValueItem(name, value, enabled));
  }

  return items;
}

/**
 * Computes the read-only preview of inherited + default headers for the Request Headers tab,
 * marking each row as `overridden: true` if a request header defines the same name (case-insensitively).
 */
export function computeInheritedHeadersPreview(
  defaultHeaders: ReadonlyArray<HeaderPair>,
  ancestorLayers: HeaderLayer[],
  requestHeaders: ReadonlyArray<KeyValueItem>,
): InheritedHeaderPreview[] {
  const activeRequestNames = new Set(
    requestHeaders
      .filter((h) => h.enabled && h.name.trim() !== "")
      .map((h) => h.name.trim().toLowerCase()),
  );

  // Track winner per lowercase key across Default -> Collection -> Folders
  const byKey = new Map<string, { name: string; value: string; source: string }>();

  for (const dh of defaultHeaders) {
    const name = dh.name.trim();
    if (!name) continue;
    byKey.set(name.toLowerCase(), { name, value: dh.value, source: "Default" });
  }

  for (const layer of ancestorLayers) {
    for (const h of layer.headers) {
      const name = h.name.trim();
      if (!name) continue;
      byKey.set(name.toLowerCase(), { name, value: h.value, source: layer.source });
    }
  }

  return Array.from(byKey.values()).map((item) => ({
    ...item,
    overridden: activeRequestNames.has(item.name.toLowerCase()),
  }));
}
