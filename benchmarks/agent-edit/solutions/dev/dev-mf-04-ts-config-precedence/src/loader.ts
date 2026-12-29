import type { AppConfig, LogLevel } from "./defaults.ts";

const VALID_LEVELS = new Set<LogLevel>(["debug", "info", "warn", "error"]);

export function loadProjectConfig(raw: Partial<AppConfig>): Partial<AppConfig> {
  const out: Partial<AppConfig> = {};
  if (raw.timeoutMs !== undefined) out.timeoutMs = raw.timeoutMs;
  if (raw.logLevel !== undefined) out.logLevel = raw.logLevel;
  if (raw.retries !== undefined) out.retries = raw.retries;
  return out;
}

export function loadEnvOverrides(
  env: Readonly<Record<string, string | undefined>>,
): Partial<AppConfig> {
  const out: Partial<AppConfig> = {};
  const rawTimeout = env["APP_TIMEOUT_MS"];
  if (rawTimeout !== undefined && /^\d+$/.test(rawTimeout.trim())) {
    out.timeoutMs = Number(rawTimeout.trim());
  }
  const rawLevel = env["APP_LOG_LEVEL"];
  if (rawLevel !== undefined && VALID_LEVELS.has(rawLevel as LogLevel)) {
    out.logLevel = rawLevel as LogLevel;
  }
  return out;
}
