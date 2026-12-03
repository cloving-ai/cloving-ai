import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  customEntry,
  customPath,
  envLocation,
  findFiles,
  nativeAgent,
  nativePath,
  scriptPath,
  searchPathProgram,
  withProbeFolder,
} from "../src/cli/harness-files.ts";
import { withFiles } from "./quality/files-fixture.ts";

async function program(path: string, mode: number): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "#!/bin/sh\n");
  await chmod(path, mode);
}

await test("CLV-387 withProbeFolder removes the folder it made", async () => {
  const seen = await withProbeFolder((directory) => {
    assert.ok(existsSync(directory));
    return Promise.resolve(directory);
  });
  assert.equal(existsSync(seen), false);
  assert.equal(nativeAgent("claude"), true);
  assert.equal(nativeAgent("my-agent"), false);
});

await test("CLV-387 findFiles resolves a path, the search path and duplicates", () =>
  withFiles({}, async (root) => {
    const one = join(root, "one", "claude");
    const two = join(root, "two", "claude");
    await program(one, 0o755);
    await program(two, 0o644);
    assert.deepEqual(await findFiles(one, {}), [one]);
    assert.deepEqual(await findFiles(two, {}), []);
    assert.deepEqual(await findFiles(join(root, "none"), {}), []);
    const directories = [
      join(root, "one"),
      join(root, "one"),
      join(root, "two"),
    ];
    const env = { PATH: directories.join(":") };
    assert.deepEqual(await findFiles("claude", env), [one]);
    assert.deepEqual(await findFiles("claude", {}), []);
    assert.deepEqual(await findFiles(join(root, "one"), {}), []);
  }));

await test("CLV-387 customPath names missing and unexecutable paths", () =>
  withFiles({}, async (root) => {
    const good = join(root, "bin", "claude");
    const plain = join(root, "bin", "plain");
    await program(good, 0o755);
    await program(plain, 0o644);
    const found = await customPath(good);
    assert.equal(found.name, "agent-claude");
    assert.equal(found.working, true);
    assert.equal((await customPath(plain)).reason, "not-executable");
    const gone = await customPath(join(root, "gone"));
    assert.equal(gone.reason, "not-found");
    assert.equal(gone.working, false);
    assert.equal(
      customEntry({ name: "x", kind: "file", path: "x" }).working,
      true,
    );
  }));

await test("CLV-387 nativePath accepts a search path or saved agent path only", () =>
  withFiles({}, async (root) => {
    const tool = join(root, "bin", "pi");
    const other = join(root, "elsewhere", "pi");
    await program(tool, 0o755);
    await program(other, 0o755);
    const env = { PATH: join(root, "bin") };
    assert.equal(await nativePath(tool, { env }), "pi");
    assert.equal(await nativePath(other, { env }), undefined);
    const saved = (harness: { name?: string; path?: string }) => ({
      env,
      harness,
    });
    assert.equal(
      await nativePath(other, saved({ name: "pi", path: other })),
      "pi",
    );
    assert.equal(await nativePath(other, saved({ path: other })), undefined);
    assert.equal(await nativePath(other, saved({ name: "pi" })), undefined);
    assert.equal(
      await nativePath(other, saved({ name: "pi", path: tool })),
      undefined,
    );
  }));

await test("CLV-387 searchPathProgram and envLocation follow the search path and env options", () =>
  withFiles({}, async (root) => {
    const tool = join(root, "bin", "claude");
    await program(tool, 0o755);
    const location = {
      directory: root,
      environment: { PATH: join(root, "bin") },
      worker: "claude",
    };
    assert.equal(await searchPathProgram("claude", location), false);
    assert.equal(await searchPathProgram("./bin/other", location), false);
    assert.equal(await searchPathProgram("./bin/claude", location), true);
    assert.equal(await searchPathProgram("./nope/claude", location), false);
    const moved = envLocation(["-C", "sub", "A=1", "-i", "-C"], {
      directory: root,
      environment: { PATH: "p" },
    });
    assert.equal(moved.directory, join(root, "sub"));
    assert.equal(moved.environment["A"], "1");
    const base = { directory: root, environment: {} };
    assert.equal(
      envLocation(["--chdir", "sub"], base).directory,
      join(root, "sub"),
    );
    assert.equal(
      envLocation(["--chdir=sub"], base).directory,
      join(root, "sub"),
    );
    assert.equal(envLocation(["-Csub"], base).directory, join(root, "sub"));
    assert.equal(
      envLocation(["-C", "-Cache"], base).directory,
      join(root, "-Cache"),
    );
    assert.equal(
      envLocation(["--chdir", "-Cache"], base).directory,
      join(root, "-Cache"),
    );
    assert.equal(envLocation(["-u", "-Cache"], base).directory, root);
  }));

await test("CLV-387 scriptPath ignores URL and flag operands", () => {
  assert.equal(scriptPath(undefined, "command"), undefined);
  assert.equal(scriptPath("-e", "command"), undefined);
  assert.equal(scriptPath("https://agent.example/run", "command"), undefined);
  assert.equal(scriptPath("https://agent.example/run", "path"), undefined);
  assert.equal(scriptPath("worker.sh", "command"), "worker.sh");
  assert.equal(scriptPath("worker.sh", "path"), undefined);
  assert.equal(scriptPath("dir/worker.sh", "path"), "dir/worker.sh");
});
