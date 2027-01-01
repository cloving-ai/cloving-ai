import {
  parseReadyItems,
  parseReadyTotal,
  type ReadyItemFields,
} from "../usebeads/response-contract.ts";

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

function closedForReady(
  fields: ReadyItemFields,
  skip: ReadonlySet<string>,
): boolean {
  return (
    skip.has(fields.id) ||
    fields.is_blocked === true ||
    (typeof fields.status === "string" && skipStatuses.has(fields.status))
  );
}

export function readyItems(
  data: unknown,
  skip: ReadonlySet<string>,
): UseBeadsReadyPage | undefined {
  const page = parseReadyItems(data);
  if (page === undefined) return undefined;
  const tickets = page.items
    .filter((item) => !closedForReady(item, skip))
    .map((item) => ({ id: item.id, readyAt: item.created_at }));
  return { tickets, count: page.items.length, hasMore: page.hasMore };
}

export function completeReady(
  page: UseBeadsReadyPage | undefined,
): UseBeadsReadyPage | undefined {
  return page !== undefined && !page.hasMore ? page : undefined;
}

export function readyTotal(data: unknown): number | undefined {
  return parseReadyTotal(data);
}
