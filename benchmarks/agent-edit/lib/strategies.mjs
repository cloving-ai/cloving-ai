import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { executeToolCall, getToolDefinitions } from "./worker-edit.mjs";

const execFileAsync = promisify(execFile);

export function createEmptyStats() {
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

export function totalTokensFromStats(stats) {
  return (
    (stats.inputTokens ?? 0) +
    (stats.cachedInputTokens ?? 0) +
    (stats.cacheCreationTokens ?? 0) +
    (stats.outputTokens ?? 0)
  );
}

export function renderTaskPrompt(task, promptTemplates) {
  return promptTemplates.taskUserTemplate
    .replace("{{id}}", task.id)
    .replace("{{prompt}}", task.prompt)
    .replace("{{testCommand}}", task.testCommand);
}

async function callOpenAiChat({
  endpoint,
  apiKey,
  model,
  messages,
  tools,
  maxTokens,
  sampling,
  signal,
}) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const payload = {
    model,
    temperature: sampling.temperature,
    max_tokens: maxTokens,
    messages,
    tools,
    tool_choice: "auto",
  };
  if (typeof sampling.seed === "number" && Number.isFinite(sampling.seed)) {
    payload.seed = sampling.seed;
  }
  if (typeof sampling.topP === "number" && Number.isFinite(sampling.topP) && sampling.topP !== 1) {
    payload.top_p = sampling.topP;
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`provider-http-${resp.status}: ${body.slice(0, 300)}`);
  }
  return resp.json();
}

/**
 * Reusable OpenAI-compatible tool-loop strategy factory.
 * Downstream arms (e.g., SimRef in z32.5 or consultant/escalation in z32.8)
 * can build directly on this without duplicating retry, token accounting,
 * or budget enforcement logic.
 */
