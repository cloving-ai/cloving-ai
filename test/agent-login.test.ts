import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentLogin,
  loginCheck,
  loginFailure,
  loginFix,
  type LoginEvidence,
} from "../src/agent-login.ts";

function evidence(overrides: Partial<LoginEvidence>): LoginEvidence {
  return { exitCode: 1, text: "", stderr: "", ...overrides };
}

await test("G2 a logged-out claude turn is recognised by its error type or its text", () => {
  assert.equal(
    loginFailure("claude", evidence({ errorType: "authentication_failed" }))
      ?.agent,
    "claude",
  );
  assert.equal(
    loginFailure(
      "claude",
      evidence({ text: "Not logged in · Please run /login" }),
    )?.how,
    "claude auth login",
  );
  assert.equal(
    loginFailure("claude", evidence({ text: "The build failed" })),
    undefined,
  );
});

await test("G2 each agent is recognised only by the output its own logged-out run printed", () => {
  const cases: readonly [string, Partial<LoginEvidence>][] = [
    [
      "codex",
      {
        text: "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses",
      },
    ],
    [
      "cursor-agent",
      {
        stderr:
          "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.",
      },
    ],
    ["gemini", { exitCode: 41, text: "gemini ended with code 41" }],
    ["pi", { text: "No API key found for the selected model.\n\nUse /login" }],
    [
      "omp",
      {
        stderr:
          "No default model selected. Use /login, set an API key environment variable, or select a local model with /model or --model.",
      },
    ],
    [
      "grok",
      { text: "Not signed in. To authenticate without a browser, run:" },
    ],
  ];
  for (const [worker, found] of cases)
    assert.equal(loginFailure(worker, evidence(found))?.agent, worker, worker);
});

await test("G2 a failure that is not a missing login is not reported as one", () => {
  const other = evidence({
    text: "unexpected status 401 Unauthorized: Incorrect API key provided",
    stderr: "boom",
  });
  for (const worker of ["claude", "codex", "cursor-agent", "pi", "omp", "grok"])
    assert.equal(loginFailure(worker, other), undefined, worker);
  assert.equal(loginFailure("gemini", evidence({ exitCode: 1 })), undefined);
  assert.equal(loginFailure("opencode", evidence({ exitCode: 41 })), undefined);
  assert.equal(
    loginFailure("custom", evidence({ text: "Not logged in" })),
    undefined,
  );
});

await test("G2 the fix line names the agent, its real login command and the way to continue", () => {
  const login = agentLogin("codex");
  assert.ok(login);
  assert.equal(
    loginFix(login, { client: "cloving", runId: "run-1" }),
    "log in to codex (codex login), then continue (cloving run continue run-1)",
  );
  assert.equal(
    loginFix(login, { client: "npx cloving" }),
    "log in to codex (codex login), then continue (npx cloving run continue <run-id>)",
  );
  assert.equal(agentLogin("opencode"), undefined);
});

await test("G2 only claude, codex and cursor-agent have a status command that doctor can run", () => {
  const commands = ["claude", "codex", "cursor-agent"].map((worker) => {
    const found = loginCheck(worker);
    assert.ok(found && "command" in found, worker);
    return found.command.arguments.join(" ");
  });
  assert.deepEqual(commands, [
    "auth status",
    "login status",
    "status --format json",
  ]);
  for (const worker of ["gemini", "pi", "omp", "grok"]) {
    const found = loginCheck(worker);
    assert.ok(found && "unchecked" in found, worker);
  }
  assert.equal(loginCheck("opencode"), undefined);
});

await test("G2 status commands turn real outputs into a verdict", () => {
  const verdict = (
    worker: string,
    output: Parameters<NonNullable<ReturnType<typeof statusOf>>["verdict"]>[0],
  ) => statusOf(worker)?.verdict(output);
  assert.equal(
    verdict("claude", {
      exitCode: 1,
      stdout: '{\n  "loggedIn": false,\n  "authMethod": "none"\n}',
    }),
    "logged-out",
  );
  assert.equal(
    verdict("claude", { exitCode: 0, stdout: '{"loggedIn": true}' }),
    "logged-in",
  );
  assert.equal(verdict("claude", { exitCode: 91, stdout: "" }), "unknown");
  assert.equal(
    verdict("codex", { exitCode: 1, stdout: "", stderr: "Not logged in\n" }),
    "logged-out",
  );
  assert.equal(
    verdict("codex", {
      exitCode: 0,
      stdout: "",
      stderr: "Logged in using ChatGPT",
    }),
    "logged-in",
  );
  assert.equal(
    verdict("codex", {
      exitCode: 1,
      stdout: "",
      stderr: "Error checking login status: x",
    }),
    "unknown",
  );
  assert.equal(
    verdict("cursor-agent", {
      exitCode: 0,
      stdout:
        '{"status":"unauthenticated","isAuthenticated":false,"message":"Not logged in"}',
    }),
    "logged-out",
  );
  assert.equal(
    verdict("cursor-agent", {
      exitCode: 0,
      stdout: '{"isAuthenticated":true}',
    }),
    "logged-in",
  );
  assert.equal(
    verdict("cursor-agent", { exitCode: 0, stdout: "Not logged in" }),
    "unknown",
  );
});

function statusOf(worker: string) {
  const found = loginCheck(worker);
  return found !== undefined && "command" in found ? found.command : undefined;
}
