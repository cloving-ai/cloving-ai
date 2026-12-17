import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { check, withDoctor, type DoctorScene } from "./doctor-fixture.ts";

function statusProgram(body: string): string {
  return `
const [first, second, third] = process.argv.slice(2);
if (first === "--version") { console.log(process.env.VERSION_LINE); process.exit(0); }
${body}
process.exit(91);
`;
}

async function claude(scene: DoctorScene, body: string) {
  await scene.program(
    "claude",
    statusProgram(body).replace(
      "process.env.VERSION_LINE",
      '"2.1.1 (Claude Code)"',
    ),
  );
}

await test("G2 doctor reports a logged-out claude with the login command", () =>
  withDoctor(async (scene) => {
    await claude(
      scene,
      'if (first === "auth" && second === "status") { console.log(JSON.stringify({ loggedIn: false })); process.exit(1); }',
    );
    const found = check(await scene.report(), "harness-login");
    assert.equal(found["result"], "fail");
    assert.equal(found["required"], false);
    assert.match(String(found["detail"]), /claude.*logged out/);
    assert.match(String(found["fix"]), /claude auth login/);
    assert.equal(
      check(await scene.report(), "default-harness")["result"],
      "ok",
    );
  }));

await test("G2 doctor accepts a logged-in claude and says what it asked", () =>
  withDoctor(async (scene) => {
    await claude(
      scene,
      'if (first === "auth" && second === "status") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }',
    );
    const found = check(await scene.report(), "harness-login");
    assert.equal(found["result"], "ok");
    assert.match(String(found["detail"]), /claude auth status/);
  }));

await test("G2 doctor does not guess when the status command gives no clear answer", () =>
  withDoctor(async (scene) => {
    await claude(scene, "");
    const found = check(await scene.report(), "harness-login");
    assert.equal(found["result"], "skip");
    assert.match(String(found["detail"]), /login not checked/);
    assert.match(String(found["detail"]), /claude auth status/);
  }));

async function selectCodex(scene: DoctorScene) {
  await scene.program(
    "codex",
    statusProgram(
      'if (first === "login" && second === "status") { console.error("Not logged in"); process.exit(1); }',
    ).replace("process.env.VERSION_LINE", '"codex-cli 0.100.0"'),
  );
  const file = privateSettingsPath(scene.environment, scene.repository);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({ version: 1, harness: { name: "codex", kind: "file" } }),
  );
}

await test("G2 doctor reads the codex login status from standard error", () =>
  withDoctor(async (scene) => {
    await selectCodex(scene);
    const found = check(await scene.report(), "harness-login");
    assert.equal(found["result"], "fail");
    assert.match(String(found["fix"]), /codex login/);
  }));

await test("G2 doctor skips a login check that the status command cannot see", () =>
  withDoctor(async (scene) => {
    await selectCodex(scene);
    const found = check(
      await scene.report({ CODEX_API_KEY: "set-for-test" }),
      "harness-login",
    );
    assert.equal(found["result"], "skip");
    assert.match(String(found["detail"]), /CODEX_API_KEY/);
    assert.doesNotMatch(String(found["detail"]), /set-for-test/);
  }));

await test("G2 doctor says login not checked for an agent with no status command", () =>
  withDoctor(async (scene) => {
    await scene.program(
      "gemini",
      'if (process.argv[2] === "--version") console.log("0.71.1"); else process.exit(91);',
    );
    const found = check(
      await scene.report({ CLOVING_WORKER: "gemini" }),
      "harness-login",
    );
    assert.equal(found["result"], "skip");
    assert.match(
      String(found["detail"]),
      /login not checked: gemini has no login status command/,
    );
  }));

await test("G2 doctor does not run an agent status command through a custom command", () =>
  withDoctor(async (scene) => {
    const path = await scene.program(
      "wrapper",
      'if (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)"); else process.exit(91);',
    );
    const found = check(
      await scene.report({
        CLOVING_CLAUDE_COMMAND: JSON.stringify([path, "-p"]),
      }),
      "harness-login",
    );
    assert.equal(found["result"], "skip");
    assert.match(String(found["detail"]), /login not checked/);
  }));

await test("G2 doctor does not check the login of a command that is named claude but runs with other arguments", () =>
  withDoctor(async (scene) => {
    const path = await scene.program(
      "claude",
      statusProgram(
        'if (first === "auth" && second === "status") { console.log(JSON.stringify({ loggedIn: false })); process.exit(1); }',
      ).replace("process.env.VERSION_LINE", '"2.1.1 (Claude Code)"'),
    );
    const found = check(
      await scene.report({
        CLOVING_CLAUDE_COMMAND: JSON.stringify([
          path,
          "-p",
          "--settings",
          "other.json",
        ]),
      }),
      "harness-login",
    );
    assert.equal(found["result"], "skip");
    assert.match(String(found["detail"]), /login not checked/);
    assert.match(String(found["detail"]), /arguments/);
  }));

await test("G2 doctor still checks the login of the default arguments of a saved path of claude", () =>
  withDoctor(async (scene) => {
    await claude(
      scene,
      'if (first === "auth" && second === "status") { console.log(JSON.stringify({ loggedIn: false })); process.exit(1); }',
    );
    assert.equal(
      check(await scene.report(), "harness-login")["result"],
      "fail",
    );
  }));

for (const [agent, reason, how] of [
  [
    "gemini",
    "gemini has no login status command",
    "start gemini once and choose Sign in with Google, or set GEMINI_API_KEY",
  ],
  ["grok", "grok whoami did not accept XAI_API_KEY in testing", "grok login"],
  [
    "pi",
    "pi checks a login only for a named provider",
    "pi auth login <provider>",
  ],
  [
    "omp",
    "omp has no login status command",
    "start omp and use /login, or set a provider API key variable such as ANTHROPIC_API_KEY",
  ],
] as const)
  await test(`CLV-385 the ${agent} login skip names the login command of ${agent}`, () =>
    withDoctor(async (scene) => {
      const found = check(
        await scene.report({ CLOVING_WORKER: agent }),
        "harness-login",
      );
      assert.equal(found["result"], "skip");
      assert.equal(found["detail"], `login not checked: ${reason}`);
      assert.equal(
        found["fix"],
        `If you are not logged in to ${agent}: ${how}; then run: cloving doctor`,
      );
    }));

await test("CLV-385 an agent with no login check keeps the generic login fix", () =>
  withDoctor(async (scene) => {
    const found = check(
      await scene.report({ CLOVING_WORKER: "opencode" }),
      "harness-login",
    );
    assert.equal(found["result"], "skip");
    assert.equal(
      found["fix"],
      "Log in with the login command of the selected agent, then run the doctor again",
    );
  }));
