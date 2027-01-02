import { INTERFACE_LANGUAGE_KEY, t, type InterfaceLanguage } from "./i18n";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "./defaults";
import { isLlmProvider } from "./performance";
import { normalizeAutoTranslation, normalizeExcludedSites } from "./auto-translation";
import { normalizeSelectionTranslation } from "./dictionary";
import { normalizeInputTranslation } from "./input-translation";
import { normalizeAppearance } from "./appearance";
import { normalizeShortcutEnabled, normalizeShortcuts } from "./shortcuts";
import { normalizeLocalShortcuts } from "./local-shortcuts";
import { normalizeServiceConfig, supportsServiceMode } from "./translation-service";
import { normalizeVideoTranslation } from "./video";
import { normalizeOcrSettings } from "./ocr-service";
import { normalizeRequestTemplate, supportsRequestTemplate } from "./request-template";
import { TRANSLATION_DISPLAY_MODE_VALUES, type ExtensionSettings, type ProviderConfig } from "./types";
import { normalizeFrameTranslation } from "./frame-session";
import { normalizeGlossaryGroups } from "./glossary";
import { ELEMENT_EXCLUSION_DEFAULTS_VERSION, migrateElementExclusionDefaults, normalizeElementInclusions } from "./element-exclusions";
import { isOfficialOpenAIEndpoint, OPENAI_MODEL_MIGRATION_VERSION } from "./openai";

export async function getSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(result[SETTINGS_KEY]);
}

let pendingWrite: Promise<unknown> = Promise.resolve();

/** Resolve updates against the latest value inside one shared write queue. */
export function saveSettings(
  update: ExtensionSettings | ((latest: ExtensionSettings) => ExtensionSettings | Promise<ExtensionSettings>),
  interfaceLanguage?: InterfaceLanguage
): Promise<ExtensionSettings> {
  const write = pendingWrite.catch(() => undefined).then(async () => {
    const settings = normalizeSettings(typeof update === "function" ? await update(await getSettings()) : update);
    await chrome.storage.local.set({
      [SETTINGS_KEY]: settings,
      ...(interfaceLanguage === undefined ? {} : { [INTERFACE_LANGUAGE_KEY]: interfaceLanguage })
    });
    return settings;
  });
  pendingWrite = write;
  return write;
}

