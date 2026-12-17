import assert from "node:assert/strict";
import { test } from "node:test";
import { loginFailure, loginOf } from "../src/agent-login.ts";
import { rendered } from "../src/cli/render.ts";
import { harnessReader } from "../src/daemon/harness-reader.ts";
import { scenarioTotal } from "./worker-report-fixture.ts";

const cursorStderr = "Press any key to sign in...\n";

const geminiStderr = [
  "Please set an Auth method in your /home/node/.gemini/settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA",
  "Gemini CLI is not running in a trusted directory. To proceed, either use `--skip-trust`, set the `GEMINI_CLI_TRUST_WORKSPACE=true` environment variable, or trust this directory in interactive mode.",
  "",
].join("\n");

async function ended(
  worker: string,
  ending: { readonly stderr: string; readonly exitCode: number },
) {
  const reader = harnessReader(
    { worker, command: [worker], failed: () => undefined },
    () => undefined,
  );
  reader.error?.(ending.stderr);
  reader.finish({ exitCode: ending.exitCode, refused: false });
  const result = await reader.result();
  assert.ok(result);
  return result;
}

await test("G2 a cursor-agent turn that stops at Press any key to sign in is a missing login and keeps that line as its cause", async () => {
  const result = await ended("cursor-agent", {
    stderr: cursorStderr,
    exitCode: 1,
  });
  assert.deepEqual(result.login, {
    agent: "cursor-agent",
    how: "cursor-agent login",
    cause: "Press any key to sign in...",
  });
  assert.equal(result.text, "cursor-agent ended with the code 1");
});

await test("G2 a gemini turn that ends with code 41 keeps the lines it printed as its cause", async () => {
  const result = await ended("gemini", { stderr: geminiStderr, exitCode: 41 });
  const cause = result.login?.cause ?? "";
  assert.match(cause, /GEMINI_API_KEY/);
  assert.match(cause, /not running in a trusted directory/);
  assert.equal(cause.includes("\n"), false);
  assert.equal(result.login?.agent, "gemini");
});

await test("G2 the cause is bounded and drops terminal escape sequences", () => {
  const login = loginFailure("cursor-agent", {
    exitCode: 1,
    text: "",
    stderr: `\u001b[31mPress any key to sign in...\u001b[0m\n${"x".repeat(2000)}`,
  });
  const cause = login?.cause ?? "";
  assert.ok(cause.startsWith("Press any key to sign in..."));
  assert.equal(cause.includes("\u001b"), false);
  assert.ok(cause.length <= 600);
});

await test("G2 a login without anything on stderr has no cause", () => {
  const login = loginFailure("gemini", { exitCode: 41, text: "", stderr: "" });
  assert.deepEqual(login, {
    agent: "gemini",
    how: "start gemini once and choose Sign in with Google, or set GEMINI_API_KEY",
  });
});

await test("G2 loginOf keeps a text cause and ignores any other", () => {
  const base = { agent: "gemini", how: "gemini" };
  assert.equal(loginOf({ ...base, cause: "why" })?.cause, "why");
  assert.equal(loginOf({ ...base, cause: 4 })?.cause, undefined);
  assert.equal(loginOf({ ...base, cause: "" })?.cause, undefined);
});

await test("G2 status text prints the cause above the fix line", () => {
  const text = rendered({
    kind: "run-status",
    run: {
      runId: "run-1",
      workflowId: "develop",
      state: "failed",
      workerTurns: [
        {
          operationId: "op",
          harness: "cursor-agent",
          summary: "cursor-agent ended with the code 1",
          login: {
            agent: "cursor-agent",
            how: "cursor-agent login",
            cause: "Press any key to sign in...",
          },
          usage: scenarioTotal,
          costUsd: null,
        },
      ],
    },
  });
  assert.match(
    text,
    /Report: cursor-agent ended with the code 1\n {2}Cause: Press any key to sign in\.\.\.\n {2}Fix: log in to cursor-agent \(cursor-agent login\), then continue/,
  );
});

await test("G2 a login failure that the agent already explains in its report has no cause", async () => {
  const result = await ended("codex", {
    stderr:
      "ERROR codex_api::endpoint::responses_websocket: failed to connect\n",
    exitCode: 1,
  });
  assert.equal(result.login, undefined);
  assert.equal(
    loginFailure("codex", {
      exitCode: 1,
      text: "unexpected status 401 Unauthorized: Missing bearer or basic authentication",
      stderr: "ERROR websocket noise",
    })?.cause,
    undefined,
  );
});

await test("G2 a logged-out grok turn keeps its standard error as its cause, and its status shows the report, the cause and the fix", () => {
  const login = loginFailure("grok", {
    exitCode: 1,
    text: "Not signed in. To authenticate without a browser, run:",
    stderr: "Error: Not signed in.\n  grok login --device-code\n",
  });
  assert.deepEqual(login, {
    agent: "grok",
    how: "grok login",
    cause: "Error: Not signed in. / grok login --device-code",
  });
  const text = rendered({
    kind: "run-status",
    run: {
      runId: "run-1",
      workflowId: "develop",
      state: "failed",
      workerTurns: [
        {
          operationId: "op",
          harness: "grok",
          summary: "Not signed in. To authenticate without a browser, run:",
          login,
          usage: scenarioTotal,
        },
      ],
    },
  });
  assert.match(
    text,
    /\n {2}Report: Not signed in\. To authenticate without a browser, run:\n {2}Cause: Error: Not signed in\. \/ grok login --device-code\n {2}Fix: log in to grok \(grok login\), then continue \(\S+ run continue run-1\)\n/,
  );
});
