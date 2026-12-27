import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "./cli-workflows-fixture.ts";
import { filesBelow, templates } from "./cli-templates-fixture.ts";
import {
  advisory,
  auditReport,
  vulnerability,
} from "./dependency-audit-fixture.ts";
import {
  loggedCalls,
  runAudit,
  withAuditRepository,
  worktrees,
  type AuditPlace,
} from "./dependency-audit-script-fixture.ts";
import {
  ghCalls,
  git,
  pushSeed,
  runScript,
  withDocsRepository,
  type DocsPlace,
} from "./docs-drift-script-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { record } from "../src/protocol.ts";

const repositoryRoot = join(import.meta.dirname, "..");
const templatesToCopy = [
  "docs-drift",
  "dependency-audit",
  "dependency-ticket",
] as const;
const testedTemplates = ["docs-drift", "dependency-audit"] as const;
const maintenanceTemplates = [
  "templates/docs-drift",
  "templates/dependency-audit",
  "templates/dependency-ticket",
] as const;

async function repositoryText(path: string): Promise<string> {
  return await readFile(join(repositoryRoot, path), "utf8");
}

async function maintenanceSeed(): Promise<Readonly<Record<string, string>>> {
  const files: Record<string, string> = {};
  for (const folder of maintenanceTemplates) {
    for (const file of await filesBelow(join(repositoryRoot, folder))) {
      const path = `${folder}/${file}`;
      if (!path.endsWith(".md")) files[path] = await repositoryText(path);
    }
  }
  for (const path of ["package.json", ".cloving/config.json"])
    files[path] = await repositoryText(path);
  return files;
}

async function repositoryDocs(): Promise<readonly string[]> {
  const templateReadmes = (await filesBelow(join(repositoryRoot, "templates")))
    .filter((file) => /^[^/]+\/README\.md$/u.test(file))
    .map((file) => `templates/${file}`);
  return ["README.md", "AGENTS.md", "SECURITY.md", ...templateReadmes].sort();
}

function candidatesForDocs(
  printed: Readonly<Record<string, unknown>>,
): readonly string[] {
  const candidates = printed["candidates"];
  assert.ok(Array.isArray(candidates));
  return candidates
    .map((candidate) => record(candidate)?.["doc"])
    .filter((doc): doc is string => typeof doc === "string");
}

async function assertDocsGh(place: DocsPlace): Promise<void> {
  const calls = await ghCalls(place);
  assert.deepEqual(
    calls.map((call) => ({
      command: call.command,
      github: call.github,
    })),
    [
      {
        command:
          "gh api --paginate --slurp repos/{owner}/{repo}/issues?state=open&labels=cloving%3A%20docs&per_page=100",
        github: place.login,
      },
    ],
  );
}

async function assertDocsRun(
  place: DocsPlace,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  const seed = join(place.root, "seed");
  git(seed, [
    "rm",
    "--quiet",
    "-r",
    "notes.txt",
    "src/settings.ts",
    "templates/x",
  ]);
  const commit = await pushSeed(place, files);
  const head = git(place.repository, ["rev-parse", "HEAD"]).trim();
  const status = git(place.repository, ["status", "--porcelain"]);
  const result = await runScript(place, {
    script: "docs-candidates.mts",
    args: [
      place.login,
      place.record,
      "README.md",
      "AGENTS.md",
      "SECURITY.md",
      "templates/*/README.md",
    ],
  });
  assert.equal(result.status, 0, result.stderr);
  const printed = record(JSON.parse(result.stdout));
  assert.ok(printed);
  assert.equal(printed["commit"], commit);
  assert.equal(printed["branch"], "main");
  const docs = candidatesForDocs(printed);
  for (const doc of [
    "README.md",
    "templates/docs-drift/README.md",
    "templates/dependency-audit/README.md",
  ])
    assert.ok(docs.includes(doc), docs.join(", "));
  await assertDocsGh(place);
  await assert.rejects(readFile(place.record), { code: "ENOENT" });
  assert.equal(git(place.repository, ["rev-parse", "HEAD"]).trim(), head);
  assert.equal(git(place.repository, ["status", "--porcelain"]), status);
}

function admittedWorkflows(printed: unknown): ReadonlyMap<unknown, unknown> {
  assert.ok(Array.isArray(printed));
  const admitted = new Map<unknown, unknown>();
  for (const item of printed) {
    const value = record(item) ?? {};
    admitted.set(value["workflowId"], value["admitted"]);
  }
  return admitted;
}

function assertTemplateTests(root: string): void {
  const listed = cli(root, { args: ["list", "--json"] });
  assert.equal(listed.status, 0, listed.stderr);
  const admitted = admittedWorkflows(JSON.parse(listed.stdout));
  for (const template of templatesToCopy)
    assert.equal(admitted.get(template), true, `${template} was not admitted`);
  for (const template of testedTemplates) {
    const tested = cli(root, { args: ["test", template] });
    assert.equal(tested.status, 0, tested.stderr);
  }
}

