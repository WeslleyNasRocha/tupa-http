import * as nodeAssert from "node:assert/strict";

function deepEq(a: unknown, b: unknown): boolean {
  try {
    nodeAssert.deepStrictEqual(a, b);
    return true;
  } catch {
    return false;
  }
}

function typeLabel(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

export interface ExpectChain {
  readonly to: ExpectChain;
  readonly be: ExpectChain;
  readonly have: ExpectChain;
  readonly been: ExpectChain;
  readonly is: ExpectChain;
  readonly that: ExpectChain;
  readonly which: ExpectChain;
  readonly and: ExpectChain;
  readonly deep: ExpectChain;
  readonly not: ExpectChain;
  readonly true: void;
  readonly false: void;
  readonly null: void;
  readonly undefined: void;
  readonly exist: void;
  readonly ok: void;
  readonly empty: void;
  equal(expected: unknown, msg?: string): ExpectChain;
  eql(expected: unknown, msg?: string): ExpectChain;
  a(type: string, msg?: string): ExpectChain;
  an(type: string, msg?: string): ExpectChain;
  include(needle: unknown, msg?: string): ExpectChain;
  contain(needle: unknown, msg?: string): ExpectChain;
  property(name: string, value?: unknown): ExpectChain;
  lengthOf(len: number, msg?: string): ExpectChain;
  match(regex: RegExp | string, msg?: string): ExpectChain;
  above(n: number, msg?: string): ExpectChain;
  below(n: number, msg?: string): ExpectChain;
  least(n: number, msg?: string): ExpectChain;
  most(n: number, msg?: string): ExpectChain;
  // Jest-style convenience aliases
  toBe(expected: unknown): ExpectChain;
  toEqual(expected: unknown): ExpectChain;
  toContain(needle: unknown): ExpectChain;
  toHaveLength(len: number): ExpectChain;
  toMatch(regex: RegExp | string): ExpectChain;
  toBeTruthy(): ExpectChain;
  toBeFalsy(): ExpectChain;
  toBeNull(): ExpectChain;
  toBeDefined(): ExpectChain;
  toBeUndefined(): ExpectChain;
  toBeGreaterThan(n: number): ExpectChain;
  toBeLessThan(n: number): ExpectChain;
}

export function createExpect(actual: unknown): ExpectChain {
  let negated = false;
  let useDeep = false;

  const check = (condition: boolean, failMsg: string, negFailMsg: string): ExpectChain => {
    const ok = negated ? !condition : condition;
    if (!ok) {
      throw new Error(negated ? negFailMsg : failMsg);
    }
    return chain;
  };

  const chain: ExpectChain = {
    get to() {
      return chain;
    },
    get be() {
      return chain;
    },
    get have() {
      return chain;
    },
    get been() {
      return chain;
    },
    get is() {
      return chain;
    },
    get that() {
      return chain;
    },
    get which() {
      return chain;
    },
    get and() {
      return chain;
    },
    get deep() {
      useDeep = true;
      return chain;
    },
    get not() {
      negated = !negated;
      return chain;
    },
    get true() {
      check(actual === true, `Expected ${JSON.stringify(actual)} to be true`, `Expected ${JSON.stringify(actual)} not to be true`);
      return undefined;
    },
    get false() {
      check(actual === false, `Expected ${JSON.stringify(actual)} to be false`, `Expected ${JSON.stringify(actual)} not to be false`);
      return undefined;
    },
    get null() {
      check(actual === null, `Expected ${JSON.stringify(actual)} to be null`, `Expected ${JSON.stringify(actual)} not to be null`);
      return undefined;
    },
    get undefined() {
      check(actual === undefined, `Expected ${JSON.stringify(actual)} to be undefined`, `Expected value not to be undefined`);
      return undefined;
    },
    get exist() {
      check(actual !== null && actual !== undefined, `Expected value to exist`, `Expected ${JSON.stringify(actual)} not to exist`);
      return undefined;
    },
    get ok() {
      check(Boolean(actual), `Expected ${JSON.stringify(actual)} to be truthy`, `Expected ${JSON.stringify(actual)} to be falsy`);
      return undefined;
    },
    get empty() {
      const len =
        typeof actual === "string" || Array.isArray(actual)
          ? actual.length
          : actual && typeof actual === "object"
            ? Object.keys(actual as Record<string, unknown>).length
            : -1;
      check(len === 0, `Expected ${JSON.stringify(actual)} to be empty`, `Expected ${JSON.stringify(actual)} not to be empty`);
      return undefined;
    },
    equal(expected: unknown, msg?: string) {
      const eq = useDeep ? deepEq(actual, expected) : actual === expected;
      return check(
        eq,
        msg ?? `Expected ${JSON.stringify(actual)} to equal ${JSON.stringify(expected)}`,
        msg ?? `Expected ${JSON.stringify(actual)} not to equal ${JSON.stringify(expected)}`,
      );
    },
    eql(expected: unknown, msg?: string) {
      return check(
        deepEq(actual, expected),
        msg ?? `Expected ${JSON.stringify(actual)} to deep-equal ${JSON.stringify(expected)}`,
        msg ?? `Expected ${JSON.stringify(actual)} not to deep-equal ${JSON.stringify(expected)}`,
      );
    },
    a(type: string, msg?: string) {
      const actualType = typeLabel(actual);
      return check(
        actualType === type.toLowerCase(),
        msg ?? `Expected ${JSON.stringify(actual)} to be a ${type}, got ${actualType}`,
        msg ?? `Expected ${JSON.stringify(actual)} not to be a ${type}`,
      );
    },
    an(type: string, msg?: string) {
      return chain.a(type, msg);
    },
    include(needle: unknown, msg?: string) {
      let found = false;
      if (typeof actual === "string") {
        found = actual.includes(String(needle));
      } else if (Array.isArray(actual)) {
        found = actual.some((item) => deepEq(item, needle));
      } else if (actual && typeof actual === "object" && needle && typeof needle === "object") {
        found = Object.entries(needle as Record<string, unknown>).every(([k, v]) =>
          deepEq((actual as Record<string, unknown>)[k], v),
        );
      }
      return check(
        found,
        msg ?? `Expected ${JSON.stringify(actual)} to include ${JSON.stringify(needle)}`,
        msg ?? `Expected ${JSON.stringify(actual)} not to include ${JSON.stringify(needle)}`,
      );
    },
    contain(needle: unknown, msg?: string) {
      return chain.include(needle, msg);
    },
    property(name: string, value?: unknown) {
      const hasProp =
        actual !== null &&
        actual !== undefined &&
        typeof actual === "object" &&
        Object.prototype.hasOwnProperty.call(actual, name);
      if (arguments.length >= 2) {
        const propVal = hasProp ? (actual as Record<string, unknown>)[name] : undefined;
        return check(
          hasProp && deepEq(propVal, value),
          `Expected property "${name}" to equal ${JSON.stringify(value)}, got ${JSON.stringify(propVal)}`,
          `Expected property "${name}" not to equal ${JSON.stringify(value)}`,
        );
      }
      return check(
        hasProp,
        `Expected object to have property "${name}"`,
        `Expected object not to have property "${name}"`,
      );
    },
    lengthOf(len: number, msg?: string) {
      const actualLen =
        typeof actual === "string" || Array.isArray(actual) ? actual.length : -1;
      return check(
        actualLen === len,
        msg ?? `Expected length ${len}, got ${actualLen}`,
        msg ?? `Expected length not to be ${len}`,
      );
    },
    match(regex: RegExp | string, msg?: string) {
      const re = typeof regex === "string" ? new RegExp(regex) : regex;
      return check(
        re.test(String(actual)),
        msg ?? `Expected "${String(actual)}" to match ${re}`,
        msg ?? `Expected "${String(actual)}" not to match ${re}`,
      );
    },
    above(n: number, msg?: string) {
      return check(
        typeof actual === "number" && actual > n,
        msg ?? `Expected ${String(actual)} to be above ${n}`,
        msg ?? `Expected ${String(actual)} not to be above ${n}`,
      );
    },
    below(n: number, msg?: string) {
      return check(
        typeof actual === "number" && actual < n,
        msg ?? `Expected ${String(actual)} to be below ${n}`,
        msg ?? `Expected ${String(actual)} not to be below ${n}`,
      );
    },
    least(n: number, msg?: string) {
      return check(
        typeof actual === "number" && actual >= n,
        msg ?? `Expected ${String(actual)} to be at least ${n}`,
        msg ?? `Expected ${String(actual)} to be less than ${n}`,
      );
    },
    most(n: number, msg?: string) {
      return check(
        typeof actual === "number" && actual <= n,
        msg ?? `Expected ${String(actual)} to be at most ${n}`,
        msg ?? `Expected ${String(actual)} to be greater than ${n}`,
      );
    },
    toBe(expected: unknown) {
      return chain.equal(expected);
    },
    toEqual(expected: unknown) {
      return chain.eql(expected);
    },
    toContain(needle: unknown) {
      return chain.include(needle);
    },
    toHaveLength(len: number) {
      return chain.lengthOf(len);
    },
    toMatch(regex: RegExp | string) {
      return chain.match(regex);
    },
    toBeTruthy() {
      return check(Boolean(actual), `Expected ${JSON.stringify(actual)} to be truthy`, `Expected ${JSON.stringify(actual)} to be falsy`);
    },
    toBeFalsy() {
      return check(!actual, `Expected ${JSON.stringify(actual)} to be falsy`, `Expected ${JSON.stringify(actual)} to be truthy`);
    },
    toBeNull() {
      return check(actual === null, `Expected ${JSON.stringify(actual)} to be null`, `Expected ${JSON.stringify(actual)} not to be null`);
    },
    toBeDefined() {
      return check(actual !== undefined, `Expected value to be defined`, `Expected value to be undefined`);
    },
    toBeUndefined() {
      return check(actual === undefined, `Expected value to be undefined`, `Expected value not to be undefined`);
    },
    toBeGreaterThan(n: number) {
      return chain.above(n);
    },
    toBeLessThan(n: number) {
      return chain.below(n);
    },
  };

  return chain;
}
