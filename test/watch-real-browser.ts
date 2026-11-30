import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, type SpawnOptions } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { testMilliseconds } from "./test-timing.ts";

function fields(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === "object");
  return { ...value };
}

interface Waiter {
  readonly resolve: (reply: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly method: string;
}

function pipeClosed(method: string): Error {
  return new Error(`Chrome closed the DevTools pipe during ${method}`);
}

function pipeWaiters(streams: readonly (Readable | Writable)[]) {
  const pending = new Map<number, Waiter>();
  const state = { closed: false };
  const closePipe = (): void => {
    state.closed = true;
    for (const waiter of pending.values())
      waiter.reject(pipeClosed(waiter.method));
  };
  for (const stream of streams) {
    stream.once("close", closePipe);
    stream.on("error", closePipe);
  }
  return { pending, closed: () => state.closed };
}

function protocol(input: Writable, output: Readable) {
  let sequence = 0;
  let buffered = "";
  const { pending, closed } = pipeWaiters([input, output]);
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffered += chunk;
    let boundary = buffered.indexOf("\0");
    while (boundary >= 0) {
      const reply = fields(JSON.parse(buffered.slice(0, boundary)));
      buffered = buffered.slice(boundary + 1);
      if (typeof reply["id"] === "number")
        pending.get(reply["id"])?.resolve(reply);
      boundary = buffered.indexOf("\0");
    }
  });
  return async (method: string, options: Record<string, unknown> = {}) => {
    const id = ++sequence;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = await new Promise<Record<string, unknown>>(
        (resolve, reject) => {
          if (closed()) {
            reject(pipeClosed(method));
            return;
          }
          timer = setTimeout(() => {
            reject(new Error(`Chrome timed out: ${method}`));
          }, testMilliseconds(15_000));
          pending.set(id, { resolve, reject, method });
          input.write(JSON.stringify({ id, method, ...options }) + "\0");
        },
      );
      assert.equal(reply["error"], undefined, JSON.stringify(reply));
      return fields(reply["result"]);
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
}