export function createOpenAiCompatibleToolLoopStrategy({
  id,
  adapterId = "omlx-tool-loop-v1",
  description,
  provider = "omlx-local",
  defaultModelId,
  defaultEndpoint,
  systemPrompt,
  tools,
  editToolNames = ["edit_file", "multi_edit", "write_file"],
  executeTool = executeToolCall,
  callModel = callOpenAiChat,
  apiCostCalculator = () => 0,
}) {
  const editToolSet = new Set(editToolNames);

  return {
    id,
    adapterId,
    description,
    provider,
    defaultModelId,
    defaultEndpoint,
    toolNames: tools.map((t) => t.function?.name).filter(Boolean),
    async runTask({
      task,
      worktree,
      budgets,
      sampling,
      promptTemplates,
      modelId,
      endpoint,
      credentials,
      networkSandbox,
      signal,
      liveStats = null,
    }) {
      const resolvedModel = modelId ?? defaultModelId;
      const resolvedEndpoint = endpoint ?? defaultEndpoint;
      const stats = liveStats ?? createEmptyStats();
      const deadline = Date.now() + budgets.wallTimeoutMs;

      const messages = [
        { role: "system", content: systemPrompt },
        { role: "user", content: renderTaskPrompt(task, promptTemplates) },
      ];

      for (let turn = 0; turn < budgets.maxTurns; turn++) {
        if (signal?.aborted) {
          stats.budgetExceeded = stats.budgetExceeded ?? "wallTimeoutMs";
          stats.error = stats.error ?? "budget:wall-time-exceeded";
          break;
        }
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 250) {
          stats.budgetExceeded = "wallTimeoutMs";
          stats.error = "budget:wall-time-exceeded";
          break;
        }
        if (budgets.maxTotalTokens > 0 && totalTokensFromStats(stats) >= budgets.maxTotalTokens) {
          stats.budgetExceeded = "maxTotalTokens";
          stats.error = `budget:max-total-tokens-exceeded:${totalTokensFromStats(stats)}>=${budgets.maxTotalTokens}`;
          break;
        }

        stats.turns += 1;

        let data = null;
        for (let attempt = 0; attempt < 5; attempt++) {
          const turnRemaining = deadline - Date.now();
          if (turnRemaining <= 250 || signal?.aborted) {
            stats.budgetExceeded = "wallTimeoutMs";
            stats.error = "budget:wall-time-exceeded";
            break;
          }
          const controller = new AbortController();
          const onParentAbort = () => controller.abort();
          if (signal) signal.addEventListener("abort", onParentAbort, { once: true });
          const timer = setTimeout(() => controller.abort(), Math.min(turnRemaining, Math.max(90_000, budgets.wallTimeoutMs)));
          try {
            const res = await callModel({
              endpoint: resolvedEndpoint,
              apiKey: credentials?.omlxApiKey ?? "",
              model: resolvedModel,
              messages,
              tools,
              maxTokens: budgets.maxTokensPerTurn,
              sampling,
              signal: controller.signal,
            });
            clearTimeout(timer);
            if (signal) signal.removeEventListener("abort", onParentAbort);
            if (!res?.choices?.[0]?.message) {
              throw new Error(`empty-choice: ${JSON.stringify(res).slice(0, 240)}`);
            }
            data = res;
            break;
          } catch (err) {
            clearTimeout(timer);
            if (signal) signal.removeEventListener("abort", onParentAbort);
            if (signal?.aborted || Date.now() >= deadline) {
              stats.budgetExceeded = "wallTimeoutMs";
              stats.error = "budget:wall-time-exceeded";
              break;
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            if (attempt === 4) {
              stats.error = errMsg;
            } else {
              stats.apiRetries += 1;
              const waitMs = /memory guard|empty-choice/i.test(errMsg)
                ? 4000 * (attempt + 1)
                : 1500 * (attempt + 1);
              if (Date.now() + waitMs >= deadline) {
                stats.budgetExceeded = "wallTimeoutMs";
                stats.error = "budget:wall-time-exceeded";
                break;
              }
              await new Promise((r) => setTimeout(r, waitMs));
            }
          }
        }
        if (!data) break;

        const usage = data.usage ?? {};
        const promptTotal = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
        const cached = Number(usage.prompt_tokens_details?.cached_tokens ?? 0);
        const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
        const reasoning = Number(usage.completion_tokens_details?.reasoning_tokens ?? 0);
        stats.inputTokens += Math.max(0, promptTotal - cached);
        stats.cachedInputTokens += cached;
        stats.outputTokens += completion;
        stats.reasoningTokens += reasoning;

        if (budgets.maxTotalTokens > 0 && totalTokensFromStats(stats) > budgets.maxTotalTokens) {
          stats.budgetExceeded = "maxTotalTokens";
          stats.error = `budget:max-total-tokens-exceeded:${totalTokensFromStats(stats)}>${budgets.maxTotalTokens}`;
          break;
        }

        const msg = data.choices?.[0]?.message;
        if (!msg) {
          stats.error = "empty-choice";
          break;
        }
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        messages.push({
          role: "assistant",
          content: msg.content ?? "",
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });

        if (toolCalls.length === 0) {
          break;
        }

        for (const tc of toolCalls) {
          if (signal?.aborted || Date.now() >= deadline) {
            stats.budgetExceeded = "wallTimeoutMs";
            stats.error = "budget:wall-time-exceeded";
            break;
          }
          const fnName = tc.function?.name ?? "";
          let parsedArgs = {};
          let parseErr = null;
          try {
            parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch (e) {
            parseErr = `Error: invalid JSON tool arguments: ${e.message}`;
          }

          let resultText;
          if (parseErr) {
            if (editToolSet.has(fnName)) {
              stats.editAttempts += 1;
              stats.editFailures += 1;
              stats.invalidEdits += 1;
            }
            resultText = parseErr;
          } else {
            const res = await executeTool({
              name: fnName,
              args: parsedArgs,
              workspaceDir: worktree.workDir,
              isolatedHomeDir: worktree.isolatedHomeDir,
              networkSandbox,
              testCommand: task.testCommand,
              testTimeoutMs: Math.min(budgets.testTimeoutMs, Math.max(500, deadline - Date.now())),
              stats,
              signal,
            });
            resultText = res.output;
          }
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: resultText,
          });
        }

        if (stats.budgetExceeded) break;

        // If we hit maxTurns with pending tool calls still active, mark maxTurns exceeded.
        if (turn === budgets.maxTurns - 1 && toolCalls.length > 0) {
          stats.budgetExceeded = "maxTurns";
          stats.error = `budget:max-turns-exceeded:${budgets.maxTurns}`;
        }
      }

      const apiCostUsd = apiCostCalculator(stats, resolvedModel);
      return {
        modelId: resolvedModel,
        stats,
        apiCostUsd,
      };
    },
  };
}

