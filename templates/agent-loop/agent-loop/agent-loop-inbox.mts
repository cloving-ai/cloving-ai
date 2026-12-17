import { readFile } from "node:fs/promises";
import { absentFile, inboxOutput } from "./loop-files.mts";

const output = await inboxOutput(process.argv.slice(2), (file) =>
  readFile(file, "utf8").catch((error: unknown) => absentFile(error)),
);
process.stdout.write(output.stdout);
process.stderr.write(output.stderr);
process.exitCode = output.exitCode;