export function browserExecutable(
  platform: string,
  override: string | undefined,
): string {
  return (
    override ??
    (platform === "linux"
      ? "/usr/bin/google-chrome"
      : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
  );
}

export function browserArguments(directory: string): string[] {
  return [
    "--headless",
    "--use-mock-keychain",
    "--remote-debugging-pipe",
    `--user-data-dir=${directory}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-extensions",
  ];
}

export function browserSpawnOptions(platform: string) {
  return {
    detached: platform !== "win32",
    env: { ...process.env, NODE_V8_COVERAGE: undefined },
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  } satisfies SpawnOptions;
}

interface BrowserProcess {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdio: readonly ({ destroy(): unknown } | null | undefined)[];
  once(event: "exit", listener: () => void): unknown;
  kill(signal: NodeJS.Signals): boolean;
  unref(): void;
}

function killProcessGroup(child: BrowserProcess): void {
  if (child.pid !== undefined && process.platform !== "win32")
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // The group is gone already; the direct kill below is enough.
    }
  child.kill("SIGKILL");
}

export async function stopBrowserProcess(
  child: BrowserProcess,
  stop: {
    readonly waitMilliseconds: number;
    readonly killGroup?: (child: BrowserProcess) => void;
  },
): Promise<void> {
  const { waitMilliseconds, killGroup = killProcessGroup } = stop;
  const exited = new Promise<boolean>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(true);
    else
      child.once("exit", () => {
        resolve(true);
      });
  });
  killGroup(child);
  for (const stream of child.stdio) stream?.destroy();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, waitMilliseconds);
  });
  try {
    if (!(await Promise.race([exited, late]))) {
      child.unref();
      throw new Error(
        `Chrome (pid ${String(child.pid)}) did not exit within ${String(waitMilliseconds)} ms after SIGKILL`,
      );
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function realBrowser(signal?: AbortSignal) {
  const directory = await mkdtemp(join(tmpdir(), "cloving-watch-chrome-"));
  const executable = browserExecutable(
    process.platform,
    process.env["CLOVING_TEST_BROWSER"],
  );
  const child = spawn(
    executable,
    browserArguments(directory),
    browserSpawnOptions(process.platform),
  );
  await once(child, "spawn").catch(async (error: unknown) => {
    await rm(directory, { recursive: true, force: true });
    throw error;
  });
  const stop = (): void => {
    killProcessGroup(child);
  };
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  const input = child.stdio[3];
  const output = child.stdio[4];
  assert.ok(input instanceof Writable && output instanceof Readable);
  const command = protocol(input, output);
  return {
    command,
    async [Symbol.asyncDispose]() {
      signal?.removeEventListener("abort", stop);
      await stopBrowserProcess(child, {
        waitMilliseconds: testMilliseconds(10_000),
      });
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    },
    page: (viewport: { readonly width: number; readonly height: number }) =>
      browserPage(command, viewport),
  };
}

const settledScroll = `new Promise((resolve) => {
  const positions = () => JSON.stringify([
    [scrollX, scrollY],
    ...[...document.querySelectorAll("*")]
      .filter((node) => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight)
      .map((node) => [node.scrollLeft, node.scrollTop]),
  ]);
  let previous = positions();
  let still = 0;
  let frames = 0;
  const step = () => {
    const current = positions();
    still = current === previous ? still + 1 : 0;
    previous = current;
    frames += 1;
    if (still >= 3 || frames >= 600) resolve({});
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
})`;

async function pressTab(
  command: ReturnType<typeof protocol>,
  sessionId: string,
): Promise<void> {
  for (const type of ["rawKeyDown", "keyUp"])
    await command("Input.dispatchKeyEvent", {
      sessionId,
      params: { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
    });
}

async function attachedSession(
  command: ReturnType<typeof protocol>,
): Promise<string> {
  const created = await command("Target.createTarget", {
    params: { url: "about:blank" },
  });
  const attached = await command("Target.attachToTarget", {
    params: { targetId: created["targetId"], flatten: true },
  });
  const sessionId = attached["sessionId"];
  assert.ok(typeof sessionId === "string");
  return sessionId;
}

function inputActions(command: ReturnType<typeof protocol>, sessionId: string) {
  return {
    async move(point: { readonly x: number; readonly y: number }) {
      await command("Input.dispatchMouseEvent", {
        sessionId,
        params: { type: "mouseMoved", ...point },
      });
    },
    async press(key: {
      readonly key: string;
      readonly code: number;
      readonly text?: string;
    }) {
      const down = key.text === undefined ? "rawKeyDown" : "keyDown";
      for (const type of [down, "keyUp"])
        await command("Input.dispatchKeyEvent", {
          sessionId,
          params: {
            type,
            key: key.key,
            code: key.key,
            windowsVirtualKeyCode: key.code,
            ...(type === "keyDown" ? { text: key.text } : {}),
          },
        });
    },
    async type(text: string) {
      await command("Input.insertText", { sessionId, params: { text } });
    },
  };
}

async function browserPage(
  command: ReturnType<typeof protocol>,
  viewport: { readonly width: number; readonly height: number },
) {
  const sessionId = await attachedSession(command);
  await command("Emulation.setDeviceMetricsOverride", {
    sessionId,
    params: {
      ...viewport,
      deviceScaleFactor: 1,
      mobile: false,
    },
  });
  const evaluate = async (expression: string) => {
    const reply = await command("Runtime.evaluate", {
      sessionId,
      params: { expression, awaitPromise: true, returnByValue: true },
    });
    assert.equal(reply["exceptionDetails"], undefined, JSON.stringify(reply));
    return fields(fields(reply["result"])["value"]);
  };
  return {
    async navigate(url: string) {
      const result = await command("Page.navigate", {
        sessionId,
        params: { url },
      });
      assert.equal(result["errorText"], undefined, JSON.stringify(result));
    },
    evaluate: (expression: string) => evaluate(expression),
    async click(selector: string) {
      const center = await evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        node.scrollIntoView({ block: "center", inline: "center" });
        const box = node.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"])
        await command("Input.dispatchMouseEvent", {
          sessionId,
          params: { type, ...center, button: "left", clickCount: 1 },
        });
    },
    pressTab: () => pressTab(command, sessionId),
    ...inputActions(command, sessionId),
    async scroll(expression: string) {
      const gesture = await evaluate(expression);
      await command("Input.synthesizeScrollGesture", {
        sessionId,
        params: { ...gesture, speed: 10000, gestureSourceType: "mouse" },
      });
      await evaluate(settledScroll);
    },
  };
}
