import { initializeInterfaceLanguage, t, watchInterfaceLanguage } from "../shared/i18n";
import { getSettings, saveSettings } from "../shared/settings";
import { DEFAULT_SETTINGS } from "../shared/defaults";
import { mergeSettingsChanges } from "../shared/settings-changes";
import { importSettingsBackup, restoreSyncedSettings } from "./settings-backup";
import { clearStatistics, getStatistics, initStatistics, statisticsPageKey } from "./statistics";
import type { RuntimeRequest, RuntimeResponse } from "../shared/types";
import { createProvider } from "./providers";
import { loadImageData, translateImageWithSettings } from "./image-translation";
import { getTranslationDebugSnapshot, translateWithSettings } from "./translation";
import { clearTranslationCache, currentCacheGeneration, initTranslationCache } from "./translation-cache";
import { getOcrStatus, recognizeImageText, requestOcr } from "./ocr";
import { cancelOcrTest, initOcrService, ocrRevision, testOcrService } from "./ocr-service";
import { normalizeOcrSettings, ocrSettingsIdentity, validateOcrService } from "../shared/ocr-service";
import { initImageContextMenu, refreshImageContextMenu } from "./image-context-menu";
import { initPageContextMenu, refreshPageContextMenu } from "./page-context-menu";
import { initializeOllamaCompatibility } from "./ollama-compatibility";
import { requestLocal } from "./local";
import { lookupDictionary, playDictionaryAudio, stopDictionaryAudio } from "./dictionary";
import { normalizeSelectionTranslation } from "../shared/dictionary";
import { cancelVideo, clearVideoTab, initVideoSettings, openVideoInTab, registerVideoFrame, translateVideo } from "./video";
import { checkDoubao, getDoubaoStatus } from "./doubao";
import { initializeDoubaoCompatibility } from "./doubao-compatibility";
import { runtimeErrorResponse } from "../shared/errors";
import { frameSessions } from "./frame-sessions";
import type { FrameSessionRequest } from "../shared/frame-session";
import { readParagraphMode } from "../shared/paragraph-mode";
import { saveParagraphMode } from "./paragraph-mode";
import { captureVideoFrame } from "./video-frame";
import { installPdfTranslation } from "./pdf-translation";
import { installPdfNavigation } from "./pdf-navigation";
import { handleVocabularyRequest } from "./vocabulary";
import { glossaryWebsiteForSender } from "./glossary";
import { translateInput } from "./input-translation";

installPdfNavigation();
installPdfTranslation(async (request, sender, signal, websiteUrl) => {
  const cacheGeneration = currentCacheGeneration();
  await initializeInterfaceLanguage();
  return translateWithSettings(await getSettings(), request, { signal, websiteUrl, statisticsPageKey: statisticsPageKey(sender), cacheGeneration });
});

chrome.runtime.onMessage.addListener((request: RuntimeRequest, sender, sendResponse) => {
  if ("target" in request) return;
  handleMessage(request, sender)
    .then((data): RuntimeResponse => ({ ok: true, data }))
    .catch(runtimeErrorResponse)
    .then(sendResponse);

  return true;
});

try { frameSessions.install(); }
catch (error) { console.warn("WuPage frame integration:", error); }
initStatistics();
initTranslationCache();
initOcrService();
try { initVideoSettings(); chrome.tabs?.onRemoved?.addListener(clearVideoTab); }
catch (error) { console.warn("WuPage video integration:", error); }

// Auxiliary browser integrations must not prevent settings and translation
// messages from being handled when a Chromium fork lacks one of these APIs.
try {
  initImageContextMenu();
} catch (error: unknown) {
  console.warn("WuPage image menu:", error);
}
void initializeOllamaCompatibility().catch((error: unknown) => console.warn("WuPage Ollama compatibility:", error));
void initializeDoubaoCompatibility().catch((error: unknown) => console.warn("WuPage Doubao compatibility:", error));
try {
  initPageContextMenu();
} catch (error: unknown) {
  console.warn("WuPage page menu:", error);
}
watchInterfaceLanguage(() => {
  void refreshImageContextMenu().catch(error => console.warn("WuPage image menu:", error));
  void refreshPageContextMenu().catch(error => console.warn("WuPage page menu:", error));
});

