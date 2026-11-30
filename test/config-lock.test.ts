import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { promises, readlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout } from "node:timers/promises";
import { mock, test } from "node:test";
import {
  acquireSettingsLock,
  releaseSettingsLock,
} from "../src/cli/config-lock.ts";
import { configScene } from "./config-cli-fixture.ts";

function readlinkFails(
  path: string,
  during: () => void,
): { readonly failures: () => number; readonly failed: Promise<void> } {
  const original = promises.readlink;
  const failed = Promise.withResolvers<undefined>();
  let failures = 0;
  const readlink = (target: string): Promise<string> => {
    if (target !== path || failures > 0) return original(target);
    failures += 1;
    during();
    failed.resolve(undefined);
    return Promise.reject(
      Object.assign(new Error(`EINVAL: invalid argument, readlink '${path}'`), {
        code: "EINVAL",
        syscall: "readlink",
        path,
      }),
    );
  };
  mock.method(promises, "readlink", readlink);
  syncBuiltinESMExports();
  return { failures: () => failures, failed: failed.promise };
}

async function within(promise: Promise<void>, milliseconds: number) {
  const timer = new AbortController();
  try {
    await Promise.race([
      promise,
      setTimeout(milliseconds, undefined, { signal: timer.signal }).then(() => {
        throw new Error("readlink-not-called");
      }),
    ]);
  } finally {
    timer.abort();
  }
}

function restoreReadlink(): void {
  mock.restoreAll();
  syncBuiltinESMExports();
}

await test("CLV-206 simultaneous setters hold a lock before reading and preserve both changes", async () => {
  using fixture = configScene();
  const lock = `${fixture.project}.lock`;
  symlinkSync(`${String(process.pid)}-${randomUUID()}`, lock);
  await using first = fixture.start(["set", "queue.lanes", "2"]);
  await using second = fixture.start(["set", "checks.required", '["unit"]']);
  await setTimeout(500);
  assert.equal(existsSync(fixture.project), false);
  const pending = `${fixture.project}.tmp`;
  fixture.write(pending, {
    version: 1,
    tickets: { command: ["keep"] },
  });
  renameSync(pending, fixture.project);
  rmSync(lock);
  const results = await Promise.all([first.ended, second.ended]);
  for (const result of results) assert.equal(result.status, 0, result.output);
  assert.deepEqual(fixture.read(fixture.project), {
    version: 1,
    tickets: { command: ["keep"] },
    queue: { lanes: 2 },
    checks: { required: ["unit"] },
  });
  assert.equal(existsSync(lock), false);
  assert.ok(
    readdirSync(fixture.repository + "/.cloving").every(
      (name) => !name.endsWith(".tmp"),
    ),
  );
});

await test("CLV-206 a stopped process lock is reclaimed", () => {
  using fixture = configScene();
  const stopped = spawnSync(process.execPath, ["-e", ""], { timeout: 1000 });
  symlinkSync(
    `${String(stopped.pid)}-${randomUUID()}`,
    `${fixture.project}.lock`,
  );
  const result = fixture.run(["set", "queue.lanes", "3"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fixture.read(fixture.project), {
    version: 1,
    queue: { lanes: 3 },
  });
  assert.deepEqual(readdirSync(fixture.repository + "/.cloving"), [
    "config.json",
  ]);
});

await test("CLV-206 an active settings lock times out after ten seconds without changes", () => {
  using fixture = configScene();
  fixture.write(fixture.project, { version: 1 });
  const original = readFileSync(fixture.project, "utf8");
  symlinkSync(
    `${String(process.pid)}-${randomUUID()}`,
    `${fixture.project}.lock`,
  );
  const started = Date.now();
  const result = fixture.run(["set", "queue.lanes", "4", "--json"]);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /settings-locked/);
  assert.ok(Date.now() - started >= 10000);
  assert.ok(Date.now() - started < 13000);
  assert.equal(readFileSync(fixture.project, "utf8"), original);
  assert.equal(existsSync(`${fixture.project}.bak`), false);
});

const live = () => `${String(process.pid)}-${randomUUID()}`;

await test("CLV-338 a lock symlink unlinked while its owner is read is taken instead of failing", async () => {
  using fixture = configScene();
  const path = `${fixture.project}.lock`;
  symlinkSync(live(), path);
  try {
    const { failures } = readlinkFails(path, () => {
      unlinkSync(path);
    });
    const lock = await acquireSettingsLock(path);
    assert.equal(failures(), 1);
    assert.equal(readlinkSync(path), lock.owner);
    await releaseSettingsLock(lock);
    assert.equal(existsSync(path), false);
  } finally {
    restoreReadlink();
  }
  writeFileSync(path, "unrecognized owner");
  await assert.rejects(acquireSettingsLock(path), { code: "EINVAL" });
});

await test("CLV-338 a lock symlink replaced while its owner is read is waited on instead of stolen", async () => {
  using fixture = configScene();
  const path = `${fixture.project}.lock`;
  const replacement = live();
  symlinkSync(live(), path);
  try {
    const { failures, failed } = readlinkFails(path, () => {
      unlinkSync(path);
      symlinkSync(replacement, path);
    });
    const acquiring = acquireSettingsLock(path);
    await within(failed, 5000);
    await setTimeout(50);
    assert.equal(readlinkSync(path), replacement);
    unlinkSync(path);
    const lock = await acquiring;
    assert.equal(failures(), 1);
    assert.equal(readlinkSync(path), lock.owner);
    await releaseSettingsLock(lock);
    assert.equal(existsSync(path), false);
  } finally {
    restoreReadlink();
  }
});
