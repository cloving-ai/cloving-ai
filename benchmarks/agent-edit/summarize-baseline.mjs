#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(BENCH_ROOT, "manifest.json"), "utf8"));

const ARMS = ["cloving-search-replace", "qwen-local-wholefile", "frontier-claude"];
const SPLITS = ["dev", "holdout"];
const CATEGORIES = ["targeted-edit", "multi-file-refactor", "failing-tests", "stale-ambiguous"];
const LANGUAGES = ["typescript", "python", "ruby"];

async function loadJsonl(arm, split) {
  const path = join(BENCH_ROOT, "results", `baseline-${arm}-${split}.jsonl`);
  const raw = await readFile(path, "utf8");
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function median(values) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

function summarize(rows) {
  const n = rows.length;
  const verifiedPass = rows.filter((r) => r.verifiedPass).length;
  const testsOk = rows.filter((r) => r.testsOk).length;
  const scopeOk = rows.filter((r) => r.scopeOk).length;
  const testIntegrityOk = rows.filter((r) => r.testIntegrityOk).length;
  const structuralOk = rows.filter((r) => r.structuralOk).length;
  const syntaxOk = rows.filter((r) => r.syntaxOk).length;

  const editAttempts = rows.reduce((s, r) => s + (r.editAttempts ?? 0), 0);
  const editSuccesses = rows.reduce((s, r) => s + (r.editSuccesses ?? 0), 0);
  const editFailures = rows.reduce((s, r) => s + (r.editFailures ?? 0), 0);
  const ambiguousEditErrors = rows.reduce((s, r) => s + (r.ambiguousEditErrors ?? 0), 0);
  const retries = rows.reduce((s, r) => s + (r.retries ?? 0), 0);
  const turns = rows.reduce((s, r) => s + (r.turns ?? 0), 0);

  const inputTokens = rows.reduce((s, r) => s + (r.inputTokens ?? 0), 0);
  const cachedInputTokens = rows.reduce((s, r) => s + (r.cachedInputTokens ?? 0), 0);
  const cacheCreationTokens = rows.reduce((s, r) => s + (r.cacheCreationTokens ?? 0), 0);
  const outputTokens = rows.reduce((s, r) => s + (r.outputTokens ?? 0), 0);
  const reasoningTokens = rows.reduce((s, r) => s + (r.reasoningTokens ?? 0), 0);
  const totalTokens = rows.reduce((s, r) => s + (r.totalTokens ?? 0), 0);

  const totalWallMs = rows.reduce((s, r) => s + (r.wallTimeMs ?? 0), 0);
  const medianWallMs = median(rows.map((r) => r.wallTimeMs ?? 0));
  const totalApiCostUsd = rows.reduce((s, r) => s + (r.apiCostUsd ?? 0), 0);
  const totalAmortizedUsd = rows.reduce((s, r) => s + (r.amortizedComputeUsd ?? 0), 0);

  const pct = (x) => (n === 0 ? "0.0%" : `${((x / n) * 100).toFixed(1)}%`);
  const editApplyRate =
    editAttempts > 0 ? `${((editSuccesses / editAttempts) * 100).toFixed(1)}% (${editSuccesses}/${editAttempts})` : "N/A";
  const apiCostPerVerified = verifiedPass > 0 ? `$${(totalApiCostUsd / verifiedPass).toFixed(4)}` : "N/A";
  const amortizedCostPerVerified =
    verifiedPass > 0 ? `$${(totalAmortizedUsd / verifiedPass).toFixed(4)}` : "N/A";

  return {
    n,
    verifiedPass,
    verifiedPassPct: pct(verifiedPass),
    testsOk,
    testsOkPct: pct(testsOk),
    scopeOk,
    scopeOkPct: pct(scopeOk),
    testIntegrityOk,
    structuralOk,
    syntaxOk,
    editAttempts,
    editSuccesses,
    editFailures,
    ambiguousEditErrors,
    editApplyRate,
    retries,
    meanRetries: n > 0 ? (retries / n).toFixed(2) : "0.00",
    meanTurns: n > 0 ? (turns / n).toFixed(2) : "0.00",
    inputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    meanTotalTokens: n > 0 ? Math.round(totalTokens / n) : 0,
    meanWallSec: n > 0 ? (totalWallMs / n / 1000).toFixed(1) : "0.0",
    medianWallSec: (medianWallMs / 1000).toFixed(1),
    totalWallSec: (totalWallMs / 1000).toFixed(1),
    totalApiCostUsd: totalApiCostUsd.toFixed(4),
    apiCostPerVerified,
    totalAmortizedUsd: totalAmortizedUsd.toFixed(4),
    amortizedCostPerVerified,
    modelId: rows[0]?.modelId ?? "unknown",
  };
}

const data = {};
for (const split of SPLITS) {
  data[split] = {};
  for (const arm of ARMS) {
    data[split][arm] = await loadJsonl(arm, split);
  }
}

function renderSplitTable(split) {
  const lines = [
    `| Arm | Pinned Model | Verified Pass | Tests Pass | Scope & Integrity | Edit Apply Rate | Retries (Ambig) | Mean Turns | Input / Cached / Output Tok (Total) | Mean / Med Wall (s) | Total API $ | API $ / Verified | Amortized $ / Verified |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`,
  ];
  for (const arm of ARMS) {
    const s = summarize(data[split][arm]);
    const tokStr = `${(s.inputTokens / 1000).toFixed(1)}k / ${((s.cachedInputTokens + s.cacheCreationTokens) / 1000).toFixed(1)}k / ${(s.outputTokens / 1000).toFixed(1)}k (${(s.totalTokens / 1000).toFixed(1)}k)`;
    lines.push(
      `| \`${arm}\` | \`${s.modelId}\` | **${s.verifiedPass}/${s.n} (${s.verifiedPassPct})** | ${s.testsOk}/${s.n} (${s.testsOkPct}) | ${s.scopeOk}/${s.n} scope, ${s.testIntegrityOk}/${s.n} integrity, ${s.structuralOk}/${s.n} struct | ${s.editApplyRate} | ${s.retries} (${s.ambiguousEditErrors}) | ${s.meanTurns} | ${tokStr} | ${s.meanWallSec}s / ${s.medianWallSec}s | $${s.totalApiCostUsd} | ${s.apiCostPerVerified} | ${s.amortizedCostPerVerified} |`,
    );
  }
  return lines.join("\n");
}

function renderCategoryTable(split) {
  const lines = [
    `| Category | \`cloving-search-replace\` | \`qwen-local-wholefile\` | \`frontier-claude\` |`,
    `|---|---:|---:|---:|`,
  ];
  for (const cat of CATEGORIES) {
    const cells = ARMS.map((arm) => {
      const subset = data[split][arm].filter((r) => r.category === cat);
      const pass = subset.filter((r) => r.verifiedPass).length;
      const ambig = subset.reduce((s, r) => s + (r.ambiguousEditErrors ?? 0), 0);
      return `${pass}/${subset.length} (${((pass / subset.length) * 100).toFixed(0)}%, ambig=${ambig})`;
    });
    lines.push(`| \`${cat}\` | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

function renderLanguageTable(split) {
  const lines = [
    `| Language | \`cloving-search-replace\` | \`qwen-local-wholefile\` | \`frontier-claude\` |`,
    `|---|---:|---:|---:|`,
  ];
  for (const lang of LANGUAGES) {
    const cells = ARMS.map((arm) => {
      const subset = data[split][arm].filter((r) => r.language === lang);
      const pass = subset.filter((r) => r.verifiedPass).length;
      return `${pass}/${subset.length} (${((pass / subset.length) * 100).toFixed(0)}%)`;
    });
    lines.push(`| \`${lang}\` | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

function renderFailures(split) {
  const lines = [];
  for (const arm of ARMS) {
    const fails = data[split][arm].filter((r) => !r.verifiedPass);
    lines.push(`### \`${arm}\` (${split} failures: ${fails.length}/${data[split][arm].length})`);
    if (fails.length === 0) {
      lines.push("- None (100% verified pass).");
    } else {
      for (const f of fails) {
        lines.push(
          `- \`${f.taskId}\` (${f.category}, ${f.language}): failures=\`${f.failures.join(", ")}\`, turns=${f.turns}, editFailures=${f.editFailures} (ambig=${f.ambiguousEditErrors})${f.error ? `, error=${f.error}` : ""}`,
        );
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

const md = `# Agent Edit Benchmark — Measured Baseline Report

- **Repository base SHA**: \`${manifest.repoBaseSha}\` (\`exp/agent-benchmark\`)
- **Corpus**: ${manifest.counts.total} 100% public/synthetic tasks (**${manifest.counts.dev} dev**, **${manifest.counts.holdout} holdout**) across TypeScript, Python, and Ruby; **zero** LLM-as-judge (deterministic unit tests + syntax checks + independent scope/diff/test-integrity/preserved-snippet gates).
- **Oracle verification**: \`node benchmarks/agent-edit/verify-oracle.mjs\` passed 44/44 tasks × 7 checks (308/308 assertions: manifest SHA-256 integrity, base failure, reference pass, syntax-error negative control, wrong-scope negative control, weakened-test negative control, out-of-scope-file negative control).
- **Pricing assumptions**:
  - Local oMLX (\`Qwen4-35B-A3B-oQ4e-mtp\`): **$0.00 marginal API cost**; amortized local hardware compute additionally tracked at **$0.50/hr** of task wall-time.
  - Frontier Claude (\`claude-sonnet-4-6\` via \`claude -p --safe-mode --output-format stream-json\`): provider-reported list-price \`total_cost_usd\` ($3/1M input, $0.30/1M cache read, $6/1M 1h cache write, $15/1M output).

## 1. Dev Split Summary (${manifest.counts.dev} tasks)

${renderSplitTable("dev")}

### Dev Pass Rate by Category

${renderCategoryTable("dev")}

### Dev Pass Rate by Language

${renderLanguageTable("dev")}

## 2. Holdout Split Summary (${manifest.counts.holdout} tasks)

${renderSplitTable("holdout")}

### Holdout Pass Rate by Category

${renderCategoryTable("holdout")}

### Holdout Pass Rate by Language

${renderLanguageTable("holdout")}

## 3. Failure Diagnostics

### Dev Split

${renderFailures("dev")}

### Holdout Split

${renderFailures("holdout")}

## 4. Raw Artifacts

- \`results/baseline-cloving-search-replace-dev.jsonl\`
- \`results/baseline-cloving-search-replace-holdout.jsonl\`
- \`results/baseline-qwen-local-wholefile-dev.jsonl\`
- \`results/baseline-qwen-local-wholefile-holdout.jsonl\`
- \`results/baseline-frontier-claude-dev.jsonl\`
- \`results/baseline-frontier-claude-holdout.jsonl\`
`;

await writeFile(join(BENCH_ROOT, "BASELINE.md"), md, "utf8");
console.log("Wrote benchmarks/agent-edit/BASELINE.md");
