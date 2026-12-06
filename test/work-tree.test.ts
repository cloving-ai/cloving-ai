import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { ProbeRunner } from "../src/cli/probe-command.ts";
import {
  workTreeAddFix,
  workTreeFix,
  workTreeRefusal,
} from "../src/cli/work-tree-check.ts";
import {
  check,
  failingAdd,
  probe,
  snapshot,
  withRepository,
} from "./work-tree-fixture.ts";
import { runtimeCommand } from "../src/cli/commands.ts";
import { fields, items, parsed, withHarness } from "./service-fixture.ts";
import type { HostPorts } from "../src/service/service.ts";
import { reconcileWorld } from "../src/host/world-reconciliation.ts";
import { treeFailureText, workTree } from "../src/daemon/work-tree.ts";
import { operationOf } from "./effect-fixture.ts";
import {
  effectScene,
  requested,
  untilStates,
} from "./service-effect-fixture.ts";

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

await test("CLV-391 the work tree check refuses a repository whose .git folder has no write permission", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    await chmod(join(place.repository, ".git"), 0o555);
    const before = snapshot(place);
    const result = await check(place);
    const reason: unknown = Reflect.get(result, "reason");
    assert.deepEqual(result, {
      kind: "refused",
      reason,
      fix: workTreeFix(join(place.repository, ".git")),
    });
    assert.match(String(reason), /^(fatal|error): .+/);
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree fix line names the .git folder and the doctor command", () => {
  assert.equal(
    workTreeFix("/work/project/.git"),
    "Git cannot write to this repository's .git folder, so Cloving cannot make a work tree. Allow writes to `.git` for this session (the folder `/work/project/.git`), or run Cloving from a terminal that can write there, then run `cloving doctor`.",
  );
});

await test("CLV-391 the cloving run refusal puts one period between a git reason that ends with a period and the fix line", () =>
  withRepository(async (place) => {
    const refusal = await workTreeRefusal(
      {
        repository: place.repository,
        probe: failingAdd("fatal: Unable to create 'index.lock': File exists."),
        environment: process.env,
      },
      { state: place.state },
    );
    assert.deepEqual(refusal, {
      code: "work-tree-not-available",
      detail: `fatal: Unable to create 'index.lock': File exists. ${workTreeAddFix}`,
    });
  }));

