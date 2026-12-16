export interface QueryEvalResult {
  found: boolean;
  value: unknown;
}

interface QuerySegment {
  kind: "prop" | "index" | "wildcard" | "predicate";
  key?: string;
  index?: number;
  predKey?: string;
  predVal?: string;
}

function tokenizeQueryPath(expression: string): QuerySegment[] {
  const trimmed = expression.trim();
  if (!trimmed || trimmed === "$") return [];

  let normalized = trimmed;
  if (normalized.startsWith("$.")) {
    normalized = normalized.slice(2);
  } else if (normalized.startsWith("$[")) {
    normalized = normalized.slice(1);
  } else if (normalized.startsWith("$")) {
    normalized = normalized.slice(1);
  }

  const segments: QuerySegment[] = [];
  let i = 0;
  const len = normalized.length;

  while (i < len) {
    const ch = normalized[i] ?? "";
    if (ch === ".") {
      i++;
      continue;
    }

    if (ch === "[") {
      i++;
      let inner = "";
      let inQuote: "'" | '"' | null = null;
      while (i < len) {
        const c = normalized[i] ?? "";
        if (inQuote) {
          if (c === "\\" && i + 1 < len) {
            inner += normalized[i + 1] ?? "";
            i += 2;
            continue;
          }
          if (c === inQuote) {
            inQuote = null;
          }
          inner += c;
          i++;
          continue;
        }
        if (c === "'" || c === '"') {
          inQuote = c;
          inner += c;
          i++;
          continue;
        }
        if (c === "]") {
          i++;
          break;
        }
        inner += c;
        i++;
      }

      const trimmedInner = inner.trim();
      if (trimmedInner === "*") {
        segments.push({ kind: "wildcard" });
      } else if (/^-?\d+$/.test(trimmedInner)) {
        segments.push({ kind: "index", index: Number.parseInt(trimmedInner, 10) });
      } else if (
        (trimmedInner.startsWith("'") && trimmedInner.endsWith("'")) ||
        (trimmedInner.startsWith('"') && trimmedInner.endsWith('"'))
      ) {
        segments.push({ kind: "prop", key: trimmedInner.slice(1, -1) });
      } else if (trimmedInner.includes("=")) {
        const eqIdx = trimmedInner.indexOf("=");
        const predKey = trimmedInner
          .slice(0, eqIdx)
          .trim()
          .replace(/^\?\(@\./, "")
          .replace(/^@\./, "")
          .replace(/^['"]|['"]$/g, "");
        const predVal = trimmedInner
          .slice(eqIdx + 1)
          .trim()
          .replace(/\)$/, "")
          .replace(/^['"]|['"]$/g, "");
        segments.push({ kind: "predicate", predKey, predVal });
      } else {
        segments.push({ kind: "prop", key: trimmedInner });
      }
      continue;
    }

    // Bare property segment up to `.` or `[`
    let prop = "";
    while (i < len && normalized[i] !== "." && normalized[i] !== "[") {
      prop += normalized[i] ?? "";
      i++;
    }
    if (prop) {
      segments.push({ kind: "prop", key: prop });
    }
  }

  return segments;
}

/**
 * Evaluates a dot/bracket JSONPath expression against parsed JSON or XML-to-JSON data.
 * Supports: `$.user.id`, `items[0].name`, `items[-1].id`, `items[*].status`,
 * `items[role=admin].email`, and quoted keys like `['x-id']` or `['@attr']`.
 */
export function evaluateJsonQuery(root: unknown, expression: string): QueryEvalResult {
  const trimmed = expression.trim();
  if (!trimmed || trimmed === "$") {
    return { found: root !== undefined, value: root };
  }

  const segments = tokenizeQueryPath(trimmed);
  let current: unknown[] = [root];
  let isProjection = false;

  for (const seg of segments) {
    const next: unknown[] = [];

    if (seg.kind === "wildcard") {
      isProjection = true;
      for (const item of current) {
        if (Array.isArray(item)) {
          next.push(...item);
        } else if (item && typeof item === "object") {
          next.push(...Object.values(item as Record<string, unknown>));
        }
      }
    } else if (seg.kind === "index") {
      const idx = seg.index ?? 0;
      for (const item of current) {
        if (Array.isArray(item)) {
          const resolved = idx < 0 ? item.length + idx : idx;
          if (resolved >= 0 && resolved < item.length) {
            next.push(item[resolved]);
          }
        }
      }
    } else if (seg.kind === "predicate") {
      isProjection = true;
      const pk = seg.predKey ?? "";
      const pv = seg.predVal ?? "";
      for (const item of current) {
        if (Array.isArray(item)) {
          for (const elem of item) {
            if (elem && typeof elem === "object") {
              const rec = elem as Record<string, unknown>;
              if (pk in rec && String(rec[pk]) === pv) {
                next.push(elem);
              }
            }
          }
        }
      }
    } else if (seg.kind === "prop") {
      const key = seg.key ?? "";
      for (const item of current) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          if (Object.prototype.hasOwnProperty.call(rec, key)) {
            next.push(rec[key]);
          }
        }
      }
    }

    current = next;
    if (current.length === 0) {
      return { found: false, value: undefined };
    }
  }

  if (isProjection) {
    return {
      found: true,
      value: current.length === 1 && segments.some((s) => s.kind === "predicate") && !segments.some((s) => s.kind === "wildcard")
        ? current[0]
        : current,
    };
  }

  return { found: true, value: current[0] };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function parseXmlAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_:@][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(attrStr)) !== null) {
    const name = m[1];
    const val = decodeXmlEntities(m[2] ?? m[3] ?? "");
    if (name) {
      attrs[`@${name}`] = val;
    }
  }
  return attrs;
}

