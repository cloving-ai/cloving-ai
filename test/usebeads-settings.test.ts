import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  resolveUseBeadsSettings,
  useBeadsStatus,
} from "../src/usebeads/settings.ts";
import { settingsScene } from "./project-settings-fixture.ts";
import { fix, thrown, token } from "./usebeads-client-fixture.ts";
await test("UseBeads settings reject project tokens and redact status", () => {
  const fixture = settingsScene();
  const { environment, repository } = fixture;
  try {
    const project = { version: 1, usebeads: { tracker: "p", token } };
    fixture.write(fixture.project, project);
    const error = thrown(() =>
      resolveUseBeadsSettings({ environment, repository }),
    );
    assert.equal(error.message, fix);
    const status = useBeadsStatus({
      token,
      tracker: "demo",
      url: "http://x",
      workerActor: "A",
      readyLabel: "r",
    });
    assert.ok(!status.includes(token) && status.includes("token=[redacted]"));
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
await test("UseBeads settings resolve precedence and discovery", () => {
  const { repository: repo, ...fixture } = settingsScene();
  try {
    const read = (env: Readonly<NodeJS.ProcessEnv> = fixture.environment) =>
      resolveUseBeadsSettings({ environment: env, repository: repo });
    const show = (env?: NodeJS.ProcessEnv) => JSON.stringify(read(env));
    const write = (path: string, usebeads: Record<string, string>) => {
      fixture.write(path, { version: 1, usebeads });
    };
    const beads = join(repo, ".beads/usebeads.json");
    mkdirSync(join(repo, ".beads"), { recursive: true });
    writeFileSync(beads, '{"tracker":"b"}');
    assert.equal(show(), '{"tracker":"b"}');
    write(fixture.project, { tracker: "p", url: "http://p" });
    assert.equal(show(), '{"tracker":"p","url":"http://p"}');
    write(fixture.privateFile, {
      token: "usb_pat1_p",
      tracker: "v",
      url: "https://v",
      workerActor: "V",
      readyLabel: "R",
    });
    const stored =
      '{"token":"usb_pat1_p","tracker":"v","url":"https://v","workerActor":"V","readyLabel":"R"}';
    assert.equal(show(), stored);
    const env: NodeJS.ProcessEnv = { ...fixture.environment };
    env["USEBEADS_API_KEY"] = "usb_pat1_a";
    env["USEBEADS_TRACKER"] = "e";
    env["USEBEADS_URL"] = "http://e";
    const fromKey =
      '{"token":"usb_pat1_a","tracker":"e","url":"http://e","workerActor":"V","readyLabel":"R"}';
    assert.equal(show(env), fromKey);
    env["USEBEADS_TOKEN"] = "usb_pat1_t";
    env["USEBEADS_TRACKER"] = "";
    env["USEBEADS_URL"] = "";
    const fromToken =
      '{"token":"usb_pat1_t","tracker":"v","url":"https://v","workerActor":"V","readyLabel":"R"}';
    assert.equal(show(env), fromToken);
    for (const path of [fixture.project, fixture.privateFile]) rmSync(path);
    for (const [contents, pattern] of [
      ["not json", /invalid-usebeads-json/],
      ["[]", /invalid-usebeads-json/],
      ['{"tracker":5}', /invalid-usebeads-tracker/],
      ['{"tracker":" "}', /invalid-usebeads-tracker/],
    ] as const) {
      writeFileSync(beads, contents);
      assert.throws(read, pattern);
    }
    writeFileSync(beads, "{}");
    const empty =
      "usebeads: token=missing tracker=unset url=default workerActor=unset readyLabel=unset";
    assert.equal(useBeadsStatus(read()), empty);
    rmSync(beads);
    assert.equal(show(), "{}");
    mkdirSync(beads);
    assert.throws(read, /unreadable-usebeads-file/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