await test("CLV-391 the work tree check keeps another work tree whose folder is gone", () =>
  withRepository(async (place) => {
    const other = join(place.root, "other");
    execFileSync("git", [
      "-C",
      place.repository,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      other,
    ]);
    await rm(other, { recursive: true, force: true });
    const before = snapshot(place);
    assert.match(before.trees, /prunable/);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check removes the folder of an interrupted check", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const stale = join(place.state, "work-tree-check-999999999-left");
    execFileSync("git", [
      "-C",
      place.repository,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      "--no-checkout",
      join(stale, "tree"),
    ]);
    assert.notDeepEqual(snapshot(place), before);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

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

await test("CLV-391 cloving run checks the work tree with the environment it is given", () =>
  withRepository(async (place) => {
    const given = { PATH: process.env["PATH"], CLOVING_TEST_MARK: "given" };
    const seen: unknown[] = [];
    const recording: ProbeRunner = async (executable, options) => {
      seen.push(options.env);
      return failingAdd("fatal: denied")(executable, options);
    };
    const output: string[] = [];
    const status = await runtimeCommand(
      {
        kind: "run",
        workflowId: "develop",
        source: { kind: "prompt", text: "Change the file" },
        commandId: null,
        json: false,
      },
      {
        runtimeDirectory: join(place.state, "run"),
        workingDirectory: place.repository,
        workTree: {
          repository: place.repository,
          probe: recording,
          environment: given,
        },
        terminal: {
          out: (text) => output.push(text),
          error: (text) => output.push(text),
        },
        identifier: () => "c-1",
        interrupted: () => new Promise(() => undefined),
      },
    );
    assert.equal(status, 1);
    assert.match(output.join("\n"), /^work-tree-not-available: fatal: denied/m);
    assert.notEqual(seen.length, 0);
    assert.deepEqual(
      seen.filter(
        (environment) =>
          Reflect.get(Object(environment), "CLOVING_TEST_MARK") !== "given" ||
          Reflect.get(Object(environment), "LC_ALL") !== "C",
      ),
      [],
    );
  }));

await test("CLV-391 a failed run's work tree git call gets English git messages and keeps the locale of the user for git hooks", () =>
  withRepository(async (place) => {
    const bin = join(place.root, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "git"),
      '#!/bin/sh\necho "fatal: LANGUAGE=$LANGUAGE LC_ALL=$LC_ALL" >&2\nexit 128\n',
      { mode: 0o755 },
    );
    const path = process.env["PATH"];
    const locale = process.env["LC_ALL"];
    process.env["PATH"] = `${bin}:${path ?? ""}`;
    process.env["LC_ALL"] = "de_DE.UTF-8";
    try {
      const failure = await workTree({
        repository: place.repository,
        worktrees: join(place.state, "worktrees"),
        target: "task",
        signal: new AbortController().signal,
      }).then(
        () => "",
        (error: unknown) => String(Reflect.get(Object(error), "stderr")),
      );
      assert.match(failure, /^fatal: LANGUAGE=C LC_ALL=de_DE\.UTF-8$/m);
    } finally {
      process.env["PATH"] = path;
      if (locale === undefined) delete process.env["LC_ALL"];
      else process.env["LC_ALL"] = locale;
    }
  }));

function committedRepository(directory: string): void {
  const git = (parts: readonly string[]) =>
    execFileSync("git", ["-C", directory, ...parts], { stdio: "ignore" });
  git(["init", "--quiet", "--initial-branch", "main"]);
  git(["config", "user.name", "Cloving Test"]);
  git(["config", "user.email", "test@cloving.invalid"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["commit", "--quiet", "--allow-empty", "-m", "Start"]);
}

const runArguments = ["run", "develop", "--prompt", "Change the file"];

await test("CLV-391 cloving run refuses before it makes a run when .git is not writable, and status shows no new run", () =>
  withHarness(async (harness) => {
    const service = await harness.start();
    committedRepository(harness.projectDirectory);
    const folder = realpathSync(join(harness.projectDirectory, ".git"));
    await chmod(folder, 0o555);
    try {
      const text = await harness.cli(runArguments);
      assert.notEqual(text.status, 0);
      assert.match(
        text.stderr,
        /^work-tree-not-available: (fatal|error): .+$/m,
      );
      assert.ok(text.stderr.includes(workTreeFix(folder)), text.stderr);
      const json = await harness.cli([...runArguments, "--json"]);
      assert.notEqual(json.status, 0);
      assert.equal(fields(parsed(json))["code"], "work-tree-not-available");
      const status = await harness.cli(["status", "--json"]);
      assert.equal(status.status, 0, status.stderr);
      assert.deepEqual(items(fields(parsed(status))["runs"]), []);
      assert.deepEqual(harness.sent, []);
    } finally {
      await chmod(folder, 0o755);
    }
    await service.close();
  }));

await test("CLV-391 status of a run that failed because git could not make its work tree shows the code, the first line of the git error and the fix line", () =>
  withHarness(async (harness) => {
    const captured: HostPorts[] = [];
    const scene = await effectScene(harness, {
      effectLimit: 5,
      host: (ports) => {
        captured.push(ports);
        return Promise.resolve({
          close: () => Promise.resolve(),
          reports: () => [],
        });
      },
    });
    const reply = await requested(scene, { commandId: "c-request", round: 1 });
    await untilStates(scene, ["running"]);
    const gitLine =
      "fatal: cannot lock ref 'refs/heads/cloving/task': Permission denied";
    const fix = workTreeFix("/work/project/.git");
    const report = await scene.service.worker.reportEffect({
      runId: scene.runId,
      commandId: "c-report",
      operationId: operationOf(scene.runId, { round: 1 }),
      inputDigest: String(reply.operation?.inputDigest),
      leaseGeneration: 1,
      worker: "worker-1",
      outcome: "failed",
      reason: "work-tree-not-available",
      result: `${gitLine}\n${fix}`,
    });
    assert.equal(report.disposition?.disposition, "applied");
    const [ports] = captured;
    assert.ok(ports);
    await reconcileWorld({
      state: ports.state,
      submit: ports.submit,
      runs: () =>
        Promise.resolve([
          { runId: scene.runId, receipt: "wrun-1", status: "failed" },
        ]),
      outcome: () => Promise.resolve({ kind: "waiting_for_decision" }),
    });
    const detail = `The SDK run of this run failed in the World. work-tree-not-available: ${gitLine} ${fix}`;
    const json = await harness.cli(["status", scene.runId, "--json"]);
    assert.equal(json.status, 0, json.stderr);
    const run = fields(fields(parsed(json))["run"]);
    assert.equal(run["state"], "failed");
    assert.deepEqual(run["reason"], { code: "world-run-failed", detail });
    const text = await harness.cli(["status", scene.runId]);
    assert.equal(text.status, 0, text.stderr);
    assert.ok(
      text.stdout.split("\n").includes(`Reason: world-run-failed: ${detail}`),
      text.stdout,
    );
    await scene.service.close();
  }));

function gitFailure(stderr: string): Error {
  return Object.assign(new Error("Command failed: git worktree add"), {
    stderr,
  });
}

await test("CLV-391 the work tree failure text adds the permission fix line after the first git error line when git cannot write", () =>
  withRepository(async (place) => {
    const fix = workTreeFix(join(place.repository, ".git"));
    for (const line of [
      "fatal: cannot lock ref 'refs/heads/cloving/task': Unable to create '.git/refs/heads/cloving/task.lock': Permission denied",
      "fatal: could not create directory of '.git/worktrees/task': Read-only file system",
      "fatal: could not create leading directories of '.git/worktrees/task/commondir': Operation not permitted",
    ])
      assert.equal(
        await treeFailureText(
          place.repository,
          gitFailure(
            `Preparing worktree (new branch 'cloving/task')\n${line}\n`,
          ),
        ),
        `${line}\n${fix}`,
      );
  }));

await test("CLV-391 the work tree failure text keeps only the first git error line, with no permission fix, when the destination folder already exists", () =>
  withRepository(async (place) => {
    const line = `fatal: '${join(place.state, "worktrees", "task")}' already exists`;
    assert.equal(
      await treeFailureText(
        place.repository,
        gitFailure(`Preparing worktree (new branch 'cloving/task')\n${line}\n`),
      ),
      line,
    );
  }));

await test("CLV-391 the work tree failure text names the .git folder of the given path when git cannot write outside a repository", () =>
  withRepository(async (place) => {
    const line =
      "fatal: could not create directory of '.git/worktrees/task': Permission denied";
    assert.equal(
      await treeFailureText(place.root, gitFailure(`${line}\n`)),
      `${line}\n${workTreeFix(join(place.root, ".git"))}`,
    );
  }));

await test("CLV-391 the work tree failure text gives no .git fix line for a failure that does not come from git", () =>
  withRepository(async (place) => {
    await mkdir(place.state);
    await chmod(place.state, 0o555);
    try {
      const failure: unknown = await workTree({
        repository: place.repository,
        worktrees: join(place.state, "worktrees"),
        target: "task",
        signal: new AbortController().signal,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      const text = await treeFailureText(place.repository, failure);
      assert.match(text, /^EACCES: permission denied/);
      assert.equal(text.includes("\n"), false, text);
    } finally {
      await chmod(place.state, 0o755);
    }
  }));
