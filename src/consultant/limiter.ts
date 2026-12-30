import { CONSULTANT_LIMITS, type ConsultantFallbackReason } from "./types.ts";

export interface LimiterStats {
  readonly maxConcurrent: number;
  readonly active: number;
  readonly peakActive: number;
  readonly queued: number;
  readonly queuedTotal: number;
  readonly rejected: number;
}

export interface AcquireOptions {
  readonly mode?: "queue" | "fail-fast" | undefined;
  readonly timeoutMs?: number | undefined;
}

interface QueueWaiter {
  settled: boolean;
  readonly handoff: (release: () => void) => void;
}

export class ConsultantInferenceError extends Error {
  readonly code: "TIMEOUT" | "STREAM_TRUNCATED" | "HTTP_ERROR" | "CONCURRENCY";

  constructor(
    code: "TIMEOUT" | "STREAM_TRUNCATED" | "HTTP_ERROR" | "CONCURRENCY",
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

export function fallbackReasonFromError(
  error: unknown,
): ConsultantFallbackReason {
  if (!(error instanceof ConsultantInferenceError)) return "inference_error";
  if (error.code === "STREAM_TRUNCATED") return "stream_truncated";
  if (error.code === "TIMEOUT") return "timeout";
  if (error.code === "CONCURRENCY") return "concurrency_limit";
  return "inference_error";
}

function normalizeAcquireOptions(
  input: "queue" | "fail-fast" | AcquireOptions | undefined,
): { readonly mode: "queue" | "fail-fast"; readonly timeoutMs?: number } {
  if (input === undefined) return { mode: "queue" };
  if (typeof input === "string") return { mode: input };
  return {
    mode: input.mode ?? "queue",
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  };
}

export class ConcurrencyLimiter {
  readonly maxConcurrent: number;
  #active = 0;
  #peakActive = 0;
  #rejected = 0;
  #queuedTotal = 0;
  readonly #waitQueue: QueueWaiter[] = [];

  constructor(maxConcurrent: number = CONSULTANT_LIMITS.maxConcurrentRequests) {
    const requested = Math.floor(maxConcurrent);
    this.maxConcurrent = Math.max(
      1,
      Math.min(CONSULTANT_LIMITS.maxConcurrentRequests, requested),
    );
  }

  async acquire(
    options?: "queue" | "fail-fast" | AcquireOptions,
  ): Promise<() => void> {
    const { mode, timeoutMs } = normalizeAcquireOptions(options);
    if (this.#active < this.maxConcurrent) return this.#enterSlot();
    if (mode === "fail-fast") {
      this.#rejected += 1;
      throw new ConsultantInferenceError(
        "CONCURRENCY",
        `Consultant concurrency limit reached (${String(this.maxConcurrent)} active requests).`,
      );
    }
    if (timeoutMs !== undefined && timeoutMs <= 0)
      throw new ConsultantInferenceError(
        "TIMEOUT",
        "Consultant request timed out while waiting for a concurrency slot.",
      );
    this.#queuedTotal += 1;
    return await this.#enqueue(timeoutMs);
  }

  #enterSlot(): () => void {
    this.#active += 1;
    if (this.#active > this.#peakActive) this.#peakActive = this.#active;
    return this.#createRelease();
  }

  stats(): LimiterStats {
    return {
      maxConcurrent: this.maxConcurrent,
      active: this.#active,
      peakActive: this.#peakActive,
      queued: this.#waitQueue.length,
      queuedTotal: this.#queuedTotal,
      rejected: this.#rejected,
    };
  }

  #enqueue(timeoutMs: number | undefined): Promise<() => void> {
    return new Promise<() => void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: QueueWaiter = {
        settled: false,
        handoff: (release) => {
          if (timer !== undefined) clearTimeout(timer);
          resolve(release);
        },
      };
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          if (waiter.settled) return;
          waiter.settled = true;
          const index = this.#waitQueue.indexOf(waiter);
          if (index !== -1) this.#waitQueue.splice(index, 1);
          reject(
            new ConsultantInferenceError(
              "TIMEOUT",
              `Consultant request timed out after ${String(timeoutMs)}ms waiting in concurrency queue.`,
            ),
          );
        }, timeoutMs);
      }
      this.#waitQueue.push(waiter);
    });
  }

  #createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (this.#waitQueue.length > 0) {
        const next = this.#waitQueue.shift();
        if (next !== undefined && !next.settled) {
          next.settled = true;
          next.handoff(this.#createRelease());
          return;
        }
      }
      this.#active = Math.max(0, this.#active - 1);
    };
  }
}

export class CircuitBreaker {
  readonly #threshold: number;
  readonly #cooldownMs: number;
  #consecutiveFailures = 0;
  #openedAt: number | null = null;
  #halfOpenProbe: "idle" | "in-flight" = "idle";

  constructor(spec: {
    readonly threshold: number;
    readonly cooldownMs: number;
  }) {
    this.#threshold = spec.threshold;
    this.#cooldownMs = spec.cooldownMs;
  }

  state(now: number): "closed" | "half-open" | "open" {
    if (this.#consecutiveFailures < this.#threshold) return "closed";
    if (this.#openedAt !== null && now - this.#openedAt >= this.#cooldownMs)
      return this.#halfOpenProbe === "idle" ? "half-open" : "open";
    return "open";
  }

  failures(): number {
    return this.#consecutiveFailures;
  }

  beginHalfOpenProbe(): void {
    this.#halfOpenProbe = "in-flight";
  }

  endHalfOpenProbe(): void {
    this.#halfOpenProbe = "idle";
  }

  recordSuccess(): void {
    this.#consecutiveFailures = 0;
    this.#openedAt = null;
  }

  recordFailure(now: number): void {
    this.#consecutiveFailures += 1;
    if (this.#consecutiveFailures >= this.#threshold) this.#openedAt = now;
  }

  reset(): void {
    this.#consecutiveFailures = 0;
    this.#openedAt = null;
    this.#halfOpenProbe = "idle";
  }
}
