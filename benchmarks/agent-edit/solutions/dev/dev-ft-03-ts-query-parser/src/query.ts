export type QueryValue = string | string[];

function decodePart(s: string): string {
  return decodeURIComponent(s.replaceAll("+", " "));
}

export function parseQuery(raw: string): Record<string, QueryValue> {
  const out: Record<string, QueryValue> = {};
  const trimmed = raw.startsWith("?") ? raw.slice(1) : raw;
  if (!trimmed) return out;
  for (const part of trimmed.split("&")) {
    if (!part) continue;
    const eqIdx = part.indexOf("=");
    const rawKey = eqIdx < 0 ? part : part.slice(0, eqIdx);
    const rawVal = eqIdx < 0 ? "" : part.slice(eqIdx + 1);
    if (!rawKey) continue;
    const key = decodePart(rawKey);
    const val = decodePart(rawVal);
    const existing = out[key];
    if (existing === undefined) {
      out[key] = val;
    } else if (Array.isArray(existing)) {
      existing.push(val);
    } else {
      out[key] = [existing, val];
    }
  }
  return out;
}
