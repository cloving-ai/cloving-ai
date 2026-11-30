import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  candidatePackageKey,
  sharedCandidatePackage,
} from "./candidate-package-cache.ts";
import { withFiles } from "./quality/files-fixture.ts";

function exitedProcess(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(child.status, 0);
  assert.equal(typeof child.pid, "number");
  return child.pid;
}

await test("the candidate package key follows file content, names and runtime", async () => {
  await withFiles(
    { "package.json": "{}", "src/a.ts": "a", "src/nested/b.ts": "b" },
    (product) => {
      const key = candidatePackageKey(product, {
        files: ["package.json"],
        folders: ["src"],
        runtime: "v1",
      });
      assert.equal(
        candidatePackageKey(product, {
          files: ["package.json"],
          folders: ["src"],
          runtime: "v1",
        }),
        key,
      );
      assert.notEqual(
        candidatePackageKey(product, {
          files: ["package.json"],
          folders: ["src"],
          runtime: "v2",
        }),
        key,
      );
      writeFileSync(join(product, "src/nested/b.ts"), "changed");
      const changed = candidatePackageKey(product, {
        files: ["package.json"],
        folders: ["src"],
        runtime: "v1",
      });
      assert.notEqual(changed, key);
      writeFileSync(join(product, "src/nested/c.ts"), "");
      assert.notEqual(
        candidatePackageKey(product, {
          files: ["package.json"],
          folders: ["src"],
          runtime: "v1",
        }),
        changed,
      );
    },
  );
});

await test("concurrent callers share one candidate package build", async () => {
  await withFiles({}, async (cache) => {
    let builds = 0;
    const build = (directory: string): void => {
      builds += 1;
      writeFileSync(join(directory, "built"), "first");
    };
    const roots = await Promise.all(
      [1, 2, 3].map(() =>
        sharedCandidatePackage({
          cache,
          key: "same",
          build,
          waitMilliseconds: 5000,
        }),
      ),
    );
    assert.equal(builds, 1);
    assert.deepEqual(roots, [
      join(cache, "same"),
      join(cache, "same"),
      join(cache, "same"),
    ]);
    assert.equal(readFileSync(join(cache, "same/built"), "utf8"), "first");
    assert.deepEqual(readdirSync(cache), ["same"]);
  });
});

await test("a changed key builds a separate candidate package", async () => {
  await withFiles({}, async (cache) => {
    const built: string[] = [];
    for (const key of ["first", "second", "first"])
      await sharedCandidatePackage({
        cache,
        key,
        build: (directory) => {
          built.push(key);
          writeFileSync(join(directory, "key"), key);
        },
        waitMilliseconds: 5000,
      });
    assert.deepEqual(built, ["first", "second"]);
    assert.equal(readFileSync(join(cache, "second/key"), "utf8"), "second");
  });
});

await test("a caller waits for the live builder instead of building again", async () => {
  await withFiles({}, async (cache) => {
    mkdirSync(join(cache, "same.lock"));
    writeFileSync(join(cache, "same.lock/owner"), String(process.pid));
    setTimeout(() => {
      mkdirSync(join(cache, "same"));
      writeFileSync(join(cache, "same/built"), "other");
    }, 200);
    const root = await sharedCandidatePackage({
      cache,
      key: "same",
      build: () => {
        assert.fail("the waiting caller must not build");
      },
      waitMilliseconds: 5000,
    });
    assert.equal(readFileSync(join(root, "built"), "utf8"), "other");
  });
});

await test("a caller builds without touching a lock left by an exited builder", async () => {
  await withFiles({}, async (cache) => {
    const owner = String(exitedProcess());
    mkdirSync(join(cache, "same.lock"));
    writeFileSync(join(cache, "same.lock/owner"), owner);
    const roots = await Promise.all(
      [1, 2].map(() =>
        sharedCandidatePackage({
          cache,
          key: "same",
          build: (directory) => {
            writeFileSync(join(directory, "built"), "recovered");
          },
          waitMilliseconds: 5000,
        }),
      ),
    );
    assert.deepEqual(roots, [join(cache, "same"), join(cache, "same")]);
    assert.equal(readFileSync(join(cache, "same/built"), "utf8"), "recovered");
    assert.equal(readFileSync(join(cache, "same.lock/owner"), "utf8"), owner);
    assert.deepEqual(readdirSync(cache).sort(), ["same", "same.lock"]);
  });
});

await test("a lock created by another caller is never removed by a waiter", async () => {
  await withFiles({}, async (cache) => {
    mkdirSync(join(cache, "same.lock"));
    writeFileSync(join(cache, "same.lock/owner"), String(process.pid));
    setTimeout(() => {
      mkdirSync(join(cache, "same"));
    }, 300);
    await sharedCandidatePackage({
      cache,
      key: "same",
      build: () => {
        assert.fail("the waiting caller must not build");
      },
      waitMilliseconds: 5000,
    });
    assert.equal(
      readFileSync(join(cache, "same.lock/owner"), "utf8"),
      String(process.pid),
    );
  });
});

await test("a failed build leaves no package, staging folder or lock", async () => {
  await withFiles({}, async (cache) => {
    await assert.rejects(
      sharedCandidatePackage({
        cache,
        key: "same",
        build: (directory) => {
          writeFileSync(join(directory, "partial"), "");
          throw new Error("compile-failed");
        },
        waitMilliseconds: 5000,
      }),
      { message: "compile-failed" },
    );
    assert.deepEqual(readdirSync(cache), []);
    const root = await sharedCandidatePackage({
      cache,
      key: "same",
      build: (directory) => {
        writeFileSync(join(directory, "built"), "retried");
      },
      waitMilliseconds: 5000,
    });
    assert.equal(readFileSync(join(root, "built"), "utf8"), "retried");
  });
});

await test("a package published first by another builder wins over the local build", async () => {
  await withFiles({}, async (cache) => {
    const root = await sharedCandidatePackage({
      cache,
      key: "same",
      build: (directory) => {
        writeFileSync(join(directory, "built"), "local");
        mkdirSync(join(cache, "same"));
        writeFileSync(join(cache, "same/built"), "winner");
      },
      waitMilliseconds: 5000,
    });
    assert.equal(readFileSync(join(root, "built"), "utf8"), "winner");
    assert.deepEqual(readdirSync(cache), ["same"]);
  });
});

await test("a caller stops waiting for a live builder after the wait limit", async () => {
  await withFiles({}, async (cache) => {
    mkdirSync(join(cache, "same.lock"));
    writeFileSync(join(cache, "same.lock/owner"), String(process.pid));
    await assert.rejects(
      sharedCandidatePackage({
        cache,
        key: "same",
        build: () => {
          assert.fail("the waiting caller must not build");
        },
        waitMilliseconds: 300,
      }),
      { message: "candidate-package-wait-timeout" },
    );
  });
});
