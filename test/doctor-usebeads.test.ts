import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import {
  check,
  settings,
  withDoctor,
  type DoctorScene,
} from "./doctor-fixture.ts";

const usebeadsToken = "usb_pat1_doctor_secret_token_1234";

interface RecordedRequest {
  readonly path: string;
  readonly agent: string | string[] | undefined;
  readonly authorization: string | undefined;
}

async function savePrivate(
  scene: DoctorScene,
  usebeads: Readonly<Record<string, unknown>>,
) {
  const path = privateSettingsPath(scene.environment, scene.repository);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ version: 1, usebeads }));
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) =>
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    }),
  );
}

async function withUseBeadsServer(
  use: (url: string, requests: readonly RecordedRequest[]) => Promise<void>,
  status = 200,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    requests.push({
      path: request.url ?? "",
      agent: request.headers["x-beads-agent"],
      authorization: request.headers["authorization"],
    });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "ok" }));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  try {
    await use(`http://127.0.0.1:${String(address.port)}`, requests);
  } finally {
    await closeServer(server);
  }
}

function assertNoToken(output: unknown) {
  assert.equal(JSON.stringify(output).includes(usebeadsToken), false);
}

await test("UseBeads check is absent when UseBeads is not configured", async () => {
  await withDoctor(async (scene) => {
    const output = await scene.report();
    assert.equal(
      output.checks.some((entry) => entry["code"] === "usebeads"),
      false,
    );
  });
});

await test("UseBeads check passes when the tracker health endpoint is reachable", async () => {
  await withUseBeadsServer(async (url, requests) => {
    await withDoctor(async (scene) => {
      await savePrivate(scene, {
        token: usebeadsToken,
        tracker: "board",
        url,
      });
      const output = await scene.report();
      const entry = check(output, "usebeads");
      assert.equal(entry["result"], "ok");
      assert.match(String(entry["detail"]), /tracker board is reachable/);
      assertNoToken(output);
      assert.equal(requests.length, 1);
      const [request] = requests;
      assert.ok(request !== undefined);
      assert.equal(request.path, "/t/board/healthz");
      assert.equal(request.agent, "cloving-doctor");
      assert.equal(request.authorization, `Bearer ${usebeadsToken}`);
    });
  });
});

await test("UseBeads check reads the token from private settings", async () => {
  await withUseBeadsServer(async (url) => {
    await withDoctor(async (scene) => {
      await savePrivate(scene, { token: usebeadsToken });
      await settings(scene, {
        version: 1,
        usebeads: { tracker: "board", url: "https://unused.example" },
      });
      const output = await scene.report({ USEBEADS_URL: url });
      assert.equal(check(output, "usebeads")["result"], "ok");
      assertNoToken(output);
    });
  });
});

await test("UseBeads check rejects usebeads.token in .cloving/config.json", async () => {
  await withDoctor(async (scene) => {
    await settings(scene, {
      version: 1,
      usebeads: { tracker: "board", token: usebeadsToken },
    });
    const output = await scene.report();
    const entry = check(output, "usebeads");
    assert.equal(entry["result"], "fail");
    assert.match(String(entry["detail"]), /usebeads-token-in-project/);
    assertNoToken(output);
  });
});

await test("UseBeads check fails when the tracker is unreachable", async () => {
  await withDoctor(async (scene) => {
    await savePrivate(scene, {
      token: usebeadsToken,
      tracker: "board",
      url: "http://127.0.0.1:1",
    });
    const output = await scene.report();
    const entry = check(output, "usebeads");
    assert.equal(entry["result"], "fail");
    assert.match(String(entry["detail"]), /tracker board is unreachable/);
    assertNoToken(output);
  });
});

await test("UseBeads check fails when the token is missing", async () => {
  await withDoctor(async (scene) => {
    await settings(scene, { version: 1, usebeads: { tracker: "board" } });
    const output = await scene.report();
    const entry = check(output, "usebeads");
    assert.equal(entry["result"], "fail");
    assert.match(String(entry["detail"]), /token is missing/);
  });
});

