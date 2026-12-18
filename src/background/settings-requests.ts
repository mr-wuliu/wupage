import { t } from "../shared/i18n";
import { getSettings, saveSettings } from "../shared/settings";
import { mergeSettingsChanges } from "../shared/settings-changes";
import type { RuntimeRequest } from "../shared/types";
import { ocrRevision } from "./ocr-service";
import { normalizeOcrSettings, ocrSettingsIdentity, validateOcrService } from "../shared/ocr-service";

export async function readCurrentSettings() {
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

export async function saveSettingsChanges(request: Extract<RuntimeRequest, { type: "SAVE_SETTINGS" }>) {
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
}
