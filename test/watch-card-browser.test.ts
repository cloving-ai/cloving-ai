import { activeSchedule, scheduleModel } from "./watch-schedule-fixture.ts";
import { boardTime } from "./watch-board-fixture.ts";
import { exampleCardForms, multilineCardForm } from "./watch-action-fixture.ts";
import {
  browserArguments,
  browserExecutable,
  browserSpawnOptions,
  stopBrowserProcess,
} from "./watch-real-browser.ts";
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { WatchModel } from "../src/cli/watch-render.ts";
import { shownWait, waitModel } from "./command-wait-display-fixture.ts";
import { test } from "node:test";
import { testMilliseconds } from "./test-timing.ts";
import { pageDocument } from "../src/cli/watch-page.ts";
import type { CardForm } from "../src/cli/watch-run-input.ts";
import { boardModel } from "./watch-board-fixture.ts";
import { realBrowser } from "./watch-real-browser.ts";

interface BoardOptions {
  readonly form?: CardForm | undefined;
  readonly model?: WatchModel;
}

async function cardBoard(
  workflowId = "idea-to-issue",
  options: BoardOptions = {},
) {
  const library = await readFile(new URL(import.meta.resolve("preact")));
  const page = pageDocument("a".repeat(64)).replace(
    /<link rel="stylesheet"[^>]*>/,
    "",
  );
  const streams = new Set<ServerResponse>();
  let model = options.model ?? {
    ...boardModel([], { workflows: [workflowId] }),
    cardForms: options.form === undefined ? exampleCardForms() : [options.form],
  };
  const server = createServer((request, response) => {
    if (request.url === "/preact.mjs") {
      response
        .writeHead(200, { "content-type": "text/javascript" })
        .end(library);
      return;
    }
    if (request.url === "/data.json") {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(model));
      return;
    }
    if (request.url === "/events") {
      streams.add(response);
      response.on("close", () => streams.delete(response));
      response
        .writeHead(200, { "content-type": "text/event-stream" })
        .write("data: ready\n\n");
      return;
    }
    response
      .writeHead(200, {
        "content-type": "text/html",
        "content-security-policy": "default-src 'self' 'unsafe-inline' data:",
      })
      .end(page);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    url: `http://127.0.0.1:${String(address.port)}/#workflow=${workflowId}`,
    update(next: WatchModel) {
      model = next;
      for (const stream of streams) stream.write("data: refreshed\n\n");
    },
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
    },
  };
}

for (const [workflowId, form, focused] of [
  ["idea-to-issue", undefined, "input"],
  [multilineCardForm.workflowId, multilineCardForm, "textarea"],
] as const)
  await test(`CLV-135 opening ${workflowId} focuses its input so immediate Escape closes it`, async () => {
    await using board = await cardBoard(workflowId, { form });
    await using browser = await realBrowser();
    const page = await browser.page({ width: 800, height: 700 });
    await page.navigate(board.url);
    const result = await page.evaluate(`new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("board not loaded")); }, 5000);
    const timer = setInterval(() => {
      const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "+ Add a card");
      if (!button) return;
      clearInterval(timer); clearTimeout(timeout);
      button.focus(); button.click();
      const focused = document.activeElement?.localName;
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      resolve({ focused, forms: document.querySelectorAll("form").length });
    }, 20);
  })`);
    assert.equal(result["focused"], focused);
    assert.equal(result["forms"], 0);
  });

