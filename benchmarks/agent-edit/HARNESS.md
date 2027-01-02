# Deterministic Agent Edit Benchmark Harness

Entrypoint: `benchmarks/agent-edit/harness.mjs`  
Self-test suite: `benchmarks/agent-edit/test-harness.mjs`

## Architecture

| Module | Responsibility |
|---|---|
| `harness.mjs` | CLI (`run`, `compare`, `reproduce-baseline`, `score`, `list-arms`) and parallel task runner (`lib/harness-cli.ts`, `lib/harness-runner.ts`, `lib/harness-task.ts`) |
| `lib/worktree.ts` | Ephemeral per-task isolated git repo materialized from `task.json` `workspaceFiles` with deterministic base commit (`2026-01-01T00:00:00Z`), exact `git diff`, `resetToBase()`, `cleanup()`, and holdout isolation verification |
| `lib/sandbox.ts` | Strict allowlist env sanitization (strips `AWS_*`, `GITHUB_*`, `GH_*`, `ANTHROPIC_*`, `OPENAI_*`, `USEBEADS_*`, `OMLX_*`, `*_TOKEN`, `*_SECRET`, `*_KEY`, etc.), isolated `HOME`/`TMPDIR`, process-group execution (`detached: true` + `SIGKILL` cleanup), direct argv execution with zero shell interpolation, and OS-level isolation (`macos-seatbelt-isolated` profile denying network, host `$HOME`, `.git` common dir, `holdout-solutions/`, LaunchServices/AppleEvents, and writes outside workspace/temp home) |
| `lib/evaluator.ts` | Deterministic zero-LLM-judge scorer: acceptance tests, TS/Python/Ruby syntax checks, scope/diff/max-files/immutable-test/suppression/preserved-snippet gates, git-diff cross-check, and byte-identical `deterministicScore` + `scoreSha256` |
| `lib/manifest.ts` | Pins repo SHA/dirty state, harness version & SHA-256 across all harness files, scoring SHA-256, corpus manifest SHA-256, strategy/adapter ID, sampling (`seed`, `temperature`), budgets, isolation mode, and pricing assumptions; enforces secret-redaction guard before writing artifacts |
| `lib/strategies.ts` | Pluggable arm/strategy registry (`cloving-search-replace`, `qwen-local-wholefile`, `frontier-claude`, `noop`, plus `--strategy-module <path>`), reusable `createOpenAiCompatibleToolLoopStrategy()`, and outer `runStrategyWithBudgets()` envelope enforcing `maxAttempts`, `maxTurns`, `maxTotalTokens`, and `wallTimeoutMs` |
| `lib/compare.ts` | Machine-readable `comparison.json` + `comparison.md`: Wilson 95% CIs, exact two-sided paired McNemar binomial p-value + continuity-corrected chi-squared, token/cost/latency/turn/edit deltas, failure taxonomy delta, and per-task regressions/improvements |
| `lib/worker-edit.ts` | Path confinement (`resolveWorkspacePath`), exact Cloving search-replace (`applyClovingEdit`), and tool execution with `invalidEdits` / `ambiguousEditErrors` accounting |

## Isolation Model: Local Arms vs `frontier-claude`

- **Built-in local synthetic arms** (`cloving-search-replace`, `qwen-local-wholefile`, `noop`): All task test/syntax subprocesses run through `lib/sandbox.ts` with strict allowlist environment sanitization (non-allowlisted `extraEnv` keys such as `HOME` or `LD_PRELOAD` are rejected), an ephemeral isolated `HOME`/`TMPDIR` (rotated per attempt and freshly created per scored evaluation), process-group termination, direct argv execution (no shell), OS-level macOS Seatbelt isolation (`macos-seatbelt-isolated`: denies network, host `$HOME`, repo `.git` common dir, `holdout-solutions/`, LaunchServices/AppleEvents, and writes outside the workspace/temp home), confined worker tools (`resolveWorkspacePath` rejects symlinks including dangling symlinks and `.git` paths, reads and writes with `O_NOFOLLOW`, and verifies workspace/home `(realpath, dev, ino)` before every tool call), no host `Bash` tool, and path-independent holdout solution hash isolation (fail-closed if a holdout solution bundle is missing or unreadable).
- **External `--strategy-module` plugin arms**: Execute plugin inspect/run subprocesses with sanitized environment variables and `stdin` payloads (never CLI `argv`), but the external plugin Node process itself runs outside OS Seatbelt isolation (`networkSandbox.mode: "none-external-plugin"`, `enforced: false`, `holdoutSolutionsAccessible: true`, `corpus.holdoutSolutionsIsolated: false`), which is recorded truthfully in `run-manifest.json`.
- **`frontier-claude` CLI comparator arm**: Launches the host `claude` CLI with a minimal sanitized environment allowlist (`PATH`, `HOME`, `USER`, `LOGNAME`, `TERM`, `LANG`, `LC_*`, `TZ`, `TMPDIR`, `XDG_*`, and `ANTHROPIC_API_KEY` if set), stripping unrelated host secrets (`AWS_*`, `GITHUB_*`, `GH_*`, `USEBEADS_*`, `OMLX_*`, `OPENAI_*`, `*_SECRET`, `*_TOKEN`, etc.). However, `frontier-claude` **does not** run inside `macos-seatbelt-isolated` or an isolated `HOME` because the `claude` CLI requires outbound network access to the Anthropic API and its host OAuth/auth directory, and grants the `Bash` tool inside the task worktree. **Therefore `frontier-claude` MUST ONLY ever be run on 100% synthetic/public tasks** (never confidential repositories), and `run-manifest.json` explicitly records its reduced isolation (`isolatedHomeDir: false`, `networkSandbox.mode: "none-frontier-api"`, `holdoutSolutionsAccessible: true`).
- **Threat Model & Known Limits**: On macOS, `macos-seatbelt-isolated` uses deny-by-default `file-read-data` (allowing only system/runtime prefixes plus the task workspace and ephemeral temp home), denies network, `file-link`, `file-clone`, `job-creation`, LaunchServices/AppleEvents/`/usr/bin/open`/`/bin/launchctl`, and writes outside workspace/temp home, and pairs this with worker-tool root `(dev, ino)` checks, `O_NOFOLLOW | O_NONBLOCK` + `nlink <= 1` file guards, and process-group `SIGKILL`. This isolates host reads/writes, sibling checkouts, and network exfiltration for non-adversarial or bug-prone model edits; macOS Seatbelt does not stop `setsid()` detached grandchildren (which requires a Linux container or VM). Separately, because unit tests import candidate code in the same process, an adversarial candidate can still forge a passing test run in all three languages (for example by monkey-patching `MiniAssert`, `node:assert`, or `unittest.TestCase`, or emitting synthetic passing tests before exiting) — containers and VMs isolate host access rather than in-process test monkey-patching. The runner completion proofs therefore guard against accidental silent early exits and stdout/stderr truncation rather than adversarial in-process monkey-patching.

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
