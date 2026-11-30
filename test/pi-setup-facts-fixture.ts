import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { initPromptFacts } from "../src/cli/init-prompt-command.ts";
import { withDoctor, type DoctorScene } from "./doctor-fixture.ts";
import {
  acceptedByVersion19,
  piBody,
  probe,
  saveSelection,
  setupPi,
  versionLines,
} from "./pi-factory-fixture.ts";

export const lines = [...versionLines, "pi version 1.5.3: error"];
export const noWorker = "no worker; ask for harness.turn";

export const selections = [
  {
    case: "no saved harness",
    native: "no",
    worker: () => "native claude",
  },
  {
    case: "a custom mypi turn",
    native: "no",
    harness: { name: "mypi", turn: ["pi", "-p", "{prompt}"] },
    worker: () => "one-shot mypi",
  },
  {
    case: "CLOVING_WORKER=pi",
    native: "yes",
    environment: { CLOVING_WORKER: "pi" },
    worker: (line: string) => (line === "1.5.2" ? "native pi" : noWorker),
  },
  {
    case: "a profile with harness pi",
    native: "yes",
    profiles: { native: { harness: "pi" } },
    worker: () => "native claude",
  },
] as const;

type Selection = (typeof selections)[number];

export function selectionTitle(selection: Selection): string {
  return `#842 setup facts for ${selection.case} ${selection.native === "yes" ? "keep the native Pi pin" : "give the 1.9.0 Pi discovery"}`;
}

export async function piFacts(
  scene: DoctorScene,
  environment: NodeJS.ProcessEnv,
) {
  const facts = await initPromptFacts({
    repository: scene.repository,
    environment,
    probe,
  });
  return [facts.harnesses.filter((entry) => entry.name === "pi"), facts.worker];
}

export function selectionFacts(selection: Selection): Promise<void> {
  return withDoctor(async (scene) => {
    const pi = await setupPi(scene, { kind: "file", version: "1.5.3" });
    const environment = {
      ...pi.environment,
      ...("environment" in selection ? selection.environment : {}),
    };
    if ("harness" in selection) await saveSelection(pi.file, selection.harness);
    if ("profiles" in selection) {
      await mkdir(dirname(pi.file), { recursive: true });
      await writeFile(
        pi.file,
        JSON.stringify({ version: 1, profiles: selection.profiles }),
      );
    }
    for (const line of lines) {
      await scene.program("pi", piBody(line));
      const working =
        selection.native === "yes"
          ? line === "1.5.2"
          : acceptedByVersion19(line);
      assert.deepEqual(
        await piFacts(scene, environment),
        [
          [{ name: "pi", version: working ? line : null, working }],
          selection.worker(line),
        ],
        line,
      );
    }
  });
}