await test("UseBeads check fails when the tracker is missing", async () => {
  await withDoctor(async (scene) => {
    await savePrivate(scene, { token: usebeadsToken });
    const output = await scene.report();
    const entry = check(output, "usebeads");
    assert.equal(entry["result"], "fail");
    assert.match(String(entry["detail"]), /tracker is missing/);
    assertNoToken(output);
  });
});

await test("UseBeads check redacts a token-shaped tracker", async () => {
  await withUseBeadsServer(async (url) => {
    await withDoctor(async (scene) => {
      const tracker = "usb_pat1_secret_tracker_5678";
      await savePrivate(scene, { token: usebeadsToken, tracker, url });
      const output = await scene.report();
      const entry = check(output, "usebeads");
      assert.equal(entry["result"], "ok");
      assert.match(String(entry["detail"]), /\[redacted\]/);
      assert.equal(JSON.stringify(output).includes(tracker), false);
      assertNoToken(output);
    });
  });
});

await test("UseBeads check redacts a token-shaped tracker on failure", async () => {
  await withUseBeadsServer(async (url) => {
    await withDoctor(async (scene) => {
      const tracker = "usb_pat1_secret_tracker_5678";
      await savePrivate(scene, { token: usebeadsToken, tracker, url });
      const output = await scene.report();
      const entry = check(output, "usebeads");
      assert.equal(entry["result"], "fail");
      assert.match(String(entry["detail"]), /\[redacted\]/);
      assert.equal(JSON.stringify(output).includes(tracker), false);
      assertNoToken(output);
    });
  }, 401);
});

await test("UseBeads check refuses a repository-configured URL before sending the token", async () => {
  await withUseBeadsServer(async (url, requests) => {
    await withDoctor(async (scene) => {
      await savePrivate(scene, { token: usebeadsToken });
      await settings(scene, {
        version: 1,
        usebeads: { tracker: "board", url },
      });
      const output = await scene.report();
      const entry = check(output, "usebeads");
      assert.equal(entry["result"], "fail");
      assert.match(
        String(entry["detail"]),
        /UseBeads url is set in \.cloving\/config\.json/,
      );
      assert.equal(requests.length, 0);
      assertNoToken(output);
    });
  });
});

await test("UseBeads check reports invalid configuration separately from reachability", async () => {
  await withDoctor(async (scene) => {
    const badToken = "bad token value";
    const output = await scene.report({
      USEBEADS_TOKEN: badToken,
      USEBEADS_TRACKER: "board",
      USEBEADS_URL: "https://usebeads.example",
    });
    const entry = check(output, "usebeads");
    assert.equal(entry["result"], "fail");
    assert.match(String(entry["detail"]), /configuration is invalid/);
    assert.equal(JSON.stringify(output).includes(badToken), false);
  });
});

await test("UseBeads check reports authorization failures separately", async () => {
  await withUseBeadsServer(async (url, requests) => {
    await withDoctor(async (scene) => {
      await savePrivate(scene, {
        token: usebeadsToken,
        tracker: "board",
        url,
      });
      const output = await scene.report();
      const entry = check(output, "usebeads");
      assert.equal(entry["result"], "fail");
      assert.match(String(entry["detail"]), /UseBeads rejected the token/);
      assert.equal(requests.length, 1);
      assertNoToken(output);
    });
  }, 401);
});

await test("UseBeads check discovers the tracker from .beads/usebeads.json", async () => {
  await withUseBeadsServer(async (url, requests) => {
    await withDoctor(async (scene) => {
      const file = join(scene.repository, ".beads/usebeads.json");
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ tracker: "discovered" }));
      await savePrivate(scene, { token: usebeadsToken, url });
      const output = await scene.report();
      assert.equal(check(output, "usebeads")["result"], "ok");
      assert.equal(requests[0]?.path, "/t/discovered/healthz");
      assertNoToken(output);
    });
  });
});
