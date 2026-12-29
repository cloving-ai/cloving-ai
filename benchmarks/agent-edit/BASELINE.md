# Agent Edit Benchmark — Measured Baseline Report

- **Repository base SHA**: `98617848a15b0cd43c2a8fb4d396d54545deb1da` (`exp/agent-benchmark`)
- **Corpus**: 44 100% public/synthetic tasks (**32 dev**, **12 holdout**) across TypeScript, Python, and Ruby; **zero** LLM-as-judge (deterministic unit tests + syntax checks + independent scope/diff/test-integrity/preserved-snippet gates).
- **Oracle verification**: `node benchmarks/agent-edit/verify-oracle.mjs` passed 44/44 tasks × 7 checks (308/308 assertions: manifest SHA-256 integrity, base failure, reference pass, syntax-error negative control, wrong-scope negative control, weakened-test negative control, out-of-scope-file negative control).
- **Pricing assumptions**:
  - Local oMLX (`Qwen4-35B-A3B-oQ4e-mtp`): **$0.00 marginal API cost**; amortized local hardware compute additionally tracked at **$0.50/hr** of task wall-time.
  - Frontier Claude (`claude-sonnet-4-6` via `claude -p --safe-mode --output-format stream-json`): provider-reported list-price `total_cost_usd` ($3/1M input, $0.30/1M cache read, $6/1M 1h cache write, $15/1M output).

## 1. Dev Split Summary (32 tasks)

| Arm | Pinned Model | Verified Pass | Tests Pass | Scope & Integrity | Edit Apply Rate | Retries (Ambig) | Mean Turns | Input / Cached / Output Tok (Total) | Mean / Med Wall (s) | Total API $ | API $ / Verified | Amortized $ / Verified |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `cloving-search-replace` | `Qwen4-35B-A3B-oQ4e-mtp` | **31/32 (96.9%)** | 31/32 (96.9%) | 32/32 scope, 32/32 integrity, 32/32 struct | 100.0% (58/58) | 0 (0) | 4.97 | 49.0k / 223.0k / 23.3k (295.2k) | 15.5s / 13.3s | $0.0000 | $0.0000 | $0.0022 |
| `qwen-local-wholefile` | `Qwen4-35B-A3B-oQ4e-mtp` | **32/32 (100.0%)** | 32/32 (100.0%) | 32/32 scope, 32/32 integrity, 32/32 struct | 100.0% (48/48) | 2 (0) | 4.84 | 48.9k / 166.5k / 21.0k (236.4k) | 21.2s / 19.6s | $0.0000 | $0.0000 | $0.0029 |
| `frontier-claude` | `claude-sonnet-4-6` | **32/32 (100.0%)** | 32/32 (100.0%) | 32/32 scope, 32/32 integrity, 32/32 struct | 100.0% (48/48) | 0 (0) | 6.00 | 0.2k / 1700.3k / 32.1k (1732.7k) | 17.5s / 16.0s | $1.5743 | $0.0492 | $0.0492 |

### Dev Pass Rate by Category

| Category | `cloving-search-replace` | `qwen-local-wholefile` | `frontier-claude` |
|---|---:|---:|---:|
| `targeted-edit` | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) |
| `multi-file-refactor` | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) |
| `failing-tests` | 7/8 (88%, ambig=0) | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) |
| `stale-ambiguous` | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) | 8/8 (100%, ambig=0) |

### Dev Pass Rate by Language

| Language | `cloving-search-replace` | `qwen-local-wholefile` | `frontier-claude` |
|---|---:|---:|---:|
| `typescript` | 17/17 (100%) | 17/17 (100%) | 17/17 (100%) |
| `python` | 9/9 (100%) | 9/9 (100%) | 9/9 (100%) |
| `ruby` | 5/6 (83%) | 6/6 (100%) | 6/6 (100%) |

## 2. Holdout Split Summary (12 tasks)

