export class TokenBucket {
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private tokens: number;
  private lastRefillMs: number;

  constructor(capacity: number, refillPerSecond: number, initialMs = 0) {
    if (capacity <= 0 || refillPerSecond <= 0) {
      throw new RangeError("capacity and refillPerSecond must be positive");
    }
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.tokens = capacity;
    this.lastRefillMs = initialMs;
  }

  private refill(nowMs: number): void {
    const elapsedSec = (nowMs - this.lastRefillMs) / 1000;
    this.tokens += elapsedSec * this.refillPerSecond;
    this.lastRefillMs = nowMs;
  }

  consume(nowMs: number, cost = 1): boolean {
    this.refill(nowMs);
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  available(nowMs: number): number {
    this.refill(nowMs);
    return this.tokens;
  }
}
