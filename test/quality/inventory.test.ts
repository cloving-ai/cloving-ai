import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { inspectInventory } from "../../quality/inventory.ts";
import { withFiles } from "./files-fixture.ts";

await test("CLV-097 admits only the exact GitHub metadata paths", async () => {
  const admitted = [".github/dependabot.yml", ".github/workflows/ci.yml"];
  await withFiles(
    {
      "src/main.ts": "export {};",
      ...Object.fromEntries(admitted.map((path) => [path, "{}"])),
    },
    async (directory) => {
      const inventory = await inspectInventory(directory, {});
      assert.deepEqual(inventory.metadata, admitted);
      assert.deepEqual(inventory.sources, ["src/main.ts"]);
    },
  );
  for (const path of admitted)
    await withFiles(
      { "src/main.ts": "export {};", [path]: "{}" },
      async (directory) => {
        const inventory = await inspectInventory(directory, {});
        assert.deepEqual(inventory.metadata, [path]);
      },
    );
});

await test("QG-07 admits a root .prettierignore as metadata and refuses other unlisted root files", async () => {
  await withFiles(
    { "src/main.ts": "export {};", ".prettierignore": "test/snapshots/\n" },
    async (directory) => {
      const inventory = await inspectInventory(directory, {});
      assert.deepEqual(inventory.metadata, [".prettierignore"]);
      assert.deepEqual(inventory.sources, ["src/main.ts"]);
    },
  );
  for (const path of [".dockerignore", ".prettierrc", "nested/.prettierignore"])
    await withFiles(
      { "src/main.ts": "export {};", [path]: "test/snapshots/\n" },
      async (directory) => {
        await assert.rejects(inspectInventory(directory, {}), {
          message: `unsupported-inventory-file: ${path}`,
        });
      },
    );
});

await test("CLV-097 rejects other YAML paths and spellings", async () => {
  for (const path of [
    "ci.yml",
    "dependabot.yml",
    ".github/dependabot.yaml",
    ".github/workflows/ci.yaml",
    ".github/workflows/dependabot.yml",
    ".github/workflows/other.yml",
    "nested/.github/dependabot.yml",
    "nested/.github/workflows/ci.yml",
    "src/config.yaml",
  ])
    await withFiles(
      { "src/main.ts": "export {};", [path]: "{}" },
      async (directory) => {
        await assert.rejects(inspectInventory(directory, {}), {
          message: `unsupported-inventory-file: ${path}`,
        });
      },
    );
});

await test("QG-07 discovers nested packages, ignored-looking directories and generated headers", async () => {
  const files = {
    "src/main.ts": "export {};",
    "packages/hidden/package.json": "{}",
    "packages/hidden/dist/logic.js": "/* generated */ export {};",
    "packages/hidden/node_modules/copied.mjs": "export {};",
    "node_modules/external/index.js": "0;",
    ".git/ignored.js": "0;",
  };
  await withFiles(files, async (directory) => {
    const inventory = await inspectInventory(directory, {});
    assert.deepEqual(inventory.sources, [
      "packages/hidden/dist/logic.js",
      "packages/hidden/node_modules/copied.mjs",
      "src/main.ts",
    ]);
    assert.deepEqual(inventory.metadata, ["packages/hidden/package.json"]);
  });
});

await test("QG-07 admits only exact recorded generated outputs and retains extra source", async () => {
  const output = "export const generated = 1;";
  const digest = createHash("sha256").update(output).digest("hex");
  await withFiles(
    {
      "src/main.ts": "export {};",
      "dist/generated.js": output,
      "dist/hidden.ts": "export {};",
    },
    async (directory) => {
      const inventory = await inspectInventory(directory, {
        "dist/generated.js": digest,
      });
      assert.deepEqual(inventory.generated, ["dist/generated.js"]);
      assert.deepEqual(inventory.sources, ["dist/hidden.ts", "src/main.ts"]);
      await assert.rejects(
        inspectInventory(directory, { "dist/generated.js": "wrong" }),
        /generated-digest-mismatch/,
      );
      await assert.rejects(
        inspectInventory(directory, { "dist/missing.js": digest }),
        /missing-generated-output/,
      );
    },
  );
});

await test("QG-07 rejects unexamined extensions, empty sources and symlinks", async () => {
  await withFiles({ "README.md": "metadata only" }, async (directory) => {
    await assert.rejects(
      inspectInventory(directory, {}),
      /empty-source-inventory/,
    );
  });
  await withFiles({ "main.py": "print(1)" }, async (directory) => {
    await assert.rejects(
      inspectInventory(directory, {}),
      /unsupported-inventory-file/,
    );
  });
  await withFiles({ "main.ts": "export {};" }, async (directory) => {
    await symlink(join(directory, "main.ts"), join(directory, "alias.ts"));
    await assert.rejects(inspectInventory(directory, {}), /inventory-symlink/);
  });
});

