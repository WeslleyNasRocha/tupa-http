export interface JsonSchemaValidationResult {
  valid: boolean;
  errors: string[];
}

type JsonSchemaObject = Record<string, unknown>;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_REGEX =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
const IPV4_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function jsonTypeOf(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

function matchesSchemaType(val: unknown, expectedType: string): boolean {
  if (expectedType === "integer") {
    return typeof val === "number" && Number.isInteger(val);
  }
  if (expectedType === "number") {
    return typeof val === "number" && !Number.isNaN(val);
  }
  return jsonTypeOf(val) === expectedType;
}

function deepEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEquals(item, b[idx]));
  }
  if (typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keysA = Object.keys(a as Record<string, unknown>);
    const keysB = Object.keys(b as Record<string, unknown>);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(
      (k) =>
        Object.prototype.hasOwnProperty.call(b, k) &&
        deepEquals((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}

function resolveRef(rootSchema: JsonSchemaObject, ref: string): JsonSchemaObject | undefined {
  if (!ref.startsWith("#/")) return undefined;
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = rootSchema;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur && typeof cur === "object" ? (cur as JsonSchemaObject) : undefined;
}

function validateFormat(value: string, format: string): boolean {
  switch (format) {
    case "email":
      return EMAIL_REGEX.test(value);
    case "uuid":
      return UUID_REGEX.test(value);
    case "date":
      return DATE_REGEX.test(value) && !Number.isNaN(Date.parse(value));
    case "date-time":
      return DATE_TIME_REGEX.test(value) && !Number.isNaN(Date.parse(value));
    case "uri":
    case "url":
      try {
        const parsed = new URL(value);
        return Boolean(parsed.protocol);
      } catch {
        return false;
      }
    case "ipv4":
      return IPV4_REGEX.test(value);
    case "hostname":
      return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(
        value,
      );
    default:
      return true;
  }
}

function validateNode(
  data: unknown,
  schema: unknown,
  rootSchema: JsonSchemaObject,
  path: string,
  errors: string[],
): void {
  if (typeof schema === "boolean") {
    if (!schema) {
      errors.push(`${path}: disallowed by false schema`);
    }
    return;
  }

  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return;
  }

  const s = schema as JsonSchemaObject;

  // $ref resolution (Draft-07 & 2019-09)
  if (typeof s.$ref === "string") {
    const target = resolveRef(rootSchema, s.$ref);
    if (!target) {
      errors.push(`${path}: unresolved $ref "${s.$ref}"`);
      return;
    }
    validateNode(data, target, rootSchema, path, errors);
  }

  // type
  if (s.type !== undefined) {
    const allowed = Array.isArray(s.type) ? (s.type as string[]) : [String(s.type)];
    const matches = allowed.some((t) => matchesSchemaType(data, t));
    if (!matches) {
      errors.push(`${path}: expected type ${allowed.join("|")}, got ${jsonTypeOf(data)}`);
      return;
    }
  }

  // const
  if (Object.prototype.hasOwnProperty.call(s, "const")) {
    if (!deepEquals(data, s.const)) {
      errors.push(`${path}: expected const ${JSON.stringify(s.const)}, got ${JSON.stringify(data)}`);
    }
  }

  // enum
  if (Array.isArray(s.enum)) {
    if (!s.enum.some((opt) => deepEquals(data, opt))) {
      errors.push(`${path}: value ${JSON.stringify(data)} not in enum ${JSON.stringify(s.enum)}`);
    }
  }

  // String keywords
  if (typeof data === "string") {
    if (typeof s.minLength === "number" && data.length < s.minLength) {
      errors.push(`${path}: length ${data.length} is less than minLength ${s.minLength}`);
    }
    if (typeof s.maxLength === "number" && data.length > s.maxLength) {
      errors.push(`${path}: length ${data.length} exceeds maxLength ${s.maxLength}`);
    }
    if (typeof s.pattern === "string") {
      const re = new RegExp(s.pattern);
      if (!re.test(data)) {
        errors.push(`${path}: "${data}" does not match pattern /${s.pattern}/`);
      }
    }
    if (typeof s.format === "string" && !validateFormat(data, s.format)) {
      errors.push(`${path}: "${data}" does not match format "${s.format}"`);
    }
  }

  // Number keywords
  if (typeof data === "number") {
    if (typeof s.minimum === "number") {
      if (s.exclusiveMinimum === true) {
        if (data <= s.minimum) errors.push(`${path}: ${data} must be > ${s.minimum}`);
      } else if (data < s.minimum) {
        errors.push(`${path}: ${data} is less than minimum ${s.minimum}`);
      }
    }
    if (typeof s.exclusiveMinimum === "number" && data <= s.exclusiveMinimum) {
      errors.push(`${path}: ${data} must be > ${s.exclusiveMinimum}`);
    }
    if (typeof s.maximum === "number") {
      if (s.exclusiveMaximum === true) {
        if (data >= s.maximum) errors.push(`${path}: ${data} must be < ${s.maximum}`);
      } else if (data > s.maximum) {
        errors.push(`${path}: ${data} exceeds maximum ${s.maximum}`);
      }
    }
    if (typeof s.exclusiveMaximum === "number" && data >= s.exclusiveMaximum) {
      errors.push(`${path}: ${data} must be < ${s.exclusiveMaximum}`);
    }
    if (typeof s.multipleOf === "number" && s.multipleOf > 0) {
      const quotient = data / s.multipleOf;
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
        errors.push(`${path}: ${data} is not a multiple of ${s.multipleOf}`);
      }
    }
  }

  // Array keywords
  if (Array.isArray(data)) {
    if (typeof s.minItems === "number" && data.length < s.minItems) {
      errors.push(`${path}: array length ${data.length} is less than minItems ${s.minItems}`);
    }
    if (typeof s.maxItems === "number" && data.length > s.maxItems) {
      errors.push(`${path}: array length ${data.length} exceeds maxItems ${s.maxItems}`);
    }
    if (s.uniqueItems === true) {
      for (let i = 0; i < data.length; i++) {
        for (let j = i + 1; j < data.length; j++) {
          if (deepEquals(data[i], data[j])) {
            errors.push(`${path}: duplicate array items at indices ${i} and ${j}`);
            break;
          }
        }
      }
    }

    if (Array.isArray(s.prefixItems)) {
      for (let i = 0; i < Math.min(data.length, s.prefixItems.length); i++) {
        validateNode(data[i], s.prefixItems[i], rootSchema, `${path}[${i}]`, errors);
      }
      if (s.items !== undefined) {
        for (let i = s.prefixItems.length; i < data.length; i++) {
          validateNode(data[i], s.items, rootSchema, `${path}[${i}]`, errors);
        }
      }
    } else if (Array.isArray(s.items)) {
      for (let i = 0; i < Math.min(data.length, s.items.length); i++) {
        validateNode(data[i], s.items[i], rootSchema, `${path}[${i}]`, errors);
      }
      if (s.additionalItems !== undefined) {
        for (let i = s.items.length; i < data.length; i++) {
          validateNode(data[i], s.additionalItems, rootSchema, `${path}[${i}]`, errors);
        }
      }
    } else if (s.items !== undefined) {
      for (let i = 0; i < data.length; i++) {
        validateNode(data[i], s.items, rootSchema, `${path}[${i}]`, errors);
      }
    }

    if (s.contains !== undefined) {
      const anyMatched = data.some((item) => {
        const subErrs: string[] = [];
        validateNode(item, s.contains, rootSchema, path, subErrs);
        return subErrs.length === 0;
      });
      if (!anyMatched) {
        errors.push(`${path}: array does not contain an item matching "contains" schema`);
      }
    }
  }

  // Object keywords
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    const keys = Object.keys(obj);

    if (typeof s.minProperties === "number" && keys.length < s.minProperties) {
      errors.push(`${path}: property count ${keys.length} < minProperties ${s.minProperties}`);
    }
    if (typeof s.maxProperties === "number" && keys.length > s.maxProperties) {
      errors.push(`${path}: property count ${keys.length} > maxProperties ${s.maxProperties}`);
    }

    if (Array.isArray(s.required)) {
      for (const reqKey of s.required) {
        if (typeof reqKey === "string" && !Object.prototype.hasOwnProperty.call(obj, reqKey)) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
    }

    if (s.dependentRequired && typeof s.dependentRequired === "object") {
      for (const [trigger, deps] of Object.entries(
        s.dependentRequired as Record<string, unknown>,
      )) {
        if (Object.prototype.hasOwnProperty.call(obj, trigger) && Array.isArray(deps)) {
          for (const dep of deps) {
            if (typeof dep === "string" && !Object.prototype.hasOwnProperty.call(obj, dep)) {
              errors.push(`${path}: property "${trigger}" requires property "${dep}"`);
            }
          }
        }
      }
    }

    const props =
      s.properties && typeof s.properties === "object"
        ? (s.properties as Record<string, unknown>)
        : {};
    const patternProps =
      s.patternProperties && typeof s.patternProperties === "object"
        ? Object.entries(s.patternProperties as Record<string, unknown>).map(([pat, sub]) => ({
            re: new RegExp(pat),
            sub,
          }))
        : [];

    for (const key of keys) {
      let matched = false;
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        matched = true;
        validateNode(obj[key], props[key], rootSchema, `${path}.${key}`, errors);
      }
      for (const pp of patternProps) {
        if (pp.re.test(key)) {
          matched = true;
          validateNode(obj[key], pp.sub, rootSchema, `${path}.${key}`, errors);
        }
      }
      if (!matched && s.additionalProperties !== undefined) {
        if (s.additionalProperties === false) {
          errors.push(`${path}: additional property "${key}" is not allowed`);
        } else {
          validateNode(obj[key], s.additionalProperties, rootSchema, `${path}.${key}`, errors);
        }
      }
    }
  }

  // Combinators: allOf, anyOf, oneOf, not, if/then/else
  if (Array.isArray(s.allOf)) {
    for (const sub of s.allOf) {
      validateNode(data, sub, rootSchema, path, errors);
    }
  }

  if (Array.isArray(s.anyOf)) {
    const matched = s.anyOf.some((sub) => {
      const subErrs: string[] = [];
      validateNode(data, sub, rootSchema, path, subErrs);
      return subErrs.length === 0;
    });
    if (!matched) {
      errors.push(`${path}: did not match any schema in "anyOf"`);
    }
  }

  if (Array.isArray(s.oneOf)) {
    let matches = 0;
    for (const sub of s.oneOf) {
      const subErrs: string[] = [];
      validateNode(data, sub, rootSchema, path, subErrs);
      if (subErrs.length === 0) matches++;
    }
    if (matches !== 1) {
      errors.push(`${path}: expected to match exactly 1 schema in "oneOf", matched ${matches}`);
    }
  }

  if (s.not !== undefined) {
    const subErrs: string[] = [];
    validateNode(data, s.not, rootSchema, path, subErrs);
    if (subErrs.length === 0) {
      errors.push(`${path}: must not match "not" schema`);
    }
  }

  if (s.if !== undefined) {
    const ifErrs: string[] = [];
    validateNode(data, s.if, rootSchema, path, ifErrs);
    if (ifErrs.length === 0 && s.then !== undefined) {
      validateNode(data, s.then, rootSchema, path, errors);
    } else if (ifErrs.length > 0 && s.else !== undefined) {
      validateNode(data, s.else, rootSchema, path, errors);
    }
  }
}

/**
 * Validates JSON data against a Draft-07 / Draft 2019-09 JSON Schema.
 */
export function validateJsonSchema(
  data: unknown,
  schema: Record<string, unknown>,
): JsonSchemaValidationResult {
  const errors: string[] = [];
  validateNode(data, schema, schema, "$", errors);
  return { valid: errors.length === 0, errors };
}
