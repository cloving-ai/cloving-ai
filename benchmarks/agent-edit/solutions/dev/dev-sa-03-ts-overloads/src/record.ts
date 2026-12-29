const ALLOWED_KEYS = new Set(["id", "name", "role"]);

export function formatRecord(rec: Record<string, string>, asBytes: true): Uint8Array;
export function formatRecord(rec: Record<string, string>, asBytes?: false): string;
export function formatRecord(
  rec: Record<string, string>,
  asBytes = false,
): string | Uint8Array {
  const text = Object.entries(rec)
    .map(([k, v]) => `${k}=${v}`)
    .join(";");
  return asBytes ? new TextEncoder().encode(text) : text;
}

export function parseRecord(input: string, strict?: boolean): Record<string, string>;
export function parseRecord(input: Uint8Array): Record<string, string>;
export function parseRecord(
  input: string | Uint8Array,
  strict = false,
): Record<string, string> {
  const text = typeof input === "string" ? input : new TextDecoder().decode(input);
  const out: Record<string, string> = {};
  for (const part of text.split(";")) {
    if (!part) continue;
    const [k, v = ""] = part.split("=");
    if (!k) continue;
    if (strict && !ALLOWED_KEYS.has(k)) {
      throw new Error(`Unknown key: ${k}`);
    }
    out[k] = v;
  }
  return out;
}