export function normalizeSettings(value: unknown): ExtensionSettings {
  const input = isRecord(value) ? value : {};
  const chunkSize = clampNumber(input.chunkSize, 200, 4000, DEFAULT_SETTINGS.chunkSize);
  const concurrency = clampNumber(input.concurrency, 1, 8, DEFAULT_SETTINGS.concurrency);
  const storedProviders = Array.isArray(input.providers)
    ? input.providers.filter(isProviderConfig)
      .map((provider) => migrateOpenAIModel(provider, input.openaiModelMigrationVersion))
    : [];
  const requestedId = migrateTranslationApis(storedProviders, readString(input.activeProviderId, DEFAULT_SETTINGS.activeProviderId));
  const providers = mergeProviders(storedProviders, chunkSize, concurrency);
  ensureEnabledProvider(providers);
  const rawAppearance = isRecord(input.appearance) ? input.appearance : undefined;
  const rawPopupMenu = rawAppearance && isRecord(rawAppearance.popupMenu) ? rawAppearance.popupMenu : undefined;
  const quickTranslateRemovedFromMenu = Array.isArray(rawPopupMenu?.hidden) && rawPopupMenu.hidden.includes("quickTranslate");
  const requestedProviderId = requestedId;
  const activeProviderId =
    providers.find(
      (provider) => provider.id === requestedProviderId && provider.enabled !== false
    )?.id
    ?? providers.find((provider) => provider.enabled !== false)?.id
    ?? DEFAULT_SETTINGS.activeProviderId;

  return {
    ...DEFAULT_SETTINGS,
    ...input,
    ...(input.videoTranslation !== undefined ? { videoTranslation: normalizeVideoTranslation(input.videoTranslation) } : {}),
    providers,
    glossaryGroups: normalizeGlossaryGroups(input.glossaryGroups),
    elementExclusions: migrateElementExclusionDefaults(input.elementExclusions, input.elementExclusionDefaultsVersion),
    elementInclusions: normalizeElementInclusions(input.elementInclusions),
    elementExclusionDefaultsVersion: ELEMENT_EXCLUSION_DEFAULTS_VERSION,
    openaiModelMigrationVersion: OPENAI_MODEL_MIGRATION_VERSION,
    shortcuts: normalizeShortcuts(input.shortcuts),
    localShortcuts: normalizeLocalShortcuts(input.localShortcuts),
    shortcutEnabled: normalizeShortcutEnabled(input.shortcutEnabled, input.shortcuts, input.localShortcuts),
    appearance: normalizeAppearance(input.appearance),
    autoTranslation: normalizeAutoTranslation(input.autoTranslation),
    floatingBallExcludedSites: normalizeExcludedSites(input.floatingBallExcludedSites),
    videoFloatingExcludedSites: normalizeExcludedSites(input.videoFloatingExcludedSites),
    frameTranslation: normalizeFrameTranslation(input.frameTranslation),
    selectionTranslation: normalizeSelectionTranslation(input.selectionTranslation),
    inputTranslation: normalizeInputTranslation(input.inputTranslation),
    targetLang: readString(input.targetLang, DEFAULT_SETTINGS.targetLang),
    sourceLang: readString(input.sourceLang, DEFAULT_SETTINGS.sourceLang),
    activeProviderId,
    chunkSize,
    concurrency,
    pdfTranslationPageRadius: input.pdfTranslationPageRadius === null
      ? null
      : clampNumber(input.pdfTranslationPageRadius, 0, 1000, DEFAULT_SETTINGS.pdfTranslationPageRadius!),
    cacheEnabled:
      typeof input.cacheEnabled === "boolean"
        ? input.cacheEnabled
        : DEFAULT_SETTINGS.cacheEnabled,
    floatingBallEnabled:
      typeof input.floatingBallEnabled === "boolean"
        ? input.floatingBallEnabled
        : DEFAULT_SETTINGS.floatingBallEnabled,
    translateCodeComments:
      typeof input.translateCodeComments === "boolean"
        ? input.translateCodeComments
        : DEFAULT_SETTINGS.translateCodeComments,
    imageTranslationEnabled: input.imageTranslationEnabled === true,
    imageTranslationContextMenuEnabled: input.imageTranslationContextMenuEnabled !== false,
    imageTranslationFloatingEnabled: input.imageTranslationFloatingEnabled !== false,
    quickTranslatePopupEnabled: input.quickTranslatePopupEnabled === true && !quickTranslateRemovedFromMenu,
    quickTranslateFloatingEnabled: input.quickTranslateFloatingEnabled === true,
    ...(input.ocr !== undefined ? { ocr: normalizeOcrSettings(input.ocr) } : {}),
    statisticsEnabled: input.statisticsEnabled === true,
    contextMenuTranslationEnabled: input.contextMenuTranslationEnabled === true,
    translationDisplayMode: isTranslationDisplayMode(input.translationDisplayMode)
      ? input.translationDisplayMode
      : DEFAULT_SETTINGS.translationDisplayMode
  };
}

function migrateTranslationApis(providers: ProviderConfig[], activeId: string): string {
  const aliases = [
    { old: "microsoft-translator", current: "microsoft-web-translate" },
    { old: "google-cloud-translation", current: "google-web-translate" }
  ];
  for (const alias of aliases) {
    const index = providers.findIndex(provider => provider.id === alias.old && provider.type === alias.old);
    if (index < 0) continue;
    const old = providers[index];
    if (old.type !== "microsoft-translator" && old.type !== "google-cloud-translation") continue;
    const current = providers.find(provider => provider.id === alias.current)
      ?? DEFAULT_SETTINGS.providers.find(provider => provider.id === alias.current)!;
    if (!supportsServiceMode(current)) continue;
    // Retain separately configured subscriptions when merging would lose either credential.
    if (current.api?.apiKey && (current.api.apiKey !== old.apiKey || old.type === "microsoft-translator"
      && ((current.api.endpoint || "https://api.cognitive.microsofttranslator.com") !== old.endpoint
        || (current.api.region || "") !== old.region))) continue;
    providers.splice(index, 1);
    const configured = old.apiKey || old.id === activeId || old.type === "microsoft-translator"
      && (old.region || old.endpoint !== "https://api.cognitive.microsofttranslator.com");
    const api = configured ? {
      ...current.api, apiKey: old.apiKey,
      ...(old.type === "microsoft-translator" ? { endpoint: old.endpoint, region: old.region } : {})
    } : current.api;
    const replacement = { ...current, api,
      ...(old.id === activeId ? { serviceMode: "api" as const, enabled: old.enabled, label: old.label } : {}) };
    const currentIndex = providers.findIndex(provider => provider.id === alias.current);
    if (currentIndex < 0) providers.push(replacement);
    else providers[currentIndex] = replacement;
    if (old.id === activeId) activeId = alias.current;
  }
  return activeId;
}

