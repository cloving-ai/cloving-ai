import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isRecord,
  parseJsonText,
  readNumber,
  readString,
  readStringArray,
} from "./json-decode.ts";
import { buildSanitizedEnv } from "./sandbox.ts";
import { createEmptyStats } from "./strategy-openai.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  StrategyRunInput,
  StrategyRunOutput,
  StrategyStats,
} from "./types.ts";

const INSPECT_PLUGIN_SCRIPT = [
  "const chunks = [];",
  "for await (const chunk of process.stdin) chunks.push(chunk);",
  'const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
  "const mod = await import(payload.modUrl);",
  "const f = mod.createStrategy ?? mod.default ?? mod.strategy;",
  'const s = typeof f === "function" ? await f(payload.cfg) : f;',
  'if (!s || typeof s.runTask !== "function") throw new Error("missing-runTask");',
  "process.stdout.write(JSON.stringify({",
  '  id: s.id ?? "custom",',
  '  adapterId: s.adapterId ?? "custom-strategy-v1",',
  '  description: s.description ?? "Custom strategy",',
  '  provider: s.provider ?? "custom",',
  '  defaultModelId: s.defaultModelId ?? "custom",',
  "  defaultEndpoint: s.defaultEndpoint ?? null,",
  "  toolNames: Array.isArray(s.toolNames) ? s.toolNames : [],",
  "}));",
].join("\n");

const RUN_PLUGIN_SCRIPT = [
  "const chunks = [];",
  "for await (const chunk of process.stdin) chunks.push(chunk);",
  'const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
  "const mod = await import(payload.modUrl);",
  "const f = mod.createStrategy ?? mod.default ?? mod.strategy;",
  'const s = typeof f === "function" ? await f(payload.cfg) : f;',
  "const out = await s.runTask(payload.run);",
  "process.stdout.write(JSON.stringify(out ?? {}));",
].join("\n");

interface PluginExecOptions {
  readonly script: string;
  readonly stdinPayload: string;
  readonly isolatedHomeDir: string;
  readonly timeoutMs: number;
  readonly maxBuffer: number;
  readonly signal?: AbortSignal | undefined;
}

function attachStreamCollector(
  stream: NodeJS.ReadableStream,
  spec: {
    readonly chunks: Buffer[];
    readonly maxBuffer: number;
    readonly onOverflow: () => void;
  },
): void {
  let totalLen = 0;
  stream.on("data", (chunk: Buffer) => {
    totalLen += chunk.length;
    if (totalLen > spec.maxBuffer) {
      spec.onOverflow();
      return;
    }
    spec.chunks.push(chunk);
  });
}

function wirePluginStreams(
  child: ReturnType<typeof spawn>,
  spec: {
    readonly stdoutChunks: Buffer[];
    readonly stderrChunks: Buffer[];
    readonly maxBuffer: number;
    readonly fail: (err: Error) => void;
  },
): void {
  if (child.stdout) {
    attachStreamCollector(child.stdout, {
      chunks: spec.stdoutChunks,
      maxBuffer: spec.maxBuffer,
      onOverflow: () => {
        spec.fail(new Error("plugin-stdout-max-buffer"));
      },
    });
  }
  if (child.stderr) {
    attachStreamCollector(child.stderr, {
      chunks: spec.stderrChunks,
      maxBuffer: spec.maxBuffer,
      onOverflow: () => {
        spec.fail(new Error("plugin-stderr-max-buffer"));
      },
    });
  }
}

function handlePluginClose(
  chunks: {
    readonly stdoutChunks: Buffer[];
    readonly stderrChunks: Buffer[];
  },
  outcome: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly resolvePromise: (val: {
      readonly stdout: string;
      readonly stderr: string;
    }) => void;
    readonly rejectPromise: (err: Error) => void;
  },
): void {
  const stdout = Buffer.concat(chunks.stdoutChunks).toString("utf8");
  const stderr = Buffer.concat(chunks.stderrChunks).toString("utf8");
  if (outcome.code === 0) {
    outcome.resolvePromise({ stdout, stderr });
    return;
  }
  const tag = String(outcome.code ?? outcome.signal ?? "unknown");
  outcome.rejectPromise(
    new Error(`plugin-exit-${tag}:${stderr.slice(0, 400)}`),
  );
}

interface PluginExecContext {
  readonly options: PluginExecOptions;
  readonly resolvePromise: (val: {
    readonly stdout: string;
    readonly stderr: string;
  }) => void;
  readonly rejectPromise: (err: Error) => void;
}

function wirePluginChildLifecycle(
  child: ReturnType<typeof spawn>,
  context: PluginExecContext,
): void {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let settled = false;
  const onAbort = (): void => {
    fail(new Error("plugin-aborted"));
  };
  const timer = setTimeout(() => {
    fail(new Error("plugin-timeout"));
  }, context.options.timeoutMs);
  const finish = (cb: () => void): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    context.options.signal?.removeEventListener("abort", onAbort);
    cb();
  };
  const fail = (err: Error): void => {
    finish(() => {
      child.kill("SIGKILL");
      context.rejectPromise(err);
    });
  };
  if (context.options.signal?.aborted) {
    onAbort();
    return;
  }
  context.options.signal?.addEventListener("abort", onAbort, { once: true });
  wirePluginStreams(child, {
    stdoutChunks,
    stderrChunks,
    maxBuffer: context.options.maxBuffer,
    fail,
  });
  child.on("error", fail);
  child.on("close", (code, signal) => {
    finish(() => {
      handlePluginClose(
        { stdoutChunks, stderrChunks },
        { code, signal, ...context },
      );
    });
  });
  child.stdin?.end(context.options.stdinPayload, "utf8");
}

