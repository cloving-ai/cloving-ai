# Cloving Edit/Tool Strategy, Harness, and Benchmark Inventory

Repository base revision: `98617848a15b0cd43c2a8fb4d396d54545deb1da` (`exp/agent-benchmark`)

## 1. Architectural Role: Orchestrator vs. Edit Engine

Cloving (`package.json`: `cloving@1.14.0`) is a **durable local software factory and workflow orchestrator**, not a model host or standalone LLM code editor (`docs/PRODUCT.md`, `docs/DESIGN.md`):

- Workflows are TypeScript modules using the `"use workflow"` directive compiled by `@workflow/builders` / `workflow` SDK with its bundled Local World.
- Authority is separated from execution: every workflow effect passes through `protectedEffect` (`src/steps/protected-effect.ts`) and is checked by the daemon (`src/daemon/daemon.ts`) against declared capabilities, `effectLimit`, `spendLimitUsd`, `handoffs`, and `chainLimit` (`docs/DESIGN.md`, `docs/THREAT-MODEL.md`).
- Actual file editing is delegated to external coding agent CLIs ("harnesses") running inside per-run git worktrees (`src/daemon/work-tree.ts`, `src/daemon/claude-worker.ts`).

## 2. Supported Agent Harnesses and Invocation Paths

| Component | Location | Strategy / Behavior |
|---|---|---|
| Harness discovery & probing | `src/agent-harnesses.ts`, `src/cli/harness-probes.ts`, `src/agent-harness-versions.ts`, `src/agent-harness-shell.ts` | Probes executables on `PATH` and in login/interactive shells using `--version` in an empty probe folder (`withProbeFolder`). Recognizes 9 harness names (`claude`, `codex`, `gemini`, `opencode`, `grok`, `cursor-agent`, `pi`, `omp`, `amp`) plus custom file/shell commands. |
| Default harness commands | `src/harness-defaults.ts` | Defines 8 native harnesses (`NativeHarness`):<br>• `claude`: `claude -p --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools Bash,Read,Edit,Write,Glob,Grep,WebSearch,WebFetch --max-budget-usd 5`<br>• `codex`: `codex exec --json --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check -`<br>• `gemini`: `gemini --output-format stream-json --approval-mode yolo`<br>• `cursor-agent`: `cursor-agent -p --output-format stream-json --force`<br>• `opencode`: `opencode run --format json`<br>• `grok`: `grok --output-format streaming-messages-json --always-approve -p`<br>• `pi`: `pi --mode json`<br>• `omp`: `omp --mode json --auto-approve`<br>Also supports arbitrary custom text harnesses via `harness.turn` with optional `{prompt}` placeholder (`output: "text"`). |
| Prompt delivery | `src/daemon/turn-command.ts` | Passes prompts via stdin (`claude`, `codex`, or custom without `{prompt}`) or CLI argument (`gemini -p`, `cursor-agent`, `opencode`, `grok -p`, `pi --` when `< 64 KiB`; `pi` falls back to stdin or `pi-input-extension` for whitespace-sensitive/large prompts, or RPC mode for active `piSession`). |
| Execution isolation (`TurnRunner`) | `src/turn-runner.ts`, `src/turn-launch.ts` | Three runner kinds: `host` (default, unconfined), `seatbelt` (`srt --settings <file> -- ...` restricting filesystem writes and network hosts while denying writes to `<commonFolder>/hooks` and `<commonFolder>/config`), and `container` (`<engine> run --rm -i ...` mounting workspace, common git dir, and read-only git hooks/config). Both `seatbelt` and `container` run a preflight probe verifying git common folder writability (`exit 78` -> `runner-git-readonly`). |
| Turn lifecycle, retries & recovery | `src/daemon/claude-worker.ts`, `src/daemon/retrying-turn.ts`, `src/daemon/claude-recovery.ts`, `src/daemon/claude-stream.ts`, `src/daemon/turn-report.ts` | Journals `started.json` and `result.json` per operation; supports session resumption (Claude, Codex, Pi, omp), live turn steering (`steer`), and automatic retry with backoff on capacity refusals (`[60s, 180s]`) and network errors (`[600s, 2400s]`). |
| Token & cost accounting | `src/worker-usage.ts`, `src/token-prices.ts`, `src/daemon/claude-stream.ts`, `src/daemon/turn-report.ts` | Normalizes `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens`, provider-reported `costUsd`, and table-based `estimatedCostUsd` per attempt and per run. |

## 3. Concrete File-Edit & Guardrail Implementation Inside Cloving

The **only** concrete file-editing engine implemented directly inside the Cloving codebase lives in `quality/worker-edit.ts` and its hook pipeline (`quality/worker-hooks.ts`, `quality/worker-hook-input.ts`, `quality/worker-hook-installation.ts`, `tools/worker-hook.ts`). These hooks wrap Claude Code's `Edit`, `Write`, and `MultiEdit` tool calls during repo quality/worker runs:

