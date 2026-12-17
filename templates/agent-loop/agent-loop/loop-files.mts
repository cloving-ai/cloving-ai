export interface ScriptOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface LoopState {
  readonly handled: readonly string[];
  readonly notes: string;
}

export type ReadText = (file: string) => Promise<string | null>;
export type WriteText = (file: string, text: string) => Promise<void>;

export const inboxLimit = 20;
export const inboxBytes = 512 * 1024;
const encoder = new TextEncoder();
const inboxUsage =
  "Give the absolute paths of the inbox file and the state file as the only two arguments.";
const stateUsage =
  "Give the absolute path of the state file as the only argument.";
const stateRule =
  'The state must be {"handled": ["<id>"], "notes": "<notes>"}.';

export function absentFile(error: unknown): null {
  if (error instanceof Error && "code" in error && error.code === "ENOENT")
    return null;
  throw error;
}

function json(text: string, refusal: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    throw new Error(refusal);
  }
}

function fields(
  value: unknown,
  refusal: string,
): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(refusal);
  return Object.fromEntries(Object.entries(value));
}

function itemsOf(
  text: string,
  file: string,
): readonly { readonly id: string; readonly text: string }[] {
  const refusal = `The file ${file} is not an agent-loop inbox. Give a JSON array of {"id": "<id>", "text": "<text>"} items.`;
  const value = json(text, refusal);
  if (!Array.isArray(value)) throw new Error(refusal);
  return value.map((item: unknown) => {
    const { id, text } = fields(item, refusal);
    if (typeof id !== "string" || id.trim() === "" || typeof text !== "string")
      throw new Error(refusal);
    return { id, text };
  });
}

function stateOf(value: unknown, refusal: string): LoopState {
  const { handled, notes } = fields(value, refusal);
  if (
    !Array.isArray(handled) ||
    !handled.every((id: unknown): id is string => typeof id === "string") ||
    typeof notes !== "string"
  )
    throw new Error(refusal);
  return { handled, notes };
}

async function savedState(
  read: ReadText,
  file: string,
): Promise<LoopState | null> {
  const text = await read(file);
  const refusal = `The file ${file} is not an agent-loop state. ${stateRule}`;
  return text === null
    ? null
    : stateOf(
        { handled: [], notes: "", ...fields(json(text, refusal), refusal) },
        refusal,
      );
}

function onlyPath(commandArguments: readonly string[], usage: string): string {
  const [file, ...others] = commandArguments;
  if (file === undefined || !file.startsWith("/") || others.length > 0)
    throw new Error(usage);
  return file;
}

async function scriptOutput(run: () => Promise<string>): Promise<ScriptOutput> {
  try {
    return { stdout: await run(), stderr: "", exitCode: 0 };
  } catch (error) {
    return {
      stdout: "",
      stderr: `${String(error).replace(/^Error: /, "")}\n`,
      exitCode: 1,
    };
  }
}

export function inboxOutput(
  commandArguments: readonly string[],
  read: ReadText,
): Promise<ScriptOutput> {
  return scriptOutput(async () => {
    const inboxFile = onlyPath(commandArguments.slice(0, 1), inboxUsage);
    const stateFile = onlyPath(commandArguments.slice(1), inboxUsage);
    const text = await read(inboxFile);
    const items = text === null ? [] : itemsOf(text, inboxFile);
    const handled = (await savedState(read, stateFile))?.handled ?? [];
    const fresh = items.filter((item) => !handled.includes(item.id));
    const batch: { readonly id: string; readonly text: string }[] = [];
    for (const item of fresh.slice(0, inboxLimit)) {
      if (encoder.encode(JSON.stringify([...batch, item])).length > inboxBytes)
        break;
      batch.push(item);
    }
    const [first] = fresh;
    if (first !== undefined && batch.length === 0)
      throw new Error(
        `The inbox item ${JSON.stringify(first.id)} is larger than ${String(inboxBytes)} bytes of JSON.`,
      );
    return `${JSON.stringify(batch)}\n`;
  });
}

export function stateReadOutput(
  commandArguments: readonly string[],
  read: ReadText,
): Promise<ScriptOutput> {
  return scriptOutput(async () => {
    const state = await savedState(
      read,
      onlyPath(commandArguments, stateUsage),
    );
    return `${JSON.stringify(state ?? {})}\n`;
  });
}

export function stateWriteOutput(request: {
  readonly commandArguments: readonly string[];
  readonly input: string;
  readonly write: WriteText;
}): Promise<ScriptOutput> {
  return scriptOutput(async () => {
    const file = onlyPath(request.commandArguments, stateUsage);
    const state = stateOf(json(request.input, stateRule), stateRule);
    await request.write(file, `${JSON.stringify(state)}\n`);
    return "";
  });
}
