import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const readme = readFileSync(join(import.meta.dirname, "../README.md"), "utf8");

await test("CLV-393 the README points to the docs and llms.txt after the homepage line", () => {
  const lines = readme.split("\n").filter((line) => line.trim() !== "");
  const homepage = lines.indexOf(
    "The homepage is [cloving.ai](https://cloving.ai). Cloving uses the [MIT license](LICENSE).",
  );
  assert.ok(homepage > 0);
  assert.equal(
    lines[homepage + 1],
    "Guides for a first run and an issue-to-reviewed-PR path are at https://cloving.ai/docs. A short page for coding agents is https://cloving.ai/llms.txt.",
  );
});

await test("CLV-393 the README opening lists name all eight native harnesses", () => {
  assert.ok(
    readme.includes(
      "Cloving runs the coding agent you already use (native workers for Claude Code, Codex, Cursor Agent, Gemini CLI, Grok, opencode, Pi and omp).",
    ),
  );
  const firstRun = readme.split("## First run\n")[1]?.split("\n## ")[0] ?? "";
  assert.ok(
    firstRun.includes(
      "- A coding agent on the search path, with its login: `claude`, `codex`, `cursor-agent`, `gemini`, `grok`, `opencode`, `pi` or `omp`. Another agent needs a one-shot command form.",
    ),
  );
});

await test("CLV-393 the changelog counts native workers with the README opening term", () => {
  const changelog = readFileSync(
    join(import.meta.dirname, "../CHANGELOG.md"),
    "utf8",
  );
  assert.ok(
    changelog.includes(
      "now name all eight native workers, including Pi (`pi`) and omp (`omp`).",
    ),
  );
});
