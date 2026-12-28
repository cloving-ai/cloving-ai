import { isInstant } from "../authority/instants.ts";
import { record } from "../protocol.ts";
import { ticketIdentifier } from "../queue-state.ts";

export interface UseBeadsReadyTicket {
  readonly id: string;
  readonly readyAt: string;
}

export interface UseBeadsReadyPage {
  readonly tickets: readonly UseBeadsReadyTicket[];
  readonly count: number;
  readonly hasMore: boolean;
}

const skipStatuses = new Set([
  "in_progress",
  "blocked",
  "closed",
  "pinned",
  "deferred",
]);

function instant(value: unknown): string | undefined {
  return isInstant(value) ? value : undefined;
}

function closedForReady(
  fields: Readonly<Record<string, unknown>>,
  skip: ReadonlySet<string>,
): boolean {
  const id = fields["id"];
  const status = fields["status"];
  return (
    (typeof id === "string" && skip.has(id)) ||
    fields["is_blocked"] === true ||
    (typeof status === "string" && skipStatuses.has(status))
  );
}

function readyItem(
  item: unknown,
  skip: ReadonlySet<string>,
): UseBeadsReadyTicket | undefined | null {
  const fields = record(item);
  if (fields === undefined) return null;
  const id = fields["id"];
  const readyAt = instant(fields["created_at"]);
  if (
    typeof id !== "string" ||
    !ticketIdentifier.test(id) ||
    readyAt === undefined
  )
    return null;
  if (closedForReady(fields, skip)) return undefined;
  return { id, readyAt };
}

export function readyItems(
  data: unknown,
  skip: ReadonlySet<string>,
): UseBeadsReadyPage | undefined {
  const fields = record(data);
  const items = fields?.["items"];
  const hasMore = fields?.["has_more"];
  if (!Array.isArray(items) || typeof hasMore !== "boolean") return undefined;
  const tickets: UseBeadsReadyTicket[] = [];
  for (const item of items) {
    const ticket = readyItem(item, skip);
    if (ticket === null) return undefined;
    if (ticket !== undefined) tickets.push(ticket);
  }
  return { tickets, count: items.length, hasMore };
}

export function completeReady(
  page: UseBeadsReadyPage | undefined,
): UseBeadsReadyPage | undefined {
  return page !== undefined && !page.hasMore ? page : undefined;
}

export function readyTotal(data: unknown): number | undefined {
  const total = record(data)?.["total"];
  return typeof total === "number" && Number.isSafeInteger(total) && total >= 0
    ? total
    : undefined;
}
