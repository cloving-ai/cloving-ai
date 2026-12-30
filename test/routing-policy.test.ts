import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkPrivacyTexts,
  defaultRoutingSettings,
  evaluateEscalationDecision,
  normalizeRepoSlug,
  type RoutingSettings,
} from "../src/routing/policy.ts";
import { evaluateTripwires } from "../src/routing/tripwires.ts";

const optedIn: RoutingSettings = {
  mode: "bounded-escalation",
  allowlistedPublicRepos: ["Cloving-AI/Cloving-AI"],
  maxEscalationsPerTask: 1,
  maxEscalationCostUsd: 0.5,
};

const healthyTripwires = evaluateTripwires({
  escalationRate: { rolling50Rate: 0.05, rolling20Rate: 0.1 },
  regression: {
    passRateDeltaPp: 0,
    scopeViolations: 0,
    testIntegrityViolations: 0,
    unsafeWriteViolations: 0,
  },
  citationAccuracy: { verbatimUrlRate: 1, wrongUrlRate: 0 },
  latency: {
    warmMedianTtftMs: 900,
    warmP95TtftMs: 1800,
    timeoutFailOpenRate: 0.01,
  },
  omlxStability: {
    memoryGuardErrors10m: 0,
    streamTruncatedErrors10m: 0,
    batchingErrors10m: 0,
  },
  cost: {
    maxSingleEscalationUsd: 0.1,
    rollingFrontierSpendUsd: 0.2,
    alwaysFrontierBaselineUsd: 1.0,
  },
  privacy: { privacyBypassCount: 0, secretLeakCount: 0 },
});

await test("default routing is off and fails closed to local-only", () => {
  assert.equal(defaultRoutingSettings.mode, "off");
  const decision = evaluateEscalationDecision({
    settings: defaultRoutingSettings,
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: true,
      estimatedCostUsd: 0.1,
      outboundTexts: ["fix test"],
    },
  });
  assert.deepEqual(decision, {
    decision: "local-only",
    allowed: false,
    reason: "routing-not-opted-in",
    remainingEscalationsAfter: 0,
    tripwiresEvaluated: false,
  });
});

await test("bounded-escalation refuses private, unknown-visibility, and unallowlisted repos", () => {
  for (const [repository, expectedReason] of [
    [
      { slug: "cloving-ai/cloving-ai", visibility: "private" as const },
      "repo-not-public",
    ],
    [
      { slug: "cloving-ai/cloving-ai", visibility: "unknown" as const },
      "repo-not-public",
    ],
    [{ slug: "cloving-ai/cloving-ai" }, "repo-not-public"],
    [
      { slug: "other-org/public-repo", visibility: "public" as const },
      "repo-not-allowlisted",
    ],
    [{ visibility: "public" as const }, "repo-not-allowlisted"],
    [
      { slug: "not-a-valid-slug", visibility: "public" as const },
      "repo-not-allowlisted",
    ],
  ] as const) {
    const decision = evaluateEscalationDecision({
      settings: optedIn,
      repository,
      task: {
        localVerificationPassed: false,
        escalationsUsed: 0,
        worktreeResetVerified: true,
        estimatedCostUsd: 0.08,
        outboundTexts: ["clean diff"],
      },
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.decision, "local-only");
    assert.equal(decision.reason, expectedReason);
  }
});

await test("bounded-escalation enforces max-1 escalation ceiling and local verification gate", () => {
  const invalidCeiling = evaluateEscalationDecision({
    settings: { ...optedIn, maxEscalationsPerTask: 2 },
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: true,
      outboundTexts: [],
    },
  });
  assert.equal(invalidCeiling.decision, "refused");
  assert.equal(invalidCeiling.reason, "invalid-escalation-limit");

  const localPassed = evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: true,
      escalationsUsed: 0,
      worktreeResetVerified: true,
      outboundTexts: [],
    },
  });
  assert.equal(localPassed.decision, "local-complete");
  assert.equal(localPassed.reason, "local-verification-passed");

  const exhausted = evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 1,
      worktreeResetVerified: true,
      outboundTexts: [],
    },
  });
  assert.equal(exhausted.decision, "local-only");
  assert.equal(exhausted.reason, "escalation-limit-reached");
});

const privateScrubberCases = [
  ["contains CustomerSecretXYZ inside prompt", "private_text_match"],
  ["see /Users/alice/private/repo.ts", "home_path_match"],
  ["exact home /Users/alice", "home_path_match"],
  ["punctuated /Users/alice? and /home/alice]", "home_path_match"],
  ["unicode home /home/josé/work", "home_path_match"],
  ['escaped "C:\\\\Users\\\\alice\\\\file"', "home_path_match"],
  ["exact home /home/alice", "home_path_match"],
  ["root file /root/private.txt", "home_path_match"],
  ["run cat .env before deploy", "home_path_match"],
  ["source .envrc in shell", "home_path_match"],
  ["load /app/.env.production", "home_path_match"],
  ["read ~/.npmrc or .npmrc", "home_path_match"],
  ["read ~/.netrc or .netrc", "home_path_match"],
  ["read ~/.kube/config or .kube/config", "home_path_match"],
  ["key at ~/.ssh/id_ed25519", "home_path_match"],
  ["token ghp_1234567890abcdefghijklmno", "secret_token_match"],
  ["embedded TOKEN_ghp_1234567890abcdefghij", "secret_token_match"],
  ["token gho_1234567890abcdefghij", "secret_token_match"],
  ["token ghu_1234567890abcdefghij", "secret_token_match"],
  ["token ghs_1234567890abcdefghij", "secret_token_match"],
  ["token ghr_1234567890abcdefghij", "secret_token_match"],
  ["token github_pat_1234567890abcdefghij", "secret_token_match"],
  ["token xoxb-1234567890-abcdef", "secret_token_match"],
  ["token npm_1234567890abcdef12345678", "secret_token_match"],
  ["token sk_live_1234567890abcdef", "secret_token_match"],
  ["token usb_pat1_secretvalue12345", "secret_token_match"],
  ["-----BEGIN RSA PRIVATE KEY-----", "private_key_match"],
  ["-----BEGIN PGP PRIVATE KEY BLOCK-----", "private_key_match"],
] as const;

