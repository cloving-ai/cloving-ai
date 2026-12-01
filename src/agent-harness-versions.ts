export interface KnownHarness {
  readonly name: string;
  readonly versionOption: string;
  readonly versionPattern: string;
}

const semanticVersion = String.raw`\d+\.\d+\.\d+(?:[-+][\w.+-]+)?`;
const fallbackVersion = String.raw`\d+\.\d+`;

export const knownHarnesses: readonly KnownHarness[] = [
  {
    name: "claude",
    versionOption: "--version",
    versionPattern: `^${semanticVersion} \\(Claude Code\\)$`,
  },
  {
    name: "codex",
    versionOption: "--version",
    versionPattern: `^codex-cli ${semanticVersion}$`,
  },
  {
    name: "gemini",
    versionOption: "--version",
    versionPattern: `^${semanticVersion}$`,
  },
  {
    name: "opencode",
    versionOption: "--version",
    versionPattern: `^(?:opencode v)?${semanticVersion}$`,
  },
  {
    name: "grok",
    versionOption: "--version",
    versionPattern: `^(?:grok )?${semanticVersion}(?: \\([0-9a-f]+\\)(?: \\[stable\\])?)?$`,
  },
  {
    name: "cursor-agent",
    versionOption: "--version",
    versionPattern: String.raw`^\d{4}\.\d{2}\.\d{2}-[\w.-]+$`,
  },
  {
    name: "pi",
    versionOption: "--version",
    versionPattern: String.raw`^(?:1\.5\.2|1\.7\.\d+)$`,
  },
  {
    name: "omp",
    versionOption: "--version",
    versionPattern: String.raw`^omp/(?:18|19)\.\d+\.\d+$`,
  },
  { name: "amp", versionOption: "--version", versionPattern: fallbackVersion },
];

const setupHarnesses: readonly KnownHarness[] = [
  { name: "pi", versionOption: "--version", versionPattern: fallbackVersion },
];

export function harnessDefinition(name: string): KnownHarness {
  return (
    knownHarnesses.find((entry) => entry.name === name) ?? {
      name,
      versionOption: "--version",
      versionPattern: fallbackVersion,
    }
  );
}

export function setupHarnessDefinition(name: string): KnownHarness {
  return (
    setupHarnesses.find((entry) => entry.name === name) ??
    harnessDefinition(name)
  );
}

export function harnessVersion(output: string, pattern: string): string | null {
  const line = output.split(/\r?\n/, 1)[0] ?? "";
  if (/\b(?:error|unavailable|not found)\b/i.test(line)) return null;
  return new RegExp(pattern).test(line) ? line : null;
}

export function harnessVersionReason(
  output: string,
  name: string,
): string | null {
  if (harnessVersion(output, harnessDefinition(name).versionPattern) !== null)
    return null;
  const recognizable = recognizableVersion(name);
  return recognizable !== undefined &&
    harnessVersion(output, recognizable) !== null
    ? "unsupported-version"
    : "no-version";
}

function recognizableVersion(name: string): string | undefined {
  if (name === "pi") return `^${semanticVersion}$`;
  if (name === "omp") return `^omp/${semanticVersion}$`;
  return undefined;
}

export const bunInstallLink = "https://bun.com/docs/installation";

const missingBun =
  /(?:^|\s)['"]?bun['"]?: (?:No such file or directory|(?:command )?not found)/im;

/**
 * The npm package of omp starts with `#!/usr/bin/env bun`. Without bun, the
 * version probe exits nonzero and names bun on standard error.
 */
export function harnessProbeReason(
  output: { readonly reason: string | null; readonly stderr?: string },
  name: string,
): string | null {
  return output.reason === "probe-exit" &&
    name === "omp" &&
    missingBun.test(output.stderr ?? "")
    ? "bun-not-found"
    : output.reason;
}
