export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AppConfig {
  readonly timeoutMs: number;
  readonly logLevel: LogLevel;
  readonly retries: number;
}

export const DEFAULT_CONFIG: AppConfig = {
  timeoutMs: 5000,
  logLevel: "info",
  retries: 2,
};
