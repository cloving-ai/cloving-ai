export interface AgentLogin {
  readonly agent: string;
  readonly how: string;
  readonly cause?: string;
}

export interface LoginEvidence {
  readonly exitCode: number | null;
  readonly text: string;
  readonly stderr: string;
  readonly errorType?: string;
}

export interface LoginProbeOutput {
  readonly exitCode?: number | null;
  readonly stdout: string;
  readonly stderr?: string;
}

export type LoginVerdict = "logged-in" | "logged-out" | "unknown";

export interface LoginStatusCommand {
  readonly arguments: readonly string[];
  readonly environment: readonly string[];
  readonly verdict: (output: LoginProbeOutput) => LoginVerdict;
}

export type LoginCheck =
  { readonly command: LoginStatusCommand } | { readonly unchecked: string };

interface AgentDefinition extends AgentLogin {
  readonly failed: (evidence: LoginEvidence) => boolean;
  readonly check: LoginCheck;
  readonly stderrCause?: true;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function json(text: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function mentions(pattern: RegExp, evidence: LoginEvidence): boolean {
  return pattern.test(evidence.text) || pattern.test(evidence.stderr);
}

function exitStatus(
  output: LoginProbeOutput,
  loggedOut: (output: LoginProbeOutput) => boolean,
): LoginVerdict {
  if (output.exitCode === 0) return "logged-in";
  return loggedOut(output) ? "logged-out" : "unknown";
}

const definitions: Readonly<Record<string, AgentDefinition>> = {
  claude: {
    agent: "claude",
    how: "claude auth login",
    failed: (evidence) =>
      evidence.errorType === "authentication_failed" ||
      /^Not logged in\b/.test(evidence.text),
    check: {
      command: {
        arguments: ["auth", "status"],
        environment: [],
        verdict: (output) =>
          exitStatus(
            output,
            (found) => json(found.stdout)?.["loggedIn"] === false,
          ),
      },
    },
  },
  codex: {
    agent: "codex",
    how: "codex login",
    failed: (evidence) =>
      mentions(/Missing bearer or basic authentication/, evidence),
    check: {
      command: {
        arguments: ["login", "status"],
        environment: ["CODEX_API_KEY"],
        verdict: (output) =>
          exitStatus(output, (found) =>
            /^Not logged in\s*$/m.test(`${found.stdout}${found.stderr ?? ""}`),
          ),
      },
    },
  },
  "cursor-agent": {
    stderrCause: true,
    agent: "cursor-agent",
    how: "cursor-agent login",
    failed: (evidence) =>
      /Authentication required|Press any key to sign in/.test(evidence.stderr),
    check: {
      command: {
        arguments: ["status", "--format", "json"],
        environment: ["CURSOR_API_KEY"],
        verdict: (output) => {
          const status = json(output.stdout);
          if (output.exitCode !== 0 || status === undefined) return "unknown";
          if (status["isAuthenticated"] === true) return "logged-in";
          return status["isAuthenticated"] === false ? "logged-out" : "unknown";
        },
      },
    },
  },
  gemini: {
    stderrCause: true,
    agent: "gemini",
    how: "start gemini once and choose Sign in with Google, or set GEMINI_API_KEY",
    failed: (evidence) => evidence.exitCode === 41,
    check: { unchecked: "gemini has no login status command" },
  },
  pi: {
    agent: "pi",
    how: "pi auth login <provider>",
    failed: (evidence) =>
      mentions(/No API key found for the selected model/, evidence),
    check: { unchecked: "pi checks a login only for a named provider" },
  },
  omp: {
    stderrCause: true,
    agent: "omp",
    how: "start omp and use /login, or set a provider API key variable such as ANTHROPIC_API_KEY",
    failed: (evidence) =>
      /No default model selected\. Use \/login/.test(evidence.stderr),
    check: { unchecked: "omp has no login status command" },
  },
  grok: {
    stderrCause: true,
    agent: "grok",
    how: "grok login",
    failed: (evidence) => mentions(/Not signed in\./, evidence),
    check: { unchecked: "grok whoami did not accept XAI_API_KEY in testing" },
  },
};

export function agentLogin(worker: string): AgentLogin | undefined {
  const definition = Object.hasOwn(definitions, worker)
    ? definitions[worker]
    : undefined;
  return definition === undefined
    ? undefined
    : { agent: definition.agent, how: definition.how };
}

const causeLimit = 600;

const escapeSequence = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`,
  "g",
);

function causeOf(stderr: string): { readonly cause?: string } {
  const lines = stderr
    .replace(escapeSequence, "")
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const cause = lines.join(" / ").slice(0, causeLimit).trim();
  return cause === "" ? {} : { cause };
}

export function loginFailure(
  worker: string,
  evidence: LoginEvidence,
): AgentLogin | undefined {
  const definition = Object.hasOwn(definitions, worker)
    ? definitions[worker]
    : undefined;
  if (definition === undefined || !definition.failed(evidence))
    return undefined;
  return {
    agent: definition.agent,
    how: definition.how,
    ...(definition.stderrCause === true ? causeOf(evidence.stderr) : {}),
  };
}

export function loginCheck(worker: string): LoginCheck | undefined {
  return Object.hasOwn(definitions, worker)
    ? definitions[worker]?.check
    : undefined;
}

export function loginFix(
  login: AgentLogin,
  next: { readonly client: string; readonly runId?: string },
): string {
  const resume =
    next.runId === undefined
      ? `${next.client} run continue <run-id>`
      : `${next.client} run continue ${next.runId}`;
  return `log in to ${login.agent} (${login.how}), then continue (${resume})`;
}

export function loginOf(value: unknown): AgentLogin | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const agent: unknown = Reflect.get(value, "agent");
  const how: unknown = Reflect.get(value, "how");
  const cause: unknown = Reflect.get(value, "cause");
  if (typeof agent !== "string" || typeof how !== "string") return undefined;
  return {
    agent,
    how,
    ...(typeof cause === "string" && cause !== "" ? { cause } : {}),
  };
}

export function loginFixOf(
  value: unknown,
  next: { readonly client: string; readonly runId: unknown },
): string | undefined {
  const login = loginOf(value);
  const { client, runId } = next;
  return login === undefined
    ? undefined
    : loginFix(
        login,
        typeof runId === "string" ? { client, runId } : { client },
      );
}
