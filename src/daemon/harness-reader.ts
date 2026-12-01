import { loginFailure } from "../agent-login.ts";
import { piSessionHarness } from "../harness-defaults.ts";
import { piStream } from "./pi-stream.ts";
import type { PiSession } from "./pi-session.ts";
import { codexStream } from "./codex-stream.ts";
import { cursorStream } from "./cursor-stream.ts";
import { geminiStream } from "./gemini-stream.ts";
import { opencodeStream } from "./opencode-stream.ts";
import { grokUsageWarnings } from "../grok-result.ts";
import { usageOf } from "../worker-usage.ts";
import type { StreamResult } from "./claude-stream.ts";
import {
  receivedLines,
  receivedText,
  streamEnd,
  streamState,
  type StreamInput,
} from "./turn-stream.ts";

interface HarnessAdapter {
  readonly line: (line: string) => readonly string[];
  readonly error?: (chunk: string) => void;
  readonly result: (exitCode: number | null) => string;
  readonly finish?: (pending: string) => readonly string[];
}

function harnessAdapter(
  worker: string | undefined,
  piSession?: PiSession,
): HarnessAdapter | undefined {
  if (worker === "opencode") {
    const translated = opencodeStream();
    return { ...translated, error: translated.stderr };
  }
  if (piSessionHarness(worker))
    return piStream(piSession, worker === "omp" ? "omp" : "pi");
  if (worker === "codex") return codexStream();
  if (worker === "cursor-agent") return cursorStream();
  if (worker === "gemini") return geminiStream();
  return undefined;
}

export function translatedHarness(worker: string | undefined): boolean {
  return harnessAdapter(worker) !== undefined;
}

export interface ReaderStart extends StreamInput {
  readonly piSession?: PiSession;
  readonly command: readonly string[];
}

export interface HarnessReader {
  readonly text: (chunk: string) => void;
  readonly error: ((chunk: string) => void) | undefined;
  readonly finish: (ending: {
    readonly exitCode: number | null;
    readonly refused: boolean;
  }) => void;
  readonly result: () => Promise<StreamResult | undefined>;
}

function errorReader(
  adapter: HarnessAdapter | undefined,
  warnings: ReturnType<typeof grokUsageWarnings> | undefined,
): ((chunk: string) => void) | undefined {
  if (warnings !== undefined) return warnings.write;
  return adapter?.error;
}

const errorTailCharacters = 16_000;

function withLogin(
  result: StreamResult | undefined,
  ending: {
    readonly worker: string | undefined;
    readonly exitCode: number | null;
    readonly stderr: string;
  },
): StreamResult | undefined {
  if (result === undefined || !result.failed || ending.worker === undefined)
    return result;
  const login = loginFailure(ending.worker, {
    exitCode: ending.exitCode,
    stderr: ending.stderr,
    text: result.text,
    ...(result.errorType === undefined ? {} : { errorType: result.errorType }),
  });
  return login === undefined ? result : { ...result, login };
}

export function harnessReader(
  start: ReaderStart,
  transcript: (text: string) => void,
): HarnessReader {
  const stream = streamState();
  const adapter = harnessAdapter(start.worker, start.piSession);
  const warnings = start.worker === "grok" ? grokUsageWarnings() : undefined;
  const adapterError = errorReader(adapter, warnings);
  let errors = "";
  let exitCode: number | null = null;
  const emitted = (lines: readonly string[]): void => {
    transcript(lines.map((line) => `${line}\n`).join(""));
    receivedLines(stream, { ...start, lines });
  };
  return {
    text: (chunk) => {
      if (adapter === undefined) {
        transcript(chunk);
        receivedText(stream, { ...start, text: chunk });
        return;
      }
      const lines = `${stream.pending}${chunk}`.split("\n");
      stream.pending = lines.pop() ?? "";
      emitted(lines.flatMap(adapter.line));
    },
    error: (chunk) => {
      errors = (errors + chunk).slice(-errorTailCharacters);
      adapterError?.(chunk);
    },
    finish: ({ exitCode: code, refused }) => {
      exitCode = code;
      const pending = stream.pending;
      stream.pending = "";
      if (adapter === undefined) {
        receivedLines(stream, { ...start, lines: [pending] });
        return;
      }
      emitted(adapter.finish?.(pending) ?? adapter.line(pending));
      emitted(refused ? [] : [adapter.result(exitCode)]);
    },
    result: async () => {
      const result = await streamEnd(stream, start.command);
      const settled =
        result !== undefined && warnings?.incomplete() === true
          ? { ...result, usage: usageOf(null), costUsd: null }
          : result;
      return withLogin(settled, {
        worker: start.worker,
        exitCode,
        stderr: errors,
      });
    },
  };
}