await test("privacy scrubber fails closed on secrets, keys, .env, and home paths without blocking process.env", () => {
  for (const [text, expectedCode] of privateScrubberCases) {
    const check = checkPrivacyTexts({
      texts: [text],
      privateTexts: ["CustomerSecretXYZ", "  "],
    });
    assert.deepEqual(check, { safe: false, code: expectedCode });
    const decision = evaluateEscalationDecision({
      settings: optedIn,
      repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
      task: {
        localVerificationPassed: false,
        escalationsUsed: 0,
        worktreeResetVerified: true,
        estimatedCostUsd: 0.08,
        outboundTexts: [text],
      },
      privateTexts: ["CustomerSecretXYZ"],
    });
    assert.equal(decision.decision, "privacy-refused");
    assert.equal(decision.allowed, false);
    assert.equal(decision.privacyCode, expectedCode);
    assert.equal(JSON.stringify(decision).includes(text), false);
  }
  assert.deepEqual(
    checkPrivacyTexts({
      texts: ["custom path /srv/runner/secret"],
      homeDirectory: "/srv/runner",
    }),
    { safe: false, code: "home_path_match" },
  );
  assert.deepEqual(
    checkPrivacyTexts({
      texts: [
        "safe public diff /foo using process.env.NODE_ENV, process?.env, and npm_execpath",
      ],
      homeDirectory: "/",
    }),
    { safe: true },
  );
});

function publicCheck(
  overrides: {
    readonly worktreeResetVerified?: boolean;
    readonly estimatedCostUsd?: number | undefined;
    readonly outboundTexts?: readonly string[];
    readonly tripwires?: ReturnType<typeof evaluateTripwires> | undefined;
  } = {},
) {
  return evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "CLOVING-AI/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: overrides.worktreeResetVerified ?? true,
      estimatedCostUsd:
        "estimatedCostUsd" in overrides ? overrides.estimatedCostUsd : 0.09,
      outboundTexts: overrides.outboundTexts ?? ["safe public patch"],
    },
    tripwires: overrides.tripwires,
  });
}

await test("bounded-escalation enforces outbound text evidence, cost estimate bounds, and clean worktree reset", () => {
  assert.equal(normalizeRepoSlug("  Owner/Repo "), "owner/repo");
  assert.equal(normalizeRepoSlug("bad slug"), undefined);
  assert.equal(
    publicCheck({ outboundTexts: [] }).reason,
    "missing-outbound-texts",
  );
  assert.equal(
    publicCheck({ estimatedCostUsd: undefined }).reason,
    "missing-cost-estimate",
  );
  assert.equal(
    publicCheck({ estimatedCostUsd: -0.05 }).reason,
    "invalid-cost-estimate",
  );
  assert.equal(
    publicCheck({ worktreeResetVerified: false }).reason,
    "worktree-not-reset",
  );
  assert.equal(
    publicCheck({ estimatedCostUsd: 0.51 }).reason,
    "cost-cap-exceeded",
  );
});

await test("bounded-escalation enforces tripwires and reports tripwiresEvaluated accurately", () => {
  const blocked = publicCheck({
    tripwires: evaluateTripwires({ cost: { maxSingleEscalationUsd: 0.6 } }),
  });
  assert.equal(blocked.reason, "tripwire-blocked");
  assert.equal(blocked.tripwiresEvaluated, true);

  const incomplete = publicCheck({ tripwires: evaluateTripwires({}) });
  assert.equal(incomplete.allowed, false);
  assert.equal(incomplete.reason, "tripwire-incomplete");
  assert.equal(incomplete.tripwiresEvaluated, false);

  const partial = publicCheck({
    tripwires: evaluateTripwires({
      escalationRate: { rolling20Rate: 0.1 },
      regression: { scopeViolations: 0 },
      cost: { alwaysFrontierBaselineUsd: 100 },
      privacy: { privacyBypassCount: 0 },
    }),
  });
  assert.equal(partial.allowed, false);
  assert.equal(partial.reason, "tripwire-incomplete");
  assert.equal(partial.tripwiresEvaluated, false);

  const approvedWithoutTripwires = publicCheck();
  assert.equal(approvedWithoutTripwires.allowed, true);
  assert.equal(approvedWithoutTripwires.tripwiresEvaluated, false);

  assert.deepEqual(publicCheck({ tripwires: healthyTripwires }), {
    decision: "escalate-frontier",
    allowed: true,
    reason: "bounded-escalation-approved",
    remainingEscalationsAfter: 0,
    tripwiresEvaluated: true,
  });
});
