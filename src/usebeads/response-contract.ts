import { z } from "zod";
import { isInstant } from "../authority/instants.ts";
import { record } from "../protocol.ts";
import { ticketIdentifier } from "../submission.ts";

function objectSchema<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.preprocess(record, z.object(shape));
}

export const claimStates = ["live", "none", "unleased", "expired"] as const;

export type ClaimState = (typeof claimStates)[number];

export interface UseBeadsClaim {
  readonly state: ClaimState;
  readonly verifiedPrincipal: string | undefined;
  readonly assignee: string | undefined;
  readonly leaseExpiresAt: string | undefined;
  readonly heartbeatAt: string | undefined;
  readonly fencingToken: number | undefined;
  readonly reclaimable: boolean | undefined;
}

export interface ReadyItemFields {
  readonly id: string;
  readonly created_at: string;
  readonly status?: unknown;
  readonly is_blocked?: unknown;
}

export interface ReadyPageFields {
  readonly items: readonly ReadyItemFields[];
  readonly hasMore: boolean;
}

export type ResponseBody =
  | { readonly kind: "parsed"; readonly data: unknown }
  | { readonly kind: "invalid" };

const textField = z
  .unknown()
  .optional()
  .transform((value): string | undefined =>
    typeof value === "string" ? value : undefined,
  );

const flagField = z
  .unknown()
  .optional()
  .transform((value): boolean | undefined =>
    typeof value === "boolean" ? value : undefined,
  );

export const fencingTokenSchema = z.int();

const tokenField = z
  .unknown()
  .optional()
  .transform((value): number | undefined => {
    const parsed = fencingTokenSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  });

export const claimSchema = objectSchema({
  state: z.enum(claimStates),
  verified_principal: textField,
  assignee: textField,
  lease_expires_at: textField,
  heartbeat_at: textField,
  fencing_token: tokenField,
  reclaimable: flagField,
});

const claimEnvelopeSchema = objectSchema({
  x_claim: z.unknown().optional(),
  x_fencing_token: z.unknown().optional(),
  issue: z.unknown().optional(),
});

const issueSchema = objectSchema({ x_claim: z.unknown().optional() });

const responseBodySchema = z.string().transform((text, context): unknown => {
  if (text.trim() === "") return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    context.addIssue({ code: "custom", message: "The body is not JSON." });
    return z.NEVER;
  }
});

export const readyTicketSchema = objectSchema({
  id: z.string().regex(ticketIdentifier),
  created_at: z.string().refine(isInstant),
  status: z.unknown().optional(),
  is_blocked: z.unknown().optional(),
});

export const readyPageSchema = objectSchema({
  items: z.array(readyTicketSchema),
  has_more: z.boolean(),
});

export const readyTotalSchema = objectSchema({
  total: z.int().nonnegative(),
});

function nonBlankTitle(value: string): boolean {
  return value.trim() !== "";
}

export const beadTextSchema = objectSchema({
  title: z.string().refine(nonBlankTitle),
  description: z.string().nullable().optional(),
  acceptance_criteria: z.string().nullable().optional(),
});

export function parseResponseBody(text: string): ResponseBody {
  const parsed = responseBodySchema.safeParse(text);
  return parsed.success
    ? { kind: "parsed", data: parsed.data }
    : { kind: "invalid" };
}

export function parseClaim(value: unknown): UseBeadsClaim | undefined {
  const parsed = claimSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const fields = parsed.data;
  return {
    state: fields.state,
    verifiedPrincipal: fields.verified_principal,
    assignee: fields.assignee,
    leaseExpiresAt: fields.lease_expires_at,
    heartbeatAt: fields.heartbeat_at,
    fencingToken: fields.fencing_token,
    reclaimable: fields.reclaimable,
  };
}

export function claimFromData(data: unknown): UseBeadsClaim | undefined {
  const envelope = claimEnvelopeSchema.safeParse(data);
  if (!envelope.success) return undefined;
  const direct = parseClaim(envelope.data.x_claim);
  if (direct !== undefined) return direct;
  const issue = issueSchema.safeParse(envelope.data.issue);
  return issue.success ? parseClaim(issue.data.x_claim) : undefined;
}

function topLevelToken(data: unknown): number | undefined {
  const envelope = claimEnvelopeSchema.safeParse(data);
  if (!envelope.success) return undefined;
  const parsed = fencingTokenSchema.safeParse(envelope.data.x_fencing_token);
  return parsed.success ? parsed.data : undefined;
}

export function fencingTokenFromData(data: unknown): number | undefined {
  return topLevelToken(data) ?? claimFromData(data)?.fencingToken;
}

export function parseReadyItems(data: unknown): ReadyPageFields | undefined {
  const parsed = readyPageSchema.safeParse(data);
  if (!parsed.success) return undefined;
  return { items: parsed.data.items, hasMore: parsed.data.has_more };
}

export function parseReadyTotal(data: unknown): number | undefined {
  const parsed = readyTotalSchema.safeParse(data);
  return parsed.success ? parsed.data.total : undefined;
}
