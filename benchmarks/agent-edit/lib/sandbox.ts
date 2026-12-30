import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { isRecord } from "./json-decode.ts";
import type { IsolatedCommandResult, SandboxState } from "./types.ts";

const execFileAsync = promisify(execFile);

export const SEATBELT_DENY_NETWORK_PROFILE =
  "(version 1)(allow default)(deny network*)";

export const STRIPPED_ENV_PREFIXES: readonly string[] = [
  "AWS_",
  "GITHUB_",
  "GH_",
  "ANTHROPIC_",
  "OPENAI_",
  "USEBEADS_",
  "CLAUDE_",
  "GEMINI_",
  "GOOGLE_",
  "AZURE_",
  "HF_",
  "HUGGINGFACE_",
  "OMLX_",
  "OP_",
  "ONEPASSWORD_",
  "SLACK_",
  "TRELLO_",
  "ASANA_",
  "HONEYBADGER_",
  "FASTMAIL_",
  "NEWRELIC_",
  "CLOUDFLARE_",
  "CF_",
  "VERCEL_",
  "STRIPE_",
  "NPM_",
  "NODE_AUTH_",
  "SSH_",
  "GPG_",
  "DOCKER_",
  "KUBE",
];

const SENSITIVE_NAME_PATTERN =
  /(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|BEARER)/i;

const SAFE_ENV_ALLOWLIST = new Set([
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "SHELL",
  "SYSTEMROOT",
  "COMSPEC",
]);

const FORBIDDEN_SHELL_CHARS = /[;&|`$<>()\n\r]/;

export function isSensitiveEnvName(name: string): boolean {
  if (name.length === 0) return true;
  const upper = name.toUpperCase();
  for (const prefix of STRIPPED_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  return SENSITIVE_NAME_PATTERN.test(upper);
}

export interface SanitizedEnvOptions {
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
}

export function buildSanitizedEnv(
  isolatedHomeDir: string,
  options: SanitizedEnvOptions = {},
): Record<string, string> {
  const baseEnv = options.baseEnv ?? process.env;
  const extraEnv = options.extraEnv ?? {};
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value !== "string") continue;
    if (!SAFE_ENV_ALLOWLIST.has(key) || isSensitiveEnvName(key)) continue;
    env[key] = value;
  }
  const tmpDir = join(isolatedHomeDir, "tmp");
  Object.assign(env, {
    HOME: isolatedHomeDir,
    USER: "bench",
    LOGNAME: "bench",
    TMPDIR: tmpDir,
    TEMP: tmpDir,
    TMP: tmpDir,
    XDG_CONFIG_HOME: join(isolatedHomeDir, ".config"),
    XDG_CACHE_HOME: join(isolatedHomeDir, ".cache"),
    XDG_DATA_HOME: join(isolatedHomeDir, ".local", "share"),
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    NODE_NO_WARNINGS: "1",
    NO_COLOR: "1",
    CI: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  });
  for (const [key, value] of Object.entries(extraEnv)) {
    if (!isSensitiveEnvName(key)) env[key] = value;
  }
  return env;
}

let cachedNetworkSandbox: SandboxState | null = null;

function fallbackSandbox(reason: string): SandboxState {
  return {
    mode: "none-fallback",
    enforced: false,
    binary: null,
    profile: null,
    reason,
  };
}

async function probeDarwinSandbox(): Promise<SandboxState> {
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/sandbox-exec",
      [
        "-p",
        SEATBELT_DENY_NETWORK_PROFILE,
        process.execPath,
        "-e",
        "process.stdout.write('sandbox-ok')",
      ],
      { timeout: 5_000 },
    );
    if (stdout.trim() === "sandbox-ok") {
      return {
        mode: "macos-seatbelt-deny-network",
        enforced: true,
        binary: "/usr/bin/sandbox-exec",
        profile: SEATBELT_DENY_NETWORK_PROFILE,
        reason: null,
      };
    }
    return fallbackSandbox(
      `sandbox-exec probe unexpected output: ${stdout.slice(0, 120)}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallbackSandbox(
      `sandbox-exec unavailable or nested-sandbox denied: ${msg.slice(0, 200)}`,
    );
  }
}

