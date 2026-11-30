import assert from "node:assert/strict";
import { test } from "node:test";
import { nativePiSelected } from "../src/harness-defaults.ts";
import { withDoctor } from "./doctor-fixture.ts";
import { initCli } from "./init-fixture.ts";
import {
  acceptedByVersion19,
  piBody,
  savedHarness,
  setupPi,
} from "./pi-factory-fixture.ts";
import { lines, noWorker, piFacts } from "./pi-setup-facts-fixture.ts";

const localRefusals: Readonly<Record<string, RegExp>> = {
  "1.5.2": /^$/,
  "1.5.3": /harness-unusable: unsupported-version/,
};

await test("#842 setup facts after factory setup keep the native Pi pin and give the 1.9.0 worker fact", () =>
  withDoctor(async (scene) => {
    const pi = await setupPi(scene, { kind: "file", version: "1.5.3" });
    for (const line of lines) {
      await scene.program("pi", piBody(line));
      const result = initCli(scene, {
        arguments: ["--harness", "pi"],
        environment: pi.environment,
      });
      assert.equal(result.status, acceptedByVersion19(line) ? 7 : 2, line);
      assert.deepEqual(await savedHarness(pi.file), pi.harness);
      const native = line === "1.5.2";
      assert.deepEqual(
        await piFacts(scene, pi.environment),
        [
          [{ name: "pi", version: native ? line : null, working: native }],
          native ? "native pi" : noWorker,
        ],
        line,
      );
    }
  }));

await test("#842 init --local keeps the native Pi pin for each Pi version line", () =>
  withDoctor(async (scene) => {
    const pi = await setupPi(scene, { kind: "file", version: "1.5.3" });
    for (const line of lines) {
      await scene.program("pi", piBody(line));
      const result = initCli(scene, {
        arguments: ["--local", "--harness", "pi"],
        environment: pi.environment,
      });
      assert.equal(result.status, line === "1.5.2" ? 0 : 2, line);
      assert.match(
        result.stderr,
        localRefusals[line] ?? /harness-unusable: no-version/,
        line,
      );
    }
    assert.deepEqual(await savedHarness(pi.file), pi.harness);
  }));

await test("#842 native Pi is selected by the worker, the saved name or a profile when no saved pi turn exists", () => {
  const text = { name: "pi", turn: ["pi", "{prompt}"] };
  const cases = [
    [{}, {}, false],
    [{ worker: "pi" }, {}, true],
    [{ harness: { name: "pi" } }, {}, true],
    [{ harness: { name: "mypi", turn: ["pi"] } }, {}, false],
    [{}, { native: { harness: "pi" } }, true],
    [{}, { other: { harness: "codex" }, plain: {} }, false],
    [{ worker: "pi", harness: text }, {}, false],
    [{ harness: text }, { native: { harness: "pi" } }, false],
    [{ worker: "pi", harness: { name: "mypi", turn: ["pi"] } }, {}, true],
  ] as const;
  for (const [settings, profiles, expected] of cases)
    assert.equal(
      nativePiSelected(settings, profiles),
      expected,
      JSON.stringify([settings, profiles]),
    );
});
