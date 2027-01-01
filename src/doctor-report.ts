import { hasTicketField, type SubmissionContract } from "./submission.ts";
import { parseQueuesSetting } from "./queue-settings.ts";
import {
  declaresQueue,
  queueFeed,
  type WorkflowDeclaration,
} from "./workflow-declaration.ts";

export const doctorCodes = [
  "git-repository",
  "work-tree",
  "node-version",
  "harnesses",
  "default-harness",
  "harness-login",
  "gh-login",
  "github-origin",
  "greptile-review",
  "settings-files",
  "no-workflow",
  "runtime-directory",
  "service",
  "thread-pool",
  "ticket-command",
  "next-command",
  "check-command",
  "merge-mode",
  "queue-interval",
  "queue-feed",
  "private-texts",
  "turn-environment",
  "commit-signatures",
  "turn-runners",
  "command-gh-no-login",
  "retention",
  "theme",
  "demo-tool",
  "usebeads",
] as const;

export type DoctorCode = (typeof doctorCodes)[number];
export interface DoctorObservation {
  readonly result: "ok" | "warn" | "fail" | "skip";
  readonly detail: string;
}
export interface DoctorCheck extends DoctorObservation {
  readonly code: DoctorCode;
  readonly required: boolean;
  readonly fix: string;
}

export const nodeVersionFix =
  "Install a supported Node version: nvm install 26 && nvm use 26";

export function doctorFixes(
  client: string,
): Readonly<Record<DoctorCode, string>> {
  return {
    "git-repository": "Change to the repository, or run: git init",
    "work-tree":
      "Fix the `git-repository` check first, then run `cloving doctor`.",
    "node-version": nodeVersionFix,
    harnesses: "Install a harness: npm install -g @anthropic-ai/claude-code",
    "default-harness": `Install a harness: npm install -g @anthropic-ai/claude-code; select it: CLOVING_WORKER=claude ${client} doctor; clear command overrides: unset CLOVING_CLAUDE_COMMAND CLOVING_CODEX_COMMAND; edit private harness.command if configured; for another harness: ${client} config set harness.turn '[...]'`,
    "harness-login":
      "Log in with the login command of the selected agent, then run the doctor again",
    "gh-login": "Log in with the configured GitHub command: gh auth login",
    "github-origin":
      "Set a GitHub origin: git remote add origin git@github.com:OWNER/REPO.git || git remote set-url origin git@github.com:OWNER/REPO.git",
    "greptile-review":
      "Install the Greptile app at https://github.com/apps/greptile, then open a first pull request: gh pr create",
    "settings-files":
      "Fix the project JSON: ${EDITOR:-vi} .cloving/config.json; for private JSON, edit <config>/cloving/projects/<repository-id>.json",
    "no-workflow": `${client} init`,
    "runtime-directory": `Select a private writable runtime: CLOVING_RUNTIME_DIR="$HOME/.local/state/cloving/doctor/run" ${client} doctor`,
    service: `Start the service: ${client} start`,
    "thread-pool": `Stop the service with Control-C, then start it again: ${client} start`,
    "ticket-command":
      "Set tickets.command to an executable list: ${EDITOR:-vi} .cloving/config.json",
    "next-command":
      "Set tickets.nextCommand to an executable list: ${EDITOR:-vi} .cloving/config.json",
    "check-command":
      "Set checks.beforeMerge to an executable list: ${EDITOR:-vi} .cloving/config.json",
    "merge-mode": `Set the merge mode to direct or queue: ${client} config set merge.mode direct`,
    "queue-interval": `Set an interval from 10 to 3600: CLOVING_QUEUE_SECONDS=30 ${client} doctor`,
    "queue-feed": "Add a feed function to the queue declaration",
    "private-texts": `Set a nonblank private text: CLOVING_PRIVATE_TEXTS='["TEXT TO KEEP PRIVATE"]' ${client} doctor`,
    "turn-environment": `Give a turn a variable that the project needs: ${client} config set turns.environment '["NAME"]' --private`,
    "commit-signatures": `Let turns commit with no signature: ${client} config set turns.commitSignatures off --private. Or give turns the SSH agent: add SSH_AUTH_SOCK to turns.environment.`,
    "turn-runners":
      "Install the engine or the sandbox runtime of each profile runner, or set runner.kind to host",
    "command-gh-no-login":
      "Use the github methods in the workflow, for example issues, review-threads, comment-issue and label",
    retention: `Set a retention period: ${client} config set retention.days 30 --private`,
    theme: `See the refusal codes: ${client} themes list; fix the theme folder, or select another theme: ${client} config set watch.theme auto`,
    "demo-tool": `Set the absolute path of the instruction file or folder of the demo tool: ${client} config set demo.tool /ABSOLUTE/PATH`,
    usebeads: `Set up UseBeads: export USEBEADS_TOKEN (never put usebeads.token in .cloving/config.json); set the tracker: ${client} config set usebeads.tracker <tracker>; then run: ${client} doctor`,
  };
}

