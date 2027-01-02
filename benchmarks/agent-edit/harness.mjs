import { runHarnessIfMain } from "./lib/harness-cli.ts";
export {
  executeBenchmarkRun,
  executeTaskRun,
  loadCorpusManifest,
} from "./lib/harness-runner.ts";

await runHarnessIfMain(import.meta.url);
