import { isLlmProvider } from "../shared/performance";
import type { ProviderConfig, TranslateBatchRequest, TranslatorProvider } from "../shared/types";
import { translateTextWithRecovery } from "./protected-translation";
import { ProviderError } from "../shared/errors";
import { assertTranslationResponse } from "./translation-response";
import type { StatisticsRecorder } from "./statistics";

export async function translateProviderTexts(
  providerConfig: ProviderConfig,
  provider: TranslatorProvider,
  request: TranslateBatchRequest,
  texts: string[],
  signal?: AbortSignal,
  statistics?: StatisticsRecorder,
  maskedTexts?: ReadonlySet<string>
): Promise<string[]> {
  signal?.throwIfAborted();
  const translate = (part: TranslateBatchRequest) => {
    signal?.throwIfAborted();
    return statistics
      ? statistics.call(providerConfig, part.texts, onUsage => provider.translateBatch(part, signal, onUsage))
      : signal ? provider.translateBatch(part, signal) : provider.translateBatch(part);
  };
  const maxChars = provider.maxTextLength ?? Number.POSITIVE_INFINITY;
  const send = (part: TranslateBatchRequest) =>
    translateProviderInput(providerConfig, part.preservePlaceholders ? { ...part, preservePlaceholders: false } : part, maxChars, translate);
  const batch = { ...request, texts };
  return request.preservePlaceholders || texts.some(text => text.length > maxChars || maskedTexts?.has(text))
    ? translateTextWithRecovery(batch, send, maxChars, maskedTexts) : send(batch);
}

async function translateProviderInput(
  providerConfig: ProviderConfig, request: TranslateBatchRequest, maxChars: number,
  translate: (part: TranslateBatchRequest) => Promise<string[]>
): Promise<string[]> {
  const { texts } = request;
  // DeepL consumes context separately. NiuTrans translates lines independently,
  // so prepending context would only add billable text.
  if (providerConfig.type === "doubao-web" || providerConfig.type === "firefox-local" || providerConfig.type === "deepl"
    || providerConfig.type === "niutrans"
    || (providerConfig.type === "google-web-translate" && providerConfig.serviceMode !== "api")
    || isLlmProvider(providerConfig) || !request.context || !texts.length) {
    return translate(request);
  }

  const contextualSource = buildContextualSource(request.context, texts);
  if (contextualSource.length > maxChars) return translate(request);
  let contextualResult: string[];
  try { contextualResult = await translate({ ...request, texts: [contextualSource] }); }
  catch (error) {
    if (error instanceof ProviderError && error.errorCode === "input-too-long") return translate(request);
    throw error;
  }
  const translations = contextualResult.length === 1
    ? parseContextualTranslation(contextualResult[0], texts.length)
    : null;
  if (translations) {
    // A localized page can mix target-language controls with foreign prose.
    // Detecting the combined text can leave that prose untranslated. Retry only
    // unchanged items through the provider's ordinary per-item language detection.
    if (!request.sourceLang || request.sourceLang === "auto") {
      const unchanged = texts.flatMap((text, index) => translations[index].trim() === text.trim() ? [index] : []);
      if (unchanged.length) {
        const retried = await translate({ ...request, texts: unchanged.map(index => texts[index]) });
        assertTranslationResponse(retried, unchanged.length);
        unchanged.forEach((index, position) => { translations[index] = retried[position]; });
      }
    }
    return translations;
  }

  // Some machine-translation endpoints rewrite unusual delimiters. Fall back
  // to their ordinary batch mode rather than failing the whole page.
  return translate(request);
}

function buildContextualSource(context: string, texts: string[]): string {
  const textLength = texts.reduce((sum, text) => sum + text.length, 0);
  const contextHint = textLength < 300
    ? context.slice(0, 800)
    : context.split("\n", 1)[0]?.slice(0, 240) ?? "";
  const segments = texts.map((text, index) => `⟪WUPAGESEGMENT${index}⟫\n${text}`);
  return [contextHint, ...segments].filter(Boolean).join("\n");
}

function parseContextualTranslation(value: string, expectedLength: number): string[] | null {
  const marker = /[⟪《〈<【\[\{«「『]+\s*WUPAGE\s*SEGMENT\s*(\d+)\s*[⟫》〉>】\]\}»」』]+/gi;
  const matches = [...value.matchAll(marker)];
  if (matches.length !== expectedLength) return null;
  const indexes = matches.map((match) => Number(match[1]));
  if (indexes.some((index, position) => index !== position)) return null;

  const translations = matches.map((match, position) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[position + 1]?.index ?? value.length;
    return value.slice(start, end).trim();
  });
  return translations.every((text) => text.trim()) ? translations : null;
}
