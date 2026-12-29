import { t } from "../shared/i18n";
import type { OcrRecognition, OcrStatus } from "../shared/ocr";
import { ocrLinesToText } from "../shared/ocr-text";
import type { RecognizeImageTextResponse, RuntimeResponse } from "../shared/types";
import { ensureOffscreenDocument } from "./offscreen";
import { normalizeOcrSettings } from "../shared/ocr-service";
import type { ExtensionSettings } from "../shared/types";
import { ocrRevision, recognizeOcrService } from "./ocr-service";

/** Matches the image payload accepted by image translation (12 MB binary, base64 encoded). */
const MAX_OCR_IMAGE_DATA_URL = 12 * 1024 * 1024 * 4 / 3 + 100;

export async function requestOcr<T = OcrStatus>(action: "status" | "install" | "remove" | "recognize", dataUrl?: string): Promise<T> {
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({ target: "ocr-offscreen", action, dataUrl }) as RuntimeResponse;
  if (!response?.ok) throw new Error(response?.error ?? t("ocrCouldNotStartReloadTheExtension"));
  return response.data as T;
}

export function recognizeImage(dataUrl: string, settings: ExtensionSettings, width: number, height: number): Promise<OcrRecognition> {
  const config = normalizeOcrSettings(settings.ocr);
  return config.mode === "http" ? recognizeOcrService(config, { dataUrl, width, height }) : requestOcr<OcrRecognition>("recognize", dataUrl);
}

/**
 * Recognize the text of an image supplied by the user (for example a pasted
 * screenshot) and return it as plain paragraphs. Works with both the built-in
 * and custom OCR backends, and does not require image translation to be on.
 */
export async function recognizeImageText(
  dataUrl: string, settings: ExtensionSettings, width: number, height: number
): Promise<RecognizeImageTextResponse> {
  if (typeof dataUrl !== "string"
    || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u.test(dataUrl)
    || dataUrl.length > MAX_OCR_IMAGE_DATA_URL) {
    throw new Error(t("unsupportedImageFormatOrDimensionsTryASmaller"));
  }
  const config = normalizeOcrSettings(settings.ocr);
  const recognized = config.mode === "http"
    ? await recognizeOcrService(config, { dataUrl, width, height }, undefined, false)
    : await requestOcr<OcrRecognition>("recognize", dataUrl);
  return { text: ocrLinesToText(recognized.lines), lineCount: recognized.lines.length };
}

export async function getOcrStatus(settings: ExtensionSettings): Promise<OcrStatus> {
  if (normalizeOcrSettings(settings.ocr).mode !== "http") return requestOcr("status");
  try {
    const revision = await ocrRevision(settings);
    return { backend: "http", state: "installed", total: 0, downloaded: 0, revision };
  } catch (error) {
    return { backend: "http", state: "error", total: 0, downloaded: 0, error: error instanceof Error ? error.message : String(error) };
  }
}
