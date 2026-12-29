export type Locale = "en" | "de" | "fr" | "ja";

export function formatStatusBanner(locale: Locale, count: number, label: string): string {
  if (locale === "en") {
    return `🚀 ${count} task${count === 1 ? "" : "s"} completed — “${label}”`;
  }
  if (locale === "de") {
    return `⚠️ ${count} Aufgabe${count === 1 ? "" : "n"} abgeschlossen — „${label}“`;
  }
  if (locale === "fr") {
    return `🚀 ${count} tâches réussies — « ${label} »`;
  }
  return `🚀 ${count} tasks — 「${label}」`;
}
