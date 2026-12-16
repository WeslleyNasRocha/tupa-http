export type TypeGenLanguageId =
  | "typescript"
  | "go"
  | "rust"
  | "swift"
  | "kotlin"
  | "dart";

export interface TypeGenLanguage {
  id: TypeGenLanguageId;
  label: string;
  editorLanguageId: string;
  fileExtension: string;
}

export const TYPEGEN_LANGUAGES: readonly TypeGenLanguage[] = [
  {
    id: "typescript",
    label: "TypeScript",
    editorLanguageId: "typescript",
    fileExtension: "ts",
  },
  {
    id: "go",
    label: "Go",
    editorLanguageId: "go",
    fileExtension: "go",
  },
  {
    id: "rust",
    label: "Rust",
    editorLanguageId: "rust",
    fileExtension: "rs",
  },
  {
    id: "swift",
    label: "Swift",
    editorLanguageId: "swift",
    fileExtension: "swift",
  },
  {
    id: "kotlin",
    label: "Kotlin",
    editorLanguageId: "kotlin",
    fileExtension: "kt",
  },
  {
    id: "dart",
    label: "Dart",
    editorLanguageId: "dart",
    fileExtension: "dart",
  },
] as const;

// ---------------------------------------------------------------------------
// Intermediate Type Representation (IR)
// ---------------------------------------------------------------------------

interface InferredField {
  jsonKey: string;
  type: InferredType;
  optional: boolean;
  nullable: boolean;
}

interface ObjectTypeNode {
  kind: "object";
  name: string;
  fields: InferredField[];
}

type InferredType =
  | { kind: "empty" }
  | { kind: "any" }
  | { kind: "null" }
  | { kind: "boolean" }
  | { kind: "integer"; is64Bit: boolean }
  | { kind: "float" }
  | { kind: "string" }
  | { kind: "array"; element: InferredType }
  | ObjectTypeNode
  | { kind: "union"; variants: InferredType[] };

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

// ---------------------------------------------------------------------------
// Inference & Structural Merging
// ---------------------------------------------------------------------------

function inferValue(value: unknown): InferredType {
  if (value === null || value === undefined) {
    return { kind: "null" };
  }
  if (typeof value === "boolean") {
    return { kind: "boolean" };
  }
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return {
        kind: "integer",
        is64Bit: value < INT32_MIN || value > INT32_MAX,
      };
    }
    return { kind: "float" };
  }
  if (typeof value === "string") {
    return { kind: "string" };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { kind: "array", element: { kind: "empty" } };
    }
    let element: InferredType = inferValue(value[0]);
    for (let i = 1; i < value.length; i++) {
      element = mergeTypes(element, inferValue(value[i]));
    }
    return { kind: "array", element };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const fields: InferredField[] = [];
    for (const [key, val] of Object.entries(record)) {
      const inferred = inferValue(val);
      if (inferred.kind === "null") {
        fields.push({
          jsonKey: key,
          type: { kind: "null" },
          optional: false,
          nullable: true,
        });
      } else {
        fields.push({
          jsonKey: key,
          type: inferred,
          optional: false,
          nullable: false,
        });
      }
    }
    return { kind: "object", name: "", fields };
  }
  return { kind: "any" };
}

function mergeObjectNodes(a: ObjectTypeNode, b: ObjectTypeNode): ObjectTypeNode {
  const bMap = new Map<string, InferredField>();
  for (const f of b.fields) {
    bMap.set(f.jsonKey, f);
  }

  const seenKeys = new Set<string>();
  const mergedFields: InferredField[] = [];

  for (const af of a.fields) {
    seenKeys.add(af.jsonKey);
    const bf = bMap.get(af.jsonKey);
    if (!bf) {
      mergedFields.push({
        ...af,
        optional: true,
      });
    } else {
      mergedFields.push(mergeFieldPair(af, bf));
    }
  }

  for (const bf of b.fields) {
    if (!seenKeys.has(bf.jsonKey)) {
      mergedFields.push({
        ...bf,
        optional: true,
      });
    }
  }

  return { kind: "object", name: a.name || b.name, fields: mergedFields };
}

function mergeFieldPair(a: InferredField, b: InferredField): InferredField {
  const optional = a.optional || b.optional;
  const nullable = a.nullable || b.nullable || a.type.kind === "null" || b.type.kind === "null";

  if (a.type.kind === "null" && b.type.kind === "null") {
    return { jsonKey: a.jsonKey, type: { kind: "null" }, optional, nullable: true };
  }
  if (a.type.kind === "null") {
    return { jsonKey: a.jsonKey, type: b.type, optional, nullable: true };
  }
  if (b.type.kind === "null") {
    return { jsonKey: a.jsonKey, type: a.type, optional, nullable: true };
  }

  const merged = mergeTypes(a.type, b.type);
  const { nonNullType, hasNull } = splitNullFromType(merged);
  return {
    jsonKey: a.jsonKey,
    type: nonNullType,
    optional,
    nullable: nullable || hasNull,
  };
}

