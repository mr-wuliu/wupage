import type { OpenAICompatibleConfig } from "./types";

/** Settings saved before this version move gpt-4o-mini to gpt-6-luna once. */
export const OPENAI_MODEL_MIGRATION_VERSION = 1;

/** Parse the address so equivalent forms such as `https://api.openai.com:443/v1/` match. */
export function isOfficialOpenAIEndpoint(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return url.protocol === "https:" && url.host === "api.openai.com";
  } catch {
    return false;
  }
}

/** gpt-6-luna rejects temperature 0 at its default reasoning effort and accepts it with "none". */
export function openaiReasoningEffort(config: OpenAICompatibleConfig, model: unknown = config.model): "none" | undefined {
  if (typeof model === "string" && model.trim() === "gpt-6-luna" && isOfficialOpenAIEndpoint(config.baseURL)) return "none";
}