interface XmlStackNode {
  tag: string;
  attrs: Record<string, string>;
  children: Record<string, unknown>;
  textParts: string[];
}

function finalizeXmlNode(node: XmlStackNode): unknown {
  const hasAttrs = Object.keys(node.attrs).length > 0;
  const hasChildren = Object.keys(node.children).length > 0;
  const text = node.textParts.join("").trim();

  if (!hasAttrs && !hasChildren) {
    return text;
  }

  const obj: Record<string, unknown> = { ...node.attrs, ...node.children };
  if (text.length > 0) {
    obj["#text"] = text;
  }
  return obj;
}

function appendChild(parent: Record<string, unknown>, tag: string, value: unknown): void {
  if (Object.prototype.hasOwnProperty.call(parent, tag)) {
    const existing = parent[tag];
    if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      parent[tag] = [existing, value];
    }
  } else {
    parent[tag] = value;
  }
}

/**
 * Deterministic zero-dependency XML-to-JSON parser preserving attributes as `@attrName`,
 * text content, CDATA sections, and repeated sibling tags as arrays.
 */
export function parseXmlToJson(xml: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const stack: XmlStackNode[] = [];
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      const tail = decodeXmlEntities(xml.slice(i));
      const top = stack[stack.length - 1];
      if (top && tail.trim()) top.textParts.push(tail);
      break;
    }

    if (lt > i) {
      const text = decodeXmlEntities(xml.slice(i, lt));
      const top = stack[stack.length - 1];
      if (top && text.trim()) {
        top.textParts.push(text);
      }
    }

    // Comment <!-- ... -->
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const cdata = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      const top = stack[stack.length - 1];
      if (top) top.textParts.push(cdata);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Processing instruction <?...?> or DOCTYPE <!...>
    if (xml.startsWith("<?", lt) || xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    const gt = xml.indexOf(">", lt + 1);
    if (gt === -1) break;

    const tagContent = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    // Closing tag </tag>
    if (tagContent.startsWith("/")) {
      const closed = stack.pop();
      if (!closed) continue;
      const value = finalizeXmlNode(closed);
      const parent = stack[stack.length - 1];
      if (parent) {
        appendChild(parent.children, closed.tag, value);
      } else {
        appendChild(root, closed.tag, value);
      }
      continue;
    }

    const selfClosing = tagContent.endsWith("/");
    const cleanContent = selfClosing ? tagContent.slice(0, -1).trim() : tagContent;
    const spaceIdx = cleanContent.search(/\s/);
    const tagName = spaceIdx === -1 ? cleanContent : cleanContent.slice(0, spaceIdx);
    const attrStr = spaceIdx === -1 ? "" : cleanContent.slice(spaceIdx + 1);

    if (!tagName) continue;

    const node: XmlStackNode = {
      tag: tagName,
      attrs: parseXmlAttributes(attrStr),
      children: {},
      textParts: [],
    };

    if (selfClosing) {
      const value = finalizeXmlNode(node);
      const parent = stack[stack.length - 1];
      if (parent) {
        appendChild(parent.children, node.tag, value);
      } else {
        appendChild(root, node.tag, value);
      }
    } else {
      stack.push(node);
    }
  }

  return root;
}
