import { formatAmount } from "./currency.ts";

export interface InvoiceLine {
  readonly label: string;
  readonly cents: number;
}

export function renderInvoiceLine(line: InvoiceLine, currency: string): string {
  return `${line.label}: ${formatAmount(line.cents, { currency })}`;
}
