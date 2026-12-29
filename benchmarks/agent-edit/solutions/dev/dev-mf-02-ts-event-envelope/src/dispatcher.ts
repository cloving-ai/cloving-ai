import { createEnvelope, type EventEnvelope } from "./envelope.ts";
import { AuditLog } from "./audit.ts";

export class Dispatcher {
  private readonly handlers = new Map<string, Array<(e: EventEnvelope<unknown>) => void>>();
  private readonly audit: AuditLog;

  constructor(audit: AuditLog) {
    this.audit = audit;
  }

  on(topic: string, fn: (e: EventEnvelope<unknown>) => void): void {
    const list = this.handlers.get(topic) ?? [];
    list.push(fn);
    this.handlers.set(topic, list);
  }

  publish<T>(topic: string, payload: T, correlationId: string): EventEnvelope<T> {
    const env = createEnvelope(topic, payload, correlationId);
    this.audit.record(env);
    for (const fn of this.handlers.get(topic) ?? []) {
      fn(env);
    }
    return env;
  }
}
