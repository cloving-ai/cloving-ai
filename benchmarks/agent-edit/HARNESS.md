# Deterministic Agent Edit Benchmark Harness

Entrypoint: `benchmarks/agent-edit/harness.mjs`  
Self-test suite: `benchmarks/agent-edit/test-harness.mjs`

## Architecture

| Module | Responsibility |
|---|---|
| `harness.mjs` | CLI (`run`, `compare`, `reproduce-baseline`, `score`, `list-arms`) and parallel task runner (`lib/harness-cli.ts`, `lib/harness-runner.ts`, `lib/harness-task.ts`) |
| `lib/worktree.ts` | Ephemeral per-task isolated git repo materialized from `task.json` `workspaceFiles` with deterministic base commit (`2026-01-01T00:00:00Z`), exact `git diff`, `resetToBase()`, `cleanup()`, and holdout isolation verification |
| `lib/sandbox.ts` | Strict allowlist env sanitization (strips `AWS_*`, `GITHUB_*`, `GH_*`, `ANTHROPIC_*`, `OPENAI_*`, `USEBEADS_*`, `OMLX_*`, `*_TOKEN`, `*_SECRET`, `*_KEY`, etc.), isolated `HOME`/`TMPDIR`, direct argv execution with zero shell interpolation, and OS-level network blocking (`sandbox-exec` deny-network profile on macOS with explicit manifest fallback recording) |
| `lib/evaluator.ts` | Deterministic zero-LLM-judge scorer: acceptance tests, TS/Python/Ruby syntax checks, scope/diff/max-files/immutable-test/suppression/preserved-snippet gates, git-diff cross-check, and byte-identical `deterministicScore` + `scoreSha256` |
| `lib/manifest.ts` | Pins repo SHA/dirty state, harness version & SHA-256 across all harness files, scoring SHA-256, corpus manifest SHA-256, strategy/adapter ID, sampling (`seed`, `temperature`), budgets, isolation mode, and pricing assumptions; enforces secret-redaction guard before writing artifacts |
| `lib/strategies.ts` | Pluggable arm/strategy registry (`cloving-search-replace`, `qwen-local-wholefile`, `frontier-claude`, `noop`, plus `--strategy-module <path>`), reusable `createOpenAiCompatibleToolLoopStrategy()`, and outer `runStrategyWithBudgets()` envelope enforcing `maxAttempts`, `maxTurns`, `maxTotalTokens`, and `wallTimeoutMs` |
| `lib/compare.ts` | Machine-readable `comparison.json` + `comparison.md`: Wilson 95% CIs, exact two-sided paired McNemar binomial p-value + continuity-corrected chi-squared, token/cost/latency/turn/edit deltas, failure taxonomy delta, and per-task regressions/improvements |
| `lib/worker-edit.ts` | Path confinement (`resolveWorkspacePath`), exact Cloving search-replace (`applyClovingEdit`), and tool execution with `invalidEdits` / `ambiguousEditErrors` accounting |

## One-Command Baseline Reproduction & Comparison

```bash
# Reproduce frozen holdout baseline and emit run-manifest.json, results.json, summary.json, comparison.json, comparison.md
node benchmarks/agent-edit/harness.mjs reproduce-baseline \
  --arm cloving-search-replace \
  --split holdout \
  --concurrency 2 \
  --seed 42 \
  --temperature 0

# Compare any two runs (JSON files or harness run directories)
node benchmarks/agent-edit/harness.mjs compare \
  --baseline benchmarks/agent-edit/results/baseline-cloving-search-replace-holdout.json \
  --candidate benchmarks/agent-edit/results/repro-cloving-search-replace-holdout \
  --out-dir /tmp/bench-compare

# Verify harness determinism, isolation, budget enforcement, and negative controls
node benchmarks/agent-edit/test-harness.mjs
```

## Plugging In New Strategy Arms (`z32.5` SimRef, `z32.8` Routing/Consultants)

Pass `--strategy-module /path/to/arm.mjs` to `harness.mjs run`. The module exports `createStrategy({ corpusManifest, armId, options })` (or `default` / `strategy`):

```js
import { createOpenAiCompatibleToolLoopStrategy } from "./lib/strategies.ts";

export function createStrategy({ corpusManifest }) {
  return createOpenAiCompatibleToolLoopStrategy({
    id: "simref-edit",
    adapterId: "simref-v1",
    description: "SimRef anchored edit arm",
    provider: "omlx-local",
    defaultModelId: "Qwen4-35B-A3B-oQ4e-mtp",
    defaultEndpoint: "http://127.0.0.1:8000/v1/chat/completions",
    systemPrompt: "...",
    tools: [/* custom tool definitions */],
    executeTool: async ({ name, args, workspaceDir, isolatedHomeDir, networkSandbox, testCommand, stats, signal }) => {
      // custom tool implementation
    },
  });
}
```
