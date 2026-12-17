import assert from "node:assert/strict";
import { test } from "node:test";
import { harnessReader } from "../src/daemon/harness-reader.ts";

interface Ending {
  readonly lines?: readonly string[];
  readonly stderr?: string;
  readonly exitCode: number | null;
}

async function ended(worker: string, ending: Ending) {
  const reader = harnessReader(
    { worker, command: [worker], failed: () => undefined },
    () => undefined,
  );
  for (const line of ending.lines ?? []) reader.text(`${line}\n`);
  reader.error?.(ending.stderr ?? "");
  reader.finish({ exitCode: ending.exitCode, refused: false });
  const result = await reader.result();
  assert.ok(result);
  return result;
}

const claudeError = [
  JSON.stringify({
    type: "assistant",
    error: "authentication_failed",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Not logged in · Please run /login" }],
    },
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: true,
    result: "Not logged in · Please run /login",
    total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
  }),
];

const codexError = [
  JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
  JSON.stringify({
    type: "turn.failed",
    error: {
      message:
        "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses",
    },
  }),
];

const piRejection = [
  JSON.stringify({
    type: "session",
    version: 3,
    id: "session-1",
    cwd: "/work",
    timestamp: "2026-12-01T00:00:00.000Z",
  }),
  JSON.stringify({
    id: "initial",
    type: "response",
    command: "prompt",
    success: false,
    error:
      "No API key found for the selected model.\n\nUse /login to log into a provider via OAuth or API key.",
  }),
];

await test("G2 a logged-out claude turn carries the login of claude", async () => {
  const result = await ended("claude", { lines: claudeError, exitCode: 1 });
  assert.deepEqual(result.login, {
    agent: "claude",
    how: "claude auth login",
  });
  assert.equal(result.failed, true);
});

await test("G2 a logged-out codex turn carries the login of codex", async () => {
  const result = await ended("codex", { lines: codexError, exitCode: 1 });
  assert.deepEqual(result.login, { agent: "codex", how: "codex login" });
});

await test("G2 a logged-out cursor-agent turn is found in its standard error", async () => {
  const result = await ended("cursor-agent", {
    stderr:
      "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.\n",
    exitCode: 1,
  });
  assert.equal(result.login?.how, "cursor-agent login");
});

await test("G2 a gemini turn that ends with code 41 carries the login of gemini", async () => {
  const result = await ended("gemini", {
    stderr: "Please set an Auth method in your settings.json\n",
    exitCode: 41,
  });
  assert.match(String(result.login?.how), /Sign in with Google/);
});

await test("G2 a logged-out omp turn is found in its standard error", async () => {
  const result = await ended("omp", {
    stderr:
      "No default model selected. Use /login, set an API key environment variable.\n",
    exitCode: 1,
  });
  assert.equal(result.login?.agent, "omp");
});

await test("G2 a pi turn whose prompt is refused for a missing key reports the refusal and carries the login of pi", async () => {
  const result = await ended("pi", { lines: piRejection, exitCode: null });
  assert.match(result.text, /No API key found for the selected model/);
  assert.equal(result.login?.how, "pi auth login <provider>");
});

await test("G2 a logged-out grok turn is found in its standard error", async () => {
  const result = await ended("grok", {
    lines: [
      JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["Not signed in. To authenticate without a browser, run:"],
        usage: {},
      }),
    ],
    stderr:
      "Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n",
    exitCode: 1,
  });
  assert.equal(result.login?.how, "grok login");
  assert.equal(
    result.text,
    "Not signed in. To authenticate without a browser, run:",
  );
  assert.equal(
    result.login.cause,
    "Error: Not signed in. To authenticate without a browser, run: / grok login --device-code",
  );
});

await test("G2 a logged-out grok turn with no errors in its result keeps its login and an empty report", async () => {
  for (const errors of [undefined, [], [4]]) {
    const result = await ended("grok", {
      lines: [
        JSON.stringify({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          ...(errors === undefined ? {} : { errors }),
          usage: {},
        }),
      ],
      stderr: "Error: Not signed in.\n",
      exitCode: 1,
    });
    assert.equal(result.text, "", JSON.stringify(errors));
    assert.equal(result.login?.how, "grok login");
  }
});

await test("G2 a failed result of another agent does not read its errors as the report", async () => {
  const result = await ended("claude", {
    lines: [
      JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["boom"],
        usage: {},
      }),
    ],
    exitCode: 1,
  });
  assert.equal(result.text, "");
});

await test("G2 a failed turn that is not a missing login carries no login", async () => {
  for (const worker of ["codex", "cursor-agent", "gemini"]) {
    const result = await ended(worker, {
      stderr: "something else broke\n",
      exitCode: 1,
    });
    assert.equal(result.failed, true, worker);
    assert.equal(result.login, undefined, worker);
  }
});

await test("G2 a turn that succeeds carries no login even when its error output names one", async () => {
  const result = await ended("cursor-agent", {
    lines: [
      JSON.stringify({ type: "system", subtype: "init", session_id: "s" }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Done.",
        usage: {},
      }),
    ],
    stderr: "Error: Authentication required.\n",
    exitCode: 0,
  });
  assert.equal(result.failed, false);
  assert.equal(result.login, undefined);
});
