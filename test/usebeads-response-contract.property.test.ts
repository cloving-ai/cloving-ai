import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { isInstant } from "../src/authority/instants.ts";
import { completeReady, readyItems } from "../src/daemon/usebeads-ready.ts";
import { ticketIdentifier } from "../src/queue-state.ts";
import {
  beadTextSchema,
  claimFromData,
  claimSchema,
  claimStates,
  fencingTokenFromData,
  fencingTokenSchema,
  parseClaim,
  parseReadyItems,
  parseReadyTotal,
  parseResponseBody,
  type ClaimState,
} from "../src/usebeads/response-contract.ts";

const options = { seed: 20261231 };
const emptyBody = { kind: "parsed", data: undefined };
const validText = "2026-12-22T08:00:00Z";
const unsafeTokens = [
  Number.MAX_SAFE_INTEGER + 1,
  Number.MIN_SAFE_INTEGER - 1,
  "3",
];
const safeTokens = [Number.MIN_SAFE_INTEGER, -3, 0, 7, Number.MAX_SAFE_INTEGER];
const skipStatuses = ["in_progress", "blocked", "closed", "pinned", "deferred"];
const definedAnything = fc.anything().filter((value) => value !== undefined);

function textOf(value: unknown): string {
  const text: unknown = JSON.stringify(value);
  if (typeof text !== "string") throw new Error("The value has no JSON text.");
  return text;
}

function invalidJson(text: string): boolean {
  if (text.trim() === "") return false;
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

const expectedText = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const expectedToken = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;

const expectedFlag = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;

function claimWire(state: ClaimState): fc.Arbitrary<unknown> {
  return fc.record({
    state: fc.constant(state),
    verified_principal: definedAnything,
    assignee: definedAnything,
    lease_expires_at: definedAnything,
    heartbeat_at: definedAnything,
    fencing_token: definedAnything,
    reclaimable: definedAnything,
  });
}

interface ReadyWireItem {
  id: string;
  created_at: string;
  status: string | null | undefined;
  is_blocked: boolean;
}

interface ReadyWirePage {
  items: readonly ReadyWireItem[];
  has_more: boolean;
}

function readyTicket(): fc.Arbitrary<ReadyWireItem> {
  const instant = fc
    .date({
      min: new Date("2000-01-01T00:00:00.000Z"),
      max: new Date("2099-12-31T23:59:59.999Z"),
      noInvalidDate: true,
    })
    .map((value) => value.toISOString());
  return fc.record({
    id: fc.stringMatching(ticketIdentifier),
    created_at: instant,
    status: fc.oneof(
      fc.constantFrom(...skipStatuses),
      fc.string(),
      fc.constant(undefined),
      fc.constant(null),
    ),
    is_blocked: fc.boolean(),
  });
}

function readyPage(): fc.Arbitrary<ReadyWirePage> {
  return fc.record({
    items: fc.array(readyTicket(), { maxLength: 4 }),
    has_more: fc.boolean(),
  });
}

function skipped(item: ReadyWireItem): boolean {
  return (
    item.is_blocked ||
    (typeof item.status === "string" && skipStatuses.includes(item.status))
  );
}

await test("response bodies accept valid JSON or empty text only", async () => {
  await fc.assert(
    fc.property(
      fc.string({
        unit: fc.constantFrom(" ", "\t", "\n", "\r", "\u00a0"),
        maxLength: 6,
      }),
      (text) => {
        assert.deepEqual(parseResponseBody(text), emptyBody);
      },
    ),
    options,
  );
  await fc.assert(
    fc.property(
      fc.string().filter((text) => invalidJson(text)),
      (text) => {
        assert.deepEqual(parseResponseBody(text), { kind: "invalid" });
      },
    ),
    options,
  );
  await fc.assert(
    fc.property(fc.jsonValue(), (value: unknown) => {
      assert.deepEqual(parseResponseBody(` ${textOf(value)} `), {
        kind: "parsed",
        data: value,
      });
    }),
    options,
  );
});

await test("claims keep field types and sit at top level or under issue", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom(...claimStates),
      definedAnything,
      (state, field) => {
        const wire = {
          state,
          verified_principal: field,
          assignee: field,
          lease_expires_at: field,
          heartbeat_at: field,
          fencing_token: field,
          reclaimable: field,
        };
        const claim = parseClaim(wire);
        assert.ok(claim !== undefined);
        assert.equal(claim.state, state);
        assert.equal(claim.verifiedPrincipal, expectedText(field));
        assert.equal(claim.assignee, expectedText(field));
        assert.equal(claim.leaseExpiresAt, expectedText(field));
        assert.equal(claim.heartbeatAt, expectedText(field));
        assert.equal(claim.fencingToken, expectedToken(field));
        assert.equal(claim.reclaimable, expectedFlag(field));
      },
    ),
    options,
  );
  await fc.assert(
    fc.property(claimWire("live"), claimWire("expired"), (direct, nested) => {
      const expected = parseClaim(direct);
      assert.ok(expected !== undefined);
      assert.deepEqual(claimFromData({ x_claim: direct }), expected);
      assert.deepEqual(
        claimFromData({ issue: { x_claim: nested } }),
        parseClaim(nested),
      );
      assert.deepEqual(
        claimFromData({ x_claim: direct, issue: { x_claim: nested } }),
        expected,
      );
    }),
    options,
  );
});

