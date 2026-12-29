#!/usr/bin/env node
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { evaluateWorkspace } from "./lib/evaluator.mjs";
import { executeToolCall, getToolDefinitions } from "./lib/worker-edit.mjs";

const execFileAsync = promisify(execFile);
const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(BENCH_ROOT, "manifest.json"), "utf8"));

const OMLX_SETTINGS_PATH = "/Users/lucas/.omlx/settings.json";

async function loadOmlxApiKey() {
  try {
    const raw = await readFile(OMLX_SETTINGS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return typeof parsed?.auth?.api_key === "string" ? parsed.auth.api_key : "";
  } catch {
    return "";
  }
}

function renderTaskPrompt(task) {
  return manifest.promptTemplates.taskUserTemplate
    .replace("{{id}}", task.id)
    .replace("{{prompt}}", task.prompt)
    .replace("{{testCommand}}", task.testCommand);
}

function parseArgs(argv) {
  const opts = {
    arm: "all",
    split: "all",
    task: null,
    concurrency: 2,
    resume: false,
    retryErrors: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--arm") opts.arm = argv[++i];
    else if (a === "--split") opts.split = argv[++i];
    else if (a === "--task") opts.task = argv[++i];
    else if (a === "--concurrency") opts.concurrency = Math.max(1, Number(argv[++i]) || 2);
    else if (a === "--resume") opts.resume = true;
    else if (a === "--retry-errors") opts.retryErrors = true;
  }
  return opts;
}

async function callOmlx({ apiKey, model, messages, tools, maxTokens, signal }) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const resp = await fetch(manifest.baselines["cloving-search-replace"].endpoint, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: maxTokens,
      messages,
      tools,
      tool_choice: "auto",
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`omlx-http-${resp.status}: ${body.slice(0, 300)}`);
  }
  return resp.json();
}

async function runLocalQwenArm({ arm, task, workDir, apiKey }) {
  const cfg = manifest.baselines[arm];
  const systemPrompt =
    arm === "cloving-search-replace"
      ? manifest.promptTemplates.localSearchReplaceSystem
      : manifest.promptTemplates.localWholeFileSystem;
  const tools = getToolDefinitions(arm);
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: renderTaskPrompt(task) },
  ];

  const stats = {
    turns: 0,
    apiRetries: 0,
    editAttempts: 0,
    editSuccesses: 0,
    editFailures: 0,
    ambiguousEditErrors: 0,
    testRuns: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    error: null,
  };

  const deadline = Date.now() + manifest.limits.taskWallTimeLimitMs;
  const maxTurns = manifest.limits.localMaxTurns;

  for (let turn = 0; turn < maxTurns; turn++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 1000) {
      stats.error = "wall-time-limit-exceeded";
      break;
    }
    stats.turns += 1;

    let data = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(remainingMs, 90_000));
      try {
        const res = await callOmlx({
          apiKey,
          model: cfg.modelId,
          messages,
          tools,
          maxTokens: manifest.limits.localMaxTokensPerTurn,
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res?.choices?.[0]?.message) {
          throw new Error(`empty-choice: ${JSON.stringify(res).slice(0, 240)}`);
        }
        data = res;
        break;
      } catch (err) {
        clearTimeout(timer);
        const errMsg = err instanceof Error ? err.message : String(err);
        if (attempt === 4) {
          stats.error = errMsg;
        } else {
          stats.apiRetries += 1;
          const waitMs = /memory guard|empty-choice/i.test(errMsg)
            ? 4000 * (attempt + 1)
            : 1500 * (attempt + 1);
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
        if (["edit_file", "multi_edit", "write_file"].includes(fnName)) {
          stats.editAttempts += 1;
          stats.editFailures += 1;
        }
        resultText = parseErr;
      } else {
        const res = await executeToolCall({
          name: fnName,
          args: parsedArgs,
          workspaceDir: workDir,
          testCommand: task.testCommand,
          stats,
        });
        resultText = res.output;
      }
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: resultText,
      });
    }
  }

  return {
    modelId: cfg.modelId,
    stats,
    apiCostUsd: 0.0,
  };
}

async function runFrontierClaudeArm({ task, workDir }) {
  const cfg = manifest.baselines["frontier-claude"];
  const args = [
    "-p",
    "--safe-mode",
    "--model",
    cfg.modelId,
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
    String(manifest.limits.frontierMaxBudgetUsdPerTask),
    renderTaskPrompt(task),
  ];

  const stats = {
    turns: 0,
    apiRetries: 0,
    editAttempts: 0,
    editSuccesses: 0,
    editFailures: 0,
    ambiguousEditErrors: 0,
    testRuns: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    error: null,
  };
  let resolvedModel = cfg.modelId;
  let apiCostUsd = 0.0;

  try {
    const { stdout } = await execFileAsync("claude", args, {
      cwd: workDir,
      timeout: manifest.limits.taskWallTimeLimitMs,
      maxBuffer: 8 * 1024 * 1024,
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
                const txt = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
                if (/not found|multiple|ambiguous|unique/i.test(txt)) {
                  stats.ambiguousEditErrors += 1;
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
          resolvedModel = finalResult.modelUsage[firstKey]?.canonicalModel ?? firstKey;
        }
      }
      if (finalResult.is_error) {
        stats.error = String(finalResult.result ?? finalResult.subtype ?? "claude-error").slice(0, 300);
      }
    }
  } catch (err) {
    stats.error = String(err.stderr || err.message || "claude-exec-failed").slice(0, 400);
  }

  return {
    modelId: resolvedModel,
    stats,
    apiCostUsd,
  };
}

