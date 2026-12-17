import { readFile } from "node:fs/promises";
import { absentFile, stateReadOutput } from "./loop-files.mts";

const output = await stateReadOutput(process.argv.slice(2), (file) =>
  readFile(file, "utf8").catch((error: unknown) => absentFile(error)),
);
process.stdout.write(output.stdout);
process.stderr.write(output.stderr);
process.exitCode = output.exitCode;
