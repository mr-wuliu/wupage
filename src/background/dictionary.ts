import { t } from "../shared/i18n";
import { anySignal } from "../shared/abort";
import { DICTIONARY_LABELS, dictionaryProviderForQuery, dictionaryTarget, type YoudaoTarget, isChineseDictionaryQuery, isDictionaryAudioUrl, normalizeDictionaryQuery, type DictionaryEntry, type DictionaryProvider } from "../shared/dictionary";
import type { RuntimeResponse } from "../shared/types";
import { parseYoudaoDictionary } from "../dictionary/parsers";
import { ensureOffscreenDocument } from "./offscreen";

const lookups = new Map<string, Promise<DictionaryEntry>>();
let playback: { id: string; owner: string; controller: AbortController; runtimeStarted: boolean } | undefined;

async function runtimeRequest<T>(message: Record<string, unknown>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      chrome.runtime.sendMessage({ target: "dictionary-runtime", ...message }) as Promise<RuntimeResponse | undefined>,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(t("dictionaryLookupTimedOutTryAgain"))), 12_000); })
    ]);
    if (!response) throw new Error(t("theDictionaryIsStillStartingTryAgain"));
    if (!response.ok) throw new Error(response.error);
    return response.data as T;
  } finally { clearTimeout(timeout); }
}

async function readBytes(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(response.status === 429 ? t("tooManyDictionaryRequestsTryAgainLater") : t("dictionaryTemporarilyUnavailableTryAgainLaterOrSwitch", response.status));
  }
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error(t("theDictionaryResponseWasTooLargeTryAgain"));
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(t("theDictionaryReturnedAnEmptyResponse"));
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error(t("theDictionaryResponseWasTooLargeTryAgain"));
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

const BING_DICTIONARY_ENDPOINTS = [
  { origin: "https://cn.bing.com" },
  { origin: "https://www.bing.com", market: "cn" }
] as const;

