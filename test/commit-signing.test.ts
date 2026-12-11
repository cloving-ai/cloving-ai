import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  offerSigningOff,
  signingConfiguration,
  signingFailure,
  signingFixLine,
} from "../src/cli/commit-signing.ts";
import { initCommand } from "../src/cli/init-command.ts";
import { createProbeRunner } from "../src/cli/probe-command.ts";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { presented } from "../src/cli/command-output.ts";
import { rendered } from "../src/cli/render.ts";
import { shellArgument } from "../src/cli/runtime-directory.ts";
import { record } from "../src/protocol.ts";
import { withDoctor, type DoctorScene } from "./doctor-fixture.ts";
import { git, withInjectedGitConfig } from "./doctor-signature-fixture.ts";

const probe = createProbeRunner({
  spawn: (input) => spawn(input.executable, input.arguments, input.options),
  kill: (identifier, signal) => process.kill(identifier, signal),
});

const socketError =
  "error: Couldn't get agent socket?\n\nfatal: failed to write commit object";
const openpgpError = "error: gpg failed to sign the data:\ngpg: skipped";

function configure(scene: DoctorScene, ...pairs: readonly string[]) {
  for (let index = 0; index < pairs.length; index += 2)
    git(scene, ["config", pairs[index] ?? "", pairs[index + 1] ?? ""]);
}

function inspect(scene: DoctorScene, environment = scene.environment) {
  return signingConfiguration({
    repository: scene.repository,
    environment,
    probe,
  });
}

async function saved(scene: DoctorScene): Promise<unknown> {
  try {
    return JSON.parse(
      await readFile(
        privateSettingsPath(scene.environment, scene.repository),
        "utf8",
      ),
    );
  } catch {
    return undefined;
  }
}

await test("G2 signing detection reads commit.gpgsign and gpg.format, and repository config wins over global config", () =>
  withDoctor(async (scene) => {
    assert.equal(await inspect(scene), undefined);
    writeGlobal(scene, ["commit.gpgsign", "true"]);
    assert.deepEqual(await inspect(scene), { format: "openpgp" });
    writeGlobal(scene, ["gpg.format", "ssh"]);
    assert.deepEqual(await inspect(scene), { format: "ssh" });
    configure(scene, "commit.gpgsign", "false");
    assert.equal(await inspect(scene), undefined);
    configure(scene, "commit.gpgsign", "true", "gpg.format", "openpgp");
    assert.deepEqual(await inspect(scene), { format: "openpgp" });
    configure(scene, "gpg.format", "x509");
    assert.equal(await inspect(scene), undefined);
  }));

await test("G2 signing detection is silent when turns.commitSignatures is already off", () =>
  withDoctor(async (scene) => {
    configure(scene, "commit.gpgsign", "true", "gpg.format", "ssh");
    assert.deepEqual(await inspect(scene), { format: "ssh" });
    assert.equal(
      await inspect(scene, {
        ...scene.environment,
        CLOVING_TURN_COMMIT_SIGNATURES: "off",
      }),
      undefined,
    );
  }));

await test("G2 the fix line is the Cloving setting and never a global git change", () => {
  const line = signingFixLine("cloving");
  assert.equal(
    line,
    "Let turns commit with no signature: cloving config set turns.commitSignatures off --private",
  );
  assert.doesNotMatch(line, /--global/);
});

await test("G2 signing failure text is recognised from the exact git errors", () => {
  assert.ok(signingFailure(socketError));
  assert.ok(signingFailure("git commit failed: Couldn't get agent socket?"));
  assert.ok(signingFailure(openpgpError));
  assert.equal(signingFailure("fatal: not a git repository"), false);
  assert.equal(signingFailure("fatal: failed to write commit object"), false);
  assert.equal(signingFailure(undefined), false);
  assert.equal(signingFailure(42), false);
});

