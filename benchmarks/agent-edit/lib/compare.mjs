import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Computes the Wilson score 95% confidence interval for a binomial proportion k/n.
 * Returns bounds rounded to 6 decimal places in [0, 1].
 */
export function wilsonInterval(successes, total, z = 1.959963984540054) {
  if (total <= 0) {
    return { rate: 0, low: 0, high: 0, n: 0, k: 0 };
  }
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    k: successes,
    n: total,
    rate: Number(p.toFixed(6)),
    low: Number(Math.max(0, center - half).toFixed(6)),
    high: Number(Math.min(1, center + half).toFixed(6)),
  };
}

/**
 * Exact two-sided McNemar binomial test + continuity-corrected chi-squared statistic
 * on paired binary outcomes (n10 = baseline pass & candidate fail, n01 = baseline fail & candidate pass).
 */
export function pairedMcNemar({ bothPass, baselineOnlyPass, candidateOnlyPass, bothFail }) {
  const n = bothPass + baselineOnlyPass + candidateOnlyPass + bothFail;
  const b = baselineOnlyPass;
  const c = candidateOnlyPass;
  const discordant = b + c;

  let exactPValue = 1;
  if (discordant > 0) {
    const kMin = Math.min(b, c);
    // Sum exact binomial probabilities P(X <= kMin) for X ~ Bin(discordant, 0.5)
    // Computed in log-space for numerical stability across any discordant count.
    const logFact = [0];
    for (let i = 1; i <= discordant; i++) {
      logFact[i] = logFact[i - 1] + Math.log(i);
    }
    let tail = 0;
    const logHalfPow = -discordant * Math.LN2;
    for (let k = 0; k <= kMin; k++) {
      const logComb = logFact[discordant] - logFact[k] - logFact[discordant - k];
      tail += Math.exp(logComb + logHalfPow);
    }
    exactPValue = Math.min(1, 2 * tail);
  }

  const chiSquaredCorrected =
    discordant > 0 ? Math.pow(Math.max(0, Math.abs(c - b) - 1), 2) / discordant : 0;

  const deltaRate = n > 0 ? (c - b) / n : 0;
  // Standard error for paired proportion difference (Wald / Tango-adjacent)
  let deltaCi95Low = 0;
  let deltaCi95High = 0;
  if (n > 0) {
    const p10 = b / n;
    const p01 = c / n;
    const variance = Math.max(0, p01 + p10 - Math.pow(p01 - p10, 2)) / n;
    const se = Math.sqrt(variance);
    const z = 1.959963984540054;
    deltaCi95Low = Math.max(-1, deltaRate - z * se);
    deltaCi95High = Math.min(1, deltaRate + z * se);
  }

  return {
    n,
    bothPass,
    baselineOnlyPass: b,
    candidateOnlyPass: c,
    bothFail,
    discordant,
    deltaPassRate: Number(deltaRate.toFixed(6)),
    deltaCi95: [Number(deltaCi95Low.toFixed(6)), Number(deltaCi95High.toFixed(6))],
    chiSquaredCorrected: Number(chiSquaredCorrected.toFixed(6)),
    exactPValue: Number(exactPValue.toFixed(6)),
    statisticallySignificantAt05: exactPValue < 0.05,
  };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Classifies a benchmark task result record into a deterministic failure taxonomy label.
 */
export function classifyFailureRecord(rec) {
  if (rec.verifiedPass) return "pass";
  if (typeof rec.failureClass === "string" && rec.failureClass.length > 0 && rec.failureClass !== "pass") {
    return rec.failureClass;
  }
  const err = String(rec.error ?? "");
  const failures = Array.isArray(rec.failures) ? rec.failures : [];
  if (rec.budgetExceeded === "wallTimeoutMs" || /wall-time|timeout/i.test(err)) {
    return "budget_wall_time_exceeded";
  }
  if (rec.budgetExceeded === "maxTotalTokens" || /max-total-tokens/i.test(err)) {
    return "budget_tokens_exceeded";
  }
  if (rec.budgetExceeded === "maxTurns" || /max-turns/i.test(err)) {
    return "budget_turns_exceeded";
  }
  if (rec.budgetExceeded === "maxAttempts" || /max-attempts/i.test(err)) {
    return "budget_attempts_exceeded";
  }
  if (err) return "provider_or_runtime_error";
  if (failures.some((f) => f.startsWith("test-integrity:"))) return "test_weakening";
  if (failures.some((f) => f.startsWith("syntax:"))) return "syntax_error";
  if (failures.some((f) => f.startsWith("structural:"))) return "structural_guard_damaged";
  if (failures.some((f) => f.startsWith("scope:no-files-modified"))) return "no_edit";
  if (failures.some((f) => f.startsWith("scope:out-of-scope"))) return "out_of_scope";
  if (failures.some((f) => f.startsWith("scope:too-many-files"))) return "max_files_exceeded";
  if (failures.some((f) => f.startsWith("scope:diff-too-large"))) return "diff_budget_exceeded";
  if (failures.some((f) => f.startsWith("scope:"))) return "scope_violation";
  if (failures.some((f) => f.startsWith("tests:"))) return "test_failure";
  return "unknown_failure";
}

/**
 * Summarizes an array of task result records into a deterministic aggregate metrics object.
 */
export function summarizeRunRecords(rows) {
  const ordered = [...rows].sort((a, b) => String(a.taskId).localeCompare(String(b.taskId)));
  const n = ordered.length;
  const verifiedPass = ordered.filter((r) => Boolean(r.verifiedPass)).length;
  const testsOk = ordered.filter((r) => Boolean(r.testsOk)).length;
  const scopeOk = ordered.filter((r) => Boolean(r.scopeOk)).length;
  const testIntegrityOk = ordered.filter((r) => Boolean(r.testIntegrityOk)).length;
  const structuralOk = ordered.filter((r) => Boolean(r.structuralOk)).length;
  const syntaxOk = ordered.filter((r) => Boolean(r.syntaxOk)).length;

  const sum = (fn) => ordered.reduce((acc, r) => acc + (Number(fn(r)) || 0), 0);

  const turns = sum((r) => r.turns);
  const retries = sum((r) => r.retries);
  const apiRetries = sum((r) => r.apiRetries);
  const editAttempts = sum((r) => r.editAttempts);
  const editSuccesses = sum((r) => r.editSuccesses);
  const editFailures = sum((r) => r.editFailures);
  const invalidEdits = sum((r) => r.invalidEdits);
  const ambiguousEditErrors = sum((r) => r.ambiguousEditErrors);
  const testRuns = sum((r) => r.testRuns);

  const inputTokens = sum((r) => r.inputTokens);
  const cachedInputTokens = sum((r) => r.cachedInputTokens);
  const cacheCreationTokens = sum((r) => r.cacheCreationTokens);
  const outputTokens = sum((r) => r.outputTokens);
  const reasoningTokens = sum((r) => r.reasoningTokens);
  const totalTokens = sum((r) => r.totalTokens);

  const wallTimes = ordered.map((r) => Number(r.wallTimeMs) || 0);
  const totalWallTimeMs = sum((r) => r.wallTimeMs);
  const totalApiCostUsd = sum((r) => r.apiCostUsd);
  const totalAmortizedComputeUsd = sum((r) => r.amortizedComputeUsd);

  const failureTaxonomy = {};
  for (const r of ordered) {
    const cls = classifyFailureRecord(r);
    if (cls !== "pass") {
      failureTaxonomy[cls] = (failureTaxonomy[cls] ?? 0) + 1;
    }
  }
  const sortedTaxonomy = Object.fromEntries(
    Object.entries(failureTaxonomy).sort(([a], [b]) => a.localeCompare(b)),
  );

  const byCategory = {};
  const byLanguage = {};
  for (const r of ordered) {
    const cat = r.category ?? "unknown";
    const lang = r.language ?? "unknown";
    byCategory[cat] ??= { pass: 0, total: 0 };
    byCategory[cat].total += 1;
    if (r.verifiedPass) byCategory[cat].pass += 1;
    byLanguage[lang] ??= { pass: 0, total: 0 };
    byLanguage[lang].total += 1;
    if (r.verifiedPass) byLanguage[lang].pass += 1;
  }

  const categorySummary = {};
  for (const cat of Object.keys(byCategory).sort()) {
    categorySummary[cat] = wilsonInterval(byCategory[cat].pass, byCategory[cat].total);
  }
  const languageSummary = {};
  for (const lang of Object.keys(byLanguage).sort()) {
    languageSummary[lang] = wilsonInterval(byLanguage[lang].pass, byLanguage[lang].total);
  }

  return {
    arm: ordered[0]?.arm ?? "unknown",
    modelId: ordered[0]?.modelId ?? "unknown",
    split: ordered[0]?.split ?? "unknown",
    taskCount: n,
    verifiedPass,
    verifiedPassWilson95: wilsonInterval(verifiedPass, n),
    gates: {
      testsOk,
      scopeOk,
      testIntegrityOk,
      structuralOk,
      syntaxOk,
    },
    edits: {
      editAttempts,
      editSuccesses,
      editFailures,
      invalidEdits,
      ambiguousEditErrors,
      editApplyRate: editAttempts > 0 ? Number((editSuccesses / editAttempts).toFixed(6)) : null,
      retries,
      apiRetries,
      meanRetries: n > 0 ? Number((retries / n).toFixed(4)) : 0,
    },
    turns: {
      total: turns,
      mean: n > 0 ? Number((turns / n).toFixed(4)) : 0,
      testRuns,
    },
    tokens: {
      inputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
      totalTokens,
      meanTotalTokens: n > 0 ? Math.round(totalTokens / n) : 0,
    },
    latencyMs: {
      total: totalWallTimeMs,
      mean: n > 0 ? Math.round(totalWallTimeMs / n) : 0,
      median: Math.round(median(wallTimes)),
      p95: Math.round(percentile(wallTimes, 0.95)),
    },
    costUsd: {
      totalApiCostUsd: Number(totalApiCostUsd.toFixed(6)),
      apiCostPerVerified: verifiedPass > 0 ? Number((totalApiCostUsd / verifiedPass).toFixed(6)) : null,
      totalAmortizedComputeUsd: Number(totalAmortizedComputeUsd.toFixed(6)),
      amortizedComputePerVerified:
        verifiedPass > 0 ? Number((totalAmortizedComputeUsd / verifiedPass).toFixed(6)) : null,
    },
    failureTaxonomy: sortedTaxonomy,
    byCategory: categorySummary,
    byLanguage: languageSummary,
  };
}

function numericDelta(baseVal, candVal) {
  const b = Number(baseVal) || 0;
  const c = Number(candVal) || 0;
  const abs = Number((c - b).toFixed(6));
  const pct = b === 0 ? (c === 0 ? 0 : null) : Number((((c - b) / b) * 100).toFixed(2));
  return { baseline: b, candidate: c, delta: abs, deltaPct: pct };
}

/**
 * Loads results JSONL (and optional sibling run-manifest.json) from either a JSONL file path
 * or a run directory containing `results.jsonl`.
 */
export async function loadRunArtifact(pathOrDir) {
  let resultsPath = pathOrDir;
  let manifestPath = null;
  if (!pathOrDir.endsWith(".jsonl")) {
    resultsPath = join(pathOrDir, "results.jsonl");
    manifestPath = join(pathOrDir, "run-manifest.json");
  } else {
    manifestPath = join(pathOrDir.slice(0, pathOrDir.lastIndexOf("/")), "run-manifest.json");
  }

  const raw = await readFile(resultsPath, "utf8");
  const records = raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  let runManifest = null;
  if (manifestPath) {
    try {
      runManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch {
      runManifest = null;
    }
  }

  return { resultsPath, records, runManifest };
}

/**
 * Produces a canonical, deterministic machine-readable comparison object
 * between baseline and candidate benchmark runs.
 */
export function compareRuns({
  baselineRecords,
  candidateRecords,
  baselineLabel = null,
  candidateLabel = null,
  baselineManifest = null,
  candidateManifest = null,
}) {
  const baseById = new Map(baselineRecords.map((r) => [r.taskId, r]));
  const candById = new Map(candidateRecords.map((r) => [r.taskId, r]));

  const matchedIds = [...baseById.keys()].filter((id) => candById.has(id)).sort();
  const baselineOnlyIds = [...baseById.keys()].filter((id) => !candById.has(id)).sort();
  const candidateOnlyIds = [...candById.keys()].filter((id) => !baseById.has(id)).sort();

  const matchedBase = matchedIds.map((id) => baseById.get(id));
  const matchedCand = matchedIds.map((id) => candById.get(id));

  const baseSummary = summarizeRunRecords(matchedBase);
  const candSummary = summarizeRunRecords(matchedCand);

  let bothPass = 0;
  let baselineOnlyPass = 0;
  let candidateOnlyPass = 0;
  let bothFail = 0;
  const regressions = [];
  const improvements = [];

  for (const id of matchedIds) {
    const b = baseById.get(id);
    const c = candById.get(id);
    const bp = Boolean(b.verifiedPass);
    const cp = Boolean(c.verifiedPass);
    if (bp && cp) {
      bothPass += 1;
    } else if (bp && !cp) {
      baselineOnlyPass += 1;
      regressions.push({
        taskId: id,
        category: c.category ?? b.category,
        language: c.language ?? b.language,
        candidateFailureClass: classifyFailureRecord(c),
        candidateFailures: c.failures ?? [],
        candidateError: c.error ?? null,
      });
    } else if (!bp && cp) {
      candidateOnlyPass += 1;
      improvements.push({
        taskId: id,
        category: c.category ?? b.category,
        language: c.language ?? b.language,
        baselineFailureClass: classifyFailureRecord(b),
        baselineFailures: b.failures ?? [],
      });
    } else {
      bothFail += 1;
    }
  }

  const mcnemar = pairedMcNemar({ bothPass, baselineOnlyPass, candidateOnlyPass, bothFail });

  const allFailureClasses = [
    ...new Set([
      ...Object.keys(baseSummary.failureTaxonomy),
      ...Object.keys(candSummary.failureTaxonomy),
    ]),
  ].sort();
  const failureTaxonomyDelta = {};
  for (const cls of allFailureClasses) {
    const bCount = baseSummary.failureTaxonomy[cls] ?? 0;
    const cCount = candSummary.failureTaxonomy[cls] ?? 0;
    failureTaxonomyDelta[cls] = {
      baseline: bCount,
      candidate: cCount,
      delta: cCount - bCount,
    };
  }

  return {
    comparisonSchemaVersion: "1.0.0",
    baselineLabel: baselineLabel ?? baseSummary.arm,
    candidateLabel: candidateLabel ?? candSummary.arm,
    pairing: {
      matchedTasks: matchedIds.length,
      baselineOnlyTasks: baselineOnlyIds,
      candidateOnlyTasks: candidateOnlyIds,
      exactTaskSetMatch: baselineOnlyIds.length === 0 && candidateOnlyIds.length === 0,
    },
    provenance: {
      baselineManifestSha256: baselineManifest?.corpus?.corpusManifestSha256 ?? null,
      candidateManifestSha256: candidateManifest?.corpus?.corpusManifestSha256 ?? null,
      baselineHarnessSha256: baselineManifest?.harness?.harnessSha256 ?? null,
      candidateHarnessSha256: candidateManifest?.harness?.harnessSha256 ?? null,
      baselineModelId: baseSummary.modelId,
      candidateModelId: candSummary.modelId,
    },
    baseline: baseSummary,
    candidate: candSummary,
    pairedPassComparison: mcnemar,
    deltas: {
      verifiedPassCount: numericDelta(baseSummary.verifiedPass, candSummary.verifiedPass),
      totalTokens: numericDelta(baseSummary.tokens.totalTokens, candSummary.tokens.totalTokens),
      meanTotalTokens: numericDelta(
        baseSummary.tokens.meanTotalTokens,
        candSummary.tokens.meanTotalTokens,
      ),
      outputTokens: numericDelta(baseSummary.tokens.outputTokens, candSummary.tokens.outputTokens),
      meanWallTimeMs: numericDelta(baseSummary.latencyMs.mean, candSummary.latencyMs.mean),
      medianWallTimeMs: numericDelta(baseSummary.latencyMs.median, candSummary.latencyMs.median),
      totalApiCostUsd: numericDelta(
        baseSummary.costUsd.totalApiCostUsd,
        candSummary.costUsd.totalApiCostUsd,
      ),
      totalAmortizedComputeUsd: numericDelta(
        baseSummary.costUsd.totalAmortizedComputeUsd,
        candSummary.costUsd.totalAmortizedComputeUsd,
      ),
      meanTurns: numericDelta(baseSummary.turns.mean, candSummary.turns.mean),
      retries: numericDelta(baseSummary.edits.retries, candSummary.edits.retries),
      editAttempts: numericDelta(baseSummary.edits.editAttempts, candSummary.edits.editAttempts),
      editFailures: numericDelta(baseSummary.edits.editFailures, candSummary.edits.editFailures),
      invalidEdits: numericDelta(baseSummary.edits.invalidEdits, candSummary.edits.invalidEdits),
      ambiguousEditErrors: numericDelta(
        baseSummary.edits.ambiguousEditErrors,
        candSummary.edits.ambiguousEditErrors,
      ),
    },
    failureTaxonomyDelta,
    regressions,
    improvements,
  };
}

function fmtPct(rate) {
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtCi(w) {
  return `${w.k}/${w.n} (${fmtPct(w.rate)}, 95% CI [${fmtPct(w.low)}, ${fmtPct(w.high)}])`;
}

function fmtDelta(d, suffix = "") {
  const sign = d.delta > 0 ? "+" : "";
  const pctStr = d.deltaPct === null ? "n/a" : `${d.deltaPct > 0 ? "+" : ""}${d.deltaPct}%`;
  return `${sign}${d.delta}${suffix} (${pctStr})`;
}

/**
 * Renders a concise Markdown comparison summary from `compareRuns()` output.
 */
export function renderComparisonMarkdown(cmp) {
  const b = cmp.baseline;
  const c = cmp.candidate;
  const m = cmp.pairedPassComparison;
  const d = cmp.deltas;

  const lines = [
    `# Agent Edit Benchmark Comparison`,
    ``,
    `- **Baseline**: \`${cmp.baselineLabel}\` (\`${b.modelId}\`, split=\`${b.split}\`)`,
    `- **Candidate**: \`${cmp.candidateLabel}\` (\`${c.modelId}\`, split=\`${c.split}\`)`,
    `- **Paired Tasks**: ${cmp.pairing.matchedTasks} matched (exact set match: \`${cmp.pairing.exactTaskSetMatch}\`)`,
    ``,
    `## 1. Headline Metrics & Statistical Significance`,
    ``,
    `| Metric | Baseline | Candidate | Delta |`,
    `|---|---:|---:|---:|`,
    `| Verified Pass (Wilson 95% CI) | ${fmtCi(b.verifiedPassWilson95)} | ${fmtCi(c.verifiedPassWilson95)} | ${fmtDelta(d.verifiedPassCount)} |`,
    `| Mean / Median Wall Time (ms) | ${b.latencyMs.mean} / ${b.latencyMs.median} | ${c.latencyMs.mean} / ${c.latencyMs.median} | ${fmtDelta(d.meanWallTimeMs, "ms")} / ${fmtDelta(d.medianWallTimeMs, "ms")} |`,
    `| Total Tokens (Mean / Task) | ${b.tokens.totalTokens} (${b.tokens.meanTotalTokens}) | ${c.tokens.totalTokens} (${c.tokens.meanTotalTokens}) | ${fmtDelta(d.totalTokens)} |`,
    `| Output Tokens | ${b.tokens.outputTokens} | ${c.tokens.outputTokens} | ${fmtDelta(d.outputTokens)} |`,
    `| Mean Turns | ${b.turns.mean} | ${c.turns.mean} | ${fmtDelta(d.meanTurns)} |`,
    `| Edit Retries / Failures / Invalid / Ambig | ${b.edits.retries} / ${b.edits.editFailures} / ${b.edits.invalidEdits} / ${b.edits.ambiguousEditErrors} | ${c.edits.retries} / ${c.edits.editFailures} / ${c.edits.invalidEdits} / ${c.edits.ambiguousEditErrors} | ${fmtDelta(d.retries)} / ${fmtDelta(d.editFailures)} / ${fmtDelta(d.invalidEdits)} / ${fmtDelta(d.ambiguousEditErrors)} |`,
    `| Total API Cost (USD) | $${b.costUsd.totalApiCostUsd.toFixed(4)} | $${c.costUsd.totalApiCostUsd.toFixed(4)} | ${fmtDelta(d.totalApiCostUsd, " USD")} |`,
    `| Amortized Compute (USD) | $${b.costUsd.totalAmortizedComputeUsd.toFixed(4)} | $${c.costUsd.totalAmortizedComputeUsd.toFixed(4)} | ${fmtDelta(d.totalAmortizedComputeUsd, " USD")} |`,
    ``,
    `### Paired McNemar Test`,
    ``,
    `- Contingency: bothPass=\`${m.bothPass}\`, baselineOnlyPass=\`${m.baselineOnlyPass}\`, candidateOnlyPass=\`${m.candidateOnlyPass}\`, bothFail=\`${m.bothFail}\``,
    `- Paired Pass-Rate Delta: **${(m.deltaPassRate * 100).toFixed(2)}%** (95% CI [${(m.deltaCi95[0] * 100).toFixed(2)}%, ${(m.deltaCi95[1] * 100).toFixed(2)}%])`,
    `- Exact Two-Sided McNemar p-value: \`${m.exactPValue}\` (continuity-corrected chi²=\`${m.chiSquaredCorrected}\`, significant at alpha=0.05: \`${m.statisticallySignificantAt05}\`)`,
    ``,
    `## 2. Failure Taxonomy Delta`,
    ``,
  ];

  const taxKeys = Object.keys(cmp.failureTaxonomyDelta);
  if (taxKeys.length === 0) {
    lines.push(`- Zero failures in both baseline and candidate.`);
  } else {
    lines.push(`| Failure Class | Baseline | Candidate | Delta |`);
    lines.push(`|---|---:|---:|---:|`);
    for (const k of taxKeys) {
      const row = cmp.failureTaxonomyDelta[k];
      const sign = row.delta > 0 ? "+" : "";
      lines.push(`| \`${k}\` | ${row.baseline} | ${row.candidate} | ${sign}${row.delta} |`);
    }
  }

  lines.push(``);
  lines.push(`## 3. Regressions & Improvements`);
  lines.push(``);
  lines.push(`- **Improvements** (${cmp.improvements.length}): ${cmp.improvements.length === 0 ? "None" : cmp.improvements.map((i) => `\`${i.taskId}\``).join(", ")}`);
  lines.push(`- **Regressions** (${cmp.regressions.length}): ${cmp.regressions.length === 0 ? "None" : cmp.regressions.map((r) => `\`${r.taskId}\` (${r.candidateFailureClass})`).join(", ")}`);
  lines.push(``);

  return lines.join("\n");
}
