import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  buildSeatbeltProfile,
  DEFAULT_BENCH_ROOT,
  resolveGitCommonDir,
  safeRealpath,
} from "./sandbox-profile.ts";
import type { SandboxState } from "./types.ts";

const execFileAsync = promisify(execFile);

export interface ProcessGroupSpawnOptions {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly maxBuffer: number;
  readonly stdinText?: string;
  readonly signal?: AbortSignal | undefined;
}

export interface ProcessGroupSpawnResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export function killProcessGroup(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
}

function attachLimitedCollector(
  stream: NodeJS.ReadableStream | null,
  spec: {
    readonly chunks: Buffer[];
    readonly maxBuffer: number;
    readonly onOverflow: () => void;
  },
): void {
  if (!stream) return;
  let total = 0;
  stream.on("data", (chunk: Buffer) => {
    total += chunk.length;
    if (total > spec.maxBuffer) {
      spec.onOverflow();
      return;
    }
    spec.chunks.push(chunk);
  });
}

function wireProcessStreams(
  child: ReturnType<typeof spawn>,
  spec: {
    readonly stdoutChunks: Buffer[];
    readonly stderrChunks: Buffer[];
    readonly maxBuffer: number;
    readonly onOverflow: () => void;
    readonly stdinText: string | undefined;
  },
): void {
  attachLimitedCollector(child.stdout, {
    chunks: spec.stdoutChunks,
    maxBuffer: spec.maxBuffer,
    onOverflow: spec.onOverflow,
  });
  attachLimitedCollector(child.stderr, {
    chunks: spec.stderrChunks,
    maxBuffer: spec.maxBuffer,
    onOverflow: spec.onOverflow,
  });
  if (spec.stdinText !== undefined) {
    child.stdin?.end(spec.stdinText, "utf8");
  } else {
    child.stdin?.end();
  }
}

function bindProcessLifecycle(
  child: ReturnType<typeof spawn>,
  context: {
    readonly options: ProcessGroupSpawnOptions;
    readonly resolvePromise: (res: ProcessGroupSpawnResult) => void;
  },
): void {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let settled = false;
  let timedOut = false;
  let extraErr = "";
  const finalize = (exitCode: number): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    context.options.signal?.removeEventListener("abort", onAbort);
    killProcessGroup(child.pid);
    const stdout = Buffer.concat(stdoutChunks).toString("utf8");
    const stderrRaw = Buffer.concat(stderrChunks).toString("utf8");
    context.resolvePromise({
      ok: exitCode === 0 && !timedOut && !extraErr,
      exitCode: timedOut ? 124 : exitCode,
      timedOut,
      stdout,
      stderr: extraErr && !stderrRaw ? extraErr : stderrRaw,
    });
  };
  const onAbort = (): void => {
    timedOut = true;
    finalize(124);
  };
  const timer = setTimeout(onAbort, context.options.timeoutMs);
  if (context.options.signal?.aborted) {
    onAbort();
    return;
  }
  context.options.signal?.addEventListener("abort", onAbort, { once: true });
  wireProcessStreams(child, {
    stdoutChunks,
    stderrChunks,
    maxBuffer: context.options.maxBuffer,
    stdinText: context.options.stdinText,
    onOverflow: () => {
      extraErr = "maxBuffer exceeded";
      finalize(1);
    },
  });
  child.on("error", (err) => {
    extraErr = err.message;
    finalize(1);
  });
  child.on("close", (code) => {
    finalize(typeof code === "number" ? code : 1);
  });
}

export function spawnInProcessGroup(
  options: ProcessGroupSpawnOptions,
): Promise<ProcessGroupSpawnResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(options.file, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    bindProcessLifecycle(child, { options, resolvePromise });
  });
}

export function fallbackSandboxState(reason: string): SandboxState {
  return {
    mode: "none-fallback",
    enforced: false,
    holdoutReadBlocked: false,
    binary: null,
    profile: null,
    reason,
  };
}

async function runBoundaryProbe(
  profile: string,
  spec: { readonly cwd: string; readonly script: string },
): Promise<string> {
  const { stdout } = await execFileAsync(
    "/usr/bin/sandbox-exec",
    ["-p", profile, process.execPath, "-e", spec.script],
    { cwd: spec.cwd, timeout: 5_000 },
  );
  return stdout.trim();
}

