const SYMBOLS: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

export function formatAmount(cents: number, currency: string): string {
  const sym = SYMBOLS[currency] ?? `${currency} `;
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${sym}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
