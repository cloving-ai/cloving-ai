import assert from "node:assert/strict";
import { test } from "node:test";
import { watchPageServer } from "./watch-page-server.ts";
import { realBrowser } from "./watch-real-browser.ts";
import { phases, sampleModel, sampleRun, sampleTurn } from "./watch-sample.ts";

const model = sampleModel([
  sampleRun({
    runId: "run-1",
    state: "running",
    code: "run-running",
    detail: "The run is in work.",
    decisions: [],
    phases: phases(["done", "done", "active"]),
    turns: [sampleTurn({ operationId: "operation-1" })],
  }),
]);

const measured = `(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  for (let attempt = 0; attempt < 300 && !document.querySelector(".steer-box"); attempt++) await frame();
  await frame();
  const box = document.querySelector(".steer-box").getBoundingClientRect();
  const transcript = document.querySelector(".transcript").getBoundingClientRect();
  const field = document.querySelector(".steer-box textarea").getBoundingClientRect();
  return {
    beside: box.left >= transcript.right && box.top < transcript.bottom && box.bottom > transcript.top,
    under: box.top >= transcript.bottom && Math.abs(box.left - transcript.left) < 2,
    inWindow: field.width > 200 && field.left >= 0 && field.right <= innerWidth && field.top >= 0 && field.bottom <= innerHeight,
  };
})()`;

const scrolled = `(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  for (let attempt = 0; attempt < 300 && !document.querySelector(".steer-box"); attempt++) await frame();
  document.querySelector(".run-transcripts").style.minHeight = "3000px";
  scrollTo(0, 1200);
  await frame();
  await frame();
  const box = document.querySelector(".steer-box").getBoundingClientRect();
  const banner = document.querySelector(".banner").getBoundingClientRect();
  return { scrolled: scrollY, clear: box.top >= banner.bottom, inWindow: box.bottom <= innerHeight };
})()`;

await test("CLV-401 the note box stays in the window under the banner while the person scrolls a long transcript", async () => {
  await using browser = await realBrowser();
  await using fixture = await watchPageServer(model, {
    hash: "#run=run-1",
    token: "a".repeat(64),
  });
  const page = await browser.page({ width: 1280, height: 900 });
  await page.navigate(fixture.url);
  assert.deepEqual(await page.evaluate(scrolled), {
    scrolled: 1200,
    clear: true,
    inWindow: true,
  });
});

await test("CLV-401 the note box is beside the transcript in the run detail and the full-screen view, and under it in a narrow window", async () => {
  await using browser = await realBrowser();
  for (const hash of [
    "#run=run-1",
    "#run=run-1&turn=operation-1&view=terminal",
  ]) {
    await using fixture = await watchPageServer(model, {
      hash,
      token: "a".repeat(64),
    });
    for (const [width, place] of [
      [1280, { beside: true, under: false, inWindow: true }],
      [700, { beside: false, under: true, inWindow: true }],
    ] as const) {
      const page = await browser.page({ width, height: 900 });
      await page.navigate(fixture.url);
      assert.deepEqual(await page.evaluate(measured), place, hash);
    }
  }
});