export function doctorExitCode(checks: readonly DoctorCheck[]): number {
  return checks.some((check) => check.required && check.result !== "ok")
    ? 1
    : 0;
}

export interface DoctorWorkflow extends Pick<WorkflowDeclaration, "queue"> {
  readonly scope: "project" | "user";
  readonly workflowId: string;
  readonly capabilities: readonly string[];
  readonly input?: SubmissionContract;
}

function queueActive(
  workflow: DoctorWorkflow,
  queues: string | undefined,
): boolean {
  try {
    return parseQueuesSetting(queues)[workflow.workflowId]?.state !== "off";
  } catch {
    return true;
  }
}

function needsNextCommand(
  workflow: DoctorWorkflow,
  queues: string | undefined,
): boolean {
  if (!declaresQueue(workflow.queue)) return false;
  if (queueFeed(workflow) !== undefined) return false;
  return queueActive(workflow, queues);
}

function activeFeed(
  workflow: DoctorWorkflow,
  queues: string | undefined,
): readonly string[] {
  const feed = queueFeed(workflow);
  if (feed === undefined || !declaresQueue(workflow.queue)) return [];
  if (!queueActive(workflow, queues)) return [];
  return [`${workflow.workflowId} (${feed})`];
}

export function feedTicketsObservation(
  workflows: readonly DoctorWorkflow[],
  queues?: string,
): DoctorObservation | undefined {
  if (workflows.some((workflow) => needsNextCommand(workflow, queues)))
    return undefined;
  const feeds = [
    ...new Set(workflows.flatMap((workflow) => activeFeed(workflow, queues))),
  ].sort();
  if (feeds.length === 0) return undefined;
  return {
    result: "ok",
    detail: `The feed of the queue selects the tickets: ${feeds.join(", ")}`,
  };
}

export function localOnlyWorkflows(
  workflows: readonly DoctorWorkflow[],
): boolean {
  return (
    workflows.length > 0 &&
    workflows.every(
      (workflow) =>
        !workflow.capabilities.includes("github") &&
        !workflow.capabilities.includes("usebeads") &&
        !declaresQueue(workflow.queue) &&
        !hasTicketField(workflow.input),
    )
  );
}

export function requiredDoctorCodes(
  workflows: readonly DoctorWorkflow[],
  queues?: string,
): readonly DoctorCode[] {
  const codes = new Set<DoctorCode>([
    "git-repository",
    "node-version",
    "default-harness",
    "settings-files",
    "no-workflow",
    "runtime-directory",
    "commit-signatures",
  ]);
  if (workflows.some((workflow) => workflow.capabilities.includes("github"))) {
    codes.add("gh-login");
    codes.add("github-origin");
  }
  if (workflows.some((workflow) => needsNextCommand(workflow, queues)))
    codes.add("next-command");
  if (workflows.some((workflow) => declaresQueue(workflow.queue)))
    codes.add("queue-interval");
  if (workflows.some((workflow) => hasTicketField(workflow.input)))
    codes.add("ticket-command");
  return [...codes];
}