async function handleMessage(request: RuntimeRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const cacheGeneration = currentCacheGeneration();
  await initializeInterfaceLanguage();
  if (isFrameRequest(request)) return frameSessions.handle(request, sender);
  switch (request.type) {
    case "GET_PARAGRAPH_MODE":
      return { enabled: await readParagraphMode() };
    case "SET_PARAGRAPH_MODE":
      return saveParagraphMode(request.enabled);
    case "PAGE_TRANSLATION_STATE_CHANGED":
      await refreshPageContextMenu(sender);
      return null;
    case "VIDEO_FRAME_STATUS":
      registerVideoFrame(request, sender); return null;
    case "CAPTURE_VIDEO_FRAME":
      return captureVideoFrame(request, sender);
    case "TRANSLATE_VIDEO_SUBTITLES":
      return translateVideo(request, sender);
    case "CANCEL_VIDEO_SUBTITLES":
      cancelVideo(request, sender); return null;
    case "OPEN_VIDEO_SUBTITLES":
      return openVideoInTab(request.tabId ?? sender.tab?.id);
    case "LOOKUP_DICTIONARY":
    case "PLAY_DICTIONARY_AUDIO": {
      const settings = normalizeSelectionTranslation((await getSettings()).selectionTranslation);
      if (request.type === "LOOKUP_DICTIONARY") {
        if (!settings.enabled) throw new Error(t("enableSelectionTranslationInSettingsFirst"));
        return lookupDictionary(request.provider, request.query);
      }
      if (!settings.enabled && sender.url?.split(/[?#]/u)[0] !== chrome.runtime.getURL("vocabulary.html")) {
        throw new Error(t("enableSelectionTranslationInSettingsFirst"));
      }
      return playDictionaryAudio(request.provider, request.url, `${sender.tab?.id ?? "extension"}:${sender.frameId ?? 0}`);
    }
    case "VOCABULARY_LIST":
    case "VOCABULARY_GET":
    case "VOCABULARY_SAVE":
    case "VOCABULARY_DELETE":
    case "VOCABULARY_EXPORT_RECOVERY":
      return handleVocabularyRequest(request, sender);
    case "STOP_DICTIONARY_AUDIO":
      return stopDictionaryAudio(`${sender.tab?.id ?? "extension"}:${sender.frameId ?? 0}`);
    case "GET_DOUBAO_STATUS":
      return getDoubaoStatus();
    case "CHECK_DOUBAO": {
      const settings = await getSettings();
      if (!settings.providers.some((entry) => entry.type === "doubao-web" && entry.enabled !== false)) {
        throw new Error(t("enableTheDoubaoTranslationServiceFirst"));
      }
      return checkDoubao();
    }
    case "GET_LOCAL_MODEL_STATUS":
      return requestLocal("status");
    case "INSTALL_LOCAL_MODEL":
      return requestLocal("install", request.modelId);
    case "CANCEL_LOCAL_MODEL_DOWNLOAD":
      return requestLocal("cancel");
    case "REMOVE_LOCAL_MODEL":
      return requestLocal("remove", request.modelId);
    case "OPEN_OPTIONS_PAGE":
      if (request.section === "ocr") await chrome.tabs.create({ url: chrome.runtime.getURL("options.html#ocrServiceSettings") });
      else if (request.section === "input") await chrome.tabs.create({ url: chrome.runtime.getURL("options.html#inputTranslationSettings") });
      else await chrome.runtime.openOptionsPage();
      return null;
    case "OPEN_EMBEDDED_PDF": {
      const source = new URL(request.url);
      if (!["http:", "https:"].includes(source.protocol)) throw new Error(t("unsupportedPdfAddress"));
      const target = new URL(chrome.runtime.getURL("pdf.html"));
      target.searchParams.set("url", source.href); target.searchParams.set("translate", "1");
      await chrome.tabs.create({ url: target.href }); return { opened: true };
    }
    case "GET_SETTINGS": {
      let settings = await getSettings();
      if (settings.imageTranslationEnabled) {
        // OCR cache availability must not take down page translation/settings.
        // Only a successful check can establish that a model is missing.
        let installed: string | undefined;
        const checkedIdentity = ocrSettingsIdentity(settings.ocr);
        try { installed = await ocrRevision(settings); }
        catch { return getSettings(); }
        // Model checks may finish after another page has saved new settings.
        // Return that version and only change its image toggle when needed.
        settings = await getSettings();
        if (!installed && settings.imageTranslationEnabled && checkedIdentity === ocrSettingsIdentity(settings.ocr)) {
          settings = await saveSettings(latest => checkedIdentity === ocrSettingsIdentity(latest.ocr)
            ? { ...latest, imageTranslationEnabled: false } : latest);
        }
      }
      return settings;
    }
    case "IMPORT_SETTINGS":
      return importSettingsBackup(request.backup);
    case "RESTORE_SYNC_SETTINGS":
      if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/u)[0] !== chrome.runtime.getURL("options.html")) {
        throw new Error(t("settingsSyncOptionsOnly"));
      }
      return restoreSyncedSettings(request.backup);
    case "RESET_SETTINGS":
      return saveSettings(structuredClone(DEFAULT_SETTINGS), "browser");
    case "SAVE_SETTINGS":
      // Checking a new opt-in is required. An unavailable optional cache must
      // not prevent changing languages or services while OCR is already on.
      await saveSettings(async latest => {
        const next = request.previousSettings
          ? mergeSettingsChanges(latest, request.settings, request.previousSettings) : request.settings;
        const config = normalizeOcrSettings(next.ocr);
        if (config.mode === "http") validateOcrService(config);
        if (next.imageTranslationEnabled && (!latest.imageTranslationEnabled || ocrSettingsIdentity(next.ocr) !== ocrSettingsIdentity(latest.ocr))
          && !await ocrRevision(next)) throw new Error(t("useTheWrenchBesideImageTranslationToInstall"));
        return next;
      }, request.interfaceLanguage);
      return null;
    case "GET_OCR_STATUS":
      return request.builtin ? requestOcr("status") : getOcrStatus(await getSettings());
    case "RECOGNIZE_IMAGE_TEXT":
      return recognizeImageText(request.dataUrl, await getSettings(), request.width, request.height);
    case "TEST_OCR_SERVICE":
    case "CANCEL_OCR_TEST": {
      if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/u)[0] !== chrome.runtime.getURL("options.html")) {
        throw new Error(t("ocrServiceOptionsOnly"));
      }
      if (request.type === "CANCEL_OCR_TEST") { cancelOcrTest(request.requestId); return null; }
      const config = normalizeOcrSettings(request.config);
      if (config.mode !== "http") throw new Error(t("ocrServiceInvalidConfig"));
      return testOcrService(request.requestId, config, request.image);
    }
    case "INSTALL_OCR":
      return requestOcr("install");
    case "REMOVE_OCR": {
      const result = await requestOcr("remove");
      await saveSettings(latest => normalizeOcrSettings(latest.ocr).mode === "http" ? latest : { ...latest, imageTranslationEnabled: false });
      return result;
    }
    case "TRANSLATE_INPUT":
      return translateInput(request.templateId, request.text, statisticsPageKey(sender));
    case "TRANSLATE_BATCH": {
      const settings = await getSettings();
      const websiteUrl = await glossaryWebsiteForSender(sender, settings.glossaryGroups);
      return frameSessions.translate(request, sender, signal => translateWithSettings(settings, request, {
        signal, websiteUrl, statisticsPageKey: statisticsPageKey(sender), cacheGeneration
      }));
    }
    case "LOAD_IMAGE": {
      const settings = await getSettings();
      if (!settings.imageTranslationEnabled) throw new Error(t("enableImageTranslationFirst"));
      return loadImageData(request.url);
    }
    case "TRANSLATE_IMAGE": {
      const settings = await getSettings();
      return translateImageWithSettings(settings, request, statisticsPageKey(sender), cacheGeneration,
        await glossaryWebsiteForSender(sender, settings.glossaryGroups));
    }
    case "GET_STATISTICS":
      return getStatistics();
    case "CLEAR_STATISTICS":
      return clearStatistics();
    case "GET_TRANSLATION_DEBUG":
      return { ...getTranslationDebugSnapshot(),
        ...(sender.tab?.id !== undefined ? { frames: await frameSessions.diagnostics(sender.tab.id) } : {}) };
    case "CLEAR_CACHE":
      return clearTranslationCache();
    case "TEST_PROVIDER": {
      const settings = await getSettings();
      const providerConfig = settings.providers.find(
        (provider) => provider.id === (request.providerId ?? settings.activeProviderId)
      );
      if (!providerConfig) throw new Error(t("providerNotFound"));
      // An explicit settings test can validate a service before it is enabled.
      const provider = createProvider(providerConfig);
      const validation = provider.validateConfig();
      if (!validation.ok) throw new Error(validation.message);
      // NiuTrans rejects same-language pairs. Always test the key against the API.
      const testFromChinese = providerConfig.type === "niutrans" && settings.targetLang === "en";
      const [translation] = await provider.translateBatch({
        texts: [testFromChinese ? "你好，世界" : "Hello world"],
        sourceLang: testFromChinese ? "zh-CN" : "en",
        targetLang: settings.targetLang
      });
      return { translation };
    }
    case "TRANSLATE_PAGE":
    case "EXECUTE_TRANSLATION_SHORTCUT":
    case "START_TOUCH_PARAGRAPH":
    case "TRANSLATE_CONTEXT_IMAGE":
    case "CLEAR_TRANSLATION":
    case "GET_TRANSLATION_STATE":
    case "GET_FLOATING_BALL":
    case "SET_FLOATING_BALL":
    case "OPEN_TRANSLATION_DEBUG":
      throw new Error(`${request.type} must be sent to the active tab.`);
    default:
      return assertNever(request);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled message: ${JSON.stringify(value)}`);
}

function isFrameRequest(request: RuntimeRequest): request is FrameSessionRequest {
  return request.type.startsWith("FRAME_");
}
