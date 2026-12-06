import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { ProbeRunner } from "../src/cli/probe-command.ts";
import { workTreeFix } from "../src/cli/work-tree-check.ts";
import { check, probe, snapshot, withRepository } from "./work-tree-fixture.ts";

await test("CLV-391 the work tree check keeps another work tree whose folder is gone also when git cannot remove its own work tree", () =>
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
    const calls: string[] = [];
    const stuck: ProbeRunner = async (executable, options) => {
      calls.push(options.arguments.join(" "));
      return options.arguments.includes("remove")
        ? {
            exitCode: 128,
            stdout: "",
            stderr: "fatal: busy",
            reason: "exit-128",
          }
        : probe(executable, options);
    };
    assert.deepEqual(await check(place, stuck), { kind: "ready" });
    assert.deepEqual(
      calls.filter((call) => call.endsWith("worktree prune")),
      [],
    );
    assert.ok(snapshot(place).trees.includes(`worktree ${other}\n`));
  }));

await test("CLV-391 the work tree check keeps its folder when it stops before git removes its work tree, so the next check removes it", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const stopped: ProbeRunner = async (executable, options) =>
      options.arguments.includes("remove")
        ? Promise.reject(new Error("stopped"))
        : probe(executable, options);
    await assert.rejects(check(place, stopped), /stopped/);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check keeps its folder when git cannot remove its work tree, so the next check removes it", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const stuck: ProbeRunner = async (executable, options) =>
      options.arguments.includes("remove")
        ? {
            exitCode: 128,
            stdout: "",
            stderr: "fatal: busy",
            reason: "exit-128",
          }
        : probe(executable, options);
    assert.deepEqual(await check(place, stuck), { kind: "ready" });
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check keeps its folder when git cannot remove or list its work tree, so the next check removes it", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const stuck: ProbeRunner = async (executable, options) =>
      options.arguments.includes("remove") || options.arguments.includes("list")
        ? {
            exitCode: 128,
            stdout: "",
            stderr: "fatal: busy",
            reason: "exit-128",
          }
        : probe(executable, options);
    assert.deepEqual(await check(place, stuck), { kind: "ready" });
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check removes a locked work tree of an interrupted check", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const tree = join(place.state, "work-tree-check-999999999-left", "tree");
    execFileSync("git", [
      "-C",
      place.repository,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      "--no-checkout",
      "--lock",
      "--reason",
      "initializing",
      tree,
    ]);
    assert.match(snapshot(place).trees, /locked initializing/);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check removes the work tree data of an interrupted check whose tree folder is gone, also through a linked state folder", () =>
  withRepository(async (place) => {
    const target = join(place.root, "target");
    await mkdir(join(target, "worktrees"), { recursive: true });
    const linked = { ...place, state: join(place.root, "linked") };
    await symlink(target, linked.state);
    const before = snapshot(linked);
    const tree = join(linked.state, "work-tree-check-999999999-left", "tree");
    execFileSync("git", [
      "-C",
      place.repository,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      "--no-checkout",
      tree,
    ]);
    await rm(tree, { recursive: true, force: true });
    assert.match(snapshot(linked).trees, /prunable/);
    assert.deepEqual(await check(linked), { kind: "ready" });
    assert.deepEqual(snapshot(linked), before);
  }));

await test("CLV-391 the work tree check still refuses when it cannot remove the folder of an interrupted check", () =>
  withRepository(async (place) => {
    const kept = join(place.state, "work-tree-check-999999999-left", "kept");
    await mkdir(kept, { recursive: true });
    await writeFile(join(kept, "file"), "");
    await chmod(kept, 0o555);
    await chmod(join(place.repository, ".git"), 0o555);
    try {
      const before = snapshot(place);
      const result = await check(place);
      assert.equal(result.kind, "refused", JSON.stringify(result));
      assert.equal(
        Reflect.get(result, "fix"),
        workTreeFix(join(place.repository, ".git")),
      );
      assert.deepEqual(snapshot(place), before);
    } finally {
      await chmod(kept, 0o755);
    }
  }));

await test("CLV-391 the work tree check removes the work tree of an interrupted check that had the same process ID", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const folder = `work-tree-check-${String(process.pid)}-left`;
    execFileSync("git", [
      "-C",
      place.repository,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      "--no-checkout",
      join(place.state, folder, "tree"),
    ]);
    assert.deepEqual(await check(place), { kind: "ready" });
    assert.deepEqual(snapshot(place), before);
  }));

await test("CLV-391 the work tree check keeps the folder of another check that runs in the same process", () =>
  withRepository(async (place) => {
    await mkdir(join(place.state, "worktrees"), { recursive: true });
    const before = snapshot(place);
    const inner: unknown[] = [];
    const nested: ProbeRunner = async (executable, options) => {
      const output = await probe(executable, options);
      if (options.arguments.includes("add")) inner.push(await check(place));
      return output;
    };
    assert.deepEqual(await check(place, nested), { kind: "ready" });
    assert.deepEqual(inner, [{ kind: "ready" }]);
    assert.deepEqual(snapshot(place), before);
  }));
