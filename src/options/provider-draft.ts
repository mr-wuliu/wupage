import { t } from "../shared/i18n";
import { DEFAULT_LLM_PROMPT } from "../shared/defaults";
import type { ProviderConfig, TranslationApiOptions } from "../shared/types";
import { supportsServiceMode } from "../shared/translation-service";
import { GEMINI_MODELS } from "../shared/gemini";
import { supportsRequestTemplate } from "../shared/request-template";
import { readRequestTemplate } from "./provider-advanced";

const ZHIPU_MODEL_OPTIONS = [
  "glm-4-flash-250414",
  "glm-4.7-flash",
  "glm-4-flashx-250414"
];
const LLM_MODEL_OPTIONS = ["gpt-4o-mini", ...ZHIPU_MODEL_OPTIONS];
const DEEPSEEK_MODEL_OPTIONS = [
  "deepseek-flash",
  "deepseek-v4-pro"
];

export type ModelProvider = Extract<ProviderConfig, { model: string }>;

export function modelPresets(provider: ModelProvider): string[] {
  if (provider.type === "index-translate") return ["Index-Translate-35B-A3B", "Index-Translate-9B", "Index-Translate-2B"];
  if (provider.type === "deepseek") return DEEPSEEK_MODEL_OPTIONS;
  if (provider.type === "zhipu-glm") return ZHIPU_MODEL_OPTIONS;
  if (provider.type === "gemini") return GEMINI_MODELS;
  return provider.type === "openai-compatible" ? LLM_MODEL_OPTIONS : [];
}

export function createCustomProvider(name: string, kind: string, llmFormat: string, concurrency: number): ProviderConfig {
  const id = createCustomProviderId(kind === "llm" ? llmFormat : kind);
  if (kind === "http") {
    return {
      type: "http-template",
      id,
      label: name || t("customHttp"),
      enabled: true,
      performanceMode: "inherit",
      method: "POST",
      url: "",
      headers: { "Content-Type": "application/json" },
      bodyTemplate: "{\"q\":{{json texts}},\"source\":\"{{sourceLang}}\",\"target\":\"{{targetLang}}\"}",
      responsePath: "translations"
    };
  }
  if (llmFormat === "anthropic") {
    return {
      type: "anthropic-compatible",
      id,
      label: name || t("customAnthropicLlm"),
      enabled: true,
      performanceMode: "custom",
      chunkSize: 3200,
      concurrency,
      baseURL: "https://api.anthropic.com/v1",
      apiKey: "",
      model: "claude-3-5-haiku-latest",
      systemPrompt: DEFAULT_LLM_PROMPT
    };
  }
  return {
    type: "openai-compatible",
    id,
    label: name || t("customOpenaiLlm"),
    enabled: true,
    performanceMode: "custom",
    chunkSize: 3200,
    concurrency,
    baseURL: "https://api.openai.com/v1",
    ollamaCompatibility: true,
    apiKey: "",
    model: "gpt-4o-mini",
    systemPrompt: DEFAULT_LLM_PROMPT
  };
}

function createCustomProviderId(kind: string): string {
  return `custom-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function readProviderFromForm(providerForm: HTMLElement, provider: ProviderConfig): ProviderConfig {
  const field = (name: string) =>
    providerForm.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      `[data-field="${name}"]`
    )?.value ?? "";

  if ("model" in provider) {
    // Retain models from older settings before replacing the current selection.
    const previousModel = provider.model.trim();
    if (previousModel && !modelPresets(provider).includes(previousModel)) {
      provider = { ...provider, customModels: [...new Set([...(provider.customModels ?? []), previousModel])] };
    }
  }
  if (supportsRequestTemplate(provider)) {
    provider = { ...provider, requestTemplate: readRequestTemplate(providerForm) };
  }

  if (supportsServiceMode(provider)) {
    const api = { ...provider.api };
    providerForm.querySelectorAll<HTMLInputElement>("[data-api-field]").forEach(input => {
      api[input.dataset.apiField as keyof TranslationApiOptions] = input.value.trim();
    });
    return { ...provider, label: field("label").trim() || provider.label,
      serviceMode: field("serviceMode") === "api" ? "api" : "free", api };
  }
  if (provider.type === "firefox-local" || provider.type === "doubao-web") {
    return { ...provider, label: field("label").trim() || provider.label };
  }
  if (provider.type === "microsoft-translator") {
    return {
      ...provider,
      label: field("label").trim() || provider.label,
      endpoint: field("endpoint").trim() || "https://api.cognitive.microsofttranslator.com",
      apiKey: field("apiKey"),
      region: field("region").trim()
    };
  }
  if (provider.type === "deepl") {
    return { ...provider, label: field("label").trim() || provider.label,
      endpoint: field("endpoint").trim(), apiKey: field("apiKey").trim() };
  }
  if (provider.type === "google-cloud-translation" || provider.type === "niutrans") {
    return {
      ...provider,
      label: field("label").trim() || provider.label,
      apiKey: field("apiKey").trim()
    };
  }
  if (provider.type === "openai-compatible" || provider.type === "anthropic-compatible" || provider.type === "index-translate") {
    return {
      ...provider,
      label: field("label").trim() || provider.label,
      baseURL: field("baseURL").trim(),
      apiKey: field("apiKey"),
      model: field("model").trim(),
      systemPrompt: field("systemPrompt"),
      ...(provider.type === "openai-compatible" ? {
        ollamaCompatibility: field("ollamaCompatibility") === "enabled"
      } : {})
    };
  }
  if (provider.type === "deepseek") {
    return {
      ...provider,
      label: field("label").trim() || provider.label,
      baseURL: field("baseURL").trim() || "https://api.deepseek.com",
      apiKey: field("apiKey"),
      model: field("model").trim() || "deepseek-flash",
      systemPrompt: field("systemPrompt")
    };
  }
  if (provider.type === "zhipu-glm") {
    return {
      ...provider,
      label: field("label").trim() || provider.label,
      baseURL: field("baseURL").trim() || "https://open.bigmodel.cn/api/paas/v4",
      apiKey: field("apiKey"),
      model: field("model").trim() || "glm-4-flash-250414",
      systemPrompt: field("systemPrompt")
    };
  }
  if (provider.type === "gemini") {
    return {
      ...provider,
      label: field("label").trim() || provider.label,
      apiKey: field("apiKey").trim(),
      model: field("model").trim() || GEMINI_MODELS[0],
      systemPrompt: field("systemPrompt"),
      thinkingMode: field("thinkingMode") === "model-default" ? "model-default" : "low-latency"
    };
  }
  return {
    ...provider,
    label: field("label").trim() || provider.label,
    method: field("method") === "GET" ? "GET" : "POST",
    url: field("url").trim(),
    responsePath: field("responsePath").trim(),
    headers: parseHeaders(field("headers")),
    bodyTemplate: field("bodyTemplate")
  };
}

function parseHeaders(value: string): Record<string, string> {
  const parsed = JSON.parse(value || "{}") as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(t("requestHeadersMustBeAJsonObject"));
  }
  if (!Object.values(parsed).every((entry) => typeof entry === "string")) {
    throw new Error(t("requestHeaderValuesMustBeStrings"));
  }
  return parsed as Record<string, string>;
}
