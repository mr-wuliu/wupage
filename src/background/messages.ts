import { initializeInterfaceLanguage, t } from "../shared/i18n";
import { getSettings, saveSettings } from "../shared/settings";
import { DEFAULT_SETTINGS } from "../shared/defaults";
import { importSettingsBackup, restoreSyncedSettings } from "./settings-backup";
import { clearStatistics, getStatistics, statisticsPageKey } from "./statistics";
import type { RuntimeRequest } from "../shared/types";
import { createProvider } from "./providers";
import { loadImageData, translateImageWithSettings } from "./image-translation";
import { getTranslationDebugSnapshot, translateWithSettings } from "./translation";
import { clearTranslationCache, currentCacheGeneration } from "./translation-cache";
import { getOcrStatus, recognizeImageText, requestOcr } from "./ocr";
import { cancelOcrTest, testOcrService } from "./ocr-service";
import { normalizeOcrSettings } from "../shared/ocr-service";
import { refreshPageContextMenu } from "./page-context-menu";
import { requestLocal } from "./local";
import { lookupDictionary, playDictionaryAudio, stopDictionaryAudio } from "./dictionary";
import { normalizeSelectionTranslation } from "../shared/dictionary";
import { cancelVideo, openVideoInTab, registerVideoFrame, translateVideo } from "./video";
import { checkDoubao, getDoubaoStatus } from "./doubao";
import { frameSessions } from "./frame-sessions";
import type { FrameSessionRequest } from "../shared/frame-session";
import { readParagraphMode } from "../shared/paragraph-mode";
import { saveParagraphMode } from "./paragraph-mode";
import { captureVideoFrame } from "./video-frame";
import { handleVocabularyRequest } from "./vocabulary";
import { glossaryWebsiteForSender } from "./glossary";
import { translateInput } from "./input-translation";
import { readCurrentSettings, saveSettingsChanges } from "./settings-requests";

export async function handleMessage(request: RuntimeRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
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
        return lookupDictionary(request.provider, request.query, request.targetLang, request.sourceLang);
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
    case "GET_SETTINGS":
      return readCurrentSettings();
    case "IMPORT_SETTINGS":
      return importSettingsBackup(request.backup);
    case "RESTORE_SYNC_SETTINGS":
      if (!isOptionsPage(sender)) {
        throw new Error(t("settingsSyncOptionsOnly"));
      }
      return restoreSyncedSettings(request.backup);
    case "RESET_SETTINGS":
      return saveSettings(structuredClone(DEFAULT_SETTINGS), "browser");
    case "SAVE_SETTINGS":
      return saveSettingsChanges(request);
    case "GET_OCR_STATUS":
      return request.builtin ? requestOcr("status") : getOcrStatus(await getSettings());
    case "RECOGNIZE_IMAGE_TEXT":
      return recognizeImageText(request.dataUrl, await getSettings(), request.width, request.height);
    case "TEST_OCR_SERVICE":
    case "CANCEL_OCR_TEST": {
      if (!isOptionsPage(sender)) {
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

function isOptionsPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.url?.split(/[?#]/u)[0] === chrome.runtime.getURL("options.html");
}
