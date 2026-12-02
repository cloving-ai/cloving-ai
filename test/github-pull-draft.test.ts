import assert from "node:assert/strict";
import { test } from "node:test";
import { git, resultOf } from "./claude-worker-fixture.ts";
import {
  committed,
  pullBody as body,
  pullTitle as title,
  treeOf as tree,
  withGithub,
  type GithubScene,
} from "./github-worker-fixture.ts";

const nonBooleans: readonly unknown[] = ["true", "false", 1, 0, null, {}, []];

function created(scene: GithubScene): readonly (readonly string[])[] {
  return scene
    .state()
    .calls.filter((parts) => parts[0] === "pr" && parts[1] === "create");
}

function pushed(scene: GithubScene): string {
  return git(scene.origin, ["branch", "--list", "cloving/ticket-one"]);
}

function converted(scene: GithubScene): readonly (readonly string[])[] {
  return scene
    .state()
    .calls.filter((parts) => parts[0] === "pr" && parts[1] === "ready");
}

async function opened(
  scene: GithubScene,
  payload: Readonly<Record<string, unknown>>,
) {
  const worker = scene.worker();
  await scene.perform(worker, { method: "prepare", payload: {} });
  committed(tree(scene), { name: "one.ts", text: "1;\n" });
  const report = await scene.perform(worker, {
    method: "open-pr",
    payload: { title, body, ...payload },
  });
  return { worker, report };
}

await test("CLV-389 open-pr with draft true opens a GitHub draft with gh pr create --draft", () =>
  withGithub(async (scene) => {
    const { report } = await opened(scene, { draft: true });
    assert.equal(report.outcome, "completed", JSON.stringify(report));
    assert.equal(resultOf(report.result)["number"], 1);
    assert.deepEqual(
      scene.state().prs.map((pull) => pull["draft"]),
      [true],
    );
    assert.equal(created(scene).length, 1);
    assert.ok(created(scene)[0]?.includes("--draft"));
  }));

await test("CLV-389 open-pr with draft false opens a ready pull request", () =>
  withGithub(async (scene) => {
    const { report } = await opened(scene, { draft: false });
    assert.equal(report.outcome, "completed", JSON.stringify(report));
    assert.deepEqual(
      scene.state().prs.map((pull) => pull["draft"]),
      [false],
    );
  }));

await test("CLV-389 open-pr with no draft field opens a ready pull request", () =>
  withGithub(async (scene) => {
    const { report } = await opened(scene, {});
    assert.equal(report.outcome, "completed", JSON.stringify(report));
    assert.deepEqual(
      scene.state().prs.map((pull) => pull["draft"]),
      [false],
    );
  }));

await test("CLV-389 open-pr with no draft field passes no --draft flag", () =>
  withGithub(async (scene) => {
    await opened(scene, {});
    assert.equal(created(scene).length, 1);
    assert.equal(created(scene)[0]?.includes("--draft"), false);
  }));

await test("CLV-389 open-pr with draft false passes no --draft flag", () =>
  withGithub(async (scene) => {
    await opened(scene, { draft: false });
    assert.equal(created(scene)[0]?.includes("--draft"), false);
  }));

await test("CLV-389 open-pr refuses a draft that is not a boolean with invalid-payload, and pushes and creates nothing", async () => {
  for (const draft of nonBooleans)
    await withGithub(async (scene) => {
      const { report } = await opened(scene, { draft });
      assert.deepEqual(
        [report.outcome, report.reason],
        ["failed", "invalid-payload"],
        JSON.stringify(draft),
      );
      assert.deepEqual(scene.state().prs, []);
      assert.equal(created(scene).length, 0);
      assert.equal(pushed(scene), "");
    });
});

for (const [name, first] of [
  ["ready", {}],
  ["draft", { draft: true }],
] as const)
  await test(`CLV-389 a later open-pr pushes new commits to an existing ${name} pull request and leaves its draft state alone, whatever draft and replaceBody say`, () =>
    withGithub(async (scene) => {
      const { worker } = await opened(scene, first);
      const state = "draft" in first;
      const later: readonly Readonly<Record<string, unknown>>[] = [
        { draft: true },
        { draft: false },
        {},
        { draft: true, replaceBody: true },
        { draft: false, replaceBody: true },
        { replaceBody: true },
      ];
      let kept = body;
      for (const [index, payload] of later.entries()) {
        const revised = `Revised ${String(index)}.`;
        const file = `later-${String(index)}.ts`;
        const newest = committed(tree(scene), { name: file, text: "2;\n" });
        const again = await scene.perform(worker, {
          method: "open-pr",
          payload: { title, body: revised, ...payload },
        });
        assert.equal(again.outcome, "completed", JSON.stringify(again));
        assert.equal(resultOf(again.result)["commit"], newest);
        assert.equal(
          git(scene.origin, ["rev-parse", "refs/heads/cloving/ticket-one"]),
          newest,
        );
        assert.equal(
          scene.state().prs[0]?.["body"],
          "replaceBody" in payload ? revised : kept,
        );
        kept = String(scene.state().prs[0]?.["body"]);
        assert.deepEqual(
          scene.state().prs.map((pull) => pull["draft"]),
          [state],
        );
      }
      assert.equal(created(scene).length, 1);
      assert.equal(converted(scene).length, 0);
      assert.equal(
        scene.state().calls.filter((parts) => parts.includes("--draft")).length,
        state ? 1 : 0,
      );
    }));
