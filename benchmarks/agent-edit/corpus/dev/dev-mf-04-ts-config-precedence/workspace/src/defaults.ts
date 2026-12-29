export interface AppConfig {
  readonly timeoutMs: number;
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly retries: number;
}

export const DEFAULT_CONFIG: AppConfig = {
  timeoutMs: 5000,
  logLevel: "info",
  retries: 2,
};
