import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { executeTaskRun } from "./harness-runner.ts";
import { isRecord, parseJsonText } from "./json-decode.ts";
import {
  buildSanitizedEnv,
  detectNetworkSandbox,
  runIsolatedCommand,
} from "./sandbox.ts";
import {
  createEmptyStats,
  createOpenAiCompatibleToolLoopStrategy,
} from "./strategies.ts";
import {
  expectDeepEqual,
  expectEqual,
  expectMatch,
  expectOk,
  expectRejects,
} from "./test-harness-assert.ts";
import { getTaskEntry, loadTaskAndSolution } from "./test-harness-core.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  ManifestTaskEntry,
  SandboxState,
  StrategyBudgets,
  StrategyRunInput,
  StrategyRunOutput,
  StrategySampling,
  WorktreeHandle,
} from "./types.ts";
import { getToolDefinitions } from "./worker-edit.ts";
import { materializeFiles } from "./workspace-bundle.ts";
import { createTaskWorktree } from "./worktree.ts";

const BASE_BUDGETS: StrategyBudgets = {
  maxAttempts: 1,
  maxTurns: 3,
  maxTotalTokens: 100_000,
  maxTokensPerTurn: 1024,
  wallTimeoutMs: 15_000,
  testTimeoutMs: 10_000,
  maxBudgetUsd: 0.5,
};

const SAMPLING: StrategySampling = { seed: 42, temperature: 0, topP: 1 };

function firstTurnEditCalls(): unknown {
  return {
    usage: { prompt_tokens: 100, completion_tokens: 20 },
    choices: [
      {
        message: {
          content: "",
          tool_calls: [
            {
              id: "tc_1",
              type: "function",
              function: {
                name: "edit_file",
                arguments: JSON.stringify({
                  path: "src/cache.ts",
                  old_string: "THIS_DOES_NOT_EXIST_ANYWHERE",
                  new_string: "x",
                }),
              },
            },
            {
              id: "tc_2",
              type: "function",
              function: {
                name: "edit_file",
                arguments: JSON.stringify({
                  path: "src/cache.ts",
                  old_string: "",
                  new_string: "x",
                }),
              },
            },
          ],
        },
      },
    ],
  };
}

function makeLoopingStrategy(): BenchmarkStrategy {
  return createOpenAiCompatibleToolLoopStrategy({
    id: "mock-loop-turns",
    adapterId: "mock-v1",
    description: "Always calls tools to trigger maxTurns",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: "mock://local",
    systemPrompt: "mock",
    tools: getToolDefinitions("cloving-search-replace"),
    callModel: ({ messages }) => {
      const turnIdx = messages.filter((msg) => msg.role === "assistant").length;
      if (turnIdx === 0) return Promise.resolve(firstTurnEditCalls());
      return Promise.resolve({
        usage: { prompt_tokens: 100, completion_tokens: 20 },
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                {
                  id: `tc_list_${String(turnIdx)}`,
                  type: "function",
                  function: { name: "list_files", arguments: "{}" },
                },
              ],
            },
          },
        ],
      });
    },
  });
}

function makeHungStrategy(): BenchmarkStrategy {
  return {
    id: "mock-hung",
    adapterId: "mock-v1",
    description: "Hangs past wallTimeoutMs after recording partial stats",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: null,
    toolNames: [],
    async runTask(input: StrategyRunInput): Promise<StrategyRunOutput> {
      const stats = input.liveStats ?? createEmptyStats();
      stats.turns = 1;
      stats.inputTokens = 77;
      stats.outputTokens = 23;
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(resolvePromise, 10_000);
        input.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
      return { modelId: "mock-model", stats, apiCostUsd: 0 };
    },
  };
}

function makeRetryStrategy(
  solutionFiles: Readonly<Record<string, string>>,
): BenchmarkStrategy {
  return {
    id: "mock-retry-pass",
    adapterId: "mock-v1",
    description:
      "Fails attempt 1 with stray file, succeeds attempt 2 after reset",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: null,
    toolNames: [],
    async runTask(input: StrategyRunInput): Promise<StrategyRunOutput> {
      const stats = createEmptyStats();
      stats.turns = 1;
      if (input.attempt === 1) {
        await writeFile(
          join(input.worktree.workDir, "STRAY_ATTEMPT1.txt"),
          "bad",
          "utf8",
        );
      } else {
        await expectRejects(
          () => stat(join(input.worktree.workDir, "STRAY_ATTEMPT1.txt")),
          {
            code: "ENOENT",
          },
        );
        await materializeFiles(input.worktree.workDir, solutionFiles);
      }
      return { modelId: "mock-model", stats, apiCostUsd: 0 };
    },
  };
}

