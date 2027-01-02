import { isRecord, parseJsonText } from "./json-decode.ts";
import {
  callModelWithRetries,
  callOpenAiChat,
  extractFirstChoice,
  recordUsage,
  type ChatMessage,
  type ChatToolCall,
  type ModelCallInput,
} from "./strategy-openai-http.ts";
import type {
  BenchmarkStrategy,
  PromptTemplates,
  StrategyRunInput,
  StrategyRunOutput,
  StrategyStats,
  TaskDefinition,
} from "./types.ts";
import {
  executeToolCall,
  type ExecuteToolOptions,
  type ToolDefinition,
} from "./worker-edit.ts";

export type { ChatMessage, ChatToolCall, ModelCallInput };

export interface OpenAiStrategyOptions {
  readonly id: string;
  readonly adapterId?: string;
  readonly description: string;
  readonly provider?: string;
  readonly defaultModelId: string;
  readonly defaultEndpoint: string;
  readonly systemPrompt: string;
  readonly tools: readonly ToolDefinition[];
  readonly editToolNames?: readonly string[];
  readonly executeTool?: (
    options: ExecuteToolOptions,
  ) => Promise<{ readonly ok: boolean; readonly output: string }>;
  readonly callModel?: (input: ModelCallInput) => Promise<unknown>;
  readonly apiCostCalculator?: (
    stats: StrategyStats,
    modelId: string,
  ) => number;
}

export function createEmptyStats(): StrategyStats {
  return {
    attempts: 0,
    turns: 0,
    apiRetries: 0,
    editAttempts: 0,
    editSuccesses: 0,
    editFailures: 0,
    invalidEdits: 0,
    ambiguousEditErrors: 0,
    testRuns: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    budgetExceeded: null,
    error: null,
  };
}

export function totalTokensFromStats(stats: StrategyStats): number {
  return (
    stats.inputTokens +
    stats.cachedInputTokens +
    stats.cacheCreationTokens +
    stats.outputTokens
  );
}

export function renderTaskPrompt(
  task: TaskDefinition,
  promptTemplates: PromptTemplates,
): string {
  return promptTemplates.taskUserTemplate
    .replace("{{id}}", task.id)
    .replace("{{prompt}}", task.prompt)
    .replace("{{testCommand}}", task.testCommand);
}

interface ToolBatchContext {
  readonly messages: ChatMessage[];
  readonly input: StrategyRunInput;
  readonly stats: StrategyStats;
  readonly deadline: number;
  readonly editToolSet: ReadonlySet<string>;
  readonly executeTool: (
    options: ExecuteToolOptions,
  ) => Promise<{ readonly ok: boolean; readonly output: string }>;
}

function parseToolArgs(rawArgs: string): {
  readonly args: Record<string, unknown>;
  readonly error: string | null;
} {
  try {
    const parsed = rawArgs ? parseJsonText(rawArgs) : {};
    return { args: isRecord(parsed) ? parsed : {}, error: null };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { args: {}, error: `Error: invalid JSON tool arguments: ${msg}` };
  }
}

function recordInvalidEditArg(fnName: string, context: ToolBatchContext): void {
  if (!context.editToolSet.has(fnName)) return;
  context.stats.editAttempts += 1;
  context.stats.editFailures += 1;
  context.stats.invalidEdits += 1;
}

async function runSingleToolCall(
  tc: ChatToolCall,
  context: ToolBatchContext,
): Promise<string> {
  const parsed = parseToolArgs(tc.function.arguments);
  if (parsed.error) {
    recordInvalidEditArg(tc.function.name, context);
    return parsed.error;
  }
  const res = await context.executeTool({
    name: tc.function.name,
    args: parsed.args,
    workspaceDir: context.input.worktree.workDir,
    isolatedHomeDir: context.input.worktree.isolatedHomeDir,
    workDirIdentity: context.input.worktree.workDirIdentity,
    isolatedHomeIdentity: context.input.worktree.isolatedHomeIdentity,
    networkSandbox: context.input.networkSandbox,
    testCommand: context.input.task.testCommand,
    testTimeoutMs: Math.min(
      context.input.budgets.testTimeoutMs,
      Math.max(500, context.deadline - Date.now()),
    ),
    stats: context.stats,
    ...(context.input.signal === undefined
      ? {}
      : { signal: context.input.signal }),
  });
  return res.output;
}

async function runToolBatch(
  toolCalls: readonly ChatToolCall[],
  context: ToolBatchContext,
): Promise<void> {
  for (const tc of toolCalls) {
    if (context.input.signal?.aborted || Date.now() >= context.deadline) {
      context.stats.budgetExceeded = "wallTimeoutMs";
      context.stats.error = "budget:wall-time-exceeded";
      return;
    }
    const content = await runSingleToolCall(tc, context);
    context.messages.push({ role: "tool", tool_call_id: tc.id, content });
  }
}

function checkPreTurnBudget(
  stats: StrategyStats,
  context: {
    readonly signal: AbortSignal | undefined;
    readonly deadline: number;
    readonly maxTotalTokens: number;
  },
): boolean {
  if (context.signal?.aborted || context.deadline - Date.now() <= 250) {
    stats.budgetExceeded = stats.budgetExceeded ?? "wallTimeoutMs";
    stats.error = stats.error ?? "budget:wall-time-exceeded";
    return false;
  }
  const tokens = totalTokensFromStats(stats);
  if (context.maxTotalTokens > 0 && tokens >= context.maxTotalTokens) {
    stats.budgetExceeded = "maxTotalTokens";
    stats.error = `budget:max-total-tokens-exceeded:${String(tokens)}>=${String(context.maxTotalTokens)}`;
    return false;
  }
  return true;
}