await test("G2 an explicit yes turns signing off for Cloving turns in the private file only", () =>
  withDoctor(async (scene) => {
    configure(scene, "commit.gpgsign", "true", "gpg.format", "ssh");
    const before = git(scene, ["config", "--list", "--local"]);
    const questions: string[] = [];
    const written: string[] = [];
    const result = await offerSigningOff({
      repository: scene.repository,
      environment: scene.environment,
      probe,
      client: "cloving",
      question: (text) => {
        questions.push(text);
        return Promise.resolve(" Yes ");
      },
      write: (text) => written.push(text),
    });
    assert.equal(result, "changed");
    assert.equal(questions.length, 1);
    assert.match(questions[0] ?? "", /gpg\.format ssh/);
    assert.match(questions[0] ?? "", /SSH agent/);
    assert.deepEqual(record(await saved(scene))?.["turns"], {
      commitSignatures: "off",
    });
    assert.equal(git(scene, ["config", "--list", "--local"]), before);
    assert.equal(
      written.join(""),
      "Turns now commit with no signature in this repository. Your git configuration is unchanged.\n",
    );
    assert.equal(await inspect(scene), undefined);
  }));

await test("G2 a yes that an environment value of keep overrides is reported, not called a success", () =>
  withDoctor(async (scene) => {
    configure(scene, "commit.gpgsign", "true");
    const written: string[] = [];
    const result = await offerSigningOff({
      repository: scene.repository,
      environment: {
        ...scene.environment,
        CLOVING_TURN_COMMIT_SIGNATURES: "keep",
      },
      probe,
      client: "cloving",
      question: () => Promise.resolve("yes"),
      write: (text) => written.push(text),
    });
    assert.equal(result, "overridden");
    assert.deepEqual(record(await saved(scene))?.["turns"], {
      commitSignatures: "off",
    });
    const text = written.join("");
    assert.match(text, /CLOVING_TURN_COMMIT_SIGNATURES is keep/);
    assert.match(text, /overrides turns\.commitSignatures/);
    assert.match(text, /Unset CLOVING_TURN_COMMIT_SIGNATURES/);
    assert.doesNotMatch(text, /Turns now commit with no signature/);
  }));

await test("G2 any answer other than yes changes nothing and prints the fix line", () =>
  withDoctor(async (scene) => {
    configure(scene, "commit.gpgsign", "true");
    for (const answer of ["", "n", "no", "maybe", "y e s"]) {
      const written: string[] = [];
      const result = await offerSigningOff({
        repository: scene.repository,
        environment: scene.environment,
        probe,
        client: "cloving",
        question: () => Promise.resolve(answer),
        write: (text) => written.push(text),
      });
      assert.equal(result, "declined", answer);
      assert.equal(
        written.join(""),
        `${signingFixLine(`cloving --repository ${shellArgument(scene.repository)}`)}\n`,
        answer,
      );
    }
    assert.equal(await saved(scene), undefined);
  }));

await test("G2 with no terminal the offer prints the fix line and changes nothing", () =>
  withDoctor(async (scene) => {
    configure(scene, "commit.gpgsign", "true", "gpg.format", "ssh");
    const written: string[] = [];
    const result = await offerSigningOff({
      repository: scene.repository,
      environment: scene.environment,
      probe,
      client: "cloving",
      write: (text) => written.push(text),
    });
    assert.equal(result, "printed");
    assert.match(written.join(""), /gpg\.format ssh/);
    assert.ok(
      written
        .join("")
        .includes(
          signingFixLine(
            `cloving --repository ${shellArgument(scene.repository)}`,
          ),
        ),
    );
    assert.equal(await saved(scene), undefined);
  }));

await test("G2 the offer says nothing when git does not sign", () =>
  withDoctor(async (scene) => {
    const written: string[] = [];
    const result = await offerSigningOff({
      repository: scene.repository,
      environment: scene.environment,
      probe,
      client: "cloving",
      question: () => Promise.reject(new Error("asked")),
      write: (text) => written.push(text),
    });
    assert.equal(result, "skipped");
    assert.deepEqual(written, []);
  }));

await test("G2 init --local without a terminal prints the signing fix line and leaves settings and git config alone", () =>
  withDoctor(async (scene) => {
    configure(scene, "commit.gpgsign", "true", "gpg.format", "ssh");
    const harness = await scene.program(
      "claude",
      'if (process.argv[2] === "--version") console.log("1.0.0 (Claude Code)"); else process.exit(7);',
    );
    const before = git(scene, ["config", "--list", "--local"]);
    const result = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /gpg\.format ssh/);
    assert.ok(
      result.stderr.includes(
        "cloving config set turns.commitSignatures off --private",
      ),
      result.stderr,
    );
    assert.equal(record(await saved(scene))?.["turns"], undefined);
    assert.equal(git(scene, ["config", "--list", "--local"]), before);
  }));