async function testTurnsAndTokensBudgets(
  manifest: CorpusManifest,
  entry: ManifestTaskEntry,
): Promise<void> {
  const turnsRec = await executeTaskRun({
    entry,
    strategy: makeLoopingStrategy(),
    corpusManifest: manifest,
    budgets: { ...BASE_BUDGETS, maxTurns: 2 },
    sampling: SAMPLING,
  });
  expectEqual(turnsRec.verifiedPass, false);
  expectEqual(turnsRec.turns, 2);
  expectEqual(turnsRec.budgetExceeded, "maxTurns");
  expectEqual(turnsRec.failureClass, "budget_turns_exceeded");
  expectEqual(turnsRec.ambiguousEditErrors, 1);
  expectEqual(turnsRec.invalidEdits, 1);
  expectEqual(turnsRec.editFailures, 2);
  const tokenHog = createOpenAiCompatibleToolLoopStrategy({
    id: "mock-token-hog",
    adapterId: "mock-v1",
    description: "Exceeds maxTotalTokens on turn 1",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: "mock://local",
    systemPrompt: "mock",
    tools: getToolDefinitions("cloving-search-replace"),
    callModel: () =>
      Promise.resolve({
        usage: { prompt_tokens: 400, completion_tokens: 250 },
        choices: [{ message: { content: "done" } }],
      }),
  });
  const tokRec = await executeTaskRun({
    entry,
    strategy: tokenHog,
    corpusManifest: manifest,
    budgets: { ...BASE_BUDGETS, maxTotalTokens: 500 },
    sampling: SAMPLING,
  });
  expectEqual(tokRec.verifiedPass, false);
  expectEqual(tokRec.budgetExceeded, "maxTotalTokens");
  expectEqual(tokRec.failureClass, "budget_tokens_exceeded");
  expectEqual(tokRec.totalTokens, 650);
}

export async function testBudgetEnforcement(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { solutionFiles } = await loadTaskAndSolution(entry);
  await testTurnsAndTokensBudgets(manifest, entry);
  const started = performance.now();
  const timeoutRec = await executeTaskRun({
    entry,
    strategy: makeHungStrategy(),
    corpusManifest: manifest,
    budgets: { ...BASE_BUDGETS, wallTimeoutMs: 250 },
    sampling: SAMPLING,
  });
  const elapsed = performance.now() - started;
  expectEqual(timeoutRec.verifiedPass, false);
  expectEqual(timeoutRec.budgetExceeded, "wallTimeoutMs");
  expectEqual(timeoutRec.failureClass, "budget_wall_time_exceeded");
  expectEqual(timeoutRec.turns, 1);
  expectEqual(timeoutRec.totalTokens, 100);
  expectOk(elapsed < 4_000, `Timeout took too long: ${String(elapsed)}ms`);
  const retryRec = await executeTaskRun({
    entry,
    strategy: makeRetryStrategy(solutionFiles),
    corpusManifest: manifest,
    budgets: { ...BASE_BUDGETS, maxAttempts: 2 },
    sampling: SAMPLING,
  });
  expectEqual(retryRec.verifiedPass, true);
  expectEqual(retryRec.attempts, 2);
}

async function runIsolationProbes(
  wt: WorktreeHandle,
  probe: {
    readonly canaryKeys: readonly string[];
    readonly sandbox: SandboxState;
  },
): Promise<void> {
  const envProbe = await runIsolatedCommand({
    file: process.execPath,
    args: [
      "-e",
      `console.log(JSON.stringify({ home: process.env.HOME, leaked: ${JSON.stringify(probe.canaryKeys)}.filter(k => process.env[k] !== undefined) }))`,
    ],
    cwd: wt.workDir,
    isolatedHomeDir: wt.isolatedHomeDir,
    networkSandbox: probe.sandbox,
    timeoutMs: 10_000,
  });
  expectEqual(envProbe.ok, true);
  const parsedEnv = parseJsonText(envProbe.stdout.trim());
  expectOk(isRecord(parsedEnv), "expected JSON env probe output");
  if (isRecord(parsedEnv)) {
    expectEqual(parsedEnv["home"], wt.isolatedHomeDir);
    expectDeepEqual(parsedEnv["leaked"], []);
  }
  if (process.platform === "darwin") expectEqual(probe.sandbox.enforced, true);
  if (!probe.sandbox.enforced) return;
  const netProbe = await runIsolatedCommand({
    file: process.execPath,
    args: [
      "-e",
      `fetch("http://1.1.1.1:80").then(() => { console.log("CONNECTED"); process.exit(2); }).catch((e) => { console.log("BLOCKED:" + (e.cause?.code || e.message)); process.exit(0); })`,
    ],
    cwd: wt.workDir,
    isolatedHomeDir: wt.isolatedHomeDir,
    networkSandbox: probe.sandbox,
    timeoutMs: 10_000,
  });
  expectEqual(netProbe.networkBlocked, true);
  expectEqual(netProbe.ok, true);
  expectMatch(netProbe.stdout, /^BLOCKED:/);
}

export async function testCredentialAndNetworkIsolation(
  manifest: CorpusManifest,
): Promise<void> {
  const canaries: Record<string, string> = {
    AWS_SECRET_ACCESS_KEY: "canary-aws-secret-12345",
    GITHUB_TOKEN: "ghp_canarygithubtoken12345",
    GH_TOKEN: "gho_canaryghtoken12345",
    ANTHROPIC_API_KEY: "sk-ant-canary12345",
    OPENAI_API_KEY: "sk-openai-canary12345",
    USEBEADS_API_KEY: "ub_canary12345",
    OMLX_API_KEY: "omlx_canary12345",
    CUSTOM_BENCH_SECRET: "super_secret_canary_999",
  };
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(canaries)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "iso-test",
  });
  try {
    const sanitized = buildSanitizedEnv(wt.isolatedHomeDir);
    for (const key of Object.keys(canaries)) {
      expectEqual(sanitized[key], undefined);
    }
    expectEqual(sanitized["HOME"], wt.isolatedHomeDir);
    const sandbox = await detectNetworkSandbox({ forceRefresh: true });
    await runIsolationProbes(wt, {
      canaryKeys: Object.keys(canaries),
      sandbox,
    });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
    await wt.cleanup();
  }
}
