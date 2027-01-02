import { t } from "./i18n";
import type { ExtensionSettings } from "./types";
import { DEFAULT_SELECTION_TRANSLATION } from "./dictionary";
import { DEFAULT_INPUT_TRANSLATION } from "./input-translation";
import { DEFAULT_APPEARANCE } from "./appearance";
import { DEFAULT_SHORTCUTS, DEFAULT_SHORTCUT_ENABLED } from "./shortcuts";
import { DEFAULT_LOCAL_SHORTCUTS } from "./local-shortcuts";
import { ELEMENT_EXCLUSION_DEFAULTS_VERSION, normalizeElementExclusions } from "./element-exclusions";
import { GEMINI_MODELS } from "./gemini";
import { OPENAI_MODEL_MIGRATION_VERSION } from "./openai";

export const DEFAULT_LLM_PROMPT =
  "You are a translation engine. Translate each input item into {{targetLang}}. Preserve meaning, numbers, links, code-like tokens, placeholders like ⟪WUPAGE0⟫, and formatting. Return only a JSON array of strings in the same order.";

export const DEFAULT_SETTINGS: ExtensionSettings = {
  glossaryGroups: [],
  elementExclusions: normalizeElementExclusions(undefined),
  elementInclusions: [],
  elementExclusionDefaultsVersion: ELEMENT_EXCLUSION_DEFAULTS_VERSION,
  openaiModelMigrationVersion: OPENAI_MODEL_MIGRATION_VERSION,
  shortcuts: { ...DEFAULT_SHORTCUTS },
  localShortcuts: { ...DEFAULT_LOCAL_SHORTCUTS },
  shortcutEnabled: { ...DEFAULT_SHORTCUT_ENABLED },
  appearance: { ...DEFAULT_APPEARANCE, customSchemes: [] },
  selectionTranslation: { ...DEFAULT_SELECTION_TRANSLATION },
  inputTranslation: DEFAULT_INPUT_TRANSLATION,
  autoTranslation: { enabled: false, nonTargetLanguage: false, presetSites: [], customSites: [] },
  frameTranslation: { enabled: true, excludeMatches: [] },
  targetLang: "zh-CN",
  sourceLang: "auto",
  activeProviderId: "microsoft-web-translate",
  chunkSize: 1200,
  concurrency: 5,
  pdfTranslationPageRadius: 5,
  cacheEnabled: true,
  statisticsEnabled: false,
  floatingBallEnabled: true,
  floatingBallExcludedSites: [],
  videoFloatingExcludedSites: [],
  contextMenuTranslationEnabled: false,
  imageTranslationEnabled: false,
  imageTranslationContextMenuEnabled: true,
  imageTranslationFloatingEnabled: true,
  quickTranslatePopupEnabled: false,
  quickTranslateFloatingEnabled: false,
  translateCodeComments: true,
  translationDisplayMode: "bilingual",
  providers: [
    {
      type: "microsoft-web-translate",
      id: "microsoft-web-translate",
      get label() { return t("microsoftTranslator"); },
      enabled: true
    },
    {
      type: "google-web-translate",
      id: "google-web-translate",
      get label() { return t("googleTranslate"); },
      enabled: true
    },
    {
      type: "doubao-web",
      id: "doubao-web",
      get label() { return t("doubao"); },
      enabled: true,
      performanceMode: "custom",
      chunkSize: 1200,
      concurrency: 1
    },
    {
      type: "tencent-transmart",
      id: "tencent-transmart",
      get label() { return t("tencentTranslate"); },
      enabled: true
    },
    {
      type: "yandex-web-translate",
      id: "yandex-web-translate",
      get label() { return t("yandexTranslate"); },
      enabled: true
    },
    {
      type: "volcengine-web-translate",
      id: "volcengine-web-translate",
      get label() { return t("volcengineTranslate"); },
      enabled: true
    },
    {
      type: "mymemory",
      id: "mymemory",
      label: "MyMemory",
      enabled: true,
      performanceMode: "custom",
      chunkSize: 400,
      concurrency: 5
    },
    {
      type: "deepl",
      id: "deepl",
      label: "DeepL",
      enabled: true,
      endpoint: "",
      apiKey: ""
    },
    {
      type: "niutrans",
      id: "niutrans",
      get label() { return t("niuTrans"); },
      enabled: true,
      performanceMode: "custom",
      chunkSize: 3200,
      concurrency: 1,
      apiKey: ""
    },
    {
      type: "index-translate",
      id: "index-translate",
      label: "Index-Translate",
      enabled: true,
      performanceMode: "custom",
      chunkSize: 1200,
      concurrency: 1,
      baseURL: "http://127.0.0.1:8080/v1",
      apiKey: "",
      model: "Index-Translate-35B-A3B",
      systemPrompt: "Translate each item in texts into {{targetLang}}. Preserve all formatting, placeholders such as ⟪WUPAGE0⟫, names, numbers, and links. Return only a valid JSON array of translated strings in the same order, with exactly one output per input."
    },
    {
      type: "openai-compatible",
      id: "openai-compatible",
      label: "OpenAI Compatible",
      enabled: true,
      performanceMode: "custom",
      chunkSize: 3200,
      concurrency: 5,
      baseURL: "https://api.openai.com/v1",
      ollamaCompatibility: true,
      apiKey: "",
      model: "gpt-6-luna",
      systemPrompt: DEFAULT_LLM_PROMPT
    },
    {
      type: "deepseek",
      id: "deepseek",
      label: "DeepSeek",
      enabled: true,
      performanceMode: "custom",
      chunkSize: 3200,
      concurrency: 5,
      baseURL: "https://api.deepseek.com",
      apiKey: "",
      model: "deepseek-flash",
      systemPrompt: DEFAULT_LLM_PROMPT
    },
    {
      type: "zhipu-glm",
      id: "zhipu-glm",
      label: "Zhipu GLM",
      enabled: true,
      performanceMode: "custom",
      chunkSize: 3200,
      concurrency: 5,
      baseURL: "https://open.bigmodel.cn/api/paas/v4",
      apiKey: "",
      model: "glm-4-flash-250414",
      systemPrompt: DEFAULT_LLM_PROMPT
    },
    {
      type: "gemini",
      id: "gemini",
      label: "Gemini (AI Studio)",
      enabled: true,
      performanceMode: "custom",
      chunkSize: 3200,
      concurrency: 5,
      apiKey: "",
      model: GEMINI_MODELS[0],
      systemPrompt: DEFAULT_LLM_PROMPT,
      thinkingMode: "low-latency"
    },
    {
      type: "http-template",
      id: "http-template",
      label: "HTTP Template",
      enabled: true,
      method: "POST",
      url: "",
      headers: {
        "Content-Type": "application/json"
      },
      bodyTemplate:
        "{\"q\":{{json texts}},\"source\":\"{{sourceLang}}\",\"target\":\"{{targetLang}}\"}",
      responsePath: "translations"
    },
    {
      type: "firefox-local",
      id: "firefox-local",
      get label() { return t("firefoxLocalTranslationExperimental"); },
      enabled: true,
      performanceMode: "custom",
      chunkSize: 800,
      concurrency: 1
    }
  ]
};

export const SETTINGS_KEY = "wupage.settings";
export const CACHE_PREFIX = "wupage.cache.";
export const BUILT_IN_PROVIDER_IDS = new Set(
  DEFAULT_SETTINGS.providers.map((provider) => provider.id)
);
