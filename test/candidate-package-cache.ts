import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function entryContent(path: string, entry: Stats): Buffer {
  if (entry.isSymbolicLink()) return Buffer.from(readlinkSync(path));
  if (entry.isFile()) return readFileSync(path);
  return Buffer.alloc(0);
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export function candidatePackageKey(
  product: string,
  inputs: {
    readonly files: readonly string[];
    readonly folders: readonly string[];
    readonly runtime: string;
  },
): string {
  const names = [
    ...inputs.files,
    ...inputs.folders.flatMap((folder) =>
      readdirSync(join(product, folder), { recursive: true }).map((name) =>
        join(folder, String(name)),
      ),
    ),
  ].sort();
  const hash = createHash("sha256").update(inputs.runtime);
  for (const name of names) {
    const path = join(product, name);
    const entry = lstatSync(path);
    const content = entryContent(path, entry);
    hash.update(
      `\0${name}\0${entry.isDirectory() ? "d" : "f"}${String(content.length)}\0`,
    );
    hash.update(content);
  }
  return hash.digest("hex");
}

function ownerAlive(lock: string, waitMilliseconds: number): boolean {
  let owner: string;
  try {
    owner = readFileSync(join(lock, "owner"), "utf8");
  } catch {
    try {
      return Date.now() - statSync(lock).mtimeMs < waitMilliseconds;
    } catch {
      return true;
    }
  }
  try {
    process.kill(Number(owner), 0);
    return true;
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }
}

function claim(lock: string): boolean {
  try {
    mkdirSync(lock);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
    return false;
  }
  writeFileSync(join(lock, "owner"), String(process.pid));
  return true;
}

function publish(target: string, build: (directory: string) => void): void {
  const staging = mkdtempSync(`${target}.staging-`);
  try {
    build(staging);
    renameSync(staging, target);
  } catch (error) {
    if (!existsSync(target)) throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function buildLocked(target: string, build: (directory: string) => void): void {
  try {
    if (!existsSync(target)) publish(target, build);
  } finally {
    rmSync(`${target}.lock`, { recursive: true, force: true });
  }
}

export async function sharedCandidatePackage(input: {
  readonly cache: string;
  readonly key: string;
  readonly build: (directory: string) => void;
  readonly waitMilliseconds: number;
}): Promise<string> {
  const target = join(input.cache, input.key);
  const lock = `${target}.lock`;
  const deadline = Date.now() + input.waitMilliseconds;
  for (;;) {
    if (existsSync(target)) return target;
    if (claim(lock)) {
      buildLocked(target, input.build);
      return target;
    }
    if (!ownerAlive(lock, input.waitMilliseconds)) {
      publish(target, input.build);
      return target;
    }
    if (Date.now() > deadline)
      throw new Error("candidate-package-wait-timeout");
    await delay(100);
  }
}