function createFrontierClaudeStrategy(corpusManifest) {
  const cfg = corpusManifest.baselines["frontier-claude"];
  return {
    id: "frontier-claude",
    adapterId: "anthropic-claude-cli-v1",
    description: cfg.description,
    provider: cfg.provider,
    defaultModelId: cfg.modelId,
    defaultEndpoint: "claude-cli",
    toolNames: ["Read", "Edit", "Write", "Bash"],
    async runTask({ task, worktree, budgets, promptTemplates, modelId, signal }) {
      const resolvedModel = modelId ?? cfg.modelId;
      const args = [
        "-p",
        "--safe-mode",
        "--model",
        resolvedModel,
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--tools",
        "Read,Edit,Write,Bash",
        "--allowedTools",
        "Read,Edit,Write,Bash",
        "--permission-mode",
        "acceptEdits",
        "--effort",
        "low",
        "--max-budget-usd",
        String(budgets.maxBudgetUsd ?? corpusManifest.limits.frontierMaxBudgetUsdPerTask),
        renderTaskPrompt(task, promptTemplates),
      ];

      const stats = createEmptyStats();
      let finalModel = resolvedModel;
      let apiCostUsd = 0;

      try {
        const { stdout } = await execFileAsync("claude", args, {
          cwd: worktree.workDir,
          timeout: budgets.wallTimeoutMs,
          maxBuffer: 8 * 1024 * 1024,
          signal,
          killSignal: "SIGKILL",
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        });
        const toolUseById = new Map();
        let finalResult = null;

        for (const line of stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let ev;
          try {
            ev = JSON.parse(trimmed);
          } catch {
            continue;
          }
          if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
            for (const block of ev.message.content) {
              if (block?.type === "tool_use" && typeof block.id === "string") {
                toolUseById.set(block.id, block.name);
                if (block.name === "Edit" || block.name === "Write" || block.name === "MultiEdit") {
                  stats.editAttempts += 1;
                } else if (block.name === "Bash") {
                  stats.testRuns += 1;
                }
              }
            }
          } else if (ev.type === "user" && Array.isArray(ev.message?.content)) {
            for (const block of ev.message.content) {
              if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
                const toolName = toolUseById.get(block.tool_use_id);
                if (toolName === "Edit" || toolName === "Write" || toolName === "MultiEdit") {
                  if (block.is_error) {
                    stats.editFailures += 1;
                    const txt =
                      typeof block.content === "string"
                        ? block.content
                        : JSON.stringify(block.content ?? "");
                    if (/not found|multiple|ambiguous|unique/i.test(txt)) {
                      stats.ambiguousEditErrors += 1;
                    } else {
                      stats.invalidEdits += 1;
                    }
                  } else {
                    stats.editSuccesses += 1;
                  }
                }
              }
            }
          } else if (ev.type === "result") {
            finalResult = ev;
          }
        }

        if (!finalResult) {
          stats.error = "missing-claude-result-event";
        } else {
          stats.turns = Number(finalResult.num_turns ?? 0);
          const u = finalResult.usage ?? {};
          stats.inputTokens = Number(u.input_tokens ?? 0);
          stats.cachedInputTokens = Number(u.cache_read_input_tokens ?? 0);
          stats.cacheCreationTokens = Number(u.cache_creation_input_tokens ?? 0);
          stats.outputTokens = Number(u.output_tokens ?? 0);
          stats.reasoningTokens = Number(u.output_tokens_details?.thinking_tokens ?? 0);
          apiCostUsd = Number(finalResult.total_cost_usd ?? 0);
          if (finalResult.modelUsage && typeof finalResult.modelUsage === "object") {
            const firstKey = Object.keys(finalResult.modelUsage)[0];
            if (firstKey) {
              finalModel = finalResult.modelUsage[firstKey]?.canonicalModel ?? firstKey;
            }
          }
          if (finalResult.is_error) {
            stats.error = String(finalResult.result ?? finalResult.subtype ?? "claude-error").slice(
              0,
              300,
            );
          }
        }
      } catch (err) {
        const timedOut =
          Boolean(err?.killed && err?.signal === "SIGKILL") || err?.name === "AbortError";
        if (timedOut) {
          stats.budgetExceeded = "wallTimeoutMs";
          stats.error = "budget:wall-time-exceeded";
        } else {
          stats.error = String(err.stderr || err.message || "claude-exec-failed").slice(0, 400);
        }
      }

      return {
        modelId: finalModel,
        stats,
        apiCostUsd,
      };
    },
  };
}

function createNoopStrategy() {
  return {
    id: "noop",
    adapterId: "deterministic-noop-v1",
    description: "Zero-edit deterministic baseline strategy for harness verification.",
    provider: "deterministic",
    defaultModelId: "noop",
    defaultEndpoint: null,
    toolNames: [],
    async runTask() {
      const stats = createEmptyStats();
      stats.turns = 1;
      return { modelId: "noop", stats, apiCostUsd: 0 };
    },
  };
}

