import { DEFAULT_CONFIG, type AppConfig } from "./defaults.ts";
import { loadEnvOverrides, loadProjectConfig } from "./loader.ts";

export function resolveConfig(
  projectRaw: Partial<AppConfig>,
  env: Readonly<Record<string, string | undefined>> = {},
): AppConfig {
  return {
    ...DEFAULT_CONFIG,
    ...loadProjectConfig(projectRaw),
    ...loadEnvOverrides(env),
  };
}