await test("QG-07 reads a git work tree, whose root has a git file in place of the git directory, and it still rejects a git file in a nested directory", async () => {
  await withFiles(
    { "src/main.ts": "export {};", ".git": "gitdir: /repository/.git\n" },
    async (directory) => {
      const inventory = await inspectInventory(directory, {});
      assert.deepEqual(inventory.sources, ["src/main.ts"]);
      assert.deepEqual(inventory.metadata, []);
    },
  );
  await withFiles(
    { "src/main.ts": "export {};", "src/.git": "gitdir: /repository/.git\n" },
    async (directory) => {
      await assert.rejects(
        inspectInventory(directory, {}),
        /unsupported-inventory-file: src\/\.git/,
      );
    },
  );
});

await test("CLV-130 CLV-292 admits exactly the nineteen packaged watch fonts", async () => {
  const fonts = [
    "barlow-latin-400-normal.woff2",
    "barlow-latin-500-normal.woff2",
    "barlow-latin-600-normal.woff2",
    "barlow-latin-700-normal.woff2",
    "barlow-semi-condensed-latin-700-normal.woff2",
    "fira-code-latin-400-normal.woff2",
    "fira-code-latin-500-normal.woff2",
    "heebo-latin-500-normal.woff2",
    "heebo-latin-700-normal.woff2",
    "heebo-latin-800-normal.woff2",
    "pixelify-sans-latin-400-normal.woff2",
    "pixelify-sans-latin-500-normal.woff2",
    "pixelify-sans-latin-600-normal.woff2",
    "pixelify-sans-latin-700-normal.woff2",
    "silkscreen-latin-700-normal.woff2",
    "space-grotesk-latin-400-normal.woff2",
    "space-grotesk-latin-500-normal.woff2",
    "space-grotesk-latin-600-normal.woff2",
    "space-grotesk-latin-700-normal.woff2",
  ];
  const files = Object.fromEntries(
    fonts.map((name) => [`assets/watch-fonts/${name}`, "font bytes"]),
  );
  await withFiles(
    { "src/main.ts": "export {};", ...files },
    async (directory) => {
      const inventory = await inspectInventory(directory, {});
      assert.deepEqual(inventory.metadata, Object.keys(files).sort());
      assert.deepEqual(inventory.generated, []);
    },
  );
});

await test("CLV-130 rejects unlisted WOFF2 paths and font symlinks", async () => {
  for (const path of [
    "assets/watch-fonts/other.woff2",
    "assets/watch-fonts/heebo-latin-400-normal.woff2",
    "assets/watch-fonts/barlow-latin-300-normal.woff2",
    "nested/assets/watch-fonts/fira-code-latin-400-normal.woff2",
    "fira-code-latin-400-normal.woff2",
    "assets/watch-fonts/Fira-Code-latin-400-normal.woff2",
  ])
    await withFiles(
      { "src/main.ts": "export {};", [path]: "font" },
      async (directory) => {
        await assert.rejects(inspectInventory(directory, {}), {
          message: `unsupported-inventory-file: ${path}`,
        });
      },
    );
  await withFiles({ "src/main.ts": "export {};" }, async (directory) => {
    const folder = join(directory, "assets/watch-fonts");
    await mkdir(folder, { recursive: true });
    await symlink(
      join(directory, "src/main.ts"),
      join(folder, "fira-code-latin-400-normal.woff2"),
    );
    await assert.rejects(inspectInventory(directory, {}), /inventory-symlink/);
  });
});

await test("CLV-292 admits exactly the six art files of the built-in Workshop theme", async () => {
  const files = Object.fromEntries(
    ["bench", "bricks", "pennants", "shoe", "tiles", "worker"].map((name) => [
      `themes/workshop/assets/${name}.svg`,
      "<svg/>",
    ]),
  );
  await withFiles(
    { "src/main.ts": "export {};", ...files },
    async (directory) => {
      const inventory = await inspectInventory(directory, {});
      assert.deepEqual(inventory.metadata, Object.keys(files).sort());
    },
  );
  for (const path of [
    "themes/workshop/assets/other.svg",
    "themes/floor/assets/bench.svg",
    "nested/themes/workshop/assets/bench.svg",
  ])
    await withFiles(
      { "src/main.ts": "export {};", [path]: "<svg/>" },
      async (directory) => {
        await assert.rejects(inspectInventory(directory, {}), {
          message: `unsupported-inventory-file: ${path}`,
        });
      },
    );
});
