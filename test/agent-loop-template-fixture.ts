import { fileURLToPath } from "node:url";
import { developFiles } from "./develop-template-flow-fixture.ts";
import { replaced, selected } from "./rescue-template-options-fixture.ts";

export const agentLoopTemplate = fileURLToPath(
  new URL("../templates/agent-loop", import.meta.url),
);
export const packedAgentLoopSources = [
  "templates/agent-loop/agent-loop.test.ts",
  "templates/agent-loop/agent-loop.ts",
  "templates/agent-loop/agent-loop/agent-loop-inbox.mts",
  "templates/agent-loop/agent-loop/agent-loop-state-read.mts",
  "templates/agent-loop/agent-loop/agent-loop-state-write.mts",
  "templates/agent-loop/agent-loop/gate.ts",
  "templates/agent-loop/agent-loop/handoff.ts",
  "templates/agent-loop/agent-loop/inbox.ts",
  "templates/agent-loop/agent-loop/loop-files.mts",
  "templates/agent-loop/agent-loop/scenarios.ts",
  "templates/agent-loop/agent-loop/state.ts",
  "templates/agent-loop/agent-loop/turn.ts",
];
export const agentLoopSelections = [{ act: "ask" }, { act: "now" }];

export async function configuredAgentLoopFiles(
  selection: { readonly act: string },
  directory: string = agentLoopTemplate,
): Promise<Record<string, string>> {
  const files = await developFiles(directory);
  if (selection.act === "now")
    replaced(files, {
      path: "agent-loop.ts",
      from: "askPerson as approveHandoff",
      to: "handOffAtOnce as approveHandoff",
    });
  selected(files, { path: "agent-loop/scenarios.ts", selection });
  return files;
}