async function queryBingDictionary(query: string): Promise<DictionaryEntry> {
  let lastError: unknown;
  let emptyResult: DictionaryEntry | undefined;
  for (const endpoint of BING_DICTIONARY_ENDPOINTS) {
    try {
      const url = new URL("/dict/search", endpoint.origin);
      url.searchParams.set("q", query);
      if ("market" in endpoint) url.searchParams.set("cc", endpoint.market);
      const response = await fetch(url.href, { signal: AbortSignal.timeout(10_000), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
      const body = new TextDecoder().decode(await readBytes(response, 2_000_000));
      await ensureOffscreenDocument();
      const entry = await runtimeRequest<DictionaryEntry>({
        action: "parse-bing", html: body, query, sourceUrl: url.href, audioOrigin: url.origin
      });
      if (entry.meanings.length || entry.pronunciations.length) return entry;
      // An empty result can mean either “word not found” or a host returning a
      // page variant our parser cannot read. Try the alternate endpoint first.
      emptyResult = entry;
    } catch (error) {
      lastError = error;
    }
  }
  if (emptyResult) return emptyResult;
  throw lastError ?? new Error(t("bingDictionaryIsUnavailableOrItsLayoutHas"));
}

function checkProvider(provider: unknown): asserts provider is DictionaryProvider {
  if (provider !== "youdao" && provider !== "bing") throw new Error(t("chooseTheYoudaoOrBingDictionary"));
}

export function lookupDictionary(provider: DictionaryProvider, input: string, targetLang?: string, sourceLang?: string): Promise<DictionaryEntry> {
  checkProvider(provider);
  const query = normalizeDictionaryQuery(input);
  if (!query) throw new Error(t("selectAWordOrPhraseOfUpTo"));
  provider = dictionaryProviderForQuery(provider, query);
  const target = dictionaryTarget(provider, query, targetLang, sourceLang);
  if (!target) throw new Error(t("chooseTheYoudaoOrBingDictionary"));
  const key = `${provider}:${target === "default" ? target : target.lang}:${query}`;
  const existing = lookups.get(key);
  if (existing) return existing;
  // Only coalesce concurrent requests. Dictionary results are not persisted in the translation cache.
  const task = queryDictionary(provider, query, target === "default" ? undefined : target).finally(() => { lookups.delete(key); });
  lookups.set(key, task);
  return task;
}

async function queryDictionary(provider: DictionaryProvider, query: string, target?: YoudaoTarget): Promise<DictionaryEntry> {
  if (provider === "bing") {
    try { return await queryBingDictionary(query); }
    catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new Error(t("theLookupTimedOutTryAgain", DICTIONARY_LABELS[provider]));
      if (error instanceof TypeError) throw new Error(t("couldNotConnectToCheckYourConnectionOr", DICTIONARY_LABELS[provider]));
      throw error;
    }
  }
  const url = new URL("https://dict.youdao.com/jsonapi");
  url.searchParams.set("q", query);
  url.searchParams.set("jsonversion", "2");
  const chinese = isChineseDictionaryQuery(query);
  const fields = target ? [target.field] : [chinese ? "newhh" : "ec", "ce", "simple"];
  url.searchParams.set("dicts", JSON.stringify({ count: fields.length, dicts: [fields] }));
  if (target || chinese) url.searchParams.set("le", target?.lang ?? "zh");
  try {
    const response = await fetch(url.href, { signal: AbortSignal.timeout(10_000), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    const body = new TextDecoder().decode(await readBytes(response, 2_000_000));
    let data: unknown;
    try { data = JSON.parse(body); } catch { throw new Error(t("youdaoReturnedAnUnrecognizedResponseTryAgainLater")); }
    return parseYoudaoDictionary(data, query, target);
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new Error(t("theLookupTimedOutTryAgain", DICTIONARY_LABELS[provider]));
    if (error instanceof TypeError) throw new Error(t("couldNotConnectToCheckYourConnectionOr", DICTIONARY_LABELS[provider]));
    throw error;
  }
}

export async function stopDictionaryAudio(owner: string): Promise<void> {
  const current = playback;
  if (!current || current.owner !== owner) return;
  playback = undefined;
  current.controller.abort();
  if (current.runtimeStarted) await runtimeRequest({ action: "stop", id: current.id }).catch(() => undefined);
}

export async function playDictionaryAudio(provider: DictionaryProvider, url: string, owner: string): Promise<void> {
  checkProvider(provider);
  if (!isDictionaryAudioUrl(provider, url)) throw new Error(t("invalidPronunciationAudioAddress"));
  const previous = playback;
  const current = { id: crypto.randomUUID(), owner, controller: new AbortController(), runtimeStarted: false };
  playback = current;
  try {
    previous?.controller.abort();
    if (previous?.runtimeStarted) await runtimeRequest({ action: "stop", id: previous.id }).catch(() => undefined);
    if (playback !== current) return;
    const response = await fetch(url, { signal: anySignal([current.controller.signal, AbortSignal.timeout(10_000)]), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (response.ok && !["audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg"].includes(type ?? "")) {
      await response.body?.cancel();
      throw new Error(t("theDictionaryReturnedNoUsablePronunciationAudioTry"));
    }
    const bytes = await readBytes(response, 2_000_000);
    if (!bytes.length) throw new Error(t("thePronunciationRecordingIsEmptyTryAgain"));
    if (playback !== current) return;
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    await ensureOffscreenDocument();
    if (playback !== current) return;
    current.runtimeStarted = true;
    await runtimeRequest({ action: "play", id: current.id, dataUrl: `data:${type};base64,${btoa(binary)}` });
  } catch (error) {
    if (playback !== current || current.controller.signal.aborted) return;
    await stopDictionaryAudio(owner);
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new Error(t("pronunciationAudioTimedOutTryAgain"));
    if (error instanceof TypeError) throw new Error(t("couldNotLoadPronunciationAudioCheckYourConnection"));
    throw error;
  }
}
