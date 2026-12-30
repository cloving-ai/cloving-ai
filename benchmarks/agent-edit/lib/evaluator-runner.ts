import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord, parseJsonText, readNumber } from "./json-decode.ts";
import {
  detectNetworkSandbox,
  parseCommandArgv,
  runIsolatedCommand,
} from "./sandbox.ts";
import type {
  DirectoryIdentity,
  IsolatedCommandResult,
  SandboxState,
} from "./types.ts";
import { copyHashedWorkspace } from "./workspace-bundle.ts";

const PROOF_PREFIX = "__CLOVING_TEST_PROOF__:";

const PYTHON_UNITTEST_RUNNER = [
  "def _cloving_run():",
  "    import json, os, sys, unittest",
  '    globals().pop("_entry", None)',
  "    cfg = json.loads(sys.stdin.read())",
  '    nonce = cfg.get("nonce")',
  "    sys.path.insert(0, os.getcwd())",
  '    suite = unittest.defaultTestLoader.discover(cfg["startDir"], pattern=cfg["pattern"])',
  "    res = unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite)",
  "    if nonce:",
  '        payload = json.dumps({"testsRun": res.testsRun, "failures": len(res.failures), "errors": len(res.errors), "skipped": len(res.skipped), "ok": res.wasSuccessful()})',
  '        sys.stderr.write(f"\\n__CLOVING_TEST_PROOF__:{nonce}:{payload}\\n")',
  "        sys.stderr.flush()",
  "    sys.exit(0 if res.wasSuccessful() else 1)",
  "_entry = _cloving_run",
  "del _cloving_run",
  "_entry()",
].join("\n");

const RUBY_TEST_RUNNER = [
  "proc do",
  '  require "json"',
  "  cfg = JSON.parse(STDIN.read)",
  '  nonce = cfg["nonce"]',
  '  test_file = cfg["testFile"]',
  "  finished_load = false",
  "  at_exit do",
  "    status = $!",
  "    ok_exit = status.nil? || (status.is_a?(SystemExit) && status.success?)",
  "    if finished_load && ok_exit",
  '      STDERR.write("\\n__CLOVING_TEST_PROOF__:#{nonce}:ok\\n")',
  "      STDERR.flush",
  "    end",
  "  end",
  "  load(test_file)",
  "  finished_load = true",
  "end.call",
].join("\n");

export interface RunTestCommandOptions {
  readonly timeoutMs?: number;
  readonly isolatedHomeDir?: string | null;
  readonly workDirIdentity?: DirectoryIdentity | null;
  readonly isolatedHomeIdentity?: DirectoryIdentity | null;
  readonly networkSandbox?: SandboxState | null;
  readonly signal?: AbortSignal | undefined;
}

export async function withIsolatedHome<T>(
  isolatedHomeDir: string | null | undefined,
  fn: (homeDir: string) => Promise<T>,
): Promise<T> {
  if (isolatedHomeDir) return fn(isolatedHomeDir);
  const ephemeralHome = await mkdtemp(join(tmpdir(), "cloving-eval-home-"));
  try {
    return await fn(ephemeralHome);
  } finally {
    await rm(ephemeralHome, { recursive: true, force: true });
  }
}

export function truncateKeepingTail(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const headLen = Math.floor(maxLen * 0.4);
  const tailLen = maxLen - headLen - 20;
  return `${text.slice(0, headLen)}\n...[truncated]...\n${text.slice(-tailLen)}`;
}

function buildNodeReporterDataUrl(nonce: string): string {
  const prefix = JSON.stringify(`${PROOF_PREFIX}${nonce}:`);
  const src = `export default async function*(s){let p=0,f=0,k=0,t=0,c=0;for await(const e of s){if(e.type==="test:pass"){if(e.data.skip)k++;else if(e.data.todo)t++;else if(e.data.details?.type!=="suite"&&e.data.name!==e.data.file&&!e.data.file?.endsWith("/"+e.data.name))p++;}else if(e.type==="test:fail"){f++;if(e.data.details?.error?.failureType==="cancelledByParent")c++;}}yield ${prefix}+JSON.stringify({p,f,k,t,c})+"\\n";}`;
  return `data:text/javascript;base64,${Buffer.from(src, "utf8").toString("base64")}`;
}

function extractProofPayload(text: string, nonce: string): string | null {
  const marker = `${PROOF_PREFIX}${nonce}:`;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim() ?? "";
    if (line.startsWith(marker)) return line.slice(marker.length);
  }
  return null;
}

function parsePythonDiscoverFlags(args: readonly string[]): {
  readonly startDir: string;
  readonly pattern: string;
} {
  let startDir = ".";
  let pattern = "test_*.py";
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    const next = args[i + 1];
    if (token === "-s" && next) startDir = next;
    else if (token === "-p" && next) pattern = next;
  }
  return { startDir, pattern };
}

interface PreparedTestInvocation {
  readonly kind: "node" | "python" | "ruby" | "generic";
  readonly file: string;
  readonly args: readonly string[];
  readonly stdinText?: string;
  readonly nonce: string;
}