async function initAsksBeforeItWrites(scene: DoctorScene) {
  configure(scene, "commit.gpgsign", "true");
  const harness = await scene.program(
    "claude",
    'console.log("1.0.0 (Claude Code)")',
  );
  const run = (answer: string) =>
    initCommand({
      repository: scene.repository,
      environment: scene.environment,
      probe,
      harness,
      path: "local",
      askSigning: () => Promise.resolve(answer),
      applyLocal: () => Promise.resolve(0),
      start: () => Promise.resolve(0),
    });
  assert.equal(await run("no"), 0);
  assert.equal(record(await saved(scene))?.["turns"], undefined);
  assert.equal(await run("yes"), 0);
  assert.deepEqual(record(await saved(scene))?.["turns"], {
    commitSignatures: "off",
  });
  assert.equal(git(scene, ["config", "--get", "commit.gpgsign"]), "true\n");
}

await test("G2 init asks before it writes, and a yes is the only write", () =>
  withDoctor(initAsksBeforeItWrites));

await test("CLV-399 init asks before it writes when the environment injects git config", () =>
  withInjectedGitConfig(() => withDoctor(initAsksBeforeItWrites)));

await test("G2 init does not ask when git does not sign", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program(
      "claude",
      'console.log("1.0.0 (Claude Code)")',
    );
    const status = await initCommand({
      repository: scene.repository,
      environment: scene.environment,
      probe,
      harness,
      path: "local",
      askSigning: () => Promise.reject(new Error("asked")),
      applyLocal: () => Promise.resolve(0),
      start: () => Promise.resolve(0),
    });
    assert.equal(status, 0);
    assert.equal(record(await saved(scene))?.["turns"], undefined);
  }));

function failedRun(
  summary: string,
  overrides: Readonly<Record<string, unknown>> = {},
) {
  return {
    kind: "run-status",
    run: {
      runId: "run-1",
      workflowId: "develop",
      state: "failed",
      condition: "infrastructure-failure",
      reason: {
        code: "world-run-failed",
        detail: "The SDK run of this run failed in the World.",
      },
      workerTurns: [{ operationId: "op-1", summary }],
      ...overrides,
    },
  };
}

await test("G2 status shows the signing fix line after a failed run whose turn could not sign", () => {
  for (const summary of [socketError, openpgpError]) {
    const text = rendered(failedRun(summary));
    assert.match(
      text,
      /^Reason: world-run-failed: The SDK run of this run failed in the World\.$/m,
    );
    assert.match(
      text,
      /^Cause: a turn could not sign its commit\. A turn has no terminal for a passphrase, and it gets the SSH agent only if turns\.environment lists SSH_AUTH_SOCK$/m,
    );
    assert.match(
      text,
      /^Fix: Let turns commit with no signature: cloving config set turns\.commitSignatures off --private$/m,
    );
  }
});

await test("G2 status gives the fix line the client command of the selected repository", () => {
  const client = "cloving --repository /work/repo";
  const text = rendered(failedRun(socketError), client);
  assert.match(
    text,
    /^Fix: Let turns commit with no signature: cloving --repository \/work\/repo config set turns\.commitSignatures off --private$/m,
  );
});

await test("G2 a presented status reply uses the client command of the environment", () => {
  const out: string[] = [];
  const environment = {
    terminal: { out: (text: string) => out.push(text), error: () => undefined },
    identifier: () => "id",
    repositoryClient: "cloving --repository /work/repo",
  };
  const reply = {
    kind: "result" as const,
    result: failedRun(socketError),
  };
  assert.equal(presented(environment, { reply, format: { json: false } }), 0);
  assert.match(
    out.join(""),
    /Fix: .*cloving --repository \/work\/repo config set/,
  );
});

await test("G2 status shows no signing fix line for other failures, other states or no turns", () => {
  const other = rendered(failedRun("fatal: not a git repository"));
  assert.doesNotMatch(other, /commitSignatures/);
  const completed = rendered(
    failedRun(socketError, {
      state: "completed",
      reason: { code: "run-completed", detail: "The run completed." },
    }),
  );
  assert.doesNotMatch(completed, /commitSignatures/);
  const empty = rendered(failedRun(socketError, { workerTurns: [] }));
  assert.doesNotMatch(empty, /commitSignatures/);
});

function writeGlobal(scene: DoctorScene, setting: readonly [string, string]) {
  const result = spawnSync("git", ["config", "--global", ...setting], {
    env: scene.environment,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
}
