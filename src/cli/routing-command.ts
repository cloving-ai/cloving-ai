import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { evaluateEscalationDecision } from "../routing/policy.ts";
import {
  evaluateTripwires,
  parseTripwireMetrics,
  type TripwireCheckStatus,
  type TripwireReport,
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

function statusBadge(status: TripwireCheckStatus): string {
  if (status === "tripped") return "TRIPPED";
  if (status === "unknown") return "UNKNOWN";
  return "OK";
}

async function loadTripwireReport(filePath: string): Promise<TripwireReport> {
  const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
  return evaluateTripwires(parseTripwireMetrics(raw));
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

async function runCheck(
  invocation: Extract<RoutingInvocation, { readonly kind: "routing-check" }>,
  context: RoutingContext,
): Promise<number> {
  const config = resolveEffectiveRoutingConfig({
    environment: context.environment,
    repository: context.repository,
  });
  const tripwires =
    invocation.tripwires === undefined
      ? undefined
      : await loadTripwireReport(invocation.tripwires);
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
    homeDirectory: homedir(),
    tripwires,
  });
  if (invocation.json) {
    context.terminal.out(
      `${JSON.stringify({ schemaVersion: 1, ...decision })}\n`,
    );
  } else {
    context.terminal.out(
      `${decision.decision} (allowed=${String(decision.allowed)}, reason=${decision.reason}, tripwiresEvaluated=${String(decision.tripwiresEvaluated)})\n`,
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
  const report = await loadTripwireReport(invocation.input);
  if (invocation.json) {
    context.terminal.out(
      `${JSON.stringify({ schemaVersion: 1, ...report })}\n`,
    );
  } else {
    for (const check of report.checks)
      context.terminal.out(
        `${statusBadge(check.status)}  ${check.id}  action=${check.action}  ${check.detail}\n`,
      );
  }
  return report.status === "ok" ? 0 : 1;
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
      return await runCheck(invocation, context);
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
