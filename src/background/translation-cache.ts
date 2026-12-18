import { CACHE_PREFIX, SETTINGS_KEY } from "../shared/defaults";
import type { ExtensionSettings, ProviderConfig, TranslateBatchRequest } from "../shared/types";
import type { GlossaryTerm } from "../shared/glossary";
import { sha256 } from "../shared/hash";
import { translationProviderParameters } from "../shared/translation-identity";
import { LOCAL_MODELS } from "../local/models";
import { DOUBAO_PROTOCOL_VERSION } from "../shared/doubao";

/** Bumping this invalidates every persisted translation. */
const CACHE_KEY_VERSION = 5;
let generation = 0;
let queue: Promise<unknown> = Promise.resolve();

export function initTranslationCache(): void {
  chrome.storage?.onChanged?.addListener((changes, area) => {
    const change = changes[SETTINGS_KEY];
    if (area === "local" && (change?.newValue as ExtensionSettings | undefined)?.cacheEnabled === false
      && (change.oldValue as ExtensionSettings | undefined)?.cacheEnabled !== false) generation++;
  });
}

export function currentCacheGeneration(): number {
  return generation;
}

function serial<T>(run: () => Promise<T>): Promise<T> {
  const task = queue.then(run);
  queue = task.catch(() => undefined);
  return task;
}

export function clearTranslationCache(): Promise<{ removed: number }> {
  // Invalidate obsolete work now and wait for any write already in storage.
  generation++;
  return serial(async () => {
    const keys = await cacheKeys();
    if (keys.length) await chrome.storage.local.remove(keys);
    return { removed: keys.length };
  });
}

export function writeTranslationCache(items: Record<string, unknown>, started: number, signal?: AbortSignal): Promise<void> {
  if (!Object.keys(items).length) return Promise.resolve();
  const current = () => started === generation && !signal?.aborted;
  return serial(async () => {
    if (!current()) return;
    const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as ExtensionSettings | undefined;
    if (!current() || stored?.cacheEnabled === false) return;
    try {
      await chrome.storage.local.set(items);
    } catch {
      if (!current()) return;
      const keys = await cacheKeys();
      if (!current()) return;
      // Reclaim space once if storage rejected the write.
      if (keys.length) await chrome.storage.local.remove(keys.slice(0, Math.ceil(keys.length / 2)));
      if (current()) await chrome.storage.local.set(items);
    }
  }).catch(() => undefined); // Storage availability must not discard the translation.
}

async function cacheKeys(): Promise<string[]> {
  const local = chrome.storage.local as typeof chrome.storage.local & { getKeys?: () => Promise<string[]> };
  const keys = typeof local.getKeys === "function" ? await local.getKeys() : Object.keys(await local.get(null));
  return keys.filter(key => key.startsWith(CACHE_PREFIX));
}

/** Read all hits in one storage operation. Keys stay aligned with the original request. */
export async function readTranslationCache(
  providerConfig: ProviderConfig,
  request: TranslateBatchRequest,
  glossary: GlossaryTerm[]
) {
  // Model/prompt/source-language changes must not keep serving old translations.
  // Scheduling and presentation fields stay out of the fingerprint: renaming a
  // provider or tuning its concurrency must not discard the whole cache.
  const fingerprint = {
    version: CACHE_KEY_VERSION,
    provider: translationProviderParameters(providerConfig),
    sourceLang: request.sourceLang ?? "auto",
    ...(providerConfig.type === "google-web-translate" && providerConfig.serviceMode !== "api" ? { googleContextVersion: 2 } : {}),
    ...(providerConfig.type === "firefox-local" ? { models: LOCAL_MODELS.map(({ id, version }) => [id, version]) } : {}),
    ...(providerConfig.type === "doubao-web" ? { doubaoProtocolVersion: DOUBAO_PROTOCOL_VERSION, translateService: "1" } : {}),
    // Bump the style version when its built-in translation instructions change.
    ...(request.translationStyle ? { translationStyle: request.translationStyle, translationStyleVersion: 1 } : {}),
    ...(glossary.length ? { glossary, glossaryVersion: 1 } : {}),
    ...(request.preservePlaceholders ? { protectedTextVersion: 1 } : {})
  };
  const cacheProviderId = `${providerConfig.id}.${await sha256(JSON.stringify(fingerprint))}`;
  const keys = await Promise.all(request.texts.map(text =>
    cacheKey(cacheProviderId, request.targetLang, text, request.context)));
  const stored: Record<string, unknown> = keys.length ? await chrome.storage.local.get(keys).catch(() => ({})) : {};
  const values = keys.map(key => {
    const value = stored[key];
    return typeof value === "string" && value.trim() ? value : undefined;
  });
  return { keys, values };
}

async function cacheKey(
  providerId: string,
  targetLang: string,
  text: string,
  context?: string
): Promise<string> {
  const contextualText = context ? `${context}\u0000${text}` : text;
  return `${CACHE_PREFIX}${providerId}.${targetLang}.${await sha256(contextualText)}`;
}
