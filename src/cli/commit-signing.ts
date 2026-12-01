import { resolve } from "node:path";
import { changeConfigFile } from "./config-file.ts";
import type { ProbeRunner } from "./probe-command.ts";
import { part } from "./run-command-render.ts";
import {
  privateSettingsPath,
  settingsEnvironment,
} from "./project-settings.ts";
import { shellArgument } from "./runtime-directory.ts";
import { visible } from "./terminal-text.ts";

export interface SigningConfiguration {
  readonly format: "openpgp" | "ssh";
}

export type SigningOffer =
  "skipped" | "changed" | "overridden" | "declined" | "printed";

const failures = [/Couldn't get agent socket/, /gpg failed to sign the data/];

export const signingFailureCause =
  "a turn could not sign its commit. A turn has no terminal for a passphrase, and it gets the SSH agent only if turns.environment lists SSH_AUTH_SOCK";

export function signingFailure(text: unknown): boolean {
  return (
    typeof text === "string" && failures.some((pattern) => pattern.test(text))
  );
}

export function signingFixLine(client: string, repository?: string): string {
  const target =
    repository === undefined
      ? ""
      : ` --repository ${shellArgument(repository)}`;
  return `Let turns commit with no signature: ${client} config set turns.commitSignatures off --private${target}`;
}

export function signingLines(run: unknown, client: string): readonly string[] {
  const turns = part(run, "workerTurns");
  const ended =
    part(run, "state") === "failed" ||
    part(part(run, "reason"), "code") === "world-run-failed";
  if (
    !ended ||
    !Array.isArray(turns) ||
    !turns.some((turn: unknown) => signingFailure(part(turn, "summary")))
  )
    return [];
  return [
    `Cause: ${signingFailureCause}`,
    `Fix: ${visible(signingFixLine(client))}`,
  ];
}

async function gitValue(
  context: {
    readonly repository: string;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly probe: ProbeRunner;
  },
  parts: readonly string[],
): Promise<string | undefined> {
  const output = await context.probe("git", {
    arguments: ["-C", context.repository, "config", ...parts],
    env: context.environment,
    milliseconds: 10_000,
  });
  return output.reason === null && output.exitCode === 0
    ? output.stdout.trim()
    : undefined;
}

export async function signingConfiguration(context: {
  readonly repository: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
}): Promise<SigningConfiguration | undefined> {
  const setting = settingsEnvironment(context.environment, context.repository)[
    "CLOVING_TURN_COMMIT_SIGNATURES"
  ];
  if (setting === "off") return undefined;
  const signs = await gitValue(context, [
    "--type=bool",
    "--get",
    "commit.gpgsign",
  ]);
  if (signs !== "true") return undefined;
  const format = (await gitValue(context, ["--get", "gpg.format"])) ?? "";
  if (format === "ssh") return { format };
  return format === "" || format === "openpgp"
    ? { format: "openpgp" }
    : undefined;
}

function description(found: SigningConfiguration): string {
  return `Git signs commits in this repository (gpg.format ${found.format}). A turn has no terminal for a passphrase, and it gets the SSH agent only if turns.environment lists SSH_AUTH_SOCK, so a turn can fail to sign.`;
}

export async function offerSigningOff(context: {
  readonly repository: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly client: string;
  readonly question?: (text: string) => Promise<string>;
  readonly write: (text: string) => void;
}): Promise<SigningOffer> {
  const found = await signingConfiguration(context);
  if (found === undefined) return "skipped";
  const client =
    resolve(context.repository) === process.cwd()
      ? context.client
      : `${context.client} --repository ${shellArgument(context.repository)}`;
  const fix = signingFixLine(client);
  if (context.question === undefined) {
    context.write(`${description(found)}\n${fix}\n`);
    return "printed";
  }
  const answer = await context.question(
    `${description(found)}\nTurn signing off for turns in this repository only? Your git configuration stays unchanged. [y/N] `,
  );
  if (!["y", "yes"].includes(answer.trim().toLowerCase())) {
    context.write(`${fix}\n`);
    return "declined";
  }
  await changeConfigFile(
    privateSettingsPath(context.environment, context.repository),
    {
      field: "turns.commitSignatures",
      action: "set",
      value: "off",
      scope: "private",
    },
  );
  const effective = settingsEnvironment(
    context.environment,
    context.repository,
  )["CLOVING_TURN_COMMIT_SIGNATURES"];
  if (effective !== "off") {
    context.write(
      `The private setting is saved, but CLOVING_TURN_COMMIT_SIGNATURES is ${effective ?? "set"} in the environment and overrides turns.commitSignatures. Unset CLOVING_TURN_COMMIT_SIGNATURES so that turns commit with no signature. Your git configuration is unchanged.\n`,
    );
    return "overridden";
  }
  context.write(
    "Turns now commit with no signature in this repository. Your git configuration is unchanged.\n",
  );
  return "changed";
}