export function getBuiltinStrategies(corpusManifest) {
  const srCfg = corpusManifest.baselines["cloving-search-replace"];
  const wfCfg = corpusManifest.baselines["qwen-local-wholefile"];

  return {
    "cloving-search-replace": createOpenAiCompatibleToolLoopStrategy({
      id: "cloving-search-replace",
      adapterId: "cloving-worker-edit-v1",
      description: srCfg.description,
      provider: srCfg.provider,
      defaultModelId: srCfg.modelId,
      defaultEndpoint: srCfg.endpoint,
      systemPrompt: corpusManifest.promptTemplates.localSearchReplaceSystem,
      tools: getToolDefinitions("cloving-search-replace"),
    }),
    "qwen-local-wholefile": createOpenAiCompatibleToolLoopStrategy({
      id: "qwen-local-wholefile",
      adapterId: "wholefile-write-v1",
      description: wfCfg.description,
      provider: wfCfg.provider,
      defaultModelId: wfCfg.modelId,
      defaultEndpoint: wfCfg.endpoint,
      systemPrompt: corpusManifest.promptTemplates.localWholeFileSystem,
      tools: getToolDefinitions("qwen-local-wholefile"),
    }),
    "frontier-claude": createFrontierClaudeStrategy(corpusManifest),
    noop: createNoopStrategy(),
  };
}

/**
 * Loads a built-in strategy by armId OR dynamically imports a custom strategy module
 * (enabling downstream beads such as z32.5 SimRef and z32.8 consultant/routing arms
 * to plug in cleanly without modifying harness code).
 */
export async function resolveStrategy({ armId, strategyModulePath = null, corpusManifest, options = {} }) {
  if (strategyModulePath) {
    const absPath = resolve(strategyModulePath);
    const mod = await import(pathToFileURL(absPath).href);
    const factoryOrObj = mod.createStrategy ?? mod.default ?? mod.strategy;
    const strategy =
      typeof factoryOrObj === "function"
        ? await factoryOrObj({ corpusManifest, armId, options })
        : factoryOrObj;
    if (!strategy || typeof strategy.runTask !== "function") {
      throw new Error(`Invalid strategy module ${absPath}: must export runTask()`);
    }
    return {
      ...strategy,
      id: armId && armId !== "custom" ? armId : strategy.id ?? "custom",
      adapterId: strategy.adapterId ?? "custom-strategy-v1",
      modulePath: absPath,
    };
  }

  const builtins = getBuiltinStrategies(corpusManifest);
  if (!builtins[armId]) {
    throw new Error(
      `Unknown arm "${armId}". Built-in arms: ${Object.keys(builtins).join(", ")} (or pass --strategy-module <path>).`,
    );
  }
  return builtins[armId];
}

/**
 * Executes a strategy inside a hard budget envelope enforcing:
 * - maxAttempts (caps outer retry attempts; resets worktree cleanly between attempts)
 * - wallTimeoutMs (hard AbortController + Promise race deadline)
 * - maxTurns & maxTotalTokens (verified post-attempt as well as inside the loop)
 */
