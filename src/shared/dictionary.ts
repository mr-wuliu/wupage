import { t } from "./i18n";
export type DictionaryProvider = "youdao" | "bing";
export type SelectionTriggerStyle = "dot" | "underline";
export type SelectionQueryMode = "auto" | "dictionary-first" | "translation-first";

export interface SelectionTranslationSettings {
  enabled: boolean;
  provider: DictionaryProvider;
  style: SelectionTriggerStyle;
  queryMode?: SelectionQueryMode;
  triggerAutoHideSeconds?: number;
}

export interface DictionaryPronunciation {
  accent: "uk" | "us" | "default" | "pinyin";
  phonetic?: string;
  audioUrl?: string;
}

export interface DictionaryEntry {
  provider: DictionaryProvider;
  query: string;
  word: string;
  sourceUrl: string;
  pronunciations: DictionaryPronunciation[];
  meanings: { partOfSpeech: string; definition: string; pronunciation?: string }[];
  examples?: { sentence: string; translation?: string }[];
}

export const DICTIONARY_LABELS: Record<DictionaryProvider, string> = { get youdao() { return t("youdaoDictionary"); }, get bing() { return t("bingDictionary"); } };
export const MAX_TRIGGER_AUTO_HIDE_SECONDS = 60;
export const DEFAULT_SELECTION_TRANSLATION: Required<SelectionTranslationSettings> = {
  enabled: true, provider: "youdao", style: "dot", queryMode: "auto", triggerAutoHideSeconds: 2
};
export const MAX_DICTIONARY_QUERY_LENGTH = 100;
export const MAX_DICTIONARY_SELECTION_WORDS = 4;
export const MAX_DICTIONARY_SELECTION_LENGTH = 40;
export const MAX_CHINESE_DICTIONARY_QUERY_LENGTH = 8;
export const MAX_SELECTION_TEXT_LENGTH = 5000;

export function normalizeSelectionText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_SELECTION_TEXT_LENGTH * 4) return "";
  const text = value.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  return Array.from(text).length <= MAX_SELECTION_TEXT_LENGTH && /\p{L}/u.test(text)
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text) ? text : "";
}

export function isSingleDictionaryWord(value: string): boolean {
  const query = normalizeDictionaryQuery(value);
  // Short Han selections cover characters and words; longer prose goes to translation.
  return isChineseDictionaryQuery(query) || (/^[\p{L}\p{M}]+(?:[-'’][\p{L}\p{M}]+)*$/u.test(query)
    && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(query));
}

/** Prefer dictionaries for short words and phrases; keep sentences and lists in translation. */
export function isDictionarySelection(value: string, mode: SelectionQueryMode = "auto"): boolean {
  if (mode === "auto") return isSingleDictionaryWord(value);
  if (mode === "translation-first") return false;
  const query = normalizeDictionaryQuery(value);
  if (!query || Array.from(query).length > MAX_DICTIONARY_SELECTION_LENGTH || /[\r\n\u2028\u2029]/u.test(value.trim())) return false;
  if (isChineseDictionaryQuery(query)) return true;
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(query)) return false;
  const words = query.split(" ");
  return words.length <= MAX_DICTIONARY_SELECTION_WORDS && words.every(isSingleDictionaryWord);
}

export function isChineseDictionaryQuery(value: string): boolean {
  const query = normalizeDictionaryQuery(value);
  return /^\p{Script=Han}+$/u.test(query) && Array.from(query).length <= MAX_CHINESE_DICTIONARY_QUERY_LENGTH;
}

export interface YoudaoTarget {
  lang: string;
  field: "ce" | "ee" | "ck" | "cj" | "cf" | "multle";
}

// Youdao's le chooses a dictionary pair. Only the directional field is a usable result.
export function dictionaryTarget(provider: DictionaryProvider, query: string, targetLang?: string, sourceLang = "auto"): YoudaoTarget | "default" | undefined {
  // Script alone cannot distinguish homographs such as German Gift or Japanese 手紙.
  const chinese = isChineseDictionaryQuery(query);
  if (sourceLang !== "auto") {
    if (sourceLang === "zh-CN" || sourceLang === "zh-TW") {
      if (!chinese) return undefined;
    } else if (sourceLang !== "en" || !/^[\p{Script=Latin}\p{M} '’-]+$/u.test(query)) {
      return undefined;
    }
  }
  if (!targetLang || targetLang === "zh-CN") return "default";
  if (!chinese) {
    return provider === "youdao" && targetLang === "en" && /^[a-z '’-]+$/i.test(query)
      ? { lang: "en", field: "ee" } : undefined;
  }
  switch (targetLang) {
    case "en": return { lang: "en", field: "ce" };
    case "ko": return { lang: "ko", field: "ck" };
    case "ja": return { lang: "ja", field: "cj" };
    case "fr": return { lang: "fr", field: "cf" };
    case "de": case "es": case "ru": return { lang: targetLang, field: "multle" };
    default: return undefined;
  }
}

/** Chinese readings and definitions come from Youdao's Chinese dictionary. */
export function dictionaryProviderForQuery(provider: DictionaryProvider, query: string): DictionaryProvider {
  return isChineseDictionaryQuery(query) ? "youdao" : provider;
}

export function normalizeSelectionTranslation(value: unknown): Required<SelectionTranslationSettings> {
  const input = value && typeof value === "object" ? value as Partial<SelectionTranslationSettings> : {};
  const seconds = input.triggerAutoHideSeconds;
  return {
    enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_SELECTION_TRANSLATION.enabled,
    provider: input.provider === "bing" ? "bing" : "youdao",
    style: input.style === "underline" ? "underline" : "dot",
    queryMode: input.queryMode === "dictionary-first" || input.queryMode === "translation-first" ? input.queryMode : "auto",
    triggerAutoHideSeconds: typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 0 && seconds <= MAX_TRIGGER_AUTO_HIDE_SECONDS
      ? seconds : DEFAULT_SELECTION_TRANSLATION.triggerAutoHideSeconds
  };
}

export function normalizeDictionaryQuery(value: unknown): string {
  if (typeof value !== "string" || value.length > 1000) return "";
  const query = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  return Array.from(query).length <= MAX_DICTIONARY_QUERY_LENGTH && /\p{L}/u.test(query)
    && !/[\u0000-\u001f\u007f]/u.test(query) ? query : "";
}

/** Compare provider headwords without changing the original selection or the provider request. */
export function dictionaryHeadwordKey(value: string): string {
  return normalizeDictionaryQuery(value).replaceAll("’", "'").toLocaleLowerCase("und");
}

export function dictionarySourceUrl(provider: DictionaryProvider, query: string, targetLang?: string): string {
  const url = new URL(provider === "bing" ? "https://cn.bing.com/dict/search" : "https://dict.youdao.com/result");
  url.searchParams.set(provider === "bing" ? "q" : "word", query);
  if (provider === "youdao" && isChineseDictionaryQuery(query)) {
    url.searchParams.set("lang", !targetLang || targetLang === "zh-CN" ? "zh" : targetLang);
  }
  return url.href;
}

/** Audio requests may only reach the two dictionary voice endpoints. */
export function isDictionaryAudioUrl(provider: DictionaryProvider, value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && (provider === "youdao" ? url.hostname === "dict.youdao.com" && url.pathname === "/dictvoice"
        : provider === "bing" && (url.hostname === "cn.bing.com" || url.hostname === "www.bing.com") && url.pathname === "/dict/mediamp3");
  } catch { return false; }
}
