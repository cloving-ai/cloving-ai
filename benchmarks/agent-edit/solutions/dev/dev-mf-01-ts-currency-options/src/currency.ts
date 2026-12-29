const SYMBOLS: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

export interface FormatAmountOptions {
  readonly currency: string;
  readonly showCode?: boolean;
}

export function formatAmount(cents: number, options: FormatAmountOptions): string {
  const sym = SYMBOLS[options.currency] ?? `${options.currency} `;
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const base = `${sign}${sym}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return options.showCode ? `${base} ${options.currency}` : base;
}
