# Agent Edit Benchmark Comparison

- **Baseline**: `frozen-z32.1:cloving-search-replace:holdout` (`Qwen4-35B-A3B-oQ4e-mtp`, split=`holdout`)
- **Candidate**: `repro-harness:cloving-search-replace:holdout` (`Qwen4-35B-A3B-oQ4e-mtp`, split=`holdout`)
- **Paired Tasks**: 12 matched (exact set match: `true`)

## 1. Headline Metrics & Statistical Significance

| Metric | Baseline | Candidate | Delta |
|---|---:|---:|---:|
| Verified Pass (Wilson 95% CI) | 12/12 (100.0%, 95% CI [75.8%, 100.0%]) | 12/12 (100.0%, 95% CI [75.8%, 100.0%]) | 0 (0%) |
| Mean / Median Wall Time (ms) | 13557 / 11484 | 74948 / 54104 | +61391ms (+452.84%) / +42620ms (+371.13%) |
| Total Tokens (Mean / Task) | 98368 (8197) | 102981 (8582) | +4613 (+4.69%) |
| Output Tokens | 7528 | 7226 | -302 (-4.01%) |
| Mean Turns | 4.9167 | 5.0833 | +0.1666 (+3.39%) |
| Edit Retries / Failures / Invalid / Ambig | 0 / 0 / 0 / 0 | 10 / 0 / 0 / 0 | +10 (n/a) / 0 (0%) / 0 (0%) / 0 (0%) |
| Total API Cost (USD) | $0.0000 | $0.0000 | 0 USD (0%) |
| Amortized Compute (USD) | $0.0226 | $0.1249 | +0.102318 USD (+452.83%) |

### Paired McNemar Test

- Contingency: bothPass=`12`, baselineOnlyPass=`0`, candidateOnlyPass=`0`, bothFail=`0`
- Paired Pass-Rate Delta: **0.00%** (95% CI [0.00%, 0.00%])
- Exact Two-Sided McNemar p-value: `1` (continuity-corrected chi²=`0`, significant at alpha=0.05: `false`)

## 2. Failure Taxonomy Delta

- Zero failures in both baseline and candidate.

## 3. Regressions & Improvements

- **Improvements** (0): None
- **Regressions** (0): None
