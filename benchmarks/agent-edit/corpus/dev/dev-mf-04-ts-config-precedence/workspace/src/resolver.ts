import { DEFAULT_CONFIG, type AppConfig } from "./defaults.ts";
import { loadProjectConfig } from "./loader.ts";

export function resolveConfig(projectRaw: Partial<AppConfig>): AppConfig {
  return {
    ...DEFAULT_CONFIG,
    ...loadProjectConfig(projectRaw),
  };
}
