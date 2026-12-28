import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commandUsage, configUsage, usage } from "../src/cli/usage.ts";
import { watchApiDocument } from "../src/cli/watch-api-document.ts";
import { checkWorkflowCandidate } from "../src/workflow-candidate.ts";

const readme = readFileSync(join(import.meta.dirname, "../README.md"), "utf8");

await test("CLV-201 the README names every scanned workflow folder", () => {
  const loader = readFileSync(
    join(import.meta.dirname, "../tools/workflow-folders.ts"),
    "utf8",
  );
  const folders = Array.from(loader.matchAll(/parts: \[([^\]]+)\]/g), (match) =>
    Array.from(String(match[1]).matchAll(/"([^"]+)"/g), (part) =>
      String(part[1]),
    ),
  )
    .filter((parts) => parts.length > 0)
    .map((parts) => parts.join("/") + "/");
  assert.ok(folders.length > 0);
  const development = readme
    .split("## Develop a workflow\n")[1]
    ?.split("\n## ")[0];
  assert.ok(development);
  for (const folder of folders)
    assert.ok(development.includes("`" + folder + "`"), folder);
});

await test("CLV-201 the README folder workflow example passes candidate declaration checks", () => {
  const development = readme.split("## Develop a workflow\n")[1] ?? "";
  assert.match(development, /`<name>\.ts`/);
  assert.match(development, /`<name>\.declaration\.json`/);
  const example = development.match(/```json\n([\s\S]*?)\n```/)?.[1];
  assert.ok(example);
  const declaration: unknown = JSON.parse(example);
  assert.deepEqual(
    checkWorkflowCandidate({
      declaration,
      analysis: {
        imports: [],
        effects: [],
        directEffects: [],
        unsupportedForms: [],
        knownCallCount: 0,
        knownUnitTotal: 0,
      },
      installedExports: {},
    }),
    [],
  );
  assert.match(development, /absolute `XDG_CONFIG_HOME`/);
  assert.match(development, /otherwise.*`~\/\.config`/);
});

await test("CLV-099 the README explains the developer gate time factor and default", () => {
  assert.match(
    readme,
    /CLOVING_CHECK_TIME_FACTOR.*whole number from 1 to 9.*default 1.*test and coverage.*time limits.*clone detection time limit \(30 seconds by default\)/,
  );
});

