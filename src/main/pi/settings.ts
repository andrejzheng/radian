import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { StartupDefaults } from "../../shared/contracts";
import { agentDirectory } from "./paths";

/** pi's documented default when settings name no thinking level (docs/settings.md). */
const DEFAULT_THINKING_LEVEL = "medium";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The model and thinking level pi starts with, from its user settings. Project settings are left
 * out: pi applies them only to trusted projects, so this is a preview; a session started without
 * an explicit choice still lets pi decide.
 */
export function startupDefaults(settings: unknown): StartupDefaults {
  const { defaultProvider, defaultModel, defaultThinkingLevel, modelThinkingLevels } = isRecord(settings) ? settings : {};
  return {
    ...(typeof defaultModel === "string" && defaultModel
      ? { model: { id: defaultModel, ...(typeof defaultProvider === "string" && defaultProvider ? { provider: defaultProvider } : {}) } }
      : {}),
    thinkingLevel: typeof defaultThinkingLevel === "string" ? defaultThinkingLevel : DEFAULT_THINKING_LEVEL,
    modelThinkingLevels: Object.fromEntries(
      Object.entries(isRecord(modelThinkingLevels) ? modelThinkingLevels : {}).filter(([, level]) => typeof level === "string"),
    ) as Record<string, string>,
  };
}

export async function readStartupDefaults(env: NodeJS.ProcessEnv, home: string): Promise<StartupDefaults> {
  let settings: unknown;
  try {
    settings = JSON.parse(await readFile(join(agentDirectory(env, home), "settings.json"), "utf8"));
  } catch (error) {
    // No settings, or settings pi itself would reject: pi picks automatically.
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return startupDefaults(settings);
}
