import { formatAmount } from "./currency.ts";
import { renderInvoiceLine, type InvoiceLine } from "./invoice.ts";

export function renderSummary(lines: readonly InvoiceLine[], currency: string): string {
  const rendered = lines.map((l) => renderInvoiceLine(l, currency));
  const total = lines.reduce((sum, l) => sum + l.cents, 0);
  rendered.push(`TOTAL: ${formatAmount(total, { currency, showCode: true })}`);
  return rendered.join("\n");
}