1. **Path & scope enforcement (`workerEditFile` in `quality/worker-edit.ts`)**:
   - Resolves the target file against `realpath(policy.workspace)`.
   - Rejects any path not in `policy.editableFiles` (`outside-worker-edit-scope`).
   - Walks existing parent directories with `realpath` to reject symlink escapes (`worker-edit-alias`).
2. **Edit semantics (`proposedWorkerText` and `applyWorkerEdit` in `quality/worker-edit.ts`)**:
   - `Write`: replaces the full file with `input.content` (whole-file write).
   - `Edit`: applies a single exact substring replacement (`old_string`, `new_string`, optional boolean `replace_all`).
   - `MultiEdit`: applies a non-empty array of `Edit` operations sequentially to the in-memory file buffer.
   - **Strict ambiguity & miss handling**:
     - Rejects empty `old_string` or non-string fields (`invalid-worker-edit`).
     - Locates `old_string` via exact `source.indexOf(original)`.
     - Throws `ambiguous-worker-edit` if `old_string` is **not found** (`index < 0`) **or** if `replace_all` is falsy and a second occurrence exists (`source.indexOf(original, index + original.length) >= 0`).
   - Note what is **absent**: no fuzzy/whitespace-tolerant matching, no line-hash anchors (e.g., hashlines), no AST/symbol-scoped targeting, no unified-diff patching, and no structured diagnostic hinting on mismatch (both "not found" and "multiple matches" collapse into the single error string `ambiguous-worker-edit`).
3. **Hook verification gates (`quality/worker-hooks.ts`, `quality/worker-hook-installation.ts`)**:
   - `PreToolUse` on `Edit|Write|MultiEdit`: computes `proposedWorkerText`, parses with `ts.createSourceFile`, and runs `checkSuppressions` (blocks unapproved lint/TS suppressions before write).
   - `PostToolUse` on `Edit|Write|MultiEdit` and `Stop`: runs `compilerProgram` (`tsc`), `checkLint` (`eslint`), and `inspectStructure` across `policy.sourceFiles`.

## 4. Prior Benchmarks in Cloving

Searching `test/*.benchmark.*` and `package.json` (`npm run test:scale`) reveals only two existing benchmarks, both measuring **internal daemon/storage latency**:

| File | Scope | What It Measures |
|---|---|---|
| `test/authority-opening-scale.benchmark.ts` | CLV-048 | `openAuthority()` SQLite replay latency at 1,000 / 10,000 / 50,000 events (`< 2,000 ms`, `< 8x` growth from 10k to 50k). |
| `test/status-scale.benchmark.ts` | CLV-276 | First `status` API page latency over 700 runs / 7,000 events (`< 200 ms`). |

### Identified Benchmarking Gap

Prior to `benchmarks/agent-edit/`, Cloving had **zero** benchmarks evaluating:
- Coding-agent edit accuracy across languages (TypeScript, Python, Ruby) and task classes (targeted edits, multi-file refactors, failing-test fixes, stale/ambiguous contexts).
- Edit-tool strategy tradeoffs (Cloving's strict exact search-replace `Edit`/`MultiEdit` vs. whole-file `Write` vs. frontier CLI harness).
- Edit-apply failure rates (`ambiguous-worker-edit` / miss / wrong-scope / test-weakening), retry overhead, token efficiency, wall-time, and cost per verified change.

## 5. Mapping Inventory to Our Frozen Baseline Arms

To establish an apples-to-apples baseline before testing new edit strategies (e.g., anchored/hashed edits, AST-scoped edits, diff patches, or tool-loop refinements):

1. **`cloving-search-replace` (Local Qwen `Qwen4-35B-A3B-oQ4e-mtp` via oMLX)**:
   - Mirrors `quality/worker-edit.ts`'s exact `Edit` / `MultiEdit` (`old_string`, `new_string`, `replace_all`, exact `indexOf` match, `ambiguous-worker-edit` failure) plus `Read` and `RunTest` tools.
2. **`qwen-local-wholefile` (Local Qwen `Qwen4-35B-A3B-oQ4e-mtp` via oMLX)**:
   - Plain local Qwen edit path using whole-file `Write` (mirroring the `Write` branch of `quality/worker-edit.ts`, with no scoped search-replace tool) plus `Read` and `RunTest` tools.
3. **`frontier-claude` (`claude -p --model claude-sonnet-4-6`)**:
   - Mirrors Cloving's default native frontier harness (`src/harness-defaults.ts`: `claude -p ... --permission-mode acceptEdits`), isolated with `--safe-mode --no-session-persistence --tools Read,Edit,Write,Bash --output-format json` so no user settings, CLAUDE.md, plugins, or MCP servers contaminate synthetic benchmark measurements.