for (const [workflowId, modifiers, form] of [
  ["develop", {}, undefined],
  ["idea-to-issue", {}, undefined],
  [multilineCardForm.workflowId, { ctrlKey: true }, multilineCardForm],
  [multilineCardForm.workflowId, { metaKey: true }, multilineCardForm],
  [
    "review-corpus",
    {},
    {
      workflowId: "review-corpus",
      source: "input",
      fields: [
        {
          name: "requestSubmit",
          label: "Request",
          multiline: false,
          optional: false,
        },
      ],
    },
  ],
] as const) {
  await test(`CLV-135 ${workflowId} keyboard submit ${JSON.stringify(modifiers)} validates required fields before a request`, async () => {
    await using board = await cardBoard(workflowId, { form });
    await using browser = await realBrowser();
    const page = await browser.page({ width: 800, height: 700 });
    await page.navigate(board.url);
    const result = await page.evaluate(`new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("board not loaded")); }, 5000);
      const timer = setInterval(() => {
        const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "+ Add a card");
        if (!button) return;
        clearInterval(timer); clearTimeout(timeout);
        button.click(); resolve({});
      }, 20);
    }).then(async () => {
      const submissions = [];
      globalThis.fetch = async (address, options) => {
        submissions.push(JSON.parse(options.body));
        return { ok: true, json: async () => ({ kind: "result", result: { runId: "run-keyboard" } }) };
      };
      let invalid = 0;
      const form = document.querySelector("form");
      form.addEventListener("invalid", () => { invalid++; }, true);
      form.querySelector("button[type=submit]").click();
      const field = form.querySelector("input, textarea");
      const press = () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...${JSON.stringify(modifiers)} }));
      press();
      await new Promise(resolve => setTimeout(resolve, 0));
      const emptyRequests = submissions.length;
      field.value = "192";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      press();
      await new Promise(resolve => setTimeout(resolve, 0));
      return { invalid, emptyRequests, submissions, message: form.querySelector("[role=status]").textContent };
    })`);
    assert.equal(result["emptyRequests"], 0);
    assert.equal(result["invalid"], 2);
    assert.ok(Array.isArray(result["submissions"]));
    assert.equal(result["submissions"].length, 1);
    assert.equal(result["message"], "Run run-keyboard is admitted");
  });
}

await test("CLV-136 browser checks select the native Chrome executable and preserve overrides", () => {
  assert.equal(browserExecutable("linux", undefined), "/usr/bin/google-chrome");
  assert.equal(
    browserExecutable("darwin", undefined),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );
  assert.equal(
    browserExecutable("linux", "/synthetic/browser"),
    "/synthetic/browser",
  );
});

await test("CLV-238 the browser run card and detail refresh wait times and freeze at settlement", async () => {
  await using board = await cardBoard("review-queue", { model: waitModel() });
  await using browser = await realBrowser();
  const page = await browser.page({ width: 1000, height: 800 });
  await page.navigate(board.url);
  const snapshots = [
    shownWait,
    { ...shownWait, remainingSeconds: 2_159_999 },
    {
      ...shownWait,
      remainingSeconds: 2_159_999,
      state: "failed",
      nextCheckAt: null,
      reason: "command-wait-invalid-output",
    },
  ];
  for (const wait of snapshots) {
    board.update(waitModel(wait));
    const expected = `${String(wait.remainingSeconds)} s left`;
    for (const view of ["board", "detail"]) {
      const hash =
        view === "board"
          ? "workflow=review-queue"
          : "workflow=review-queue&run=run-1";
      const result = await page.evaluate(`new Promise((resolve, reject) => {
        location.hash = ${JSON.stringify(hash)};
        const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("wait display not refreshed")); }, 5000);
        const timer = setInterval(() => {
          const root = document.querySelector(${JSON.stringify(view === "board" ? ".card" : ".run-usage")});
          const html = document.body.textContent;
          if (!root || !html.includes(${JSON.stringify(expected)}) || !html.includes(${JSON.stringify(wait.reason ?? "waiting")})) return;
          clearInterval(timer); clearTimeout(timeout); resolve({ html });
        }, 20);
      })`);
      const html = String(result["html"]);
      assert.ok(html.includes(expected));
      assert.ok(html.includes(String(wait.deadline)));
      assert.ok(html.includes(wait.nextCheckAt ?? "next check none"));
      assert.match(html, /1 of 2 effect units/);
      assert.doesNotMatch(html, /browser-(input|stdout|stderr|output)-fixture/);
    }
  }
  board.update({
    ...waitModel(snapshots[2]),
    updatedAt: "2026-10-25T00:00:00.000Z",
  });
  const frozen = await page.evaluate(
    `new Promise(resolve => setTimeout(() => resolve({ html: document.body.textContent }), 100))`,
  );
  assert.match(String(frozen["html"]), /2159999 s left/);
  assert.match(String(frozen["html"]), /command-wait-invalid-output/);
});

