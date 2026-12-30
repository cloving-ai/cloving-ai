import { spawn } from "node:child_process";
import {
  createClaudeStreamAccumulator,
  extractClaudeErrorOutcome,
  type ClaudeStreamAccumulator,
} from "./strategy-claude-stream.ts";
export {
  createClaudeStreamAccumulator,
  extractClaudeErrorOutcome,
  type ClaudeStreamAccumulator,
};
export { loadExternalStrategy } from "./strategy-external.ts";
import { createEmptyStats, renderTaskPrompt } from "./strategy-openai.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  StrategyRunInput,
  StrategyRunOutput,
  StrategyStats,
} from "./types.ts";

const FRONTIER_CLAUDE_ENV_ALLOWLIST = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "ANTHROPIC_API_KEY",
]);

export function buildFrontierClaudeEnv(
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of FRONTIER_CLAUDE_ENV_ALLOWLIST) {
    const value = baseEnv[key];
    if (typeof value === "string" && value.length > 0) {
      env[key] = value;
    }
  }
  env["PYTHONDONTWRITEBYTECODE"] = "1";
  env["PYTHONNOUSERSITE"] = "1";
  env["NO_COLOR"] = "1";
  return env;
}

function buildClaudeArgs(
  input: StrategyRunInput,
  resolvedModel: string,
): string[] {
  return [
    "-p",
    "--safe-mode",
    "--model",
    resolvedModel,
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--tools",
    "Read,Edit,Write,Bash",
    "--allowedTools",
    "Read,Edit,Write,Bash",
    "--permission-mode",
    "acceptEdits",
    "--effort",
    "low",
    "--max-budget-usd",
    String(input.budgets.maxBudgetUsd),
    renderTaskPrompt(input.task, input.promptTemplates),
  ];
}

function runClaudeProcess(
  input: StrategyRunInput,
  context: {
    readonly resolvedModel: string;
    readonly stats: StrategyStats;
    readonly accumulator: ClaudeStreamAccumulator;
  },
): Promise<{
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stderr: string;
}> {
  return new Promise((resolvePromise) => {
    const child = spawn(
      "claude",
      buildClaudeArgs(input, context.resolvedModel),
      {
        cwd: input.worktree.workDir,
        stdio: ["ignore", "pipe", "pipe"],
        env: buildFrontierClaudeEnv(process.env),
      },
    );
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    const finish = (exitCode: number | null, errText?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      const stderr =
        errText || Buffer.concat(stderrChunks).toString("utf8").slice(0, 400);
      resolvePromise({ exitCode, timedOut, stderr });
    };
    const onAbort = (): void => {
      timedOut = true;
      child.kill("SIGKILL");
      finish(124, "budget:wall-time-exceeded");
    };
    const timer = setTimeout(onAbort, input.budgets.wallTimeoutMs);
    if (input.signal?.aborted) {
      onAbort();
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      context.accumulator.feedChunk(chunk.toString("utf8"));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 32) stderrChunks.push(chunk);
    });
    child.on("error", (err) => {
      finish(1, err.message);
    });
    child.on("close", (code) => {
      finish(code);
    });
  });
}

async function runClaudeTask(
  input: StrategyRunInput,
  defaultModel: string,
): Promise<StrategyRunOutput> {
  const resolvedModel = input.modelId || defaultModel;
  const stats = input.liveStats ?? createEmptyStats();
  const accumulator = createClaudeStreamAccumulator({
    stats,
    fallbackModel: resolvedModel,
  });
  const proc = await runClaudeProcess(input, {
    resolvedModel,
    stats,
    accumulator,
  });
  const parsed = accumulator.finish();
  if (proc.timedOut) {
    stats.budgetExceeded = "wallTimeoutMs";
    stats.error = "budget:wall-time-exceeded";
  } else if (
    proc.exitCode !== 0 &&
    (!stats.error || stats.error === "missing-claude-result-event")
  ) {
    stats.error = proc.stderr || `claude-exit-${String(proc.exitCode)}`;
  }
  return { modelId: parsed.modelId, stats, apiCostUsd: parsed.apiCostUsd };
}

export function createFrontierClaudeStrategy(
  corpusManifest: CorpusManifest,
): BenchmarkStrategy {
  const cfg = corpusManifest.baselines["frontier-claude"];
  const defaultModel = cfg?.modelId ?? "claude-sonnet-4-6";
  return {
    id: "frontier-claude",
    adapterId: "anthropic-claude-cli-v1",
    description: cfg?.description ?? "Frontier Claude CLI comparator",
    provider: cfg?.provider ?? "anthropic-claude-cli",
    defaultModelId: defaultModel,
    defaultEndpoint: "claude-cli",
    toolNames: ["Read", "Edit", "Write", "Bash"],
    runTask: (input: StrategyRunInput): Promise<StrategyRunOutput> =>
      runClaudeTask(input, defaultModel),
  };
}

export function createNoopStrategy(): BenchmarkStrategy {
  return {
    id: "noop",
    adapterId: "deterministic-noop-v1",
    description:
      "Zero-edit deterministic baseline strategy for harness verification.",
    provider: "deterministic",
    defaultModelId: "noop",
    defaultEndpoint: null,
    toolNames: [],
    runTask(): Promise<StrategyRunOutput> {
      const stats = createEmptyStats();
      stats.turns = 1;
      return Promise.resolve({ modelId: "noop", stats, apiCostUsd: 0 });
    },
  };
}
