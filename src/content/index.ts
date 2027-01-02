import { initializeInterfaceLanguage, t } from "../shared/i18n";
import type { ExtensionSettings, RuntimeRequest } from "../shared/types";
import { hasPageTranslations, refreshTranslationColors, setOriginalTextOpacity } from "./dom";
import {
  getFloatingBallEnabled,
  initFloatingBall,
  openDebugPanel,
  setFloatingBallEnabled,
  setParagraphMode
} from "./floating";
import { sendRuntimeRequest } from "./runtime";
import { connectPageMessages } from "./page-startup";
import {
  getPageTranslationState,
  hidePageTranslation,
  loadPageTranslationSettings,
  startPageTranslation,
  updatePageTranslationSettings
} from "./page-translation";
import { injectContentStyles } from "./styles";
import { initImageTranslation, translateContextImage } from "./image-translation";
import { SETTINGS_KEY } from "../shared/defaults";
import { initAutoTranslation } from "./auto-translation";
import { initSelectionTranslation } from "./selection-translation";
import { setupAppearance } from "../shared/appearance-runtime";
import { schemeColor } from "../shared/appearance";
import { executeTranslationShortcut, pageHoverShortcuts } from "./shortcuts";
import { initKeyboardShortcuts } from "./keyboard-shortcuts";
import { installFrameRuntime } from "./frame-runtime";
import { createDocumentKey } from "../shared/frame-session";
import { getVideoPriority, initVideoDiscovery, openVideoSubtitles } from "./video-bootstrap";
import { readParagraphMode } from "../shared/paragraph-mode";
import { supportsHtmlContent } from "../shared/html";
import { startTouchParagraph } from "./touch-paragraph";

let pageActionVersion = 0;
const localFile = location.protocol === "file:";
if (supportsHtmlContent()) {
  const languageReady = initializeInterfaceLanguage();
  void languageReady.then(initializeContent);
  connectPageMessages(async request => {
    await languageReady;
    return handleMessage(request);
  });
} else if (!localFile) {
  connectPageMessages(async () => {
    await initializeInterfaceLanguage();
    throw new Error(t("switchToARegularWebPageToTranslate"));
  });
}

function initializeContent(): void {
  initializeFeature("styles", injectContentStyles);
  if (chrome.runtime?.id && typeof chrome.runtime.onMessage?.addListener === "function") {
    initializeFeature("frames", () => installFrameRuntime(createDocumentKey(), { top: true }));
  }
  let appearance: ReturnType<typeof setupAppearance> | undefined;
  initializeFeature("appearance", () => {
    appearance = setupAppearance(undefined, { extensionPage: false, onChange: (scheme, settings) => {
      setOriginalTextOpacity(settings.originalTextOpacity);
      refreshTranslationColors({ light: schemeColor(scheme, "translation-light"), dark: schemeColor(scheme, "translation-dark") });
    } });
  });
  // Ignore an older initial read if the user saves a newer appearance while it is pending.
  let appearanceRevision = 0;
  void sendRuntimeRequest<ExtensionSettings>({ type: "GET_SETTINGS" }).then(settings => {
    if (!appearanceRevision) { appearance?.update(settings.appearance); updatePageTranslationSettings(settings); }
  }).catch(() => undefined);
  initializeFeature("floating controls", initFloatingBall);
  const selection = initializeFeature("selection translation", initSelectionTranslation);
  initializeFeature("shortcuts", () => initKeyboardShortcuts(executeTranslationShortcut, pageHoverShortcuts(selection)));
  if (!localFile) {
    initializeFeature("image translation", initImageTranslation);
    initializeFeature("automatic translation", initAutoTranslation);
    initializeFeature("video subtitles", initVideoDiscovery);
  }

  // One listener for the saved settings: the appearance revision and the page
  // translation settings must observe the same change, in the same order.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const change = changes[SETTINGS_KEY];
    if (!change) return;
    appearanceRevision++;
    const settings = change.newValue as ExtensionSettings | undefined;
    if (settings) updatePageTranslationSettings(settings);
  });
}

function initializeFeature<T>(name: string, initialize: () => T): T | undefined {
  try { return initialize(); }
  catch (error) { console.warn(`WuPage ${name} initialization:`, error); }
}

async function handleMessage(request: RuntimeRequest): Promise<unknown> {
  if (request.type === "START_TOUCH_PARAGRAPH") {
    startTouchParagraph();
    return { started: true };
  }
  if (request.type === "GET_VIDEO_PRIORITY") return localFile ? 0 : getVideoPriority();
  if (request.type === "OPEN_VIDEO_SUBTITLES") {
    return localFile ? { opened: false } : openVideoSubtitles();
  }
  if (request.type === "EXECUTE_TRANSLATION_SHORTCUT") {
    await executeTranslationShortcut(request.command);
    return { handled: true };
  }
  if (request.type === "TRANSLATE_CONTEXT_IMAGE") {
    return localFile ? { started: false } : translateContextImage(request.srcUrl);
  }
  if (request.type === "CLEAR_TRANSLATION") {
    pageActionVersion += 1;
    hidePageTranslation();
    return { cleared: true };
  }

  if (request.type === "GET_TRANSLATION_STATE") {
    const progress = getPageTranslationState();
    return { translated: progress.active || hasPageTranslations(), ...(request.includeProgress ? { progress } : {}) };
  }

  if (request.type === "GET_PARAGRAPH_MODE") {
    return { enabled: await readParagraphMode() };
  }

  if (request.type === "SET_PARAGRAPH_MODE") {
    await setParagraphMode(request.enabled);
    return { enabled: await readParagraphMode() };
  }

  if (request.type === "GET_FLOATING_BALL") {
    return { enabled: getFloatingBallEnabled() };
  }

  if (request.type === "SET_FLOATING_BALL") {
    await setFloatingBallEnabled(request.enabled);
    return { enabled: getFloatingBallEnabled() };
  }

  if (request.type === "OPEN_TRANSLATION_DEBUG") {
    await openDebugPanel();
    return { opened: true };
  }

  if (request.type !== "TRANSLATE_PAGE") {
    return null;
  }

  const actionVersion = ++pageActionVersion;
  const settings = await loadPageTranslationSettings();
  if (actionVersion !== pageActionVersion) return getPageTranslationState();
  return startPageTranslation(settings);
}
