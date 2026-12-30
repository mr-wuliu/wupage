import { t } from "../shared/i18n";
import { anySignal } from "../shared/abort";
import { getEffectiveProviderPerformance } from "../shared/performance";
import type { ExtensionSettings, ProviderConfig, TranslateBatchRequest, TranslateBatchResponse } from "../shared/types";
import { createProvider } from "./providers";
import { normalizeProtectedText } from "../shared/protected-text";
import { applicableGlossary, createGlossaryMatcher } from "../shared/glossary";
import { protectGlossary } from "./glossary";
import { assertTranslationResponse } from "./translation-response";
import { withDoubaoDeadline } from "./doubao";
import { createStatisticsRecorder } from "./statistics";
import { currentCacheGeneration, readTranslationCache, writeTranslationCache } from "./translation-cache";
import { runProviderTask } from "./translation-scheduler";
import { runBatches } from "./translation-batches";
import { translateProviderTexts } from "./provider-input";

export { getTranslationDebugSnapshot } from "./translation-scheduler";
export { groupTexts } from "./translation-batches";

export interface TranslationTaskOptions {
  signal?: AbortSignal;
  websiteUrl?: string;
  priority?: boolean;
  persistentCache?: boolean;
  applyGlossary?: boolean;
  statisticsPageKey?: string;
  cacheGeneration?: number;
}

export async function translateWithSettings(
  settings: ExtensionSettings,
  request: TranslateBatchRequest,
  options: TranslationTaskOptions = {}
): Promise<TranslateBatchResponse> {
  const { signal } = options;
  const cacheGeneration = options.cacheGeneration ?? currentCacheGeneration();
  signal?.throwIfAborted();
  const providerId = request.providerId ?? settings.activeProviderId;
  const providerConfig = settings.providers.find((provider) => provider.id === providerId);
  if (!providerConfig) throw new Error(t("unknownProvider", providerId));
  if (providerConfig.enabled === false) throw new Error(t("providerDisabled", providerId));

  if (providerConfig.type === "doubao-web") {
    return withDoubaoDeadline(async (deadlineSignal) => {
      const requestSignal = signal ? anySignal([signal, deadlineSignal]) : deadlineSignal;
      // The article endpoint detects its own source language. Browser detection
      // must not gate short paragraphs, titles, or mixed-language batches.
      const sourceLang = request.sourceLang ?? "auto";
      return translateConfigured(settings, { ...request, sourceLang, context: undefined }, providerConfig, { ...options, cacheGeneration, signal: requestSignal });
    }, signal);
  }
  return translateConfigured(settings, request, providerConfig, { ...options, cacheGeneration });
}

async function translateConfigured(
  settings: ExtensionSettings,
  request: TranslateBatchRequest,
  providerConfig: ProviderConfig,
  options: TranslationTaskOptions & { cacheGeneration: number }
): Promise<TranslateBatchResponse> {
  const { signal } = options;
  signal?.throwIfAborted();
  const useCache = settings.cacheEnabled && options.persistentCache !== false && options.cacheGeneration === currentCacheGeneration();
  const providerId = providerConfig.id;
  const provider = createProvider(providerConfig);
  const statistics = createStatisticsRecorder(settings);
  const performance = getEffectiveProviderPerformance(settings, providerId);
  const glossary = options.applyGlossary === false ? [] : applicableGlossary(settings.glossaryGroups, options.websiteUrl);
  const matchTerm = glossary.length ? createGlossaryMatcher(glossary) : undefined;
  const cache = useCache ? await readTranslationCache(providerConfig, request, glossary) : undefined;
  const output = Array<string>(request.texts.length);
  let cacheHits = 0;
  const uncachedTexts: string[] = [];
  const uncachedIndexes: number[] = [];
  const glossaryInputs = new Map<number, NonNullable<ReturnType<typeof protectGlossary>>>();
  const pendingCacheWrites: Record<string, string> = {};
  const maskedTexts = new Set<string>();

  for (const [index, text] of request.texts.entries()) {
    signal?.throwIfAborted();
    const stored = cache?.values[index];
    const cached = stored !== undefined && request.preservePlaceholders
      ? normalizeProtectedText(text, stored)
      : stored;
    if (cached !== undefined) {
      output[index] = cached;
      cacheHits += 1;
    } else {
      const prepared = matchTerm && protectGlossary(text, matchTerm);
      if (prepared && !prepared.needsTranslation) {
        output[index] = prepared.restore(prepared.masked);
        if (cache) pendingCacheWrites[cache.keys[index]] = output[index];
        continue;
      }
      if (prepared) {
        glossaryInputs.set(index, prepared);
        maskedTexts.add(prepared.masked);
      }
      uncachedIndexes.push(index);
      uncachedTexts.push(prepared?.masked ?? text);
    }
  }

  const runProviderTexts = (texts: string[]) =>
    runProviderTask({
      providerConfig, request, texts, performance, globalConcurrency: settings.concurrency, signal, priority: options.priority
    }, async () => {
      const result = await translateProviderTexts(providerConfig, provider, request, texts, signal, statistics, maskedTexts);
      signal?.throwIfAborted();
      assertTranslationResponse(result, texts.length);
      return result;
    });
  const translated = await runBatches(providerConfig, uncachedTexts, performance, runProviderTexts);

  signal?.throwIfAborted();
  for (const [translatedIndex, sourceIndex] of uncachedIndexes.entries()) {
    signal?.throwIfAborted();
    const raw = translated[translatedIndex];
    const translation = glossaryInputs.get(sourceIndex)?.restore(raw) ?? raw;
    output[sourceIndex] = translation;
    if (cache) pendingCacheWrites[cache.keys[sourceIndex]] = translation;
  }
  await writeTranslationCache(pendingCacheWrites, options.cacheGeneration, signal);

  signal?.throwIfAborted();
  await statistics?.result(request.pageSession?.id ?? options.statisticsPageKey, cacheHits, output.length);
  return {
    translations: output,
    cached: cacheHits
  };
}
