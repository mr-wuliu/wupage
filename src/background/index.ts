import { initializeInterfaceLanguage, watchInterfaceLanguage } from "../shared/i18n";
import { getSettings } from "../shared/settings";
import { initStatistics, statisticsPageKey } from "./statistics";
import type { RuntimeRequest, RuntimeResponse } from "../shared/types";
import { translateWithSettings } from "./translation";
import { currentCacheGeneration, initTranslationCache } from "./translation-cache";
import { initOcrService } from "./ocr-service";
import { initImageContextMenu, refreshImageContextMenu } from "./image-context-menu";
import { initPageContextMenu, refreshPageContextMenu } from "./page-context-menu";
import { initializeOllamaCompatibility } from "./ollama-compatibility";
import { clearVideoTab, initVideoSettings } from "./video";
import { initializeDoubaoCompatibility } from "./doubao-compatibility";
import { runtimeErrorResponse } from "../shared/errors";
import { frameSessions } from "./frame-sessions";
import { installPdfTranslation } from "./pdf-translation";
import { installPdfNavigation } from "./pdf-navigation";
import { handleMessage } from "./messages";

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