/** OpenAI shuts gpt-4o-mini down on 14 Jan 2027 and lists gpt-6-luna as its replacement.
 * Run once, so a model chosen afterwards is kept. */
function migrateOpenAIModel(provider: ProviderConfig, version: unknown): ProviderConfig {
  if (typeof version === "number" && version >= OPENAI_MODEL_MIGRATION_VERSION) return provider;
  return provider.type === "openai-compatible" && provider.model === "gpt-4o-mini"
    && isOfficialOpenAIEndpoint(provider.baseURL) ? { ...provider, model: "gpt-6-luna" } : provider;
}

function isTranslationDisplayMode(value: unknown): value is ExtensionSettings["translationDisplayMode"] {
  return TRANSLATION_DISPLAY_MODE_VALUES.some(mode => mode === value);
}

function mergeProviders(
  storedProviders: ProviderConfig[],
  globalChunkSize: number,
  globalConcurrency: number
): ProviderConfig[] {
  const byId = new Map(
    DEFAULT_SETTINGS.providers.map((provider) => [
      provider.id,
      normalizeProvider(provider, globalChunkSize, globalConcurrency)
    ])
  );
  for (const provider of storedProviders) {
    byId.set(provider.id, normalizeProvider(provider, globalChunkSize, globalConcurrency));
  }
  return Array.from(byId.values());
}

const BUILT_IN_DOUBAO_LABELS = new Set([
  "豆包", "Doubao", "豆包（网页登录，实验）", "豆包（实验性）", "Doubao (experimental)",
  // Settings can contain unresolved message tokens from either version of the label.
  "__MSG_doubaoExperimental__", "__MSG_doubao__"
]);

function normalizeProvider(
  provider: ProviderConfig,
  globalChunkSize: number,
  globalConcurrency: number
): ProviderConfig {
  if (provider.type === "doubao-web") {
    return {
      type: "doubao-web",
      id: provider.id,
      label: provider.id === "doubao-web" && BUILT_IN_DOUBAO_LABELS.has(provider.label)
        ? t("doubao") : provider.label,
      enabled: provider.enabled !== false,
      performanceMode: "custom",
      chunkSize: 1200,
      concurrency: 1
    };
  }
  if (supportsServiceMode(provider)) provider = normalizeServiceConfig(provider);
  const builtInLabels: Record<string, string[]> = {
    "microsoft-web-translate": ["Microsoft 翻译", "Microsoft 免费翻译", "Microsoft Translator API（Azure）", "Microsoft Translator"],
    "google-web-translate": ["Google 翻译", "Google Translate", "Google Web Translate", "Google Cloud Translation"],
    "tencent-transmart": ["腾讯翻译", "Tencent Translate", "腾讯 TranSmart"],
    "yandex-web-translate": ["Yandex 翻译", "Yandex Translate", "Yandex 免费翻译"],
    "volcengine-web-translate": ["火山翻译", "Volcengine Translate", "火山免费翻译"],
    niutrans: ["小牛翻译", "NiuTrans"],
    "firefox-local": ["Firefox 本地翻译（实验）", "Firefox local translation (experimental)"]
  };
  if (builtInLabels[provider.id]?.includes(provider.label)) {
    provider = { ...provider, label: DEFAULT_SETTINGS.providers.find(entry => entry.id === provider.id)!.label };
  }
  if (provider.customModels !== undefined) {
    provider = { ...provider, customModels: Array.isArray(provider.customModels)
      ? [...new Set(provider.customModels.filter((model): model is string => typeof model === "string")
        .map((model) => model.trim()).filter(Boolean))]
      : [] };
  }
  if (provider.type === "microsoft-translator" && provider.id === "microsoft-translator"
    && provider.label === "Microsoft Translator") {
    provider = { ...provider, label: "Microsoft Translator API（Azure）" };
  }
  if (provider.type === "deepseek"
    && (provider.model === "deepseek-v4-flash" || provider.model === "deepseek-v4-flash-vision-exp")) {
    provider = { ...provider, model: "deepseek-flash" };
  }
  if (provider.type === "openai-compatible") {
    provider = {
      ...provider,
      ollamaCompatibility: provider.ollamaCompatibility !== false
    };
  }
  if (provider.type === "gemini") {
    provider = { ...provider, thinkingMode: provider.thinkingMode === "model-default" ? "model-default" : "low-latency" };
  }
  if (supportsRequestTemplate(provider)) {
    provider = { ...provider, requestTemplate: normalizeRequestTemplate(provider.requestTemplate) };
  }
  const legacyPerformance = provider.performanceMode === undefined;
  const performanceMode = provider.performanceMode === "custom"
    || (legacyPerformance && isLlmProvider(provider))
    ? "custom"
    : "inherit";
  if (performanceMode === "inherit") {
    return {
      ...provider,
      enabled: provider.enabled !== false,
      performanceMode,
      chunkSize: undefined,
      concurrency: undefined
    };
  }
  return {
    ...provider,
    enabled: provider.enabled !== false,
    performanceMode,
    chunkSize: clampNumber(
      provider.chunkSize,
      200,
      4000,
      legacyPerformance && isLlmProvider(provider) ? Math.max(3200, globalChunkSize) : globalChunkSize
    ),
    concurrency: clampNumber(provider.concurrency, 1, 8, globalConcurrency)
  };
}

