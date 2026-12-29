export type QueryValue = string | string[];

export function parseQuery(raw: string): Record<string, QueryValue> {
  const out: Record<string, QueryValue> = {};
  if (!raw) return out;
  for (const part of raw.split("&")) {
    const [k, v] = part.split("=");
    if (!k) continue;
    out[decodeURIComponent(k)] = decodeURIComponent(v ?? "");
  }
  return out;
}
