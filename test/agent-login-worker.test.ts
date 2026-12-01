import assert from "node:assert/strict";
import { test } from "node:test";
import { intent, resultOf, until, withScene } from "./claude-worker-fixture.ts";

const signal = new AbortController().signal;

function script(body: string): readonly string[] {
  return [process.execPath, "--input-type=module", "-e", body];
}

const loggedOutCodex = `
for await (const chunk of process.stdin);
console.log(JSON.stringify({ type: "thread.started", thread_id: "thread-1" }));
console.log(JSON.stringify({ type: "turn.failed", error: { message: "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header" } }));
process.exit(1);
`;

const loggedOutClaude = `
for await (const chunk of process.stdin);
console.log(JSON.stringify({ type: "assistant", error: "authentication_failed", message: { role: "assistant", content: [{ type: "text", text: "Not logged in · Please run /login" }] } }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login", total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } }));
process.exit(1);
`;

const loggedOutCursor = `
for await (const chunk of process.stdin);
console.error("Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.");
process.exit(1);
`;

const otherFailure = `
for await (const chunk of process.stdin);
console.error("something else broke");
process.exit(3);
`;

async function failedReport(worker: string, body: string) {
  return withScene(async (scene) => {
    const turn = scene.worker("complete", { worker, command: script(body) });
    await turn.deliver(intent(), signal);
    await until(() => scene.reports.length === 1);
    const [report] = scene.reports;
    assert.ok(report);
    return {
      outcome: report.outcome,
      reason: report.reason,
      result: report.result === undefined ? {} : resultOf(report.result),
    };
  });
}

await test("G2 a logged-out codex turn fails with agent-login-required and keeps the login in its report", async () => {
  const report = await failedReport("codex", loggedOutCodex);
  assert.deepEqual(
    [report.outcome, report.reason, report.result["login"]],
    ["failed", "agent-login-required", { agent: "codex", how: "codex login" }],
  );
  assert.match(String(report.result["summary"]), /Missing bearer/);
});

await test("G2 a logged-out claude turn fails with agent-login-required", async () => {
  const report = await failedReport("claude", loggedOutClaude);
  assert.deepEqual(
    [report.outcome, report.reason, report.result["login"]],
    [
      "failed",
      "agent-login-required",
      { agent: "claude", how: "claude auth login" },
    ],
  );
});

await test("G2 a logged-out cursor-agent turn fails with agent-login-required although its output holds no result", async () => {
  const report = await failedReport("cursor-agent", loggedOutCursor);
  assert.deepEqual(
    [report.reason, report.result["login"]],
    [
      "agent-login-required",
      {
        agent: "cursor-agent",
        how: "cursor-agent login",
        cause:
          "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.",
      },
    ],
  );
});

await test("G2 another failure of a turn that is not Claude fails with agent-turn-failed and no login", async () => {
  for (const worker of ["codex", "cursor-agent", "gemini"]) {
    const report = await failedReport(worker, otherFailure);
    assert.deepEqual(
      [report.outcome, report.reason, report.result["login"]],
      ["failed", "agent-turn-failed", undefined],
      worker,
    );
  }
});

const claudeFailure = `
for await (const chunk of process.stdin);
console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "The build failed", total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } }));
process.exit(1);
`;

await test("G2 another failure of a Claude turn fails with agent-turn-failed and no login", async () => {
  const report = await failedReport("claude", claudeFailure);
  assert.deepEqual(
    [report.reason, report.result["login"]],
    ["agent-turn-failed", undefined],
  );
});
