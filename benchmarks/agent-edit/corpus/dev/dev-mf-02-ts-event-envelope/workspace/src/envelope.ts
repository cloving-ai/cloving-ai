export const ENVELOPE_VERSION = 1;

export interface EventEnvelope<T> {
  readonly version: number;
  readonly topic: string;
  readonly payload: T;
}

export function createEnvelope<T>(topic: string, payload: T): EventEnvelope<T> {
  if (!topic.trim()) throw new Error("topic required");
  return { version: ENVELOPE_VERSION, topic, payload };
}