function splitNullFromType(t: InferredType): { nonNullType: InferredType; hasNull: boolean } {
  if (t.kind === "null") {
    return { nonNullType: { kind: "null" }, hasNull: true };
  }
  if (t.kind === "union") {
    const hasNull = t.variants.some((v) => v.kind === "null");
    if (!hasNull) return { nonNullType: t, hasNull: false };
    const nonNull = t.variants.filter((v) => v.kind !== "null");
    if (nonNull.length === 0) {
      return { nonNullType: { kind: "null" }, hasNull: true };
    }
    if (nonNull.length === 1 && nonNull[0]) {
      return { nonNullType: nonNull[0], hasNull: true };
    }
    return { nonNullType: { kind: "union", variants: nonNull }, hasNull: true };
  }
  return { nonNullType: t, hasNull: false };
}

function addVariant(variants: InferredType[], incoming: InferredType): void {
  if (incoming.kind === "union") {
    for (const v of incoming.variants) {
      addVariant(variants, v);
    }
    return;
  }
  if (incoming.kind === "empty") {
    return;
  }
  if (incoming.kind === "any") {
    variants.length = 0;
    variants.push({ kind: "any" });
    return;
  }
  if (variants.some((v) => v.kind === "any")) {
    return;
  }

  for (let i = 0; i < variants.length; i++) {
    const existing = variants[i];
    if (!existing) continue;

    if (existing.kind === incoming.kind) {
      if (existing.kind === "integer" && incoming.kind === "integer") {
        variants[i] = { kind: "integer", is64Bit: existing.is64Bit || incoming.is64Bit };
        return;
      }
      if (existing.kind === "object" && incoming.kind === "object") {
        variants[i] = mergeObjectNodes(existing, incoming);
        return;
      }
      if (existing.kind === "array" && incoming.kind === "array") {
        variants[i] = { kind: "array", element: mergeTypes(existing.element, incoming.element) };
        return;
      }
      return;
    }

    if (
      (existing.kind === "integer" && incoming.kind === "float") ||
      (existing.kind === "float" && incoming.kind === "integer")
    ) {
      variants[i] = { kind: "float" };
      return;
    }
  }

  variants.push(incoming);
}

function mergeTypes(a: InferredType, b: InferredType): InferredType {
  if (a.kind === "empty") return b;
  if (b.kind === "empty") return a;
  if (a.kind === "any" || b.kind === "any") return { kind: "any" };

  if (a.kind === b.kind) {
    if (a.kind === "integer" && b.kind === "integer") {
      return { kind: "integer", is64Bit: a.is64Bit || b.is64Bit };
    }
    if (a.kind === "array" && b.kind === "array") {
      return { kind: "array", element: mergeTypes(a.element, b.element) };
    }
    if (a.kind === "object" && b.kind === "object") {
      return mergeObjectNodes(a, b);
    }
    return a;
  }

  if (
    (a.kind === "integer" && b.kind === "float") ||
    (a.kind === "float" && b.kind === "integer")
  ) {
    return { kind: "float" };
  }

  const variants: InferredType[] = [];
  addVariant(variants, a);
  addVariant(variants, b);

  if (variants.length === 0) return { kind: "any" };
  if (variants.length === 1 && variants[0]) return variants[0];
  return { kind: "union", variants };
}

// ---------------------------------------------------------------------------
// Naming & Identifier Sanitization
// ---------------------------------------------------------------------------

function splitIdentifierWords(raw: string): string[] {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim();

  if (!spaced) return [];
  return spaced.split(/\s+/).filter(Boolean);
}

function toPascalCase(raw: string, fallback = "Root"): string {
  const words = splitIdentifierWords(raw);
  if (words.length === 0) return fallback;
  const joined = words
    .map((w) => {
      const first = w[0] ?? "";
      const rest = w.slice(1);
      if (w.length > 1 && w === w.toUpperCase()) {
        return first.toUpperCase() + rest.toLowerCase();
      }
      return first.toUpperCase() + rest;
    })
    .join("");
  if (/^[0-9]/.test(joined)) {
    return `${fallback}${joined}`;
  }
  return joined || fallback;
}

