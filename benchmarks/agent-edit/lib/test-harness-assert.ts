import { isRecord } from "./json-decode.ts";

export function expectOk(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

export function expectEqual<T>(actual: T, expected: T): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      `values-not-equal: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

export function expectNotEqual<T>(actual: T, unexpected: T): void {
  if (Object.is(actual, unexpected)) {
    throw new Error(`values-unexpectedly-equal: ${JSON.stringify(unexpected)}`);
  }
}

export function expectDeepEqual(actual: unknown, expected: unknown): void {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(`deep-values-not-equal: expected ${right}, got ${left}`);
  }
}

export function expectMatch(text: string, pattern: RegExp): void {
  if (!pattern.test(text)) {
    throw new Error(
      `pattern-mismatch: ${text} did not match ${pattern.source}`,
    );
  }
}

export function expectThrows(fn: () => unknown, pattern: RegExp): void {
  let caught: unknown = null;
  let threw = false;
  try {
    fn();
  } catch (err: unknown) {
    threw = true;
    caught = err;
  }
  if (!threw) throw new Error("expected-throw");
  const text = caught instanceof Error ? caught.message : String(caught);
  if (!pattern.test(text)) {
    throw new Error(`threw "${text}", expected ${pattern.source}`);
  }
}

function assertRegexRejection(caught: unknown, matcher: RegExp): void {
  const text = caught instanceof Error ? caught.message : String(caught);
  if (!matcher.test(text)) {
    throw new Error(`rejection "${text}" did not match ${matcher.source}`);
  }
}

function assertRejectionMatch(
  caught: unknown,
  matcher: RegExp | { readonly code: string },
): void {
  if (matcher instanceof RegExp) {
    assertRegexRejection(caught, matcher);
    return;
  }
  const code = isRecord(caught) ? caught["code"] : undefined;
  if (code !== matcher.code) {
    throw new Error(
      `expected rejection code ${matcher.code}, got ${String(code)}`,
    );
  }
}

export async function expectRejects(
  fn: () => Promise<unknown>,
  matcher: RegExp | { readonly code: string },
): Promise<void> {
  let caught: unknown = null;
  let threw = false;
  try {
    await fn();
  } catch (err: unknown) {
    threw = true;
    caught = err;
  }
  if (!threw) throw new Error("expected-rejection");
  assertRejectionMatch(caught, matcher);
}