await test("claims reject any state outside the four wire states", async () => {
  const allowed: readonly string[] = claimStates;
  await fc.assert(
    fc.property(fc.string(), (state) => {
      const expected = allowed.includes(state);
      assert.equal(claimSchema.safeParse({ state }).success, expected);
      assert.equal(parseClaim({ state }) !== undefined, expected);
      assert.equal(
        claimFromData({ x_claim: { state } }) !== undefined,
        expected,
      );
      assert.equal(
        claimFromData({ issue: { x_claim: { state } } }) !== undefined,
        expected,
      );
    }),
    options,
  );
  const inheritedClaim: unknown = Object.create({ state: "live" });
  const inheritedEnvelope: unknown = Object.create({
    x_claim: { state: "live" },
  });
  assert.equal(parseClaim(inheritedClaim), undefined);
  assert.equal(claimFromData(inheritedEnvelope), undefined);
});

await test("fencing tokens accept exactly safe integers", async () => {
  await fc.assert(
    fc.property(fc.anything(), (value) => {
      const parsed = fencingTokenSchema.safeParse(value);
      const expected = expectedToken(value);
      assert.equal(parsed.success, expected !== undefined);
      assert.deepEqual(parsed.success ? parsed.data : undefined, expected);
    }),
    options,
  );
  await fc.assert(
    fc.property(
      fc.constantFrom(...unsafeTokens),
      fc.constantFrom(...safeTokens),
      (bad: unknown, good: number) => {
        const claim = { state: "live", fencing_token: good };
        assert.equal(fencingTokenSchema.safeParse(bad).success, false);
        assert.equal(fencingTokenFromData({ x_fencing_token: bad }), undefined);
        assert.equal(
          fencingTokenFromData({
            x_claim: { state: "live", fencing_token: bad },
          }),
          undefined,
        );
        assert.equal(fencingTokenFromData({ x_claim: claim }), good);
        assert.equal(
          fencingTokenFromData({ x_fencing_token: bad, x_claim: claim }),
          good,
        );
        assert.equal(
          fencingTokenFromData({
            x_fencing_token: good,
            x_claim: { state: "live", fencing_token: 1 },
          }),
          good,
        );
      },
    ),
    options,
  );
});