function toCamelCase(raw: string, fallback = "field"): string {
  const words = splitIdentifierWords(raw);
  if (words.length === 0) return fallback;
  const joined = words
    .map((w, idx) => {
      const lower = w.toLowerCase();
      if (idx === 0) return lower;
      const first = lower[0] ?? "";
      return first.toUpperCase() + lower.slice(1);
    })
    .join("");
  if (/^[0-9]/.test(joined)) {
    return `${fallback}${joined[0]?.toUpperCase() ?? ""}${joined.slice(1)}`;
  }
  return joined || fallback;
}

function toSnakeCase(raw: string, fallback = "field"): string {
  const words = splitIdentifierWords(raw);
  if (words.length === 0) return fallback;
  const joined = words.map((w) => w.toLowerCase()).join("_");
  if (/^[0-9]/.test(joined)) {
    return `${fallback}_${joined}`;
  }
  return joined || fallback;
}

function singularizePascal(name: string): string {
  if (name.length > 4 && name.endsWith("ies")) {
    return `${name.slice(0, -3)}y`;
  }
  if (
    name.length > 4 &&
    (name.endsWith("ses") ||
      name.endsWith("xes") ||
      name.endsWith("zes") ||
      name.endsWith("ches") ||
      name.endsWith("shes"))
  ) {
    return name.slice(0, -2);
  }
  if (
    name.length > 2 &&
    name.endsWith("s") &&
    !name.endsWith("ss") &&
    !name.endsWith("us") &&
    !name.endsWith("is")
  ) {
    return name.slice(0, -1);
  }
  return name;
}

const RESERVED_TYPE_NAMES = new Set([
  "String",
  "Int",
  "Int64",
  "Long",
  "Double",
  "Float",
  "Bool",
  "Boolean",
  "Number",
  "Object",
  "Array",
  "List",
  "Map",
  "Set",
  "Any",
  "Dynamic",
  "Unknown",
  "Never",
  "Void",
  "Null",
  "Option",
  "Result",
  "Vec",
  "Box",
  "Error",
  "Date",
  "JSONValue",
]);

function assignAndCollectObjectNames(
  root: InferredType,
  rawRootName: string,
): { rootTypeName: string; objects: ObjectTypeNode[] } {
  const usedNames = new Set<string>();
  const objects: ObjectTypeNode[] = [];

  const sanitizedRoot = toPascalCase(rawRootName, "Root");
  const rootTypeName = RESERVED_TYPE_NAMES.has(sanitizedRoot)
    ? `${sanitizedRoot}Model`
    : sanitizedRoot;

  function claimName(baseCandidate: string, parentName?: string): string {
    let base = toPascalCase(baseCandidate, "Item");
    if (RESERVED_TYPE_NAMES.has(base)) {
      base = parentName ? `${parentName}${base}` : `${base}Object`;
    }
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    if (parentName) {
      const prefixed = `${parentName}${base}`;
      if (!usedNames.has(prefixed)) {
        usedNames.add(prefixed);
        return prefixed;
      }
      let counter = 2;
      while (usedNames.has(`${prefixed}${counter}`)) {
        counter++;
      }
      const unique = `${prefixed}${counter}`;
      usedNames.add(unique);
      return unique;
    }
    let counter = 2;
    while (usedNames.has(`${base}${counter}`)) {
      counter++;
    }
    const unique = `${base}${counter}`;
    usedNames.add(unique);
    return unique;
  }

  function visit(node: InferredType, hint: string, parentName?: string, inArray = false): void {
    switch (node.kind) {
      case "object": {
        const candidate = inArray ? singularizePascal(toPascalCase(hint, "Item")) : hint;
        node.name = claimName(candidate, parentName);
        objects.push(node);
        for (const field of node.fields) {
          visit(field.type, field.jsonKey, node.name, false);
        }
        break;
      }
      case "array":
        visit(node.element, hint, parentName, true);
        break;
      case "union":
        for (const v of node.variants) {
          visit(v, hint, parentName, inArray);
        }
        break;
      default:
        break;
    }
  }

  if (root.kind === "object") {
    usedNames.add(rootTypeName);
    root.name = rootTypeName;
    objects.push(root);
    for (const field of root.fields) {
      visit(field.type, field.jsonKey, rootTypeName, false);
    }
  } else {
    usedNames.add(rootTypeName);
    const childHint =
      root.kind === "array"
        ? singularizePascal(rootTypeName) === rootTypeName
          ? `${rootTypeName}Item`
          : singularizePascal(rootTypeName)
        : `${rootTypeName}Item`;
    visit(root, childHint, undefined, false);
  }

  return { rootTypeName, objects };
}

