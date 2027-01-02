import { t } from "../shared/i18n";

export interface PreparedImage {
  dataUrl: string;
  width: number;
  height: number;
}

/** Longest side of the image sent to OCR and kept in the popup preview. */
export const QUICK_IMAGE_MAX_SIDE = 2000;
/** Pixel budget accepted by the background image handlers (16 megapixels). */
const QUICK_IMAGE_MAX_PIXELS = 16_000_000;
/** Stay well below the 12 MB binary payload limit after base64 encoding. */
const QUICK_IMAGE_MAX_DATA_URL = 9_000_000;

interface DecodedImage {
  width: number;
  height: number;
  draw(context: CanvasRenderingContext2D, width: number, height: number): void;
  close(): void;
}

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height),
        close: () => bitmap.close()
      };
    } catch {
      // Some formats (for example SVG) are not decodable by createImageBitmap; try <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(t("quickTranslateImageUnreadable")));
      image.src = url;
    });
    const width = image.naturalWidth, height = image.naturalHeight;
    if (!width || !height) throw new Error(t("quickTranslateImageUnreadable"));
    return {
      width,
      height,
      draw: (context, drawWidth, drawHeight) => context.drawImage(image, 0, 0, drawWidth, drawHeight),
      close: () => URL.revokeObjectURL(url)
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/**
 * Convert a pasted, dropped or picked image into a bounded PNG data URL that
 * the OCR runtime accepts. Transparent pixels are preserved so the OCR input
 * preparation can pick a contrasting background.
 */
export async function prepareQuickImage(file: Blob): Promise<PreparedImage> {
  if (!file || typeof file.type !== "string" || !file.type.startsWith("image/")) {
    throw new Error(t("quickTranslateImageUnreadable"));
  }
  const source = await decodeImage(file);
  try {
    if (!source.width || !source.height) throw new Error(t("quickTranslateImageUnreadable"));
    let scale = Math.min(
      1,
      QUICK_IMAGE_MAX_SIDE / Math.max(source.width, source.height),
      Math.sqrt(QUICK_IMAGE_MAX_PIXELS / (source.width * source.height))
    );
    let dataUrl = "";
    let width = 1, height = 1;
    for (let attempt = 0; attempt < 6; attempt++) {
      width = Math.max(1, Math.round(source.width * scale));
      height = Math.max(1, Math.round(source.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error(t("quickTranslateImageUnreadable"));
      source.draw(context, width, height);
      dataUrl = canvas.toDataURL("image/png");
      if (dataUrl.length <= QUICK_IMAGE_MAX_DATA_URL) return { dataUrl, width, height };
      scale *= 0.8;
    }
    if (dataUrl.length > QUICK_IMAGE_MAX_DATA_URL) throw new Error(t("imageTooLargeChooseAnImageOfUp"));
    return { dataUrl, width, height };
  } finally {
    source.close();
  }
}
