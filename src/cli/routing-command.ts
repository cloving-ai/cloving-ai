import { readFile } from "node:fs/promises";
import { record } from "../protocol.ts";
import { evaluateEscalationDecision } from "../routing/policy.ts";
import {
  evaluateTripwires,
  type TripwireMetrics,
} from "../routing/tripwires.ts";
import type { RoutingInvocation } from "./routing-arguments.ts";
import { resolveEffectiveRoutingConfig } from "./routing-settings.ts";

export interface RoutingContext {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly repository: string | undefined;
  readonly terminal: {
    readonly out: (text: string) => void;
    readonly error: (text: string) => void;
  };
}

function pickNumbers<K extends string>(
  root: Readonly<Record<string, unknown>>,
  spec: { readonly section: string; readonly keys: readonly K[] },
): Partial<Record<K, number>> | undefined {
  const section = record(root[spec.section]);
  if (section === undefined) return undefined;
  const picked: Partial<Record<K, number>> = {};
  for (const key of spec.keys) {
    const value = section[key];
    if (typeof value === "number" && Number.isFinite(value))
      picked[key] = value;
  }
  return picked;
}

function parseMetrics(raw: unknown): TripwireMetrics {
  const root = record(raw);
  if (root === undefined) throw new Error("invalid-tripwire-metrics: root");
  const escalationRate = pickNumbers(root, {
    section: "escalationRate",
    keys: ["rolling50Rate", "rolling20Rate"],
  });
  const regression = pickNumbers(root, {
    section: "regression",
    keys: [
      "passRateDeltaPp",
      "scopeViolations",
      "testIntegrityViolations",
      "unsafeWriteViolations",
    ],
  });
  const citationAccuracy = pickNumbers(root, {
    section: "citationAccuracy",
    keys: ["verbatimUrlRate", "wrongUrlRate"],
  });
  const latency = pickNumbers(root, {
    section: "latency",
    keys: ["warmMedianTtftMs", "warmP95TtftMs", "timeoutFailOpenRate"],
  });
  const omlxStability = pickNumbers(root, {
    section: "omlxStability",
    keys: [
      "memoryGuardErrors10m",
      "streamTruncatedErrors10m",
      "batchingErrors10m",
    ],
  });
  const cost = pickNumbers(root, {
    section: "cost",
    keys: [
      "maxSingleEscalationUsd",
      "rollingFrontierSpendUsd",
      "alwaysFrontierBaselineUsd",
    ],
  });
  const privacy = pickNumbers(root, {
    section: "privacy",
    keys: ["privacyBypassCount", "secretLeakCount"],
  });
  return {
    ...(escalationRate === undefined ? {} : { escalationRate }),
    ...(regression === undefined ? {} : { regression }),
    ...(citationAccuracy === undefined ? {} : { citationAccuracy }),
    ...(latency === undefined ? {} : { latency }),
    ...(omlxStability === undefined ? {} : { omlxStability }),
    ...(cost === undefined ? {} : { cost }),
    ...(privacy === undefined ? {} : { privacy }),
  };
}

function runStatus(
  invocation: Extract<RoutingInvocation, { readonly kind: "routing-status" }>,
  context: RoutingContext,
): number {
  const config = resolveEffectiveRoutingConfig({
    environment: context.environment,
    repository: context.repository,
  });
  if (invocation.json) {
    context.terminal.out(
      `${JSON.stringify({
        schemaVersion: 1,
        routing: config.routing,
        consultant: config.consultant,
      })}\n`,
    );
    return 0;
  }
  context.terminal.out(
    [
      `routing.mode = ${config.routing.mode}`,
      `routing.allowlistedPublicRepos = ${JSON.stringify(config.routing.allowlistedPublicRepos)}`,
      `routing.maxEscalationsPerTask = ${String(config.routing.maxEscalationsPerTask)}`,
      `routing.maxEscalationCostUsd = ${String(config.routing.maxEscalationCostUsd)}`,
      `consultant.mode = ${config.consultant.mode}`,
      `consultant.baseUrl = ${config.consultant.baseUrl}`,
      `consultant.modelId = ${config.consultant.modelId}`,
      `consultant.maxConcurrentRequests = ${String(config.consultant.maxConcurrentRequests)}`,
      `consultant.timeoutMs = ${String(config.consultant.timeoutMs)}`,
    ].join("\n") + "\n",
  );
  return 0;
}

function runCheck(
  invocation: Extract<RoutingInvocation, { readonly kind: "routing-check" }>,
  context: RoutingContext,
): number {
  const config = resolveEffectiveRoutingConfig({
    environment: context.environment,
    repository: context.repository,
  });
  const decision = evaluateEscalationDecision({
    settings: config.routing,
    repository: { slug: invocation.repo, visibility: invocation.visibility },
    task: {
      localVerificationPassed: invocation.localPassed,
      escalationsUsed: invocation.escalationsUsed,
      worktreeResetVerified: invocation.worktreeReset,
      estimatedCostUsd: invocation.costUsd,
      outboundTexts: invocation.texts,
    },
    privateTexts: config.privateTexts,
  });
  if (invocation.json) {
    context.terminal.out(
      `${JSON.stringify({ schemaVersion: 1, ...decision })}\n`,
    );
  } else {
    context.terminal.out(
      `${decision.decision} (allowed=${String(decision.allowed)}, reason=${decision.reason})\n`,
    );
  }
  return decision.decision === "privacy-refused" ||
    decision.decision === "refused"
    ? 1
    : 0;
}

async function runTripwires(
  invocation: Extract<
    RoutingInvocation,
    { readonly kind: "routing-tripwires" }
  >,
  context: RoutingContext,
): Promise<number> {
  const raw: unknown = JSON.parse(await readFile(invocation.input, "utf8"));
  const report = evaluateTripwires(parseMetrics(raw));
  if (invocation.json) {
    context.terminal.out(
      `${JSON.stringify({ schemaVersion: 1, ...report })}\n`,
    );
  } else {
    for (const check of report.checks)
      context.terminal.out(
        `${check.tripped ? "TRIPPED" : "OK"}  ${check.id}  action=${check.action}  ${check.detail}\n`,
      );
  }
  return report.status === "tripped" ? 1 : 0;
}

export async function routingCommand(
  invocation: Extract<
    RoutingInvocation,
    { readonly kind: "routing-status" | "routing-check" | "routing-tripwires" }
  >,
  context: RoutingContext,
): Promise<number> {
  try {
    if (invocation.kind === "routing-status")
      return runStatus(invocation, context);
    if (invocation.kind === "routing-check")
      return runCheck(invocation, context);
    return await runTripwires(invocation, context);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "routing-error";
    if (invocation.json)
      context.terminal.out(
        `${JSON.stringify({
          schemaVersion: 1,
          kind: "error",
          code: detail.split(":")[0],
          detail,
        })}\n`,
      );
    else context.terminal.error(`${detail}\n`);
    return 1;
  }
}
