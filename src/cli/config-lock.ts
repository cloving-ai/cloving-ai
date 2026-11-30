import { randomUUID } from "node:crypto";
import { lstat, readlink, symlink, unlink } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

interface Lock {
  readonly path: string;
  readonly owner: string;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

type Holder =
  | { readonly state: "free" }
  | { readonly state: "held"; readonly owner: string }
  | { readonly state: "changing" };

async function isSymlink(path: string): Promise<boolean | undefined> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

// A lock is only ever created with symlink(), but macOS can fail readlink()
// with EINVAL while another process unlinks or recreates that symlink. EINVAL
// alone cannot tell that apart from a regular file at the lock path, so lstat()
// decides: a symlink that could not be read is still a held lock.
async function holder(path: string): Promise<Holder> {
  try {
    return { state: "held", owner: await readlink(path) };
  } catch (error) {
    if (hasCode(error, "ENOENT")) return { state: "free" };
    if (!hasCode(error, "EINVAL")) throw error;
    const symlinked = await isSymlink(path);
    if (symlinked === false) throw error;
    return symlinked === undefined ? { state: "free" } : { state: "changing" };
  }
}

function heldBy(current: Holder, owner: string): boolean {
  return current.state === "held" && current.owner === owner;
}

function stopped(value: string): boolean {
  const [pid] = value.split("-");
  if (pid === undefined || !/^[1-9][0-9]*$/.test(pid)) return false;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return hasCode(error, "ESRCH");
  }
}

export async function releaseSettingsLock(lock: Lock): Promise<void> {
  if (heldBy(await holder(lock.path), lock.owner)) await unlink(lock.path);
}

async function reclaim(
  path: string,
  input: { readonly previous: string; readonly deadline: number },
): Promise<void> {
  const guard = await acquireSettingsLock(`${path}.reap`, input.deadline);
  try {
    if (heldBy(await holder(path), input.previous)) await unlink(path);
  } finally {
    await releaseSettingsLock(guard);
  }
}

export async function acquireSettingsLock(
  path: string,
  deadline = Date.now() + 10000,
): Promise<Lock> {
  const lock = { path, owner: `${String(process.pid)}-${randomUUID()}` };
  while (Date.now() < deadline) {
    try {
      await symlink(lock.owner, path);
      return lock;
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    const current = await holder(path);
    if (current.state === "held" && stopped(current.owner))
      await reclaim(path, { previous: current.owner, deadline });
    else await setTimeout(Math.min(25, Math.max(1, deadline - Date.now())));
  }
  throw new Error("settings-locked");
}
