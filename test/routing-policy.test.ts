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

await test("privacy scrubber fails closed before external escalation without leaking matched values", () => {
  const privateCases = [
    ["contains CustomerSecretXYZ inside prompt", "private_text_match"],
    ["see /Users/alice/private/repo.ts", "home_path_match"],
    ["key at ~/.ssh/id_ed25519", "home_path_match"],
    ["token ghp_1234567890abcdefghijklmno", "secret_token_match"],
    ["token usb_pat1_secretvalue12345", "secret_token_match"],
    ["-----BEGIN RSA PRIVATE KEY-----", "private_key_match"],
  ] as const;
  for (const [text, expectedCode] of privateCases) {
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
        outboundTexts: [text],
      },
      privateTexts: ["CustomerSecretXYZ"],
    });
    assert.equal(decision.decision, "privacy-refused");
    assert.equal(decision.allowed, false);
    assert.equal(decision.privacyCode, expectedCode);
    assert.equal(JSON.stringify(decision).includes(text), false);
  }
  assert.deepEqual(checkPrivacyTexts({ texts: ["safe public diff"] }), {
    safe: true,
  });
});

await test("bounded-escalation enforces clean worktree reset, cost cap, and tripwires", () => {
  assert.equal(normalizeRepoSlug("  Owner/Repo "), "owner/repo");
  assert.equal(normalizeRepoSlug("bad slug"), undefined);

  const dirty = evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: false,
      estimatedCostUsd: 0.09,
      outboundTexts: ["safe diff"],
    },
  });
  assert.equal(dirty.reason, "worktree-not-reset");

  const overBudget = evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: true,
      estimatedCostUsd: 0.51,
      outboundTexts: ["safe diff"],
    },
  });
  assert.equal(overBudget.reason, "cost-cap-exceeded");

  const tripped = evaluateTripwires({ cost: { maxSingleEscalationUsd: 0.6 } });
  const blocked = evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "cloving-ai/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: true,
      estimatedCostUsd: 0.09,
      outboundTexts: ["safe diff"],
    },
    tripwires: tripped,
  });
  assert.equal(blocked.reason, "tripwire-blocked");
});

await test("bounded-escalation approves eligible allowlisted public task", () => {
  const approved = evaluateEscalationDecision({
    settings: optedIn,
    repository: { slug: "CLOVING-AI/cloving-ai", visibility: "public" },
    task: {
      localVerificationPassed: false,
      escalationsUsed: 0,
      worktreeResetVerified: true,
      estimatedCostUsd: 0.09,
      outboundTexts: ["safe public patch"],
    },
    tripwires: evaluateTripwires({}),
  });
  assert.deepEqual(approved, {
    decision: "escalate-frontier",
    allowed: true,
    reason: "bounded-escalation-approved",
    remainingEscalationsAfter: 0,
  });
});
