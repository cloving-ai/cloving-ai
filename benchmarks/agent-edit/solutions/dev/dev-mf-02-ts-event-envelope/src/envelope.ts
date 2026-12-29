export const ENVELOPE_VERSION = 1;

export interface EventEnvelope<T> {
  readonly version: number;
  readonly topic: string;
  readonly payload: T;
  readonly correlationId: string;
}

export function createEnvelope<T>(
  topic: string,
  payload: T,
  correlationId: string,
): EventEnvelope<T> {
  if (!topic.trim()) throw new Error("topic required");
  if (!correlationId.trim()) throw new Error("correlationId required");
  return { version: ENVELOPE_VERSION, topic, payload, correlationId };
}
