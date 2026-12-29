import type { AppConfig } from "./defaults.ts";

export function loadProjectConfig(raw: Partial<AppConfig>): Partial<AppConfig> {
  return { ...raw };
}
