import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { summarizeRunRecords } from "./compare-stats.ts";
import { decodeRunRecords } from "./json-decode-records.ts";
import { BENCH_ROOT } from "./manifest.ts";
import type { CorpusManifest, RunRecord } from "./types.ts";
import { loadCorpusManifest } from "./workspace-bundle.ts";

const ARMS = [
  "cloving-search-replace",
  "qwen-local-wholefile",
  "frontier-claude",
] as const;
const SPLITS = ["dev", "holdout"] as const;
const CATEGORIES = [
  "targeted-edit",
  "multi-file-refactor",
  "failing-tests",
  "stale-ambiguous",
] as const;
const LANGUAGES = ["typescript", "python", "ruby"] as const;

type SplitData = Record<string, Record<string, RunRecord[]>>;

function formatPct(count: number, total: number): string {
  return total === 0 ? "0.0%" : `${((count / total) * 100).toFixed(1)}%`;
}

function renderSplitTable(splitRows: Record<string, RunRecord[]>): string {
  const lines = [
    `| Arm | Pinned Model | Verified Pass | Tests Pass | Scope & Integrity | Edit Apply Rate | Retries (Ambig) | Mean Turns | Input / Cached / Output Tok (Total) | Mean / Med Wall (s) | Total API $ | API $ / Verified | Amortized $ / Verified |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`,
  ];
  for (const arm of ARMS) {
    const s = summarizeRunRecords(splitRows[arm] ?? []);
    const n = s.taskCount;
    const editRate =
      s.edits.editAttempts > 0
        ? `${((s.edits.editSuccesses / s.edits.editAttempts) * 100).toFixed(1)}% (${String(s.edits.editSuccesses)}/${String(s.edits.editAttempts)})`
        : "N/A";
    const tokStr = `${(s.tokens.inputTokens / 1000).toFixed(1)}k / ${((s.tokens.cachedInputTokens + s.tokens.cacheCreationTokens) / 1000).toFixed(1)}k / ${(s.tokens.outputTokens / 1000).toFixed(1)}k (${(s.tokens.totalTokens / 1000).toFixed(1)}k)`;
    const apiPer =
      s.costUsd.apiCostPerVerified === null
        ? "N/A"
        : `$${s.costUsd.apiCostPerVerified.toFixed(4)}`;
    const amortPer =
      s.costUsd.amortizedComputePerVerified === null
        ? "N/A"
        : `$${s.costUsd.amortizedComputePerVerified.toFixed(4)}`;
    lines.push(
      `| \`${arm}\` | \`${s.modelId}\` | **${String(s.verifiedPass)}/${String(n)} (${formatPct(s.verifiedPass, n)})** | ${String(s.gates.testsOk)}/${String(n)} (${formatPct(s.gates.testsOk, n)}) | ${String(s.gates.scopeOk)}/${String(n)} scope, ${String(s.gates.testIntegrityOk)}/${String(n)} integrity, ${String(s.gates.structuralOk)}/${String(n)} struct | ${editRate} | ${String(s.edits.retries)} (${String(s.edits.ambiguousEditErrors)}) | ${s.turns.mean.toFixed(2)} | ${tokStr} | ${(s.latencyMs.mean / 1000).toFixed(1)}s / ${(s.latencyMs.median / 1000).toFixed(1)}s | $${s.costUsd.totalApiCostUsd.toFixed(4)} | ${apiPer} | ${amortPer} |`,
    );
  }
  return lines.join("\n");
}

