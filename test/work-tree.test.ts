import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  createProbeRunner,
  type ProbeRunner,
} from "../src/cli/probe-command.ts";
import { checkWorkTree, workTreeFix } from "../src/cli/work-tree-check.ts";

interface Place {
  readonly root: string;
  readonly repository: string;
  readonly state: string;
}

const probe = createProbeRunner({
  spawn: (input) => spawn(input.executable, input.arguments, input.options),
  kill: (identifier, signal) => process.kill(identifier, signal),
});

async function withRepository(
  body: (place: Place) => Promise<void>,
  options: { readonly commit: "made" | "none" } = { commit: "made" },
): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cloving-tree-")));
  const repository = join(root, "repository");
  const state = join(root, "state");
  await mkdir(repository);
  const git = (parts: readonly string[]) =>
    execFileSync("git", ["-C", repository, ...parts], { stdio: "ignore" });
  git(["init", "--quiet", "--initial-branch", "main"]);
  git(["config", "user.name", "Cloving Test"]);
  git(["config", "user.email", "test@cloving.invalid"]);
  git(["config", "commit.gpgsign", "false"]);
  if (options.commit === "made")
    git(["commit", "--quiet", "--allow-empty", "-m", "Start"]);
  try {
    await body({ root, repository, state });
  } finally {
    await chmod(join(repository, ".git"), 0o755);
    await rm(root, { recursive: true, force: true });
  }
}

function snapshot(place: Place) {
  const git = (parts: readonly string[]) =>
    execFileSync("git", ["-C", place.repository, ...parts], {
      encoding: "utf8",
    });
  return {
    branches: git(["branch", "--list", "--all"]),
    references: git(["for-each-ref"]),
    trees: git(["worktree", "list", "--porcelain"]),
    administration: existsSync(join(place.repository, ".git", "worktrees"))
      ? readdirSync(join(place.repository, ".git", "worktrees"))
      : [],
    state: existsSync(place.state) ? readdirSync(place.state) : null,
  };
}

function check(place: Place, runner: ProbeRunner = probe) {
  return checkWorkTree({
    repository: place.repository,
    state: place.state,
    probe: runner,
    environment: process.env,
  });
}

function failingAdd(message: string): ProbeRunner {
  return async (executable, options) =>
    options.arguments.includes("add")
      ? {
          exitCode: 128,
          stdout: "",
          stderr: `\nPreparing worktree (detached HEAD 1234567)\n${message}\nerror: second line\n`,
          reason: "exit-128",
        }
      : probe(executable, options);
}

await test("CLV-391 the work tree check passes in a normal repository and leaves no branch, reference, work tree or folder", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check does not leave the state folder behind when the folder did not exist", () =>
  withRepository(async (place) => {
    const before = snapshot(place);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check reports the first line of the git error and the fix line, and leaves nothing behind", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const result = await check(
      place,
      failingAdd("fatal: could not create work tree dir: Permission denied"),
    );
    assert.deepEqual(result, {
      kind: "refused",
      reason: "fatal: could not create work tree dir: Permission denied",
      fix: workTreeFix(join(place.repository, ".git")),
    });
    assert.deepEqual(snapshot(place), before);
  }));

await test(
  "CLV-391 the work tree check refuses a repository whose .git folder has no write permission",
  { skip: process.getuid?.() === 0 },
  () =>
    withRepository(async (place) => {
      await mkdir(join(place.state, "worktrees"), { recursive: true });
      await chmod(join(place.repository, ".git"), 0o555);
      const before = snapshot(place);
      const result = await check(place);
      assert.equal(result.kind, "refused");
      assert.match(
        "reason" in result ? result.reason : "",
        /^(fatal|error): .+/,
      );
      assert.equal(
        "fix" in result ? result.fix : "",
        workTreeFix(join(place.repository, ".git")),
      );
      assert.deepEqual(snapshot(place), before);
    }),
);

await test("CLV-391 the work tree fix line names the .git folder and the doctor command", () => {
  assert.equal(
    workTreeFix("/work/project/.git"),
    "Git cannot write to this repository's .git folder, so Cloving cannot make a work tree. Allow writes to `.git` for this session (the folder `/work/project/.git`), or run Cloving from a terminal that can write there, then run `cloving doctor`.",
  );
});

await test("CLV-391 the work tree check removes the folder of an interrupted check", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const stale = join(place.state, "work-tree-check-999999999-left");
    await mkdir(join(stale, "tree"), { recursive: true });
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check skips a repository with no commit", () =>
  withRepository(
    async (place) => {
      const before = snapshot(place);
      assert.deepEqual(await check(place), {
        kind: "skipped",
        reason: "The repository has no commit",
      });
      assert.deepEqual(snapshot(place), before);
    },
    { commit: "none" },
  ));

await test("CLV-391 the work tree check runs only git, with hooks off and no checkout", () =>
  withRepository(async (place) => {
    const calls: (readonly string[])[] = [];
    const recording: ProbeRunner = async (executable, options) => {
      calls.push([executable, ...options.arguments]);
      return probe(executable, options);
    };
    assert.deepEqual(await check(place, recording), { kind: "ready" });
    assert.deepEqual([...new Set(calls.map((call) => call[0]))], ["git"]);
    const add = calls.find((call) => call.includes("add")) ?? [];
    assert.ok(add.includes("--detach"));
    assert.ok(add.includes("--no-checkout"));
    assert.ok(add.includes("core.hooksPath=/dev/null"));
  }));

function cliRun(place: Place, json: "json" | "text") {
  return spawnSync(
    process.execPath,
    [
      resolve("src/cli.ts"),
      "run",
      "develop",
      "--prompt",
      "Change the file",
      ...(json === "json" ? ["--json"] : []),
    ],
    {
      cwd: place.repository,
      env: {
        ...process.env,
        HOME: place.root,
        XDG_CONFIG_HOME: join(place.root, "config"),
        XDG_STATE_HOME: join(place.root, "xdg-state"),
        CLOVING_RUNTIME_DIR: undefined,
      },
      encoding: "utf8",
      timeout: 15_000,
    },
  );
}

await test(
  "CLV-391 cloving run refuses before it sends the run when .git is not writable",
  { skip: process.getuid?.() === 0 },
  () =>
    withRepository(async (place) => {
      const folder = join(place.repository, ".git");
      await chmod(folder, 0o555);
      const text = cliRun(place, "text");
      assert.notEqual(text.status, 0);
      assert.match(
        text.stderr,
        /^work-tree-not-available: (fatal|error): .+$/m,
      );
      assert.ok(text.stderr.includes(workTreeFix(folder)), text.stderr);
      assert.doesNotMatch(text.stderr, /service/i);
      const json = cliRun(place, "json");
      assert.notEqual(json.status, 0);
      const reply: unknown = JSON.parse(json.stdout);
      assert.equal(
        Reflect.get(Object(reply), "code"),
        "work-tree-not-available",
      );
    }),
);
