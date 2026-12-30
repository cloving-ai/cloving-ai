import {
  CONSULTANT_LIMITS,
  type CacheKeyTuple,
  type ConsultantAnswer,
} from "./types.ts";

export interface ConsultantCacheOptions {
  readonly maxEntries?: number | undefined;
  readonly maxBytes?: number | undefined;
}

export interface ConsultantCacheStats {
  readonly entries: number;
  readonly totalBytes: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly invalidations: number;
}

interface CacheEntry {
  readonly value: ConsultantAnswer;
  readonly bytes: number;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.codePointAt(index) ?? 0;
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code <= 0xffff) bytes += 3;
    else {
      bytes += 4;
      index += 1;
    }
  }
  return bytes;
}

function isStaleTuple(
  candidate: CacheKeyTuple | undefined,
  current: CacheKeyTuple,
): boolean {
  if (candidate === undefined || candidate.packId !== current.packId)
    return false;
  return (
    candidate.modelId !== current.modelId ||
    candidate.tokenizerRev !== current.tokenizerRev ||
    candidate.packSha256 !== current.packSha256
  );
}

export class BoundedConsultantCache {
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly #responses = new Map<string, CacheEntry>();
  #totalBytes = 0;
  #hits = 0;
  #misses = 0;
  #evictions = 0;
  #invalidations = 0;

  constructor(options?: ConsultantCacheOptions) {
    const entries =
      options?.maxEntries ?? CONSULTANT_LIMITS.maxResponseCacheEntries;
    const bytes = options?.maxBytes ?? CONSULTANT_LIMITS.maxResponseCacheBytes;
    this.maxEntries = Math.max(1, Math.floor(entries));
    this.maxBytes = Math.max(512, Math.floor(bytes));
  }

  getResponse(key: string): ConsultantAnswer | null {
    const entry = this.#responses.get(key);
    if (entry === undefined) {
      this.#misses += 1;
      return null;
    }
    this.#responses.delete(key);
    this.#responses.set(key, entry);
    this.#hits += 1;
    return entry.value;
  }

  setResponse(key: string, value: ConsultantAnswer): boolean {
    const bytes = utf8ByteLength(JSON.stringify({ key, value }));
    if (bytes > this.maxBytes) return false;
    const existing = this.#responses.get(key);
    if (existing !== undefined) {
      this.#totalBytes = Math.max(0, this.#totalBytes - existing.bytes);
      this.#responses.delete(key);
    }
    this.#responses.set(key, { value, bytes });
    this.#totalBytes += bytes;
    this.#evictOverflow();
    return true;
  }

  invalidateStaleVersions(current: CacheKeyTuple): number {
    let removed = 0;
    for (const [key, entry] of [...this.#responses.entries()]) {
      if (isStaleTuple(entry.value.cacheKey?.tuple, current)) {
        this.#responses.delete(key);
        this.#totalBytes = Math.max(0, this.#totalBytes - entry.bytes);
        removed += 1;
      }
    }
    this.#invalidations += removed;
    return removed;
  }

  clear(): void {
    this.#responses.clear();
    this.#totalBytes = 0;
  }

  stats(): ConsultantCacheStats {
    return {
      entries: this.#responses.size,
      totalBytes: this.#totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      hits: this.#hits,
      misses: this.#misses,
      evictions: this.#evictions,
      invalidations: this.#invalidations,
    };
  }

  #evictOverflow(): void {
    while (
      this.#responses.size > this.maxEntries ||
      this.#totalBytes > this.maxBytes
    ) {
      const oldestKey = this.#responses.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.#responses.get(oldestKey);
      this.#responses.delete(oldestKey);
      this.#totalBytes = Math.max(0, this.#totalBytes - (oldest?.bytes ?? 0));
      this.#evictions += 1;
    }
  }
}