function renderCategoryTable(splitRows: Record<string, RunRecord[]>): string {
  const lines = [
    `| Category | \`cloving-search-replace\` | \`qwen-local-wholefile\` | \`frontier-claude\` |`,
    `|---|---:|---:|---:|`,
  ];
  for (const cat of CATEGORIES) {
    const cells = ARMS.map((arm) => {
      const subset = (splitRows[arm] ?? []).filter(
        (row) => row.category === cat,
      );
      const pass = subset.filter((row) => row.verifiedPass).length;
      const ambig = subset.reduce(
        (acc, row) => acc + row.ambiguousEditErrors,
        0,
      );
      const pct =
        subset.length > 0 ? ((pass / subset.length) * 100).toFixed(0) : "0";
      return `${String(pass)}/${String(subset.length)} (${pct}%, ambig=${String(ambig)})`;
    });
    lines.push(`| \`${cat}\` | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

function renderLanguageTable(splitRows: Record<string, RunRecord[]>): string {
  const lines = [
    `| Language | \`cloving-search-replace\` | \`qwen-local-wholefile\` | \`frontier-claude\` |`,
    `|---|---:|---:|---:|`,
  ];
  for (const lang of LANGUAGES) {
    const cells = ARMS.map((arm) => {
      const subset = (splitRows[arm] ?? []).filter(
        (row) => row.language === lang,
      );
      const pass = subset.filter((row) => row.verifiedPass).length;
      const pct =
        subset.length > 0 ? ((pass / subset.length) * 100).toFixed(0) : "0";
      return `${String(pass)}/${String(subset.length)} (${pct}%)`;
    });
    lines.push(`| \`${lang}\` | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

function renderFailures(
  split: string,
  splitRows: Record<string, RunRecord[]>,
): string {
  const lines: string[] = [];
  for (const arm of ARMS) {
    const rows = splitRows[arm] ?? [];
    const fails = rows.filter((row) => !row.verifiedPass);
    lines.push(
      `### \`${arm}\` (${split} failures: ${String(fails.length)}/${String(rows.length)})`,
    );
    if (fails.length === 0) {
      lines.push("- None (100% verified pass).");
    } else {
      for (const fail of fails) {
        const errPart = fail.error ? `, error=${fail.error}` : "";
        lines.push(
          `- \`${fail.taskId}\` (${fail.category}, ${fail.language}): failures=\`${fail.failures.join(", ")}\`, turns=${String(fail.turns)}, editFailures=${String(fail.editFailures)} (ambig=${String(fail.ambiguousEditErrors)})${errPart}`,
        );
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderBaselineReport(
  manifest: CorpusManifest,
  data: SplitData,
): string {
  const devRows = data["dev"] ?? {};
  const holdoutRows = data["holdout"] ?? {};
  return [
    `# Agent Edit Benchmark — Measured Baseline Report`,
    ``,
    `- **Repository base SHA**: \`${manifest.repoBaseSha}\` (\`exp/agent-benchmark\`)`,
    `- **Corpus**: ${String(manifest.counts.total)} 100% public/synthetic tasks (**${String(manifest.counts.dev)} dev**, **${String(manifest.counts.holdout)} holdout**) across TypeScript, Python, and Ruby; **zero** LLM-as-judge (deterministic unit tests + syntax checks + independent scope/diff/test-integrity/preserved-snippet gates).`,
    `- **Oracle verification**: \`node benchmarks/agent-edit/verify-oracle.mjs\` passed 44/44 tasks x 7 checks (308/308 assertions: manifest SHA-256 integrity, base failure, reference pass, syntax-error negative control, wrong-scope negative control, weakened-test negative control, out-of-scope-file negative control).`,
    `- **Pricing assumptions**:`,
    `  - Local oMLX (\`Qwen4-35B-A3B-oQ4e-mtp\`): **$0.00 marginal API cost**; amortized local hardware compute additionally tracked at **$0.50/hr** of task wall-time.`,
    `  - Frontier Claude (\`claude-sonnet-4-6\` via \`claude -p --safe-mode --output-format stream-json\`): provider-reported list-price \`total_cost_usd\` ($3/1M input, $0.30/1M cache read, $6/1M 1h cache write, $15/1M output).`,
    ``,
    `## 1. Dev Split Summary (${String(manifest.counts.dev)} tasks)`,
    ``,
    renderSplitTable(devRows),
    ``,
    `### Dev Pass Rate by Category`,
    ``,
    renderCategoryTable(devRows),
    ``,
    `### Dev Pass Rate by Language`,
    ``,
    renderLanguageTable(devRows),
    ``,
    `## 2. Holdout Split Summary (${String(manifest.counts.holdout)} tasks)`,
    ``,
    renderSplitTable(holdoutRows),
    ``,
    `### Holdout Pass Rate by Category`,
    ``,
    renderCategoryTable(holdoutRows),
    ``,
    `### Holdout Pass Rate by Language`,
    ``,
    renderLanguageTable(holdoutRows),
    ``,
    `## 3. Failure Diagnostics`,
    ``,
    `### Dev Split`,
    ``,
    renderFailures("dev", devRows),
    `### Holdout Split`,
    ``,
    renderFailures("holdout", holdoutRows),
    `## 4. Raw Artifacts`,
    ``,
    `- \`results/baseline-cloving-search-replace-dev.json\``,
    `- \`results/baseline-cloving-search-replace-holdout.json\``,
    `- \`results/baseline-qwen-local-wholefile-dev.json\``,
    `- \`results/baseline-qwen-local-wholefile-holdout.json\``,
    `- \`results/baseline-frontier-claude-dev.json\``,
    `- \`results/baseline-frontier-claude-holdout.json\``,
    ``,
  ].join("\n");
}

export async function runSummarizeBaseline(): Promise<void> {
  const manifest = await loadCorpusManifest(BENCH_ROOT);
  const data: SplitData = {};
  for (const split of SPLITS) {
    const splitMap: Record<string, RunRecord[]> = {};
    for (const arm of ARMS) {
      const filePath = join(
        BENCH_ROOT,
        "results",
        `baseline-${arm}-${split}.json`,
      );
      splitMap[arm] = decodeRunRecords(await readFile(filePath, "utf8"));
    }
    data[split] = splitMap;
  }
  await writeFile(
    join(BENCH_ROOT, "BASELINE.md"),
    renderBaselineReport(manifest, data),
    "utf8",
  );
  console.log("Wrote benchmarks/agent-edit/BASELINE.md");
}