await test("CLV-247 the browser board refreshes schedule states and marks scheduled cards and details", async () => {
  await using board = await cardBoard("review-queue", {
    model: scheduleModel(),
  });
  await using browser = await realBrowser();
  const page = await browser.page({ width: 1000, height: 800 });
  await page.navigate(board.url);
  for (const state of ["active", "paused", "stopped"] as const) {
    const schedule = {
      ...activeSchedule,
      state,
      nextAt: state === "active" ? activeSchedule.nextAt : null,
      stoppedAt: state === "stopped" ? Date.parse(boardTime) : null,
      failuresInRow: state === "stopped" ? 3 : 0,
    };
    board.update(scheduleModel(schedule));
    const output = await page.evaluate(`new Promise((resolve, reject) => {
      location.hash = "workflow=review-queue";
      const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("schedule display not refreshed")); }, 5000);
      const timer = setInterval(() => {
        const board = document.querySelector(".board");
        const text = board?.textContent ?? "";
        if (!text.includes(${JSON.stringify(`every 300 s, ${state}`)})) return;
        clearInterval(timer); clearTimeout(timeout);
        resolve({ text, cards: [...board.querySelectorAll(".card")].map(card => card.textContent) });
      }, 20);
    })`);
    const text = String(output["text"]);
    assert.ok(text.includes(`Schedule review-queue: every 300 s, ${state}`));
    assert.equal(text.includes("next run at"), state === "active");
    assert.equal(text.includes("stopped at"), state === "stopped");
    const cards = output["cards"];
    assert.ok(Array.isArray(cards));
    assert.equal(
      cards.filter((card: unknown) => String(card).includes("scheduled 12"))
        .length,
      1,
    );
  }
  const detail = await page.evaluate(`new Promise((resolve, reject) => {
    location.hash = "workflow=review-queue&run=scheduled-run";
    const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("scheduled detail not loaded")); }, 5000);
    const timer = setInterval(() => {
      if (!document.querySelector(".run-usage")) return;
      clearInterval(timer); clearTimeout(timeout); resolve({ text: document.body.textContent });
    }, 20);
  })`);
  assert.match(String(detail["text"]), /scheduled 12/);
});

await test("the test browser uses a mock keychain, so macOS shows no keychain dialog", () => {
  const options = browserArguments("/private/var/folders/browser");
  assert.ok(options.includes("--use-mock-keychain"));
  assert.ok(options.includes("--headless"));
  assert.ok(options.includes("--user-data-dir=/private/var/folders/browser"));
});

await test("the test browser starts in its own process group, so stopping it reaches every Chrome process", () => {
  assert.equal(browserSpawnOptions("darwin").detached, true);
  assert.equal(browserSpawnOptions("linux").detached, true);
  assert.equal(browserSpawnOptions("win32").detached, false);
});

function processGone(pid: number): boolean {
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
  }).stdout.trim();
  return state === "" || state.startsWith("Z");
}

function endGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group has ended already.
  }
}

function processHandles(): number {
  return process
    .getActiveResourcesInfo()
    .filter((resource) => resource === "ProcessWrap").length;
}

await test("a browser that does not exit after SIGKILL fails within the wait, names the process, and stops holding the test process open", async () => {
  const before = processHandles();
  const stuck = spawn("sleep", ["600"], browserSpawnOptions(process.platform));
  try {
    await once(stuck, "spawn");
    const started = Date.now();
    await assert.rejects(
      stopBrowserProcess(stuck, {
        waitMilliseconds: 50,
        killGroup: () => undefined,
      }),
      {
        message: `Chrome (pid ${String(stuck.pid)}) did not exit within 50 ms after SIGKILL`,
      },
    );
    assert.ok(Date.now() - started < 5000);
    assert.equal(processHandles(), before);
  } finally {
    endGroup(stuck.pid);
  }
});

await test("stopping the browser kills its whole process group, and a held pipe does not keep the wait open", async () => {
  const child = spawn("/bin/sh", ["-c", "sleep 600 & echo $!; wait"], {
    ...browserSpawnOptions(process.platform),
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    child.stdout.setEncoding("utf8");
    const chunks: unknown[] = await once(child.stdout, "data");
    const line = chunks[0];
    assert.ok(typeof line === "string");
    const helper = Number(line.trim());
    assert.ok(Number.isInteger(helper) && helper > 0);
    await stopBrowserProcess(child, {
      waitMilliseconds: testMilliseconds(10_000),
    });
    const deadline = Date.now() + testMilliseconds(5000);
    while (!processGone(helper) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(processGone(helper), `helper ${String(helper)} still runs`);
  } finally {
    endGroup(child.pid);
  }
});

await test("aborting the browser signal stops Chrome, and a pending command fails at once with a clear error", async () => {
  const controller = new AbortController();
  await using browser = await realBrowser(controller.signal);
  const page = await browser.page({ width: 400, height: 300 });
  const pending = page.evaluate("new Promise(() => {})");
  const started = Date.now();
  controller.abort();
  await assert.rejects(pending, {
    message: "Chrome closed the DevTools pipe during Runtime.evaluate",
  });
  assert.ok(Date.now() - started < testMilliseconds(10_000));
});