interface TurnLoopRuntime {
  readonly options: OpenAiStrategyOptions;
  readonly editToolSet: ReadonlySet<string>;
  readonly executeTool: (
    options: ExecuteToolOptions,
  ) => Promise<{ readonly ok: boolean; readonly output: string }>;
  readonly callModel: (input: ModelCallInput) => Promise<unknown>;
  readonly apiCostCalculator: (stats: StrategyStats, modelId: string) => number;
}

interface TurnState {
  readonly input: StrategyRunInput;
  readonly runtime: TurnLoopRuntime;
  readonly messages: ChatMessage[];
  readonly stats: StrategyStats;
  readonly deadline: number;
  readonly model: string;
  readonly endpoint: string;
}

async function finishTurnWithChoice(
  state: TurnState,
  turnData: { readonly turn: number; readonly data: unknown },
): Promise<"continue" | "stop"> {
  const { input, runtime, messages, stats, deadline } = state;
  recordUsage(stats, turnData.data);
  const tokens = totalTokensFromStats(stats);
  if (
    input.budgets.maxTotalTokens > 0 &&
    tokens > input.budgets.maxTotalTokens
  ) {
    stats.budgetExceeded = "maxTotalTokens";
    stats.error = `budget:max-total-tokens-exceeded:${String(tokens)}>${String(input.budgets.maxTotalTokens)}`;
    return "stop";
  }
  const choice = extractFirstChoice(turnData.data);
  if (!choice) {
    stats.error = "empty-choice";
    return "stop";
  }
  messages.push({
    role: "assistant",
    content: choice.content,
    ...(choice.toolCalls.length > 0 ? { tool_calls: choice.toolCalls } : {}),
  });
  if (choice.toolCalls.length === 0) return "stop";
  await runToolBatch(choice.toolCalls, {
    messages,
    input,
    stats,
    deadline,
    editToolSet: runtime.editToolSet,
    executeTool: runtime.executeTool,
  });
  if (stats.budgetExceeded) return "stop";
  if (turnData.turn === input.budgets.maxTurns - 1) {
    stats.budgetExceeded = "maxTurns";
    stats.error = `budget:max-turns-exceeded:${String(input.budgets.maxTurns)}`;
  }
  return "continue";
}

async function runSingleTurn(
  turn: number,
  state: TurnState,
): Promise<"continue" | "stop"> {
  const { input, runtime, messages, stats, deadline } = state;
  const ok = checkPreTurnBudget(stats, {
    signal: input.signal,
    deadline,
    maxTotalTokens: input.budgets.maxTotalTokens,
  });
  if (!ok) return "stop";
  stats.turns += 1;
  const data = await callModelWithRetries(
    {
      endpoint: state.endpoint,
      apiKey: input.credentials.omlxApiKey ?? "",
      model: state.model,
      messages,
      tools: runtime.options.tools,
      maxTokens: input.budgets.maxTokensPerTurn,
      sampling: input.sampling,
    },
    {
      callModel: runtime.callModel,
      deadline,
      wallTimeoutMs: input.budgets.wallTimeoutMs,
      signal: input.signal,
      stats,
    },
  );
  if (!data) return "stop";
  return finishTurnWithChoice(state, { turn, data });
}

async function runToolLoop(
  input: StrategyRunInput,
  runtime: TurnLoopRuntime,
): Promise<StrategyRunOutput> {
  const model = input.modelId || runtime.options.defaultModelId;
  const endpoint = input.endpoint ?? runtime.options.defaultEndpoint;
  const stats = input.liveStats ?? createEmptyStats();
  const deadline = Date.now() + input.budgets.wallTimeoutMs;
  const messages: ChatMessage[] = [
    { role: "system", content: runtime.options.systemPrompt },
    {
      role: "user",
      content: renderTaskPrompt(input.task, input.promptTemplates),
    },
  ];
  for (let turn = 0; turn < input.budgets.maxTurns; turn++) {
    const decision = await runSingleTurn(turn, {
      input,
      runtime,
      messages,
      stats,
      deadline,
      model,
      endpoint,
    });
    if (decision === "stop") break;
  }
  return {
    modelId: model,
    stats,
    apiCostUsd: runtime.apiCostCalculator(stats, model),
  };
}

export function createOpenAiCompatibleToolLoopStrategy(
  options: OpenAiStrategyOptions,
): BenchmarkStrategy {
  const runtime: TurnLoopRuntime = {
    options,
    editToolSet: new Set(
      options.editToolNames ?? ["edit_file", "multi_edit", "write_file"],
    ),
    executeTool: options.executeTool ?? executeToolCall,
    callModel: options.callModel ?? callOpenAiChat,
    apiCostCalculator: options.apiCostCalculator ?? ((): number => 0),
  };
  return {
    id: options.id,
    adapterId: options.adapterId ?? "omlx-tool-loop-v1",
    description: options.description,
    provider: options.provider ?? "omlx-local",
    defaultModelId: options.defaultModelId,
    defaultEndpoint: options.defaultEndpoint,
    toolNames: options.tools.map((tool) => tool.function.name),
    runTask: (input: StrategyRunInput): Promise<StrategyRunOutput> =>
      runToolLoop(input, runtime),
  };
}
