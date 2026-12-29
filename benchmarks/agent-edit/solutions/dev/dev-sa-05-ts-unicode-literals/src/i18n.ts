export type Locale = "en" | "de" | "fr" | "ja";

export function formatStatusBanner(locale: Locale, count: number, label: string): string {
  if (locale === "en") {
    return `🚀 ${count} task${count === 1 ? "" : "s"} completed — “${label}”`;
  }
  if (locale === "de") {
    return `⚠️ ${count} Aufgabe${count === 1 ? "" : "n"} abgeschlossen — „${label}“`;
  }
  if (locale === "fr") {
    const noun = count === 1 ? "tâche réussie" : "tâches réussies";
    return `🚀 ${count} ${noun} — « ${label} »`;
  }
  return `🚀 ${count}件のタスクが完了しました — 「${label}」`;
}
