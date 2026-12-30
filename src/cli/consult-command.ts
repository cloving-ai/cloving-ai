import { createConsultantClient } from "../consultant/client.ts";
import {
  loadConsultantManifest,
  loadConsultantPacks,
} from "../consultant/packs.ts";
import type {
  ActiveConsultantMode,
  ConsultantAnswer,
} from "../consultant/types.ts";
import type { ConsultInvocation } from "./consult-arguments.ts";
import { resolveEffectiveRoutingConfig } from "./routing-settings.ts";

export interface ConsultContext {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly repository: string | undefined;
  readonly terminal: {
    readonly out: (text: string) => void;
    readonly error: (text: string) => void;
  };
  readonly fetchImpl?: typeof fetch | undefined;
  readonly packsDirectory?: string | undefined;
}

function presentAnswer(
  answer: ConsultantAnswer,
  format: "json" | "human",
): string {
  if (format === "json")
    return `${JSON.stringify({ schemaVersion: 1, ...answer })}\n`;
  if (answer.status !== "ok")
    return `${answer.status}: ${answer.uncertaintyNotice ?? "consult declined"}\n`;
  const lines = [answer.answer ?? ""];
  if (answer.degraded && answer.fallbackReason !== undefined)
    lines.push(`[degraded: snippets_only (${answer.fallbackReason})]`);
  if (answer.uncertaintyNotice !== null)
    lines.push(`Notice: ${answer.uncertaintyNotice}`);
  return `${lines.join("\n")}\n`;
}

function runPacks(
  invocation: Extract<ConsultInvocation, { readonly kind: "consult-packs" }>,
  context: ConsultContext,
): number {
  loadConsultantPacks(context.packsDirectory);
  const manifest = loadConsultantManifest(context.packsDirectory);
  if (invocation.json) {
    context.terminal.out(
      `${JSON.stringify({ schemaVersion: 1, ...manifest })}\n`,
    );
    return 0;
  }
  for (const pack of manifest.packs)
    context.terminal.out(
      `${pack.pack_id}  ${pack.domain}  v${pack.version}  entries=${String(pack.entry_count)}  sha256=${pack.pack_sha256.slice(0, 12)}\n`,
    );
  return 0;
}

function selectedMode(
  explicit: ActiveConsultantMode | undefined,
  configured: "off" | ActiveConsultantMode,
): ActiveConsultantMode {
  if (explicit !== undefined) return explicit;
  return configured === "off" ? "snippets_only" : configured;
}

function exitCodeForAnswer(answer: ConsultantAnswer): number {
  if (answer.status === "ok" || answer.status === "skip-domain-gate") return 0;
  return 1;
}

export async function consultCommand(
  invocation: Extract<
    ConsultInvocation,
    { readonly kind: "consult" | "consult-packs" }
  >,
  context: ConsultContext,
): Promise<number> {
  try {
    if (invocation.kind === "consult-packs")
      return runPacks(invocation, context);
    const config = resolveEffectiveRoutingConfig({
      environment: context.environment,
      repository: context.repository,
    });
    const client = createConsultantClient({
      baseUrl: invocation.baseUrl ?? config.consultant.baseUrl,
      modelId: invocation.modelId ?? config.consultant.modelId,
      maxConcurrentRequests: config.consultant.maxConcurrentRequests,
      defaultTimeoutMs: invocation.timeoutMs ?? config.consultant.timeoutMs,
      packsDirectory: context.packsDirectory,
      fetchImpl: context.fetchImpl,
    });
    const answer = await client.consult({
      question: invocation.question,
      optionalDomain: invocation.domain,
      mode: selectedMode(invocation.mode, config.consultant.mode),
      maxSnippets: invocation.maxSnippets,
      timeoutMs: invocation.timeoutMs,
    });
    context.terminal.out(
      presentAnswer(answer, invocation.json ? "json" : "human"),
    );
    return exitCodeForAnswer(answer);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "consultant-error";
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