export async function detectNetworkSandbox(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<SandboxState> {
  if (cachedNetworkSandbox && !options.forceRefresh) {
    return cachedNetworkSandbox;
  }
  if (process.platform === "darwin") {
    cachedNetworkSandbox = await probeDarwinSandbox();
    return cachedNetworkSandbox;
  }
  cachedNetworkSandbox = fallbackSandbox(
    `no native deny-network sandbox configured for platform ${process.platform}`,
  );
  return cachedNetworkSandbox;
}

interface TokenizeState {
  tokens: string[];
  current: string;
  quote: string | null;
}

function pushToken(state: TokenizeState): void {
  if (state.current.length > 0) state.tokens.push(state.current);
  state.current = "";
}

function advanceQuotedChar(state: TokenizeState, ch: string): void {
  if (ch === state.quote) {
    state.quote = null;
    return;
  }
  state.current += ch;
}

function advanceTokenChar(state: TokenizeState, ch: string): void {
  if (state.quote !== null) {
    advanceQuotedChar(state, ch);
    return;
  }
  if (ch === '"' || ch === "'") {
    state.quote = ch;
    return;
  }
  if (/\s/.test(ch)) {
    pushToken(state);
    return;
  }
  state.current += ch;
}

export function parseCommandArgv(command: string): {
  readonly file: string;
  readonly args: readonly string[];
} {
  if (FORBIDDEN_SHELL_CHARS.test(command)) {
    throw new Error(`unsafe-shell-metacharacter-in-command:${command}`);
  }
  const state: TokenizeState = { tokens: [], current: "", quote: null };
  for (const ch of command) advanceTokenChar(state, ch);
  if (state.quote !== null)
    throw new Error(`unterminated-quote-in-command:${command}`);
  if (state.current.length > 0) state.tokens.push(state.current);
  const first = state.tokens[0];
  if (!first) throw new Error("empty-command");
  const file = first === "node" ? process.execPath : first;
  return { file, args: state.tokens.slice(1) };
}

export interface IsolatedCommandOptions {
  readonly file: string;
  readonly args?: readonly string[];
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly isolatedHomeDir?: string | null;
  readonly networkSandbox?: SandboxState | null;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
}

async function prepareHomeDirs(isolatedHomeDir: string): Promise<void> {
  await mkdir(join(isolatedHomeDir, "tmp"), { recursive: true });
  await mkdir(join(isolatedHomeDir, ".config"), { recursive: true });
  await mkdir(join(isolatedHomeDir, ".cache"), { recursive: true });
  await mkdir(join(isolatedHomeDir, ".local", "share"), { recursive: true });
}

function resolveExitCode(
  code: unknown,
  options: { readonly timedOut: boolean },
): number {
  if (typeof code === "number") return code;
  return options.timedOut ? 124 : 1;
}

function resolveStderrText(
  errObj: Record<string, unknown>,
  err: unknown,
): string {
  const stderr = errObj["stderr"];
  if (typeof stderr === "string" && stderr.length > 0) return stderr;
  return err instanceof Error ? err.message : String(err);
}

function formatErrorResult(
  err: unknown,
  meta: {
    readonly networkBlocked: boolean;
    readonly sandboxMode: string;
    readonly durationMs: number;
  },
): IsolatedCommandResult {
  const errObj = isRecord(err) ? err : {};
  const killed = Boolean(errObj["killed"]) && errObj["signal"] === "SIGKILL";
  const timedOut = killed || errObj["name"] === "AbortError";
  return {
    ok: false,
    exitCode: resolveExitCode(errObj["code"], { timedOut }),
    timedOut,
    networkBlocked: meta.networkBlocked,
    sandboxMode: meta.sandboxMode,
    durationMs: meta.durationMs,
    stdout: typeof errObj["stdout"] === "string" ? errObj["stdout"] : "",
    stderr: resolveStderrText(errObj, err),
  };
}

function resolveExecTarget(
  sandbox: SandboxState,
  target: { readonly file: string; readonly args: readonly string[] },
): {
  readonly execBin: string;
  readonly execArgs: string[];
  readonly networkBlocked: boolean;
} {
  if (
    sandbox.enforced &&
    sandbox.mode === "macos-seatbelt-deny-network" &&
    sandbox.binary !== null &&
    sandbox.profile !== null
  ) {
    return {
      execBin: sandbox.binary,
      execArgs: ["-p", sandbox.profile, target.file, ...target.args],
      networkBlocked: true,
    };
  }
  return {
    execBin: target.file,
    execArgs: [...target.args],
    networkBlocked: false,
  };
}

export async function runIsolatedCommand(
  options: IsolatedCommandOptions,
): Promise<IsolatedCommandResult> {
  const homeDir = options.isolatedHomeDir ?? "/tmp/cloving-bench-fallback-home";
  if (options.isolatedHomeDir) await prepareHomeDirs(options.isolatedHomeDir);
  const sandbox = options.networkSandbox ?? (await detectNetworkSandbox());
  const env = buildSanitizedEnv(
    homeDir,
    options.extraEnv ? { extraEnv: options.extraEnv } : {},
  );
  const execTarget = resolveExecTarget(sandbox, {
    file: options.file,
    args: options.args ?? [],
  });
  const started = performance.now();
  try {
    const { stdout, stderr } = await execFileAsync(
      execTarget.execBin,
      execTarget.execArgs,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
        env,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        killSignal: "SIGKILL",
      },
    );
    return {
      ok: true,
      exitCode: 0,
      timedOut: false,
      networkBlocked: execTarget.networkBlocked,
      sandboxMode: sandbox.mode,
      durationMs: Math.round(performance.now() - started),
      stdout,
      stderr,
    };
  } catch (err: unknown) {
    return formatErrorResult(err, {
      networkBlocked: execTarget.networkBlocked,
      sandboxMode: sandbox.mode,
      durationMs: Math.round(performance.now() - started),
    });
  }
}

export interface IsolatedParsedCommandOptions {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly isolatedHomeDir?: string | null;
  readonly networkSandbox?: SandboxState | null;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
}

export async function runIsolatedParsedCommand(
  options: IsolatedParsedCommandOptions,
): Promise<IsolatedCommandResult> {
  const { file, args } = parseCommandArgv(options.command);
  return runIsolatedCommand({
    file,
    args,
    cwd: options.cwd,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    ...(options.maxBuffer === undefined
      ? {}
      : { maxBuffer: options.maxBuffer }),
    ...(options.isolatedHomeDir === undefined
      ? {}
      : { isolatedHomeDir: options.isolatedHomeDir }),
    ...(options.networkSandbox === undefined
      ? {}
      : { networkSandbox: options.networkSandbox }),
    ...(options.extraEnv === undefined ? {} : { extraEnv: options.extraEnv }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}