| Arm | Pinned Model | Verified Pass | Tests Pass | Scope & Integrity | Edit Apply Rate | Retries (Ambig) | Mean Turns | Input / Cached / Output Tok (Total) | Mean / Med Wall (s) | Total API $ | API $ / Verified | Amortized $ / Verified |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `cloving-search-replace` | `Qwen4-35B-A3B-oQ4e-mtp` | **12/12 (100.0%)** | 12/12 (100.0%) | 12/12 scope, 12/12 integrity, 12/12 struct | 100.0% (20/20) | 0 (0) | 4.92 | 16.2k / 74.6k / 7.5k (98.4k) | 13.6s / 11.5s | $0.0000 | $0.0000 | $0.0019 |
| `qwen-local-wholefile` | `Qwen4-35B-A3B-oQ4e-mtp` | **12/12 (100.0%)** | 12/12 (100.0%) | 12/12 scope, 12/12 integrity, 12/12 struct | 100.0% (20/20) | 0 (0) | 5.00 | 16.5k / 61.0k / 7.0k (84.6k) | 19.4s / 19.7s | $0.0000 | $0.0000 | $0.0027 |
| `frontier-claude` | `claude-sonnet-4-6` | **12/12 (100.0%)** | 12/12 (100.0%) | 12/12 scope, 12/12 integrity, 12/12 struct | 100.0% (18/18) | 0 (0) | 5.92 | 0.1k / 627.5k / 11.1k (638.7k) | 19.0s / 16.5s | $0.5575 | $0.0465 | $0.0465 |

### Holdout Pass Rate by Category

| Category | `cloving-search-replace` | `qwen-local-wholefile` | `frontier-claude` |
|---|---:|---:|---:|
| `targeted-edit` | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) |
| `multi-file-refactor` | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) |
| `failing-tests` | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) |
| `stale-ambiguous` | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) | 3/3 (100%, ambig=0) |

### Holdout Pass Rate by Language

| Language | `cloving-search-replace` | `qwen-local-wholefile` | `frontier-claude` |
|---|---:|---:|---:|
| `typescript` | 4/4 (100%) | 4/4 (100%) | 4/4 (100%) |
| `python` | 4/4 (100%) | 4/4 (100%) | 4/4 (100%) |
| `ruby` | 4/4 (100%) | 4/4 (100%) | 4/4 (100%) |

## 3. Failure Diagnostics

### Dev Split

### `cloving-search-replace` (dev failures: 1/32)
- `dev-ft-08-rb-semver-sort` (failing-tests, ruby): failures=`tests:exit-1`, turns=12, editFailures=0 (ambig=0)

### `qwen-local-wholefile` (dev failures: 0/32)
- None (100% verified pass).

### `frontier-claude` (dev failures: 0/32)
- None (100% verified pass).


### Holdout Split

### `cloving-search-replace` (holdout failures: 0/12)
- None (100% verified pass).

### `qwen-local-wholefile` (holdout failures: 0/12)
- None (100% verified pass).

### `frontier-claude` (holdout failures: 0/12)
- None (100% verified pass).


## 4. Key Baseline Findings

1. **Speed & Cost Efficiency**: On this 44-task frozen corpus, `cloving-search-replace` on local `Qwen4-35B-A3B-oQ4e-mtp` achieved **13.3s median (dev) / 11.5s median (holdout)** wall-time — ~32–42% faster than `qwen-local-wholefile` (19.6s / 19.7s) and ~17–30% faster than `frontier-claude` (16.0s / 16.5s) — at **$0.0000 marginal API cost** (**$0.0019–$0.0022/verified** amortized compute vs. **$0.0465–$0.0492/verified** for `claude-sonnet-4-6`).
2. **Edit Churn vs. Accuracy**: `cloving-search-replace` issued 21% more edit calls on dev than `qwen-local-wholefile` and `frontier-claude` (58 vs. 48) and failed `dev-ft-08-rb-semver-sort` after exhausting all 12 turns (34.9k tokens), whereas both `qwen-local-wholefile` and `frontier-claude` passed 32/32 dev and 12/12 holdout.
3. **Token Overhead**: `frontier-claude` consumed ~5.9–6.5x more total tokens (1.73M dev / 639k holdout, dominated by ~9.3k cached system/tool prompt per turn) than local Qwen (236k–295k dev / 85k–98k holdout).
4. **Local Serving Concurrency Ceiling**: Running 4 concurrent requests against `Qwen4-35B-A3B-oQ4e-mtp` triggered oMLX's dynamic prefill memory guard (~37 GB limit); `concurrency=2` achieved 0 infrastructure errors across all 88 local task runs.

## 5. Raw Artifacts

- `results/baseline-cloving-search-replace-dev.jsonl`
- `results/baseline-cloving-search-replace-holdout.jsonl`
- `results/baseline-qwen-local-wholefile-dev.jsonl`
- `results/baseline-qwen-local-wholefile-holdout.jsonl`
- `results/baseline-frontier-claude-dev.jsonl`
- `results/baseline-frontier-claude-holdout.jsonl`