await test("CLV-193 the README explains the phone relay, what cloving.ai can see, and where private analysis questions go", () => {
  const section =
    readme
      .split("### Answer decisions from a phone")[1]
      ?.split(/^#{2,3} /m)[0] ?? "";
  for (const fact of [
    "Connect a phone",
    "Accept",
    "6-digit code",
    "`cloving phone remove",
    "`cloving phone reset`",
    "`CLOVING_PHONE_RELAY`",
    "cloving.ai sees",
    "end-to-end",
    "`analyze-chats`",
    "your own paired phones",
    "Face ID",
    "device:",
  ])
    assert.ok(section.includes(fact), fact);
});

await test("CLV-201 installation describes the published package without a package version", () => {
  assert.match(readme, /^npm install --global cloving --ignore-scripts$/m);
  assert.doesNotMatch(readme, /npm install --global cloving@/);
  assert.match(readme, /replaces the older Cloving CLI/);
  assert.doesNotMatch(
    readme,
    /not published to npm|registry currently serves that older CLI|Once the operator publishes this package|do not install the npm package with the name cloving/,
  );
  assert.doesNotMatch(
    readme,
    /cloving@\d|cloving-\d+\.\d+\.\d+|Cloving(?: package)? v?\d+\.\d+\.\d+/i,
  );
  assert.match(readme, /Node 26\.9\.0 and npm 11\.19\.1/);
  assert.match(readme, /Workflow admission accepts the same Node versions\./);
  assert.match(readme, /CI also runs the Ubuntu checks with Node 24\.22\.1\./);
  assert.match(
    readme,
    /The `quality_linux` check passes only when each Ubuntu job of the run passes\./,
  );
  assert.doesNotMatch(readme, /exactly Node/);
  assert.match(readme, /supports macOS and Linux on arm64 and x64/);
  assert.match(readme, /macOS 15 arm64 and Ubuntu 24\.04 x64/);
  assert.doesNotMatch(
    readme,
    /Chat import and redaction currently require macOS/,
  );
  assert.doesNotMatch(readme, /`platform-unsupported` before file access/);
  assert.match(readme, /without a source checkout/);
  assert.doesNotMatch(
    readme,
    /do not install it by name from npm|cloving-0\.4\.0\.tgz/,
  );
});

await test("CLV-203 the README omits retired chat commands and corpus sections", () => {
  assert.doesNotMatch(readme, /cloving chats (?:import|redact)/);
  assert.doesNotMatch(
    readme,
    /^### (?:Import selected chats|Redact an imported corpus|Validate process analysis data)$/m,
  );
});

await test("CLV-203 development setup refreshes installed dependencies after a merge", () => {
  const development = readme.split("## Development of Cloving\n")[1] ?? "";
  assert.match(
    development,
    /After a merge or branch update changes `package\.json` or `package-lock\.json`, rerun `npm ci --ignore-scripts` in the worktree before running checks/,
  );
});

await test("CLV-076 CLV-393 the README starts with the approved title, opening paragraph, plain-words paragraph and init command", () => {
  const opening = readme.split("\n").filter((line) => line.trim() !== "");
  assert.deepEqual(opening.slice(0, 7), [
    "# Cloving: plumbing for software and chief of staff factories",
    "[![CI](https://img.shields.io/github/actions/workflow/status/cloving-ai/cloving-ai/ci.yml?branch=main&label=CI)](https://github.com/cloving-ai/cloving-ai/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/cloving)](https://www.npmjs.com/package/cloving) [![npm downloads](https://img.shields.io/npm/dm/cloving)](https://www.npmjs.com/package/cloving) [![License: MIT](https://img.shields.io/github/license/cloving-ai/cloving-ai)](LICENSE) [![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/cloving-ai/cloving-ai/badge)](https://scorecard.dev/viewer/?uri=github.com/cloving-ai/cloving-ai)",
    "Cloving is plumbing for the factory you build. A factory is a set of workflows. A workflow is a TypeScript file that plans, implements, reviews, revises or ships a piece of work, hands the result to the next workflow, and stops for a person at the decisions you choose. Cloving keeps the state of each run and a record of each step, and a run continues after a restart of the service.",
    "Cloving runs on your computer. It takes a task or a ticket, has the coding agent you already use (Claude Code, Codex, Cursor Agent, Gemini CLI, Grok, opencode, Pi or omp) make the change on a new branch in its own git work tree, runs your checks, and can stop for your review when you choose that option. You choose where to require draft, review and merge approvals. A run keeps its state and continues after a restart of the service.",
    "```sh",
    "npx cloving init",
    "```",
  ]);
});
await test("CLV-227 self-development uses a private develop copy with a Greptile review and an automatic merge", () => {
  const results = readme
    .split("## Results reported by the creator\n")[1]
    ?.split("\n## ")[0];
  assert.ok(results);
  assert.match(
    results,
    /^Cloving develops itself through `develop`, a private copy of the develop template, with a Greptile review and an automatic merge\./m,
  );
  const continuous = readme
    .split("## Continuous process\n")[1]
    ?.split("## Prompts for a coding agent")[0];
  assert.ok(continuous);
  assert.match(continuous, /cloving templates copy develop/);
  assert.match(continuous, /workflows\.folder/);
  assert.match(continuous, /check-not-configured.*pull request open/);
  const prompt = readme
    .split("### Run a continuous process\n")[1]
    ?.split("### ")[0];
  assert.ok(prompt);
  assert.match(prompt, /cloving run develop --ticket ISSUE_NUMBER/);
  assert.doesNotMatch(prompt, /cloving run develop-issue/);
});

const sections = [
  "How a factory works",
  "First run",
  "Make the factory yours",
  "Use Cloving in a team",
  "Results reported by the creator",
  "Limits",
  "Reference",
  "Install",
  "Run the service",
  "Daily development",
  "Continuous process",
  "Prompts for a coding agent",
  "Develop a workflow",
  "Development of Cloving",
];

const settings = new Set(String(commandUsage["start"]).match(/CLOVING_\w+/g));

const commands = new Set(
  Array.from(usage.matchAll(/^ {2}([a-z][\w-]*)/gm), (match) =>
    String(match[1]),
  ),
);

function distinct(names: Iterable<string>): readonly string[] {
  return [...new Set(names)];
}

const heading = "# Cloving: plumbing for software and chief of staff factories";

const expected = [heading, ...sections.map((name) => `## ${name}`)];

function readmeFindings(text: string): readonly string[] {
  const named = Array.from(
    text.matchAll(/(?<![\w./@-])cloving[ \t]+([a-z][\w-]*)/g),
    (match) => String(match[1]),
  );
  const headings = Array.from(
    text
      .split(/^[ \t]*`{3,}.*$/m)
      .filter((_, index) => index % 2 === 0)
      .join("\n")
      .matchAll(/^(#{1,2}) (.+)$/gm),
    (match) => `${String(match[1])} ${String(match[2]).trim()}`,
  );
  return [
    ...distinct(text.match(/\bCLOVING_\w+/g) ?? [])
      .filter(
        (name) =>
          !settings.has(name) &&
          ![
            "CLOVING_TURN_ID",
            "CLOVING_CPU_SHARE",
            "CLOVING_ATTACHMENTS_DIRECTORY",
            "CLOVING_RUN_ID",
            "CLOVING_OPERATION_ID",
            "CLOVING_CHECK_TIME_FACTOR",
            "CLOVING_CHANGED_PATHS",
            "CLOVING_STATIC_CHECKS",
            "CLOVING_TEST_CONCURRENCY",
            "CLOVING_TEST_COVERAGE",
            "CLOVING_TEST_PROGRESS_FILE",
            "CLOVING_TEST_SET",
            "CLOVING_TEST_SHARD",
          ].includes(name),
      )
      .map((name) => `unknown-setting: ${name}`),
    ...distinct(named)
      .filter((name) => !commands.has(name))
      .map((name) => `unknown-command: ${name}`),
    ...distinct(
      text.match(/(?<![\w.~/-])\/(?:Users|home)\/[\w.-]+/g) ?? [],
    ).map((path) => `home-path: ${path}`),
    ...(headings.join("\n") === expected.join("\n")
      ? []
      : [`sections: ${headings.join(", ")}`]),
  ];
}

const valid = [
  heading,
  ...sections.map((section) => `## ${section}`),
  "Run `cloving --help`, then `cloving start` with CLOVING_WATCH_PORT=off.",
  "Import `cloving/workflows`. The state is in ~/.local/state/cloving/run.",
  "```sh\n# a comment in a code block\ncloving status\n```",
  "",
].join("\n\n");

await test("CLV-073 the README names only known settings and commands, has no path in the home folder of a named user, and has its sections in order", () => {
  assert.deepEqual(readmeFindings(readme), []);
});

await test("CLV-073 the README checks accept options, the package path and a path in the home folder of the reader", () => {
  assert.deepEqual(readmeFindings(valid), []);
});

await test("CLV-175 the README recognizes and documents test concurrency", () => {
  assert.deepEqual(
    readmeFindings(`${valid}Set CLOVING_TEST_CONCURRENCY to 3.\n`),
    [],
  );
  assert.match(
    readme,
    /CLOVING_TEST_CONCURRENCY.*whole number from 1 to 16.*one fewer worker.*minimum of 2 and a maximum of 4.*macOS CI sets it to 3 and Ubuntu CI sets it to 4/,
  );
});

await test("the README documents the test set and the macOS rule of CI", () => {
  assert.deepEqual(
    readmeFindings(`${valid}Set CLOVING_TEST_SET to platform.\n`),
    [],
  );
  assert.match(
    readme,
    /CLOVING_TEST_SET.*`all`.*`platform`.*quality\/platform-tests\.json/,
  );
  assert.match(readme, /pull request runs only the platform tests on macOS/);
});

await test("CLV-073 the README checks reject a setting that the help of cloving start does not name", () => {
  assert.deepEqual(
    readmeFindings(`${valid}Set CLOVING_NOT_A_SETTING to 1.\n`),
    ["unknown-setting: CLOVING_NOT_A_SETTING"],
  );
});

await test("CLV-073 the README checks reject a command that the help of cloving does not name", () => {
  assert.deepEqual(readmeFindings(`${valid}Run cloving not-a-command.\n`), [
    "unknown-command: not-a-command",
  ]);
});

await test("CLV-073 the README checks reject an absolute path in the home folder of a named user", () => {
  assert.deepEqual(
    readmeFindings(
      `${valid}Open /Users/example-user/project and /home/example-user/notes.\n`,
    ),
    ["home-path: /Users/example-user", "home-path: /home/example-user"],
  );
});

await test("CLV-073 the README checks reject sections that are missing or in a different order", () => {
  const swapped = valid
    .replace("## Install", "## Swap")
    .replace("## First run", "## Install")
    .replace("## Swap", "## First run");
  const exchange = new Map([
    ["Install", "First run"],
    ["First run", "Install"],
  ]);
  const exchanged = sections.map((name) => `## ${exchange.get(name) ?? name}`);
  assert.deepEqual(readmeFindings(swapped), [
    `sections: ${[heading, ...exchanged].join(", ")}`,
  ]);
  assert.deepEqual(readmeFindings(valid.replace(`${heading}\n\n`, "")), [
    `sections: ${sections.map((name) => `## ${name}`).join(", ")}`,
  ]);
});

await test("CLV-255 the README section of the read API names the document, gives a curl example for each path of the document and states the limits", () => {
  const service = readme
    .split("### The service and its settings\n")[1]
    ?.split(/^#{2,3} /m)[0];
  assert.ok(service);
  const section = service
    .split("#### Read API of the watch page\n")[1]
    ?.split(/^#{2,4} /m)[0];
  assert.ok(section);
  const root = "http://127.0.0.1:3663/api/v1";
  assert.ok(section.includes(`${root}/openapi.json`));
  for (const path of Object.keys(watchApiDocument.paths)) {
    assert.ok(section.includes(`\`GET /api/v1${path}\``), path);
    const example = `${root}${path.replace("{runId}", "<run-id>").replace("{operationId}", "<operation-id>")}`;
    assert.ok(
      section
        .split("\n")
        .some((line) => /^curl /.test(line) && line.includes(example)),
      example,
    );
  }
  assert.match(section, /curl [^\n]*workflowId=develop/);
  assert.match(section, /client generators/);
  assert.match(section, /active runs and the runs of the last 7 days/);
  assert.match(section, /run detail reads each run/);
});

await test("CLV-251 the README section after the service settings explains cloving mcp, a Claude Code and a Codex registration, the ten tools and the limits of a tool call", () => {
  const following = readme
    .split("### The service and its settings\n")[1]
    ?.split(/^#{2,3} /m)[1];
  assert.match(String(following), /^Use Cloving from an MCP client\n/);
  const section = String(following);
  assert.match(section, /cloving mcp --repository <directory>/);
  assert.match(section, /claude mcp add .*-- cloving mcp --repository/);
  assert.match(section, /\[mcp_servers\.cloving\]/);
  for (const tool of [
    "status",
    "questions",
    "events",
    "run",
    "answer",
    "approve",
    "deny",
    "pause",
    "resume",
    "drop",
  ])
    assert.match(section, new RegExp("`cloving_" + tool + "`"));
  assert.match(section, /tool call cannot start the service/);
  assert.match(section, /cannot select a different repository/);
});

await test("CLV-253 CLV-322 the help of config and reload and the README name the settings that cloving reload applies", () => {
  const fields =
    /`?profiles`?, `?fallbackModels`?, `?tokenPrices`?, `?workflows\.folder`?, `?queue\.lanes`?, `?queue\.workingLanes`?, `?queue\.globalLanes`?, `?queue\.globalWorkingLanes`?, `?queue\.maxLoadPerCore`?, `?queue\.maxMemoryPressure`? and `?effects\.reserved`?/;
  for (const text of [configUsage, String(commandUsage["reload"]), readme])
    assert.match(text, fields);
  assert.match(configUsage, /cloving reload/);
  assert.match(configUsage, /Other changes require a service restart\./);
  assert.doesNotMatch(
    configUsage,
    /^.*\. Changes require a service restart\.$/m,
  );
  assert.doesNotMatch(String(commandUsage["reload"]), /do not reload/);
  assert.doesNotMatch(readme, /read once when the service starts/);
  assert.doesNotMatch(readme, /Profiles and settings files do not reload/);
});