function deduplicateFieldNames(
  fields: InferredField[],
  transform: (jsonKey: string) => string,
): Map<string, string> {
  const used = new Set<string>();
  const mapping = new Map<string, string>();
  for (const f of fields) {
    const base = transform(f.jsonKey);
    if (!used.has(base)) {
      used.add(base);
      mapping.set(f.jsonKey, base);
    } else {
      let n = 2;
      while (used.has(`${base}${n}`)) {
        n++;
      }
      const unique = `${base}${n}`;
      used.add(unique);
      mapping.set(f.jsonKey, unique);
    }
  }
  return mapping;
}

// ---------------------------------------------------------------------------
// TypeScript Generator
// ---------------------------------------------------------------------------

const TS_IDENTIFIER_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function renderTsType(t: InferredType, inArray = false): string {
  switch (t.kind) {
    case "empty":
    case "any":
      return "unknown";
    case "null":
      return "null";
    case "boolean":
      return "boolean";
    case "integer":
    case "float":
      return "number";
    case "string":
      return "string";
    case "object":
      return t.name;
    case "array":
      return `${renderTsType(t.element, true)}[]`;
    case "union": {
      const rendered = Array.from(new Set(t.variants.map((v) => renderTsType(v, false)))).join(
        " | ",
      );
      return inArray ? `(${rendered})` : rendered;
    }
  }
}