async function runSingleTask({ arm, entry, apiKey }) {
  const taskDir = join(BENCH_ROOT, entry.corpusDir);
  const baseDir = join(taskDir, "workspace");
  const task = JSON.parse(await readFile(join(taskDir, "task.json"), "utf8"));
  const tmpWork = await mkdtemp(join(tmpdir(), `cloving-bench-${arm}-${entry.id}-`));

  try {
    await cp(baseDir, tmpWork, { recursive: true });
    const started = performance.now();
    const runResult =
      arm === "frontier-claude"
        ? await runFrontierClaudeArm({ task, workDir: tmpWork })
        : await runLocalQwenArm({ arm, task, workDir: tmpWork, apiKey });
    const wallTimeMs = Math.round(performance.now() - started);

    const evalRes = await evaluateWorkspace({ task, baseDir, candidateDir: tmpWork });
    const s = runResult.stats;
    const totalTokens = s.inputTokens + s.cachedInputTokens + s.cacheCreationTokens + s.outputTokens;
    const totalRetries = (s.editFailures ?? 0) + (s.apiRetries ?? 0);
    const localHrRate =
      manifest.pricingAssumptions.models["Qwen4-35B-A3B-oQ4e-mtp"].localComputeAmortizedUsdPerHour;
    const amortizedComputeUsd =
      arm === "frontier-claude"
        ? runResult.apiCostUsd
        : Number(((wallTimeMs / 3_600_000) * localHrRate).toFixed(6));

    return {
      taskId: entry.id,
      split: entry.split,
      category: entry.category,
      language: entry.language,
      arm,
      modelId: runResult.modelId,
      timestamp: new Date().toISOString(),
      verifiedPass: evalRes.verifiedPass,
      testsOk: evalRes.testsOk,
      scopeOk: evalRes.scopeOk,
      testIntegrityOk: evalRes.testIntegrityOk,
      structuralOk: evalRes.structuralOk,
      syntaxOk: evalRes.syntaxOk,
      touchedPaths: evalRes.touchedPaths,
      totalDiffLines: evalRes.totalDiffLines,
      failures: evalRes.failures,
      turns: s.turns,
      retries: totalRetries,
      apiRetries: s.apiRetries,
      editAttempts: s.editAttempts,
      editSuccesses: s.editSuccesses,
      editFailures: s.editFailures,
      ambiguousEditErrors: s.ambiguousEditErrors,
      editApplyRate:
        typeof s.editAttempts === "number" && s.editAttempts > 0
          ? Number((s.editSuccesses / s.editAttempts).toFixed(4))
          : null,
      testRuns: s.testRuns,
      inputTokens: s.inputTokens,
      cachedInputTokens: s.cachedInputTokens,
      cacheCreationTokens: s.cacheCreationTokens,
      outputTokens: s.outputTokens,
      reasoningTokens: s.reasoningTokens,
      totalTokens,
      wallTimeMs,
      apiCostUsd: Number(runResult.apiCostUsd.toFixed(6)),
      amortizedComputeUsd,
      error: s.error,
    };
  } finally {
    await rm(tmpWork, { recursive: true, force: true });
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

const opts = parseArgs(process.argv.slice(2));
const arms =
  opts.arm === "all"
    ? ["cloving-search-replace", "qwen-local-wholefile", "frontier-claude"]
    : [opts.arm];
const splits = opts.split === "all" ? ["dev", "holdout"] : [opts.split];

const apiKey = arms.some((a) => a !== "frontier-claude") ? await loadOmlxApiKey() : "";
await mkdir(join(BENCH_ROOT, "results"), { recursive: true });

for (const arm of arms) {
  for (const split of splits) {
    let entries = manifest.tasks.filter((t) => t.split === split);
    if (opts.task) {
      entries = entries.filter((t) => t.id === opts.task);
    }
    if (entries.length === 0) continue;

    const outPath = join(BENCH_ROOT, "results", `baseline-${arm}-${split}.jsonl`);
    const existingById = new Map();
    if (opts.resume) {
      try {
        const raw = await readFile(outPath, "utf8");
        for (const line of raw.split("\n").filter(Boolean)) {
          const rec = JSON.parse(line);
          if (opts.retryErrors && rec.error) continue;
          existingById.set(rec.taskId, rec);
        }
      } catch {
        // no existing file
      }
    }

    const toRun = entries.filter((e) => !existingById.has(e.id));
    console.log(
      `[${arm} / ${split}] Running ${toRun.length}/${entries.length} tasks (concurrency=${opts.concurrency})...`,
    );

    const started = performance.now();
    let completed = 0;
    const flushResults = async () => {
      if (opts.task) return;
      const orderedNow = entries.map((e) => existingById.get(e.id)).filter(Boolean);
      await writeFile(outPath, orderedNow.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    };
    await runPool(toRun, opts.concurrency, async (entry) => {
      const rec = await runSingleTask({ arm, entry, apiKey });
      completed += 1;
      existingById.set(rec.taskId, rec);
      await flushResults();
      const status = rec.verifiedPass ? "PASS" : `FAIL(${rec.failures.join(",")})`;
      console.log(
        `  [${arm}/${split}] (${completed}/${toRun.length}) ${entry.id}: ${status} | turns=${rec.turns} retries=${rec.retries} tok=${rec.totalTokens} ${rec.wallTimeMs}ms $${rec.apiCostUsd.toFixed(4)}`,
      );
      return rec;
    });

    const ordered = entries.map((e) => existingById.get(e.id)).filter(Boolean);
    await flushResults();

    const passCount = ordered.filter((r) => r.verifiedPass).length;
    const elapsedSec = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `[${arm} / ${split}] DONE in ${elapsedSec}s: ${passCount}/${ordered.length} verified pass (${((passCount / ordered.length) * 100).toFixed(1)}%).`,
    );
  }
}