await test("ready pages keep valid items and skip closed beads", async () => {
  await fc.assert(
    fc.property(readyPage(), (page) => {
      const parsed = parseReadyItems(page);
      assert.ok(parsed !== undefined);
      assert.equal(parsed.hasMore, page.has_more);
      assert.deepEqual(
        parsed.items.map((item) => [item.id, item.created_at]),
        page.items.map((item) => [item.id, item.created_at]),
      );
    }),
    options,
  );
  await fc.assert(
    fc.property(readyPage(), (page) => {
      const skip = new Set(
        page.items.filter((_, index) => index % 2 === 0).map((item) => item.id),
      );
      const result = readyItems(page, skip);
      assert.ok(result !== undefined);
      assert.equal(result.count, page.items.length);
      assert.equal(result.hasMore, page.has_more);
      const open = page.items.filter(
        (item) => !skipped(item) && !skip.has(item.id),
      );
      assert.deepEqual(
        result.tickets,
        open.map((item) => ({ id: item.id, readyAt: item.created_at })),
      );
    }),
    options,
  );
});

await test("ready pages reject invalid items and malformed shapes", async () => {
  await fc.assert(
    fc.property(
      fc.string().filter((id) => !ticketIdentifier.test(id)),
      fc.string().filter((text) => !isInstant(text)),
      (badId, badInstant) => {
        const badIdPage = {
          items: [{ id: badId, created_at: validText }],
          has_more: false,
        };
        const badInstantPage = {
          items: [{ id: "bead-one", created_at: badInstant }],
          has_more: false,
        };
        assert.equal(parseReadyItems(badIdPage), undefined);
        assert.equal(parseReadyItems(badInstantPage), undefined);
        assert.equal(readyItems(badIdPage, new Set()), undefined);
        assert.equal(readyItems(badInstantPage, new Set()), undefined);
      },
    ),
    options,
  );
  const item = { id: "bead-one", created_at: validText };
  const invalid: readonly unknown[] = [
    { items: [item], has_more: "yes" },
    { items: [item], has_more: 1 },
    { items: "x", has_more: false },
    { items: {}, has_more: false },
    { items: [1], has_more: false },
    { items: [item] },
    { has_more: false },
    null,
  ];
  for (const page of invalid) assert.equal(parseReadyItems(page), undefined);
  const inheritedPage: unknown = Object.create({ items: [], has_more: false });
  assert.equal(parseReadyItems(inheritedPage), undefined);
  const valid = parseReadyItems({ items: [item], has_more: true });
  assert.ok(valid !== undefined);
  assert.equal(valid.hasMore, true);
});

await test("ready totals accept exactly non-negative safe integers", async () => {
  await fc.assert(
    fc.property(fc.anything(), (value) => {
      const expected =
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ? value
          : undefined;
      assert.equal(parseReadyTotal({ total: value }), expected);
    }),
    options,
  );
  await fc.assert(
    fc.property(fc.constantFrom(...unsafeTokens, -1, -7), (value) => {
      assert.equal(parseReadyTotal({ total: value }), undefined);
    }),
    options,
  );
  assert.equal(parseReadyTotal({}), undefined);
  assert.equal(parseReadyTotal(null), undefined);
  const inheritedTotal: unknown = Object.create({ total: 0 });
  assert.equal(parseReadyTotal(inheritedTotal), undefined);
});

await test("pages that report more items never complete", async () => {
  await fc.assert(
    fc.property(readyPage(), (page) => {
      const result = readyItems(page, new Set());
      assert.ok(result !== undefined);
      assert.equal(completeReady(result) !== undefined, !page.has_more);
    }),
    options,
  );
});

await test("bead text fields keep titles non-blank and text nullable", async () => {
  await fc.assert(
    fc.property(fc.anything(), fc.anything(), (title, text) => {
      const blank = beadTextSchema.safeParse({
        title,
        description: null,
        acceptance_criteria: null,
      });
      const titleOk = typeof title === "string" && title.trim() !== "";
      assert.equal(blank.success, titleOk);
      const textOk =
        text === undefined || text === null || typeof text === "string";
      const described = beadTextSchema.safeParse({
        title: "Shipped bead",
        description: text,
        acceptance_criteria: text,
      });
      assert.equal(described.success, textOk);
    }),
    options,
  );
  const inheritedBead: unknown = Object.create({
    title: "Shipped bead",
    description: null,
    acceptance_criteria: null,
  });
  assert.equal(beadTextSchema.safeParse(inheritedBead).success, false);
});