interface AuditFixture {
  readonly lockText: string;
  readonly packageText: string;
  readonly audit: unknown;
  readonly tree: unknown;
}

async function repositoryAuditFixture(): Promise<AuditFixture> {
  const lockText = await repositoryText("package-lock.json");
  const packageText = await repositoryText("package.json");
  const lock = record(JSON.parse(lockText)) ?? {};
  const packages = record(lock["packages"]) ?? {};
  const typescriptPackage = record(packages["node_modules/typescript"]) ?? {};
  const installed = typescriptPackage["version"];
  assert.ok(typeof installed === "string");
  assert.match(installed, /^\d+\.\d+\.\d+$/u);
  const nextMajor = Number(installed.split(".")[0]) + 1;
  const fixed = `${String(nextMajor)}.0.0`;
  const range = `<${fixed}`;
  const audit = auditReport({
    typescript: vulnerability("typescript", {
      severity: "high",
      via: [
        advisory({
          id: "GHSA-aaaa-bbbb-cccc",
          source: 1,
          name: "typescript",
          severity: "high",
          title: "Fixture advisory for the repository dependency",
          range,
        }),
      ],
      range,
      isDirect: true,
      fixAvailable: {
        name: "typescript",
        version: fixed,
        isSemVerMajor: false,
      },
    }),
  });
  const packageData = record(JSON.parse(packageText)) ?? {};
  return {
    lockText,
    packageText,
    audit,
    tree: {
      name: packageData["name"],
      version: packageData["version"],
      dependencies: { typescript: { version: installed } },
    },
  };
}

async function assertAuditRun(
  place: AuditPlace,
  fixture: AuditFixture,
): Promise<void> {
  const seed = join(place.root, "seed");
  await writeFile(join(seed, "package.json"), fixture.packageText);
  await writeFile(join(seed, "package-lock.json"), fixture.lockText);
  git(seed, ["add", "package.json", "package-lock.json"]);
  git(seed, ["commit", "--quiet", "-m", "repository manifest"]);
  git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
  const head = git(place.repository, ["rev-parse", "HEAD"]).trim();
  const status = git(place.repository, ["status", "--porcelain"]);
  const result = await runAudit(place, [place.login]);
  assert.equal(result.status, 0, result.stderr);
  const printed: unknown = JSON.parse(result.stdout);
  assert.ok(Array.isArray(printed));
  assert.deepEqual(
    printed.map((item) => [
      record(item)?.["name"],
      record(item)?.["severity"],
      record(item)?.["direct"],
    ]),
    [["typescript", "high", true]],
  );
  const calls = await loggedCalls(place);
  assert.deepEqual(
    calls.map((call) => call.command),
    [
      "npm ci --ignore-scripts --no-audit --no-fund",
      "npm audit --json",
      "npm ls --all --json",
      "gh api --paginate --slurp repos/{owner}/{repo}/issues?state=open&labels=cloving%3A%20security&per_page=100",
    ],
  );
  for (const call of calls.slice(0, 3)) {
    assert.equal(call.lock, fixture.lockText);
    assert.equal(call.status, "## HEAD (no branch)\n");
  }
  const githubCall = calls.at(-1);
  assert.ok(githubCall);
  assert.equal(githubCall.cwd, place.repository);
  assert.equal(githubCall.github, place.login);
  assert.deepEqual(worktrees(place), [`worktree ${place.repository}`]);
  assert.deepEqual(await readdir(place.temporary), []);
  assert.equal(git(place.repository, ["rev-parse", "HEAD"]).trim(), head);
  assert.equal(git(place.repository, ["status", "--porcelain"]), status);
}

await test("the docs-drift template scans this repository for documentation drift without changing the checkout", async () => {
  const docsWithText = await Promise.all(
    (await repositoryDocs()).map(
      async (doc) => [doc, await repositoryText(doc)] as const,
    ),
  );
  const files = {
    ...(await maintenanceSeed()),
    ...Object.fromEntries(docsWithText),
  };
  await withDocsRepository([[]], (place) => assertDocsRun(place, files));
});

await test("the maintenance templates copy into this repository configuration and pass their workflow tests", async () => {
  const config = await repositoryText(".cloving/config.json");
  await withFiles(
    {
      "repo/.gitkeep": "",
      "repo/.cloving/config.json": config,
    },
    (root) => {
      for (const template of templatesToCopy) {
        const copied = templates(root, ["copy", template]);
        assert.equal(copied.status, 0, copied.stderr);
      }
      assertTemplateTests(root);
    },
  );
});

await test("the dependency audit template reads this repository lock file in a temporary worktree without changing the checkout", async () => {
  const fixture = await repositoryAuditFixture();
  await withAuditRepository(
    { audit: fixture.audit, tree: fixture.tree, issues: [[]] },
    (place) => assertAuditRun(place, fixture),
  );
});