function ensureEnabledProvider(providers: ProviderConfig[]): void {
  if (providers.some((provider) => provider.enabled !== false)) return;
  const fallback = providers.find((provider) => provider.id === DEFAULT_SETTINGS.activeProviderId)
    ?? providers[0];
  if (fallback) fallback.enabled = true;
}

function isProviderConfig(value: unknown): value is ProviderConfig {
  if (!isRecord(value)) return false;
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") return false;
  if (
    value.performanceMode !== undefined
    && value.performanceMode !== "inherit"
    && value.performanceMode !== "custom"
  ) return false;
  if (value.chunkSize !== undefined && typeof value.chunkSize !== "number") return false;
  if (value.concurrency !== undefined && typeof value.concurrency !== "number") return false;
  if (value.type === "google-web-translate" || value.type === "microsoft-web-translate"
    || value.type === "tencent-transmart" || value.type === "yandex-web-translate"
    || value.type === "volcengine-web-translate" || value.type === "mymemory"
    || value.type === "firefox-local" || value.type === "doubao-web") {
    return ["id", "label"].every((key) => typeof value[key] === "string");
  }

  if (value.type === "microsoft-translator") {
    return ["id", "label", "endpoint", "apiKey", "region"].every((key) =>
      typeof value[key] === "string"
    );
  }

  if (value.type === "deepl") {
    return ["id", "label", "endpoint", "apiKey"].every((key) => typeof value[key] === "string");
  }

  if (value.type === "google-cloud-translation" || value.type === "niutrans") {
    return ["id", "label", "apiKey"].every((key) => typeof value[key] === "string");
  }

  if (value.type === "openai-compatible" || value.type === "index-translate") {
    return ["id", "label", "baseURL", "apiKey", "model", "systemPrompt"].every((key) =>
      typeof value[key] === "string"
    );
  }

  if (value.type === "anthropic-compatible") {
    return ["id", "label", "baseURL", "apiKey", "model", "systemPrompt"].every((key) =>
      typeof value[key] === "string"
    );
  }

  if (value.type === "deepseek") {
    return ["id", "label", "baseURL", "apiKey", "model", "systemPrompt"].every((key) =>
      typeof value[key] === "string"
    );
  }

  if (value.type === "zhipu-glm") {
    return ["id", "label", "baseURL", "apiKey", "model", "systemPrompt"].every((key) =>
      typeof value[key] === "string"
    );
  }

  if (value.type === "gemini") {
    return ["id", "label", "apiKey", "model", "systemPrompt"].every((key) => typeof value[key] === "string");
  }

  if (value.type === "http-template") {
    return (
      typeof value.id === "string" &&
      typeof value.label === "string" &&
      (value.method === "GET" || value.method === "POST") &&
      typeof value.url === "string" &&
      isRecord(value.headers) &&
      Object.values(value.headers).every((entry) => typeof entry === "string") &&
      typeof value.bodyTemplate === "string" &&
      typeof value.responsePath === "string"
    );
  }

  return false;
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
