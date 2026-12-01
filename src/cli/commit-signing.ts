import { resolve } from "node:path";
import { changeConfigFile } from "./config-file.ts";
import type { ProbeRunner } from "./probe-command.ts";
import {
  privateSettingsPath,
  settingsEnvironment,
} from "./project-settings.ts";
import { shellArgument } from "./runtime-directory.ts";

export interface SigningConfiguration {
  readonly format: "openpgp" | "ssh";
}

export type SigningOffer = "skipped" | "changed" | "declined" | "printed";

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
  const target =
    resolve(context.repository) === process.cwd()
      ? undefined
      : context.repository;
  const fix = signingFixLine(context.client, target);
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
  context.write(
    "Turns now commit with no signature in this repository. Your git configuration is unchanged.\n",
  );
  return "changed";
}
