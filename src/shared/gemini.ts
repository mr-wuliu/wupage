import type { GeminiConfig } from "./types";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"];

export function geminiReasoningEffort(config: GeminiConfig): "none" | "minimal" | "low" | undefined {
  if (config.thinkingMode === "model-default") return;

  const model = config.model.trim();
  if (/^gemini-2\.5-flash(?:-|$)/.test(model)) return "none";
  if (/^gemini-(?:3-flash-preview|3\.[15]-flash-lite|3\.6-flash)(?:-|$)/.test(model)) return "minimal";
  if (/^gemini-(?:[34][.-]|2\.5-pro(?:-|$)|(?:flash(?:-lite)?|pro)-latest$)/.test(model)) return "low";
}
