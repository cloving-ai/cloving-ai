import type { ComparisonReport } from "./compare-types.ts";
import type { NumericDelta, WilsonInterval } from "./types.ts";

function fmtPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtCi(w: WilsonInterval): string {
  return `${String(w.k)}/${String(w.n)} (${fmtPct(w.rate)}, 95% CI [${fmtPct(w.low)}, ${fmtPct(w.high)}])`;
}

function fmtDelta(delta: NumericDelta | undefined, suffix = ""): string {
  if (!delta) return "n/a";
  const sign = delta.delta > 0 ? "+" : "";
  let pctStr = "n/a";
  if (delta.deltaPct !== null) {
    const pctSign = delta.deltaPct > 0 ? "+" : "";
    pctStr = `${pctSign}${String(delta.deltaPct)}%`;
  }
  return `${sign}${String(delta.delta)}${suffix} (${pctStr})`;
}

function renderTaxonomySection(cmp: ComparisonReport): string[] {
  const taxKeys = Object.keys(cmp.failureTaxonomyDelta);
  if (taxKeys.length === 0)
    return [`- Zero failures in both baseline and candidate.`];
  const lines = [
    `| Failure Class | Baseline | Candidate | Delta |`,
    `|---|---:|---:|---:|`,
  ];
  for (const key of taxKeys) {
    const row = cmp.failureTaxonomyDelta[key];
    if (!row) continue;
    const sign = row.delta > 0 ? "+" : "";
    lines.push(
      `| \`${key}\` | ${String(row.baseline)} | ${String(row.candidate)} | ${sign}${String(row.delta)} |`,
    );
  }
  return lines;
}

export function renderComparisonMarkdown(cmp: ComparisonReport): string {
  const b = cmp.baseline;
  const c = cmp.candidate;
  const m = cmp.pairedPassComparison;
  const d = cmp.deltas;
  const impText =
    cmp.improvements.length === 0
      ? "None"
      : cmp.improvements.map((item) => `\`${item.taskId}\``).join(", ");
  const regText =
    cmp.regressions.length === 0
      ? "None"
      : cmp.regressions
          .map((item) => `\`${item.taskId}\` (${item.candidateFailureClass})`)
          .join(", ");
  return [
    `# Agent Edit Benchmark Comparison`,
    ``,
    `- **Baseline**: \`${cmp.baselineLabel}\` (\`${b.modelId}\`, split=\`${b.split}\`)`,
    `- **Candidate**: \`${cmp.candidateLabel}\` (\`${c.modelId}\`, split=\`${c.split}\`)`,
    `- **Paired Tasks**: ${String(cmp.pairing.matchedTasks)} matched (exact set match: \`${String(cmp.pairing.exactTaskSetMatch)}\`)`,
    ``,
    `## 1. Headline Metrics & Statistical Significance`,
    ``,
    `| Metric | Baseline | Candidate | Delta |`,
    `|---|---:|---:|---:|`,
    `| Verified Pass (Wilson 95% CI) | ${fmtCi(b.verifiedPassWilson95)} | ${fmtCi(c.verifiedPassWilson95)} | ${fmtDelta(d["verifiedPassCount"])} |`,
    `| Mean / Median Wall Time (ms) | ${String(b.latencyMs.mean)} / ${String(b.latencyMs.median)} | ${String(c.latencyMs.mean)} / ${String(c.latencyMs.median)} | ${fmtDelta(d["meanWallTimeMs"], "ms")} / ${fmtDelta(d["medianWallTimeMs"], "ms")} |`,
    `| Total Tokens (Mean / Task) | ${String(b.tokens.totalTokens)} (${String(b.tokens.meanTotalTokens)}) | ${String(c.tokens.totalTokens)} (${String(c.tokens.meanTotalTokens)}) | ${fmtDelta(d["totalTokens"])} |`,
    `| Output Tokens | ${String(b.tokens.outputTokens)} | ${String(c.tokens.outputTokens)} | ${fmtDelta(d["outputTokens"])} |`,
    `| Mean Turns | ${String(b.turns.mean)} | ${String(c.turns.mean)} | ${fmtDelta(d["meanTurns"])} |`,
    `| Edit Retries / Failures / Invalid / Ambig | ${String(b.edits.retries)} / ${String(b.edits.editFailures)} / ${String(b.edits.invalidEdits)} / ${String(b.edits.ambiguousEditErrors)} | ${String(c.edits.retries)} / ${String(c.edits.editFailures)} / ${String(c.edits.invalidEdits)} / ${String(c.edits.ambiguousEditErrors)} | ${fmtDelta(d["retries"])} / ${fmtDelta(d["editFailures"])} / ${fmtDelta(d["invalidEdits"])} / ${fmtDelta(d["ambiguousEditErrors"])} |`,
    `| Total API Cost (USD) | $${b.costUsd.totalApiCostUsd.toFixed(4)} | $${c.costUsd.totalApiCostUsd.toFixed(4)} | ${fmtDelta(d["totalApiCostUsd"], " USD")} |`,
    `| Amortized Compute (USD) | $${b.costUsd.totalAmortizedComputeUsd.toFixed(4)} | $${c.costUsd.totalAmortizedComputeUsd.toFixed(4)} | ${fmtDelta(d["totalAmortizedComputeUsd"], " USD")} |`,
    ``,
    `### Paired McNemar Test`,
    ``,
    `- Contingency: bothPass=\`${String(m.bothPass)}\`, baselineOnlyPass=\`${String(m.baselineOnlyPass)}\`, candidateOnlyPass=\`${String(m.candidateOnlyPass)}\`, bothFail=\`${String(m.bothFail)}\``,
    `- Paired Pass-Rate Delta: **${(m.deltaPassRate * 100).toFixed(2)}%** (95% CI [${(m.deltaCi95[0] * 100).toFixed(2)}%, ${(m.deltaCi95[1] * 100).toFixed(2)}%])`,
    `- Exact Two-Sided McNemar p-value: \`${String(m.exactPValue)}\` (continuity-corrected chi2=\`${String(m.chiSquaredCorrected)}\`, significant at alpha=0.05: \`${String(m.statisticallySignificantAt05)}\`)`,
    ``,
    `## 2. Failure Taxonomy Delta`,
    ``,
    ...renderTaxonomySection(cmp),
    ``,
    `## 3. Regressions & Improvements`,
    ``,
    `- **Improvements** (${String(cmp.improvements.length)}): ${impText}`,
    `- **Regressions** (${String(cmp.regressions.length)}): ${regText}`,
    ``,
  ].join("\n");
}
