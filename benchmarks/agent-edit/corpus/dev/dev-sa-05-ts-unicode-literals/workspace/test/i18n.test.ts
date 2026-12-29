import assert from "node:assert/strict";
import { test } from "node:test";
import { formatStatusBanner } from "../src/i18n.ts";

test("formats fr and ja Unicode banners while keeping en and de intact", () => {
  assert.equal(formatStatusBanner("en", 1, "café"), "🚀 1 task completed — “café”");
  assert.equal(formatStatusBanner("de", 2, "naïve"), "⚠️ 2 Aufgaben abgeschlossen — „naïve“");
  assert.equal(formatStatusBanner("fr", 1, "café"), "🚀 1 tâche réussie — « café »");
  assert.equal(formatStatusBanner("fr", 3, "café"), "🚀 3 tâches réussies — « café »");
  assert.equal(formatStatusBanner("ja", 5, "日本語"), "🚀 5件のタスクが完了しました — 「日本語」");
});