function runNodeScriptWithStdin(
  options: PluginExecOptions,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", options.script],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: buildSanitizedEnv(options.isolatedHomeDir),
      },
    );
    wirePluginChildLifecycle(child, {
      options,
      resolvePromise,
      rejectPromise,
    });
  });
}

function decodePluginStats(raw: unknown): StrategyStats {
  const base = createEmptyStats();
  if (!isRecord(raw)) return base;
  base.attempts = readNumber(raw["attempts"]);
  base.turns = readNumber(raw["turns"]);
  base.apiRetries = readNumber(raw["apiRetries"]);
  base.editAttempts = readNumber(raw["editAttempts"]);
  base.editSuccesses = readNumber(raw["editSuccesses"]);
  base.editFailures = readNumber(raw["editFailures"]);
  base.invalidEdits = readNumber(raw["invalidEdits"]);
  base.ambiguousEditErrors = readNumber(raw["ambiguousEditErrors"]);
  base.testRuns = readNumber(raw["testRuns"]);
  base.inputTokens = readNumber(raw["inputTokens"]);
  base.cachedInputTokens = readNumber(raw["cachedInputTokens"]);
  base.cacheCreationTokens = readNumber(raw["cacheCreationTokens"]);
  base.outputTokens = readNumber(raw["outputTokens"]);
  base.reasoningTokens = readNumber(raw["reasoningTokens"]);
  base.budgetExceeded =
    typeof raw["budgetExceeded"] === "string" ? raw["budgetExceeded"] : null;
  base.error = typeof raw["error"] === "string" ? raw["error"] : null;
  return base;
}

async function runExternalPluginTask(
  input: StrategyRunInput,
  plugin: {
    readonly modUrl: string;
    readonly cfg: Readonly<Record<string, unknown>>;
    readonly defaultModelId: string;
  },
): Promise<StrategyRunOutput> {
  const stdinPayload = JSON.stringify({
    modUrl: plugin.modUrl,
    cfg: plugin.cfg,
    run: {
      task: input.task,
      worktree: {
        tempRoot: input.worktree.tempRoot,
        workDir: input.worktree.workDir,
        isolatedHomeDir: input.worktree.isolatedHomeDir,
        baseCommitSha: input.worktree.baseCommitSha,
        baseHashes: input.worktree.baseHashes,
      },
      budgets: input.budgets,
      sampling: input.sampling,
      promptTemplates: input.promptTemplates,
      modelId: input.modelId,
      endpoint: input.endpoint,
      credentials: input.credentials,
      networkSandbox: input.networkSandbox,
      attempt: input.attempt ?? 1,
    },
  });
  const res = await runNodeScriptWithStdin({
    script: RUN_PLUGIN_SCRIPT,
    stdinPayload,
    isolatedHomeDir: input.worktree.isolatedHomeDir,
    timeoutMs: input.budgets.wallTimeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  const parsed = parseJsonText(res.stdout);
  const obj = isRecord(parsed) ? parsed : {};
  const metadata = isRecord(obj["metadata"]) ? obj["metadata"] : undefined;
  return {
    modelId: readString(obj["modelId"], input.modelId || plugin.defaultModelId),
    stats: decodePluginStats(obj["stats"]),
    apiCostUsd: readNumber(obj["apiCostUsd"]),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

export async function loadExternalStrategy(options: {
  readonly strategyModulePath: string;
  readonly corpusManifest: CorpusManifest;
  readonly armId: string;
}): Promise<BenchmarkStrategy> {
  const absPath = resolve(options.strategyModulePath);
  const modUrl = pathToFileURL(absPath).href;
  const cfg = {
    corpusManifest: options.corpusManifest,
    armId: options.armId,
    options: {},
  };
  const inspectHome = await mkdtemp(join(tmpdir(), "cloving-plugin-inspect-"));
  let stdout: string;
  try {
    await mkdir(join(inspectHome, "tmp"), { recursive: true });
    const res = await runNodeScriptWithStdin({
      script: INSPECT_PLUGIN_SCRIPT,
      stdinPayload: JSON.stringify({ modUrl, cfg }),
      isolatedHomeDir: inspectHome,
      timeoutMs: 15_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    stdout = res.stdout;
  } finally {
    await rm(inspectHome, { recursive: true, force: true });
  }
  const metaRaw = parseJsonText(stdout);
  if (!isRecord(metaRaw)) {
    throw new Error(`Invalid strategy module ${absPath}: invalid metadata`);
  }
  const resolvedId =
    options.armId && options.armId !== "custom"
      ? options.armId
      : readString(metaRaw["id"], "custom");
  const defaultModelId = readString(metaRaw["defaultModelId"], "custom");
  return {
    id: resolvedId,
    adapterId: readString(metaRaw["adapterId"], "custom-strategy-v1"),
    description: readString(metaRaw["description"], "Custom strategy"),
    provider: readString(metaRaw["provider"], "custom"),
    defaultModelId,
    defaultEndpoint:
      typeof metaRaw["defaultEndpoint"] === "string"
        ? metaRaw["defaultEndpoint"]
        : null,
    toolNames: readStringArray(metaRaw["toolNames"]),
    modulePath: absPath,
    runTask: (input: StrategyRunInput): Promise<StrategyRunOutput> =>
      runExternalPluginTask(input, { modUrl, cfg, defaultModelId }),
  };
}
