import { t } from "../shared/i18n";
import type { RuntimeRequest } from "../shared/types";
import { getSettings } from "../shared/settings";
import { translateWithSettings } from "./translation";
import { normalizeVideoTranslation } from "../shared/video";
import { SETTINGS_KEY } from "../shared/defaults";
import type { ExtensionSettings } from "../shared/types";
import { statisticsPageKey } from "./statistics";
import { glossaryWebsiteForSender } from "./glossary";

const requests = new Map<string, AbortController>();
export function initVideoSettings(): void {
  chrome.storage?.onChanged?.addListener((changes, area) => {
    const settings = changes[SETTINGS_KEY]?.newValue as ExtensionSettings | undefined;
    if (area !== "local" || !settings || normalizeVideoTranslation(settings.videoTranslation).enabled) return;
    for (const controller of requests.values()) controller.abort(new DOMException(t("videoSubtitlesAreOff"), "AbortError"));
  });
}
const validId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,100}$/u.test(value);
function owner(sender: chrome.runtime.MessageSender): string {
  if (!Number.isInteger(sender.tab?.id) || !Number.isInteger(sender.frameId)) throw new Error(t("subtitleRequestsMustComeFromAVideoPage"));
  return `${sender.tab!.id}:${sender.frameId}`;
}

// Query live players only when opening subtitles. No per-frame heartbeat or
// in-memory registration needs to survive an idle background worker restart.
async function videoFrameOrder(tabId: number): Promise<number[]> {
  const frames = await chrome.webNavigation?.getAllFrames?.({ tabId }).catch(() => null);
  if (!frames?.some(frame => frame.frameId !== 0)) return [0];
  const candidates: Array<{ frameId: number; priority: number }> = [];
  const probes = frames.map(async ({ frameId }) => {
    try {
      const response = await chrome.tabs.sendMessage(tabId, { type: "GET_VIDEO_PRIORITY" }, { frameId });
      if (response?.ok && Number.isFinite(response.data) && response.data > 0) {
        candidates.push({ frameId, priority: response.data });
      }
    } catch { /* Restricted frames and frames without a player may have no listener. */ }
  });
  // A loading or suspended frame should not block the other players.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.all(probes), new Promise<void>(resolve => { timer = setTimeout(resolve, 500); })]);
  } finally { clearTimeout(timer); }
  candidates.sort((a, b) => b.priority - a.priority || a.frameId - b.frameId);
  return [...new Set([...candidates.map(frame => frame.frameId), 0])];
}

export async function openVideoInTab(tabId: number | undefined): Promise<unknown> {
  if (!Number.isInteger(tabId)) throw new Error(t("noActiveVideoPage"));
  if (!normalizeVideoTranslation((await getSettings()).videoTranslation).enabled) throw new Error(t("videoSubtitlesAreOffEnableThemInThe"));
  for (const frameId of await videoFrameOrder(tabId!)) {
    try {
      const response = await chrome.tabs.sendMessage(tabId!, { type: "OPEN_VIDEO_SUBTITLES" }, { frameId });
      if (response?.ok && response.data?.opened) return response.data;
    } catch { /* An embedded frame may have navigated since discovery. */ }
  }
  throw new Error(t("noPlayableVideoFoundOpenAVideoAnd"));
}

export async function translateVideo(request: Extract<RuntimeRequest, { type: "TRANSLATE_VIDEO_SUBTITLES" }>, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const prefix = owner(sender);
  if (!validId(request.sessionId) || !validId(request.requestId) || !Array.isArray(request.texts) || !request.texts.length || request.texts.length > 8
    || request.texts.some(text => typeof text !== "string" || !text.trim() || text.length > 4000)
    || request.texts.reduce((size, text) => size + text.length, 0) > 8000
    || typeof request.targetLang !== "string" || request.targetLang.length > 32) throw new Error(t("invalidSubtitleRequest"));
  const key = `${prefix}:${request.sessionId}:${request.requestId}`;
  if (requests.has(key)) throw new Error(t("aSubtitleRequestIsAlreadyInProgress"));
  if ([...requests.keys()].filter(id => id.startsWith(`${prefix}:`)).length >= 4) throw new Error(t("waitForThePreviousSubtitleTranslationToFinish"));
  const controller = new AbortController(); requests.set(key, controller);
  try {
    const settings = await getSettings();
    if (!normalizeVideoTranslation(settings.videoTranslation).enabled) throw new Error(t("videoSubtitlesAreOff"));
    // Providers own their request deadlines. A subtitle batch may queue or span multiple requests.
    const { signal } = controller;
    const websiteUrl = await glossaryWebsiteForSender(sender, settings.glossaryGroups);
    signal.throwIfAborted();
    return await translateWithSettings(settings, { texts: request.texts, sourceLang: request.sourceLang, targetLang: request.targetLang, providerId: request.providerId },
      { signal, priority: true, persistentCache: false, websiteUrl,
        statisticsPageKey: statisticsPageKey(sender) });
  } finally { requests.delete(key); }
}

export function cancelVideo(request: Extract<RuntimeRequest, { type: "CANCEL_VIDEO_SUBTITLES" }>, sender: chrome.runtime.MessageSender): void {
  if (!validId(request.sessionId) || (request.requestId !== undefined && !validId(request.requestId))) return;
  const prefix = `${owner(sender)}:${request.sessionId}:`;
  for (const [key, controller] of requests) if (key.startsWith(prefix) && (!request.requestId || key === `${prefix}${request.requestId}`)) {
    controller.abort(new DOMException(t("subtitleTaskCanceled"), "AbortError"));
  }
}

export function clearVideoTab(tabId: number): void {
  for (const [key, controller] of requests) if (key.startsWith(`${tabId}:`)) controller.abort(new DOMException(t("theVideoPageHasClosed"), "AbortError"));
}
