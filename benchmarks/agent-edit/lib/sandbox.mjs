import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SEATBELT_DENY_NETWORK_PROFILE = "(version 1)(allow default)(deny network*)";

/**
 * Exact environment variable prefixes and patterns stripped from all
 * benchmark task subprocesses to prevent host credential leakage.
 */
export const STRIPPED_ENV_PREFIXES = [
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

const SENSITIVE_NAME_PATTERN = /(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|BEARER)/i;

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

/**
 * Returns true if an environment variable name is considered sensitive/credential-bearing.
 */
export function isSensitiveEnvName(name) {
  if (typeof name !== "string" || name.length === 0) return true;
  const upper = name.toUpperCase();
  for (const prefix of STRIPPED_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  if (SENSITIVE_NAME_PATTERN.test(upper)) return true;
  return false;
}

/**
 * Builds a strict allowlist-sanitized environment for task test/syntax subprocesses.
 * Host credentials and secret-like env vars are never propagated, and HOME/TMPDIR/XDG
 * paths are redirected into an isolated disposable directory.
 */
export function buildSanitizedEnv(isolatedHomeDir, extraEnv = {}, baseEnv = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (typeof v !== "string") continue;
    if (!SAFE_ENV_ALLOWLIST.has(k)) continue;
    if (isSensitiveEnvName(k)) continue;
    env[k] = v;
  }

  const tmpDir = join(isolatedHomeDir, "tmp");
  const xdgConfig = join(isolatedHomeDir, ".config");
  const xdgCache = join(isolatedHomeDir, ".cache");
  const xdgData = join(isolatedHomeDir, ".local", "share");

  env.HOME = isolatedHomeDir;
  env.USER = "bench";
  env.LOGNAME = "bench";
  env.TMPDIR = tmpDir;
  env.TEMP = tmpDir;
  env.TMP = tmpDir;
  env.XDG_CONFIG_HOME = xdgConfig;
  env.XDG_CACHE_HOME = xdgCache;
  env.XDG_DATA_HOME = xdgData;
  env.PYTHONDONTWRITEBYTECODE = "1";
  env.PYTHONNOUSERSITE = "1";
  env.NODE_NO_WARNINGS = "1";
  env.NO_COLOR = "1";
  env.CI = "1";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_TERMINAL_PROMPT = "0";

  for (const [k, v] of Object.entries(extraEnv)) {
    if (typeof v === "string" && !isSensitiveEnvName(k)) {
      env[k] = v;
    }
  }

  return env;
}

let cachedNetworkSandbox = null;

/**
 * Probes the host for OS-level network isolation (macOS sandbox-exec deny-network profile).
 * Falls back gracefully and records exact enforcement status for the run manifest.
 */
export async function detectNetworkSandbox({ forceRefresh = false } = {}) {
  if (cachedNetworkSandbox && !forceRefresh) {
    return cachedNetworkSandbox;
  }

  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "/usr/bin/sandbox-exec",
        ["-p", SEATBELT_DENY_NETWORK_PROFILE, "/bin/sh", "-c", "printf sandbox-ok"],
        { timeout: 5_000 },
      );
      if (stdout.trim() === "sandbox-ok") {
        cachedNetworkSandbox = {
          mode: "macos-seatbelt-deny-network",
          enforced: true,
          binary: "/usr/bin/sandbox-exec",
          profile: SEATBELT_DENY_NETWORK_PROFILE,
          reason: null,
        };
        return cachedNetworkSandbox;
      }
      cachedNetworkSandbox = {
        mode: "none-fallback",
        enforced: false,
        binary: null,
        profile: null,
        reason: `sandbox-exec probe unexpected output: ${stdout.slice(0, 120)}`,
      };
      return cachedNetworkSandbox;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      cachedNetworkSandbox = {
        mode: "none-fallback",
        enforced: false,
        binary: null,
        profile: null,
        reason: `sandbox-exec unavailable or nested-sandbox denied: ${msg.slice(0, 200)}`,
      };
      return cachedNetworkSandbox;
    }
  }

  cachedNetworkSandbox = {
    mode: "none-fallback",
    enforced: false,
    binary: null,
    profile: null,
    reason: `no native deny-network sandbox configured for platform ${process.platform}`,
  };
  return cachedNetworkSandbox;
}

/**
 * Executes a subprocess with strict env sanitization, isolated HOME/TMPDIR,
 * optional OS network blocking, and wall-clock timeout.
 */
export async function runIsolatedCommand({
  file,
  args = [],
  cwd,
  timeoutMs = 15_000,
  maxBuffer = 2 * 1024 * 1024,
  isolatedHomeDir,
  networkSandbox = null,
  extraEnv = {},
  signal = undefined,
}) {
  if (isolatedHomeDir) {
    await mkdir(join(isolatedHomeDir, "tmp"), { recursive: true });
    await mkdir(join(isolatedHomeDir, ".config"), { recursive: true });
    await mkdir(join(isolatedHomeDir, ".cache"), { recursive: true });
    await mkdir(join(isolatedHomeDir, ".local", "share"), { recursive: true });
  }

  const sandbox = networkSandbox ?? (await detectNetworkSandbox());
  const env = isolatedHomeDir
    ? buildSanitizedEnv(isolatedHomeDir, extraEnv)
    : buildSanitizedEnv("/tmp/cloving-bench-fallback-home", extraEnv);

  let execBin = file;
  let execArgs = args;
  let networkBlocked = false;

  if (sandbox?.enforced && sandbox.mode === "macos-seatbelt-deny-network" && sandbox.binary) {
    execBin = sandbox.binary;
    execArgs = ["-p", sandbox.profile, file, ...args];
    networkBlocked = true;
  }

  const started = performance.now();
  try {
    const { stdout, stderr } = await execFileAsync(execBin, execArgs, {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      env,
      signal,
      killSignal: "SIGKILL",
    });
    return {
      ok: true,
      exitCode: 0,
      timedOut: false,
      networkBlocked,
      sandboxMode: sandbox?.mode ?? "none-fallback",
      durationMs: Math.round(performance.now() - started),
      stdout: String(stdout ?? ""),
      stderr: String(stderr ?? ""),
    };
  } catch (err) {
    const timedOut = Boolean(err?.killed && err?.signal === "SIGKILL") || err?.name === "AbortError";
    return {
      ok: false,
      exitCode: typeof err?.code === "number" ? err.code : timedOut ? 124 : 1,
      timedOut,
      networkBlocked,
      sandboxMode: sandbox?.mode ?? "none-fallback",
      durationMs: Math.round(performance.now() - started),
      stdout: String(err?.stdout ?? ""),
      stderr: String(err?.stderr || err?.message || ""),
    };
  }
}

/**
 * Convenience wrapper to run a shell command string under full isolation.
 */
export async function runIsolatedShellCommand({
  command,
  cwd,
  timeoutMs = 15_000,
  maxBuffer = 2 * 1024 * 1024,
  isolatedHomeDir,
  networkSandbox = null,
  extraEnv = {},
  signal = undefined,
}) {
  return runIsolatedCommand({
    file: "/bin/sh",
    args: ["-c", command],
    cwd,
    timeoutMs,
    maxBuffer,
    isolatedHomeDir,
    networkSandbox,
    extraEnv,
    signal,
  });
}
