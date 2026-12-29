import type { EventEnvelope } from "./envelope.ts";

export interface AuditRecord {
  readonly topic: string;
  readonly summary: string;
}

export class AuditLog {
  readonly entries: AuditRecord[] = [];

  record<T>(envelope: EventEnvelope<T>): void {
    this.entries.push({
      topic: envelope.topic,
      summary: `${envelope.topic}:${JSON.stringify(envelope.payload)}`,
    });
  }
}
