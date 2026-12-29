export interface Clock {
  now(): number;
}

interface Entry<V> {
  value: V;
  expiresAt: number | null;
}

export class LruCache<K, V> {
  private readonly capacity: number;
  private readonly clock: Clock;
  private readonly entries = new Map<K, Entry<V>>();

  constructor(capacity: number, clock: Clock = { now: () => Date.now() }) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.capacity = capacity;
    this.clock = clock;
  }

  private pruneExpired(): void {
    const current = this.clock.now();
    for (const [k, entry] of this.entries) {
      if (entry.expiresAt !== null && current >= entry.expiresAt) {
        this.entries.delete(k);
      }
    }
  }

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && this.clock.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, ttlMs?: number): void {
    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new RangeError("ttlMs must be a positive number");
    }
    this.pruneExpired();
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.capacity) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    const expiresAt = ttlMs === undefined ? null : this.clock.now() + ttlMs;
    this.entries.set(key, { value, expiresAt });
  }

  has(key: K): boolean {
    return this.get(key) !== undefined;
  }

  size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
