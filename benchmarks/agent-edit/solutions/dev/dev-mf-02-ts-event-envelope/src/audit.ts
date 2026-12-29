import type { EventEnvelope } from "./envelope.ts";

export interface AuditRecord {
  readonly topic: string;
  readonly correlationId: string;
  readonly summary: string;
}

export class AuditLog {
  readonly entries: AuditRecord[] = [];

  record<T>(envelope: EventEnvelope<T>): void {
    this.entries.push({
      topic: envelope.topic,
      correlationId: envelope.correlationId,
      summary: `[${envelope.correlationId}] ${envelope.topic}:${JSON.stringify(envelope.payload)}`,
    });
  }
}