function emitTypeScript(
  root: InferredType,
  rootTypeName: string,
  objects: ObjectTypeNode[],
): string {
  const blocks: string[] = [];

  if (root.kind !== "object") {
    blocks.push(`export type ${rootTypeName} = ${renderTsType(root)};`);
  }

  for (const obj of objects) {
    if (obj.fields.length === 0) {
      blocks.push(`export interface ${obj.name} {}`);
      continue;
    }
    const lines: string[] = [`export interface ${obj.name} {`];
    for (const f of obj.fields) {
      const propName = TS_IDENTIFIER_REGEX.test(f.jsonKey)
        ? f.jsonKey
        : JSON.stringify(f.jsonKey);
      const opt = f.optional ? "?" : "";
      let typeStr = renderTsType(f.type);
      if (f.nullable && f.type.kind !== "null" && !typeStr.split(" | ").includes("null")) {
        typeStr = `${typeStr} | null`;
      }
      lines.push(`  ${propName}${opt}: ${typeStr};`);
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Go Generator
// ---------------------------------------------------------------------------

function isGoNilable(t: InferredType): boolean {
  return t.kind === "array" || t.kind === "any" || t.kind === "empty" || t.kind === "null";
}

function renderGoType(t: InferredType): string {
  switch (t.kind) {
    case "empty":
    case "any":
    case "null":
      return "any";
    case "boolean":
      return "bool";
    case "integer":
      return "int64";
    case "float":
      return "float64";
    case "string":
      return "string";
    case "object":
      return t.name;
    case "array":
      return `[]${renderGoType(t.element)}`;
    case "union": {
      const { nonNullType, hasNull } = splitNullFromType(t);
      if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
        const inner = renderGoType(nonNullType);
        return isGoNilable(nonNullType) ? inner : `*${inner}`;
      }
      return "any";
    }
  }
}

function escapeGoTagKey(key: string): string {
  return key.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/`/g, "'");
}

function emitGo(root: InferredType, rootTypeName: string, objects: ObjectTypeNode[]): string {
  const blocks: string[] = [];

  if (root.kind !== "object") {
    blocks.push(`type ${rootTypeName} ${renderGoType(root)}`);
  }

  for (const obj of objects) {
    if (obj.fields.length === 0) {
      blocks.push(`type ${obj.name} struct{}`);
      continue;
    }
    const fieldMap = deduplicateFieldNames(obj.fields, (k) => toPascalCase(k, "Field"));
    const lines: string[] = [`type ${obj.name} struct {`];
    for (const f of obj.fields) {
      const goName = fieldMap.get(f.jsonKey) ?? "Field";
      let goType = renderGoType(f.type);
      if ((f.optional || f.nullable) && !isGoNilable(f.type) && !goType.startsWith("*")) {
        goType = `*${goType}`;
      }
      const tagSuffix = f.optional ? ",omitempty" : "";
      lines.push(`\t${goName} ${goType} \`json:"${escapeGoTagKey(f.jsonKey)}${tagSuffix}"\``);
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Rust Generator
// ---------------------------------------------------------------------------

const RUST_RAW_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "dyn",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "static",
  "struct",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
  "abstract",
  "become",
  "box",
  "do",
  "final",
  "macro",
  "override",
  "priv",
  "try",
  "typeof",
  "unsized",
  "virtual",
  "yield",
]);

const RUST_NON_RAW_KEYWORDS = new Set(["self", "Self", "super", "crate"]);

function sanitizeRustField(jsonKey: string): string {
  const snake = toSnakeCase(jsonKey, "field");
  if (RUST_NON_RAW_KEYWORDS.has(snake)) {
    return `${snake}_`;
  }
  if (RUST_RAW_KEYWORDS.has(snake)) {
    return `r#${snake}`;
  }
  return snake;
}

function escapeDoubleQuoted(str: string): string {
  return str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function renderRustType(t: InferredType): string {
  switch (t.kind) {
    case "empty":
    case "any":
      return "serde_json::Value";
    case "null":
      return "Option<serde_json::Value>";
    case "boolean":
      return "bool";
    case "integer":
      return "i64";
    case "float":
      return "f64";
    case "string":
      return "String";
    case "object":
      return t.name;
    case "array":
      return `Vec<${renderRustType(t.element)}>`;
    case "union": {
      const { nonNullType, hasNull } = splitNullFromType(t);
      if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
        return `Option<${renderRustType(nonNullType)}>`;
      }
      return hasNull ? "Option<serde_json::Value>" : "serde_json::Value";
    }
  }
}

function emitRust(root: InferredType, rootTypeName: string, objects: ObjectTypeNode[]): string {
  const blocks: string[] = ["use serde::{Deserialize, Serialize};"];

  if (root.kind !== "object") {
    blocks.push(`pub type ${rootTypeName} = ${renderRustType(root)};`);
  }

  for (const obj of objects) {
    const lines: string[] = [
      "#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]",
      obj.fields.length === 0 ? `pub struct ${obj.name} {}` : `pub struct ${obj.name} {`,
    ];

    if (obj.fields.length > 0) {
      const fieldMap = deduplicateFieldNames(obj.fields, sanitizeRustField);
      for (const f of obj.fields) {
        const rustName = fieldMap.get(f.jsonKey) ?? "field";
        const plainName = rustName.startsWith("r#") ? rustName.slice(2) : rustName;
        if (plainName !== f.jsonKey) {
          lines.push(`    #[serde(rename = "${escapeDoubleQuoted(f.jsonKey)}")]`);
        }
        if (f.optional) {
          lines.push('    #[serde(default, skip_serializing_if = "Option::is_none")]');
        }
        let rustType = renderRustType(f.type);
        if ((f.optional || f.nullable) && !rustType.startsWith("Option<")) {
          rustType = `Option<${rustType}>`;
        }
        lines.push(`    pub ${rustName}: ${rustType},`);
      }
      lines.push("}");
    }

    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Swift Generator
// ---------------------------------------------------------------------------

const SWIFT_KEYWORDS = new Set([
  "associatedtype",
  "class",
  "deinit",
  "enum",
  "extension",
  "fileprivate",
  "func",
  "import",
  "init",
  "inout",
  "internal",
  "let",
  "open",
  "operator",
  "private",
  "protocol",
  "public",
  "rethrows",
  "static",
  "struct",
  "subscript",
  "typealias",
  "var",
  "break",
  "case",
  "continue",
  "default",
  "defer",
  "do",
  "else",
  "fallthrough",
  "for",
  "guard",
  "if",
  "in",
  "repeat",
  "return",
  "switch",
  "where",
  "while",
  "as",
  "any",
  "catch",
  "false",
  "is",
  "nil",
  "self",
  "Self",
  "super",
  "throw",
  "throws",
  "true",
  "try",
  "Type",
]);

function sanitizeSwiftField(jsonKey: string): string {
  const camel = toCamelCase(jsonKey, "field");
  if (SWIFT_KEYWORDS.has(camel)) {
    return `${camel}Value`;
  }
  return camel;
}

const SWIFT_JSON_VALUE_HELPER = `enum JSONValue: Codable {
    case string(String)
    case int(Int)
    case double(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int.self) {
            self = .int(value)
        } else if let value = try? container.decode(Double.self) {
            self = .double(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .int(let value): try container.encode(value)
        case .double(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}`;

function emitSwift(root: InferredType, rootTypeName: string, objects: ObjectTypeNode[]): string {
  let needsJsonValue = false;

  function renderSwiftType(t: InferredType): string {
    switch (t.kind) {
      case "empty":
      case "any":
        needsJsonValue = true;
        return "JSONValue";
      case "null":
        needsJsonValue = true;
        return "JSONValue?";
      case "boolean":
        return "Bool";
      case "integer":
        return "Int";
      case "float":
        return "Double";
      case "string":
        return "String";
      case "object":
        return t.name;
      case "array":
        return `[${renderSwiftType(t.element)}]`;
      case "union": {
        const { nonNullType, hasNull } = splitNullFromType(t);
        if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
          const inner = renderSwiftType(nonNullType);
          return inner.endsWith("?") ? inner : `${inner}?`;
        }
        needsJsonValue = true;
        return hasNull ? "JSONValue?" : "JSONValue";
      }
    }
  }

  const blocks: string[] = ["import Foundation"];

  if (root.kind !== "object") {
    blocks.push(`typealias ${rootTypeName} = ${renderSwiftType(root)}`);
  }

  for (const obj of objects) {
    if (obj.fields.length === 0) {
      blocks.push(`struct ${obj.name}: Codable {}`);
      continue;
    }

    const fieldMap = deduplicateFieldNames(obj.fields, sanitizeSwiftField);
    const lines: string[] = [`struct ${obj.name}: Codable {`];
    let needsCodingKeys = false;

    for (const f of obj.fields) {
      const swiftName = fieldMap.get(f.jsonKey) ?? "field";
      if (swiftName !== f.jsonKey) {
        needsCodingKeys = true;
      }
      let swiftType = renderSwiftType(f.type);
      if ((f.optional || f.nullable) && !swiftType.endsWith("?")) {
        swiftType = `${swiftType}?`;
      }
      lines.push(`    let ${swiftName}: ${swiftType}`);
    }

    if (needsCodingKeys) {
      lines.push("");
      lines.push("    enum CodingKeys: String, CodingKey {");
      for (const f of obj.fields) {
        const swiftName = fieldMap.get(f.jsonKey) ?? "field";
        if (swiftName === f.jsonKey) {
          lines.push(`        case ${swiftName}`);
        } else {
          lines.push(`        case ${swiftName} = "${escapeDoubleQuoted(f.jsonKey)}"`);
        }
      }
      lines.push("    }");
    }

    lines.push("}");
    blocks.push(lines.join("\n"));
  }

  if (needsJsonValue) {
    blocks.push(SWIFT_JSON_VALUE_HELPER);
  }

  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Kotlin Generator
// ---------------------------------------------------------------------------

const KOTLIN_KEYWORDS = new Set([
  "as",
  "break",
  "class",
  "continue",
  "do",
  "else",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "interface",
  "is",
  "null",
  "object",
  "package",
  "return",
  "super",
  "this",
  "throw",
  "true",
  "try",
  "typealias",
  "typeof",
  "val",
  "var",
  "when",
  "while",
]);

function sanitizeKotlinField(jsonKey: string): string {
  const camel = toCamelCase(jsonKey, "field");
  if (KOTLIN_KEYWORDS.has(camel)) {
    return `${camel}Value`;
  }
  return camel;
}

function escapeKotlinAnnotationString(str: string): string {
  return escapeDoubleQuoted(str).replace(/\$/g, "\\$");
}

function renderKotlinType(t: InferredType): string {
  switch (t.kind) {
    case "empty":
    case "any":
      return "Any";
    case "null":
      return "Any?";
    case "boolean":
      return "Boolean";
    case "integer":
      return t.is64Bit ? "Long" : "Int";
    case "float":
      return "Double";
    case "string":
      return "String";
    case "object":
      return t.name;
    case "array":
      return `List<${renderKotlinType(t.element)}>`;
    case "union": {
      const { nonNullType, hasNull } = splitNullFromType(t);
      if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
        const inner = renderKotlinType(nonNullType);
        return inner.endsWith("?") ? inner : `${inner}?`;
      }
      return hasNull ? "Any?" : "Any";
    }
  }
}

function emitKotlin(root: InferredType, rootTypeName: string, objects: ObjectTypeNode[]): string {
  let usesSerialName = false;
  const classBlocks: string[] = [];

  if (root.kind !== "object") {
    classBlocks.push(`typealias ${rootTypeName} = ${renderKotlinType(root)}`);
  }

  for (const obj of objects) {
    if (obj.fields.length === 0) {
      classBlocks.push(`@Serializable\nclass ${obj.name}`);
      continue;
    }

    const fieldMap = deduplicateFieldNames(obj.fields, sanitizeKotlinField);
    const lines: string[] = ["@Serializable", `data class ${obj.name}(`];

    for (let i = 0; i < obj.fields.length; i++) {
      const f = obj.fields[i];
      if (!f) continue;
      const ktName = fieldMap.get(f.jsonKey) ?? "field";
      let ktType = renderKotlinType(f.type);
      const isNullableOrOpt = f.optional || f.nullable;
      if (isNullableOrOpt && !ktType.endsWith("?")) {
        ktType = `${ktType}?`;
      }
      const defaultSuffix = isNullableOrOpt ? " = null" : "";
      const comma = i < obj.fields.length - 1 ? "," : "";

      if (ktName !== f.jsonKey) {
        usesSerialName = true;
        lines.push(`    @SerialName("${escapeKotlinAnnotationString(f.jsonKey)}")`);
      }
      lines.push(`    val ${ktName}: ${ktType}${defaultSuffix}${comma}`);
    }

    lines.push(")");
    classBlocks.push(lines.join("\n"));
  }

  const imports: string[] = [];
  if (objects.length > 0) {
    if (usesSerialName) {
      imports.push("import kotlinx.serialization.SerialName");
    }
    imports.push("import kotlinx.serialization.Serializable");
  }

  return imports.length > 0
    ? `${imports.join("\n")}\n\n${classBlocks.join("\n\n")}`
    : classBlocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Dart Generator
// ---------------------------------------------------------------------------

const DART_KEYWORDS = new Set([
  "abstract",
  "as",
  "assert",
  "async",
  "await",
  "base",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "covariant",
  "default",
  "deferred",
  "do",
  "dynamic",
  "else",
  "enum",
  "export",
  "extends",
  "extension",
  "external",
  "factory",
  "false",
  "final",
  "finally",
  "for",
  "Function",
  "get",
  "hide",
  "if",
  "implements",
  "import",
  "in",
  "interface",
  "is",
  "late",
  "library",
  "mixin",
  "new",
  "null",
  "on",
  "operator",
  "part",
  "required",
  "rethrow",
  "return",
  "sealed",
  "set",
  "show",
  "static",
  "super",
  "switch",
  "sync",
  "this",
  "throw",
  "true",
  "try",
  "typedef",
  "var",
  "void",
  "when",
  "while",
  "with",
  "yield",
]);

function sanitizeDartField(jsonKey: string): string {
  const camel = toCamelCase(jsonKey, "field");
  if (DART_KEYWORDS.has(camel)) {
    return `${camel}Value`;
  }
  return camel;
}

function escapeDartSingleQuoted(str: string): string {
  return str
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\$/g, "\\$")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function renderDartType(t: InferredType): string {
  switch (t.kind) {
    case "empty":
    case "any":
    case "null":
      return "dynamic";
    case "boolean":
      return "bool";
    case "integer":
      return "int";
    case "float":
      return "double";
    case "string":
      return "String";
    case "object":
      return t.name;
    case "array":
      return `List<${renderDartType(t.element)}>`;
    case "union": {
      const { nonNullType, hasNull } = splitNullFromType(t);
      if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
        const inner = renderDartType(nonNullType);
        return inner === "dynamic" || inner.endsWith("?") ? inner : `${inner}?`;
      }
      return "dynamic";
    }
  }
}

function renderDartFromJsonExpr(expr: string, t: InferredType, nullable: boolean): string {
  if (t.kind === "empty" || t.kind === "any" || t.kind === "null") {
    return expr;
  }
  if (t.kind === "union") {
    const { nonNullType, hasNull } = splitNullFromType(t);
    if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
      return renderDartFromJsonExpr(expr, nonNullType, true);
    }
    return expr;
  }
  if (t.kind === "boolean") {
    return nullable ? `${expr} as bool?` : `${expr} as bool`;
  }
  if (t.kind === "string") {
    return nullable ? `${expr} as String?` : `${expr} as String`;
  }
  if (t.kind === "integer") {
    return nullable ? `(${expr} as num?)?.toInt()` : `(${expr} as num).toInt()`;
  }
  if (t.kind === "float") {
    return nullable ? `(${expr} as num?)?.toDouble()` : `(${expr} as num).toDouble()`;
  }
  if (t.kind === "object") {
    return nullable
      ? `${expr} != null ? ${t.name}.fromJson(${expr} as Map<String, dynamic>) : null`
      : `${t.name}.fromJson(${expr} as Map<String, dynamic>)`;
  }
  if (t.kind === "array") {
    const inner = renderDartFromJsonExpr("e", t.element, false);
    const listExpr = `(${expr} as List<dynamic>).map((e) => ${inner}).toList()`;
    return nullable ? `${expr} != null ? ${listExpr} : null` : listExpr;
  }
  return expr;
}

function renderDartToJsonExpr(expr: string, t: InferredType, nullable: boolean): string {
  if (t.kind === "union") {
    const { nonNullType, hasNull } = splitNullFromType(t);
    if (hasNull && nonNullType.kind !== "union" && nonNullType.kind !== "null") {
      return renderDartToJsonExpr(expr, nonNullType, true);
    }
    return expr;
  }
  if (t.kind === "object") {
    return nullable ? `${expr}?.toJson()` : `${expr}.toJson()`;
  }
  if (t.kind === "array") {
    const inner = renderDartToJsonExpr("e", t.element, false);
    if (inner === "e") return expr;
    return nullable
      ? `${expr}?.map((e) => ${inner}).toList()`
      : `${expr}.map((e) => ${inner}).toList()`;
  }
  return expr;
}

function emitDart(root: InferredType, rootTypeName: string, objects: ObjectTypeNode[]): string {
  const blocks: string[] = [];

  if (root.kind !== "object") {
    blocks.push(`typedef ${rootTypeName} = ${renderDartType(root)};`);
  }

  for (const obj of objects) {
    if (obj.fields.length === 0) {
      blocks.push(
        [
          `class ${obj.name} {`,
          `  const ${obj.name}();`,
          "",
          `  factory ${obj.name}.fromJson(Map<String, dynamic> json) {`,
          `    return const ${obj.name}();`,
          "  }",
          "",
          "  Map<String, dynamic> toJson() {",
          "    return {};",
          "  }",
          "}",
        ].join("\n"),
      );
      continue;
    }

    const fieldMap = deduplicateFieldNames(obj.fields, sanitizeDartField);
    const lines: string[] = [`class ${obj.name} {`];

    for (const f of obj.fields) {
      const dartName = fieldMap.get(f.jsonKey) ?? "field";
      let dartType = renderDartType(f.type);
      const isNullable = f.optional || f.nullable;
      if (isNullable && dartType !== "dynamic" && !dartType.endsWith("?")) {
        dartType = `${dartType}?`;
      }
      lines.push(`  final ${dartType} ${dartName};`);
    }

    lines.push("");
    lines.push(`  const ${obj.name}({`);
    for (const f of obj.fields) {
      const dartName = fieldMap.get(f.jsonKey) ?? "field";
      const isNullable = f.optional || f.nullable;
      lines.push(`    ${isNullable ? "" : "required "}this.${dartName},`);
    }
    lines.push("  });");

    lines.push("");
    lines.push(`  factory ${obj.name}.fromJson(Map<String, dynamic> json) {`);
    lines.push(`    return ${obj.name}(`);
    for (const f of obj.fields) {
      const dartName = fieldMap.get(f.jsonKey) ?? "field";
      const keyLit = `'${escapeDartSingleQuoted(f.jsonKey)}'`;
      const isNullable = f.optional || f.nullable;
      const valueExpr = renderDartFromJsonExpr(`json[${keyLit}]`, f.type, isNullable);
      lines.push(`      ${dartName}: ${valueExpr},`);
    }
    lines.push("    );");
    lines.push("  }");

    lines.push("");
    lines.push("  Map<String, dynamic> toJson() {");
    lines.push("    return {");
    for (const f of obj.fields) {
      const dartName = fieldMap.get(f.jsonKey) ?? "field";
      const keyLit = `'${escapeDartSingleQuoted(f.jsonKey)}'`;
      const isNullable = f.optional || f.nullable;
      const valExpr = renderDartToJsonExpr(dartName, f.type, isNullable);
      if (f.optional) {
        lines.push(`      if (${dartName} != null) ${keyLit}: ${valExpr},`);
      } else {
        lines.push(`      ${keyLit}: ${valExpr},`);
      }
    }
    lines.push("    };");
    lines.push("  }");
    lines.push("}");

    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function generateTypesFromJson(
  jsonInput: string,
  language: TypeGenLanguageId,
  rootName = "Root",
): string {
  const trimmed = jsonInput.trim();
  if (!trimmed) {
    throw new Error("Invalid JSON input: input is empty.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON input: ${detail}`);
  }

  const inferred = inferValue(parsed);
  const { rootTypeName, objects } = assignAndCollectObjectNames(inferred, rootName);

  switch (language) {
    case "typescript":
      return emitTypeScript(inferred, rootTypeName, objects);
    case "go":
      return emitGo(inferred, rootTypeName, objects);
    case "rust":
      return emitRust(inferred, rootTypeName, objects);
    case "swift":
      return emitSwift(inferred, rootTypeName, objects);
    case "kotlin":
      return emitKotlin(inferred, rootTypeName, objects);
    case "dart":
      return emitDart(inferred, rootTypeName, objects);
    default: {
      const _exhaustive: never = language;
      throw new Error(`Unsupported type generation language: "${String(_exhaustive)}"`);
    }
  }
}

export function getTypeGenLanguage(languageId: TypeGenLanguageId): TypeGenLanguage | undefined {
  return TYPEGEN_LANGUAGES.find((l) => l.id === languageId);
}