export async function runStrategyWithBudgets({
  strategy,
  task,
  worktree,
  budgets,
  sampling,
  promptTemplates,
  modelId,
  endpoint,
  credentials,
  networkSandbox,
  evaluateAttempt = null,
}) {
  const maxAttempts = Math.max(1, Number(budgets.maxAttempts) || 1);
  const overallDeadline = Date.now() + budgets.wallTimeoutMs;

  const aggregateStats = createEmptyStats();
  let lastModelId = modelId ?? strategy.defaultModelId;
  let totalApiCostUsd = 0;
  let extraMetadata = {};

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs <= 50) {
      aggregateStats.budgetExceeded = "wallTimeoutMs";
      aggregateStats.error = "budget:wall-time-exceeded";
      break;
    }

    if (attempt > 1) {
      await worktree.resetToBase();
    }

    aggregateStats.attempts = attempt;
    const controller = new AbortController();
    let timeoutHandle = null;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        reject(new Error("budget:wall-time-exceeded"));
      }, remainingMs);
    });

    const attemptLiveStats = createEmptyStats();
    let attemptRes = null;
    try {
      attemptRes = await Promise.race([
        strategy.runTask({
          task,
          worktree,
          budgets: { ...budgets, wallTimeoutMs: remainingMs },
          sampling,
          promptTemplates,
          modelId: lastModelId,
          endpoint: endpoint ?? strategy.defaultEndpoint ?? null,
          credentials,
          networkSandbox,
          attempt,
          signal: controller.signal,
          liveStats: attemptLiveStats,
        }),
        timeoutPromise,
      ]);
      clearTimeout(timeoutHandle);
    } catch (err) {
      clearTimeout(timeoutHandle);
      const msg = err instanceof Error ? err.message : String(err);
      // Preserve any live stats accumulated before timeout/abort
      aggregateStats.turns += Number(attemptLiveStats.turns ?? 0);
      aggregateStats.apiRetries += Number(attemptLiveStats.apiRetries ?? 0);
      aggregateStats.editAttempts += Number(attemptLiveStats.editAttempts ?? 0);
      aggregateStats.editSuccesses += Number(attemptLiveStats.editSuccesses ?? 0);
      aggregateStats.editFailures += Number(attemptLiveStats.editFailures ?? 0);
      aggregateStats.invalidEdits += Number(attemptLiveStats.invalidEdits ?? 0);
      aggregateStats.ambiguousEditErrors += Number(attemptLiveStats.ambiguousEditErrors ?? 0);
      aggregateStats.testRuns += Number(attemptLiveStats.testRuns ?? 0);
      aggregateStats.inputTokens += Number(attemptLiveStats.inputTokens ?? 0);
      aggregateStats.cachedInputTokens += Number(attemptLiveStats.cachedInputTokens ?? 0);
      aggregateStats.cacheCreationTokens += Number(attemptLiveStats.cacheCreationTokens ?? 0);
      aggregateStats.outputTokens += Number(attemptLiveStats.outputTokens ?? 0);
      aggregateStats.reasoningTokens += Number(attemptLiveStats.reasoningTokens ?? 0);
      if (msg === "budget:wall-time-exceeded" || controller.signal.aborted) {
        aggregateStats.budgetExceeded = "wallTimeoutMs";
        aggregateStats.error = "budget:wall-time-exceeded";
      } else {
        aggregateStats.error = msg;
      }
      break;
    }

    lastModelId = attemptRes?.modelId ?? lastModelId;
    totalApiCostUsd += Number(attemptRes?.apiCostUsd ?? 0);
    if (attemptRes?.metadata) {
      extraMetadata = { ...extraMetadata, ...attemptRes.metadata };
    }

    const s = attemptRes?.stats ?? createEmptyStats();
    aggregateStats.turns += Number(s.turns ?? 0);
    aggregateStats.apiRetries += Number(s.apiRetries ?? 0);
    aggregateStats.editAttempts += Number(s.editAttempts ?? 0);
    aggregateStats.editSuccesses += Number(s.editSuccesses ?? 0);
    aggregateStats.editFailures += Number(s.editFailures ?? 0);
    aggregateStats.invalidEdits += Number(s.invalidEdits ?? 0);
    aggregateStats.ambiguousEditErrors += Number(s.ambiguousEditErrors ?? 0);
    aggregateStats.testRuns += Number(s.testRuns ?? 0);
    aggregateStats.inputTokens += Number(s.inputTokens ?? 0);
    aggregateStats.cachedInputTokens += Number(s.cachedInputTokens ?? 0);
    aggregateStats.cacheCreationTokens += Number(s.cacheCreationTokens ?? 0);
    aggregateStats.outputTokens += Number(s.outputTokens ?? 0);
    aggregateStats.reasoningTokens += Number(s.reasoningTokens ?? 0);
    aggregateStats.budgetExceeded = s.budgetExceeded ?? aggregateStats.budgetExceeded;
    aggregateStats.error = s.error ?? aggregateStats.error;

    if (
      !aggregateStats.budgetExceeded &&
      budgets.maxTotalTokens > 0 &&
      totalTokensFromStats(aggregateStats) > budgets.maxTotalTokens
    ) {
      aggregateStats.budgetExceeded = "maxTotalTokens";
      aggregateStats.error = `budget:max-total-tokens-exceeded:${totalTokensFromStats(aggregateStats)}>${budgets.maxTotalTokens}`;
    }
    if (!aggregateStats.budgetExceeded && aggregateStats.turns > budgets.maxTurns * maxAttempts) {
      aggregateStats.budgetExceeded = "maxTurns";
      aggregateStats.error = `budget:max-turns-exceeded:${aggregateStats.turns}`;
    }

    if (aggregateStats.budgetExceeded) break;

    if (evaluateAttempt && attempt < maxAttempts) {
      const check = await evaluateAttempt();
      if (check?.verifiedPass) break;
      // Clear non-fatal error before next attempt
      aggregateStats.error = null;
    } else {
      break;
    }
  }

  return {
    modelId: lastModelId,
    stats: aggregateStats,
    apiCostUsd: Number(totalApiCostUsd.toFixed(6)),
    metadata: extraMetadata,
  };
}
