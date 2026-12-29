// COMPLIANCE-NOTICE-REV-4: Preserve statutory rate table and audit helpers.
// Section 1: Regional codes and rounding policy documentation.
// Section 2: All values are denominated in integer minor units (cents).
// Section 3: Historical revision inserted 35 lines ahead of legacy functions.
// Section 4: Do not renumber jurisdiction IDs.
// Section 5: Audit trail requires deterministic rounding.
// Section 6: Exemptions override rate calculation completely.
// Section 7: Zero or negative taxable bases always yield zero tax.
// Section 8: End of compliance banner.

export const JURISDICTION_RATES: Readonly<Record<string, number>> = {
  ALPHA: 0.05,
  BETA: 0.0625,
  GAMMA: 0.085,
  DELTA: 0.1,
  EPSILON: 0.0,
};

export function normalizeJurisdiction(code: string): string {
  return code.trim().toUpperCase();
}

export function lookupRate(code: string): number {
  const key = normalizeJurisdiction(code);
  const rate = JURISDICTION_RATES[key];
  if (rate === undefined) {
    throw new Error(`Unknown jurisdiction: ${code}`);
  }
  return rate;
}

export function computeTaxableBase(grossCents: number, deductionCents: number): number {
  return Math.max(0, grossCents - deductionCents);
}

export function formatTaxLine(label: string, cents: number): string {
  return `${label}: ${cents}`;
}

export function computeTax(
  grossCents: number,
  deductionCents: number,
  jurisdiction: string,
  exempt = false,
): number {
  if (exempt) return 0;
  const base = computeTaxableBase(grossCents, deductionCents);
  const rate = lookupRate(jurisdiction);
  return Math.floor(base * rate + 0.5);
}
