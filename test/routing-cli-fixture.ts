import assert from "node:assert/strict";
import { record } from "../src/protocol.ts";

export function captureTerminal(): {
  readonly terminal: {
    readonly out: (text: string) => void;
    readonly error: (text: string) => void;
  };
  readonly stdout: () => string;
  readonly stderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    terminal: {
      out: (text) => {
        out += text;
      },
      error: (text) => {
        err += text;
      },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

export function parseJsonRecord(
  text: string,
): Readonly<Record<string, unknown>> {
  const parsed = record(JSON.parse(text));
  assert.ok(parsed);
  return parsed;
}