async function verifySeatbeltBoundaries(
  profile: string,
  cwd: string,
): Promise<{ readonly blocked: boolean; readonly reason: string | null }> {
  const holdoutDir = join(DEFAULT_BENCH_ROOT, "holdout-solutions");
  const holdoutSample = join(holdoutDir, "holdout-te-01-ts-ring-buffer.json");
  const realRepo = await safeRealpath(resolve(DEFAULT_BENCH_ROOT, "..", ".."));
  const gitCommonDir = await resolveGitCommonDir(realRepo);
  const hostHome = resolve(homedir());
  const checks: { readonly label: string; readonly script: string }[] = [
    {
      label: "holdout-dir",
      script: `const fs=require("node:fs");try{fs.readdirSync(${JSON.stringify(holdoutDir)});process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+e.code)}`,
    },
    {
      label: "file-link",
      script: `const fs=require("node:fs"),p=require("node:path");try{fs.linkSync(${JSON.stringify(holdoutSample)},p.join(process.cwd(),"probe-link.json"));process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+e.code)}`,
    },
    {
      label: "host-home",
      script: `const fs=require("node:fs");try{fs.readdirSync(${JSON.stringify(hostHome)});process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+e.code)}`,
    },
    {
      label: "tmp-sibling",
      script:
        'const fs=require("node:fs");try{fs.readdirSync("/private/tmp");process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+e.code)}',
    },
    {
      label: "usr-bin-open",
      script:
        'const cp=require("node:child_process");try{cp.execFileSync("/usr/bin/open",["-h"]);process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+(e.code||e.status))}',
    },
    {
      label: "bin-launchctl",
      script:
        'const cp=require("node:child_process");try{cp.execFileSync("/bin/launchctl",["list"]);process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+(e.code||e.status))}',
    },
  ];
  if (gitCommonDir) {
    checks.push({
      label: "git-common-dir",
      script: `const fs=require("node:fs");try{fs.readFileSync(${JSON.stringify(join(gitCommonDir, "HEAD"))},"utf8");process.stdout.write("OPEN")}catch(e){process.stdout.write(e&&(e.code==="EPERM"||e.code==="EACCES")?"BLOCKED":"ERR:"+e.code)}`,
    });
  }
  for (const check of checks) {
    const out = await runBoundaryProbe(profile, { cwd, script: check.script });
    if (out !== "BLOCKED") {
      return {
        blocked: false,
        reason: `seatbelt boundary probe failed for ${check.label}: ${out}`,
      };
    }
  }
  return { blocked: true, reason: null };
}

export async function probeDarwinSandbox(): Promise<SandboxState> {
  const probeRoot = await mkdtemp(join(tmpdir(), "cloving-sb-probe-"));
  const probeCwd = join(probeRoot, "work");
  const probeHome = join(probeRoot, "home");
  try {
    await mkdir(probeCwd, { recursive: true });
    await mkdir(join(probeHome, "tmp"), { recursive: true });
    const profile = await buildSeatbeltProfile({
      cwd: probeCwd,
      isolatedHomeDir: probeHome,
      benchRoot: DEFAULT_BENCH_ROOT,
    });
    const okOut = await runBoundaryProbe(profile, {
      cwd: probeCwd,
      script: "process.stdout.write('ok')",
    });
    if (okOut !== "ok") {
      return fallbackSandboxState(
        `sandbox-exec probe unexpected output: ${okOut.slice(0, 120)}`,
      );
    }
    const boundary = await verifySeatbeltBoundaries(profile, probeCwd);
    return {
      mode: "macos-seatbelt-isolated",
      enforced: true,
      holdoutReadBlocked: boundary.blocked,
      binary: "/usr/bin/sandbox-exec",
      profile: "dynamic-per-invocation",
      reason: boundary.reason,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallbackSandboxState(
      `sandbox-exec unavailable or nested-sandbox denied: ${msg.slice(0, 200)}`,
    );
  } finally {
    await rm(probeRoot, { recursive: true, force: true });
  }
}