function tryPrepareNodeInvocation(
  parsed: { readonly file: string; readonly args: readonly string[] },
  spec: { readonly language: string; readonly nonce: string },
): PreparedTestInvocation | null {
  const testIdx = parsed.args.indexOf("--test");
  if (parsed.file !== process.execPath || testIdx < 0) return null;
  if (spec.language !== "typescript" && spec.language !== "") return null;
  const repUrl = buildNodeReporterDataUrl(spec.nonce);
  const args = [
    ...parsed.args.slice(0, testIdx + 1),
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${repUrl}`,
    "--test-reporter-destination=stderr",
    ...parsed.args.slice(testIdx + 1),
  ];
  return { kind: "node", file: parsed.file, args, nonce: spec.nonce };
}

function tryPreparePythonInvocation(
  parsed: { readonly file: string; readonly args: readonly string[] },
  spec: { readonly language: string; readonly nonce: string },
): PreparedTestInvocation | null {
  const isUnittest =
    parsed.args.includes("unittest") && parsed.args.includes("discover");
  if (!isUnittest && spec.language !== "python") return null;
  if (!isUnittest) return null;
  const cfg = parsePythonDiscoverFlags(parsed.args);
  return {
    kind: "python",
    file: "python3",
    args: ["-I", "-B", "-c", PYTHON_UNITTEST_RUNNER],
    stdinText: JSON.stringify({ ...cfg, nonce: spec.nonce }),
    nonce: spec.nonce,
  };
}

function tryPrepareRubyInvocation(
  parsed: { readonly file: string; readonly args: readonly string[] },
  spec: { readonly language: string; readonly nonce: string },
): PreparedTestInvocation | null {
  if (spec.language !== "ruby" || parsed.file !== "ruby") return null;
  const testFile = parsed.args.find((arg) => !arg.startsWith("-")) ?? "";
  if (testFile.length === 0) return null;
  return {
    kind: "ruby",
    file: "ruby",
    args: ["--disable-gems", "-e", RUBY_TEST_RUNNER],
    stdinText: JSON.stringify({ testFile, nonce: spec.nonce }),
    nonce: spec.nonce,
  };
}

function prepareVerifiedInvocation(
  command: string,
  language: string,
): PreparedTestInvocation {
  const parsed = parseCommandArgv(command);
  const nonce = randomBytes(16).toString("hex");
  const spec = { language, nonce };
  return (
    tryPrepareNodeInvocation(parsed, spec) ??
    tryPreparePythonInvocation(parsed, spec) ??
    tryPrepareRubyInvocation(parsed, spec) ?? {
      kind: "generic",
      file: parsed.file,
      args: parsed.args,
      nonce,
    }
  );
}

function verifyNodeProof(
  stderr: string,
  nonce: string,
): { readonly ok: boolean; readonly reason: string | null } {
  const raw = extractProofPayload(stderr, nonce);
  if (!raw) {
    return { ok: false, reason: "tests:incomplete-node-runner-output" };
  }
  try {
    const parsed = parseJsonText(raw);
    if (!isRecord(parsed)) {
      return { ok: false, reason: "tests:incomplete-node-runner-output" };
    }
    const valid =
      readNumber(parsed["p"]) >= 1 &&
      readNumber(parsed["f"]) === 0 &&
      readNumber(parsed["k"]) === 0 &&
      readNumber(parsed["t"]) === 0 &&
      readNumber(parsed["c"]) === 0;
    return valid
      ? { ok: true, reason: null }
      : { ok: false, reason: "tests:incomplete-node-runner-output" };
  } catch {
    return { ok: false, reason: "tests:incomplete-node-runner-output" };
  }
}

function verifyPythonProof(
  stderr: string,
  nonce: string,
): { readonly ok: boolean; readonly reason: string | null } {
  const raw = extractProofPayload(stderr, nonce);
  if (!raw) {
    return { ok: false, reason: "tests:incomplete-python-runner-output" };
  }
  try {
    const parsed = parseJsonText(raw);
    if (!isRecord(parsed)) {
      return { ok: false, reason: "tests:incomplete-python-runner-output" };
    }
    const valid =
      readNumber(parsed["testsRun"]) >= 1 &&
      readNumber(parsed["failures"]) === 0 &&
      readNumber(parsed["errors"]) === 0 &&
      readNumber(parsed["skipped"]) === 0 &&
      parsed["ok"] === true;
    return valid
      ? { ok: true, reason: null }
      : { ok: false, reason: "tests:incomplete-python-runner-output" };
  } catch {
    return { ok: false, reason: "tests:incomplete-python-runner-output" };
  }
}

function verifyRubyProof(
  output: { readonly stdout: string; readonly stderr: string },
  nonce: string,
): { readonly ok: boolean; readonly reason: string | null } {
  const proof = extractProofPayload(output.stderr, nonce);
  if (proof !== "ok") {
    return { ok: false, reason: "tests:incomplete-ruby-runner-output" };
  }
  const combined = `${output.stdout}\n${output.stderr}`;
  const minitestAny =
    /(\d+)\s+runs?,\s+(\d+)\s+assertions?,\s+(\d+)\s+failures?,\s+(\d+)\s+errors?,\s+(\d+)\s+skips?\b/.exec(
      combined,
    );
  if (minitestAny) {
    const runs = Number(minitestAny[1]);
    const assertions = Number(minitestAny[2]);
    const failures = Number(minitestAny[3]);
    const errors = Number(minitestAny[4]);
    const skips = Number(minitestAny[5]);
    const valid =
      runs >= 1 &&
      assertions >= 1 &&
      failures === 0 &&
      errors === 0 &&
      skips === 0;
    return valid
      ? { ok: true, reason: null }
      : { ok: false, reason: "tests:incomplete-ruby-runner-output" };
  }
  if (/(?:^|\n)OK\s*$/.test(output.stdout.trim())) {
    return { ok: true, reason: null };
  }
  return { ok: false, reason: "tests:incomplete-ruby-runner-output" };
}

function checkInvocationProof(
  inv: PreparedTestInvocation,
  res: IsolatedCommandResult,
): { readonly ok: boolean; readonly reason: string | null } {
  if (!res.ok) return { ok: false, reason: null };
  if (inv.kind === "node") return verifyNodeProof(res.stderr, inv.nonce);
  if (inv.kind === "python") return verifyPythonProof(res.stderr, inv.nonce);
  if (inv.kind === "ruby") {
    return verifyRubyProof(
      { stdout: res.stdout, stderr: res.stderr },
      inv.nonce,
    );
  }
  return { ok: true, reason: null };
}

function stripProofLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith(PROOF_PREFIX))
    .join("\n")
    .trimEnd();
}

export async function runVerifiedTestCommand(
  spec: { readonly command: string; readonly language: string },
  context: { readonly cwd: string } & RunTestCommandOptions,
): Promise<{
  readonly testRun: IsolatedCommandResult;
  readonly completion: { readonly ok: boolean; readonly reason: string | null };
}> {
  const networkSandbox =
    context.networkSandbox ?? (await detectNetworkSandbox());
  const inv = prepareVerifiedInvocation(spec.command, spec.language);
  return withIsolatedHome(context.isolatedHomeDir, async (homeDir) => {
    const res = await runIsolatedCommand({
      file: inv.file,
      args: inv.args,
      cwd: context.cwd,
      timeoutMs: context.timeoutMs ?? 15_000,
      maxBuffer: 2 * 1024 * 1024,
      isolatedHomeDir: homeDir,
      workDirIdentity: context.workDirIdentity ?? null,
      isolatedHomeIdentity: context.isolatedHomeIdentity ?? null,
      networkSandbox,
      ...(inv.stdinText === undefined ? {} : { stdinText: inv.stdinText }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    const completion = checkInvocationProof(inv, res);
    const cleanedRes: IsolatedCommandResult = {
      ...res,
      stdout: truncateKeepingTail(stripProofLines(res.stdout), 6000),
      stderr: truncateKeepingTail(stripProofLines(res.stderr), 6000),
    };
    return { testRun: cleanedRes, completion };
  });
}

export async function runTestCommand(
  command: string,
  context: { readonly cwd: string } & RunTestCommandOptions,
): Promise<IsolatedCommandResult> {
  const networkSandbox =
    context.networkSandbox ?? (await detectNetworkSandbox());
  const parsed = parseCommandArgv(command);
  const isPythonUnittest =
    parsed.file === "python3" &&
    parsed.args.includes("unittest") &&
    parsed.args.includes("discover");
  const file = parsed.file;
  const args = isPythonUnittest
    ? ["-I", "-B", "-c", PYTHON_UNITTEST_RUNNER]
    : parsed.args;
  const stdinText = isPythonUnittest
    ? JSON.stringify(parsePythonDiscoverFlags(parsed.args))
    : undefined;
  return withIsolatedHome(context.isolatedHomeDir, async (homeDir) => {
    const res = await runIsolatedCommand({
      file,
      args,
      cwd: context.cwd,
      timeoutMs: context.timeoutMs ?? 15_000,
      maxBuffer: 2 * 1024 * 1024,
      isolatedHomeDir: homeDir,
      workDirIdentity: context.workDirIdentity ?? null,
      isolatedHomeIdentity: context.isolatedHomeIdentity ?? null,
      networkSandbox,
      ...(stdinText === undefined ? {} : { stdinText }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    return {
      ...res,
      stdout: truncateKeepingTail(res.stdout, 6000),
      stderr: truncateKeepingTail(res.stderr, 6000),
    };
  });
}

export async function withCleanScoringWorkspace<T>(
  source: { readonly candidateDir: string; readonly files: readonly string[] },
  fn: (scoringDir: string) => Promise<T>,
): Promise<T> {
  const scoringDir = await mkdtemp(join(tmpdir(), "cloving-score-"));
  try {
    await copyHashedWorkspace(source.candidateDir, {
      dir: scoringDir,
      files: source.files,
    });
    return await fn(scoringDir);
  } finally {
    await rm(scoringDir, { recursive: true, force: true });
  }
}
