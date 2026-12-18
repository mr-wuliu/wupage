import type { TranslationDisplayMode } from "../shared/types";
import { readImageTextLayout } from "./image-text-layout";
import { normalizeText } from "./text-blocks";
import { TRANSLATED_ATTR, TRANSLATION_TARGET_ATTR, REPLACED_SOURCE_CLASS, ensureTranslationTarget } from "./translation-markup";
import { applyImageTextAccent, setTranslationTextColor } from "./translation-appearance";

export interface TrackedImageText {
  id: string;
  image: HTMLImageElement;
  sourceValue: string;
  sourcePath: Node[];
  replaced?: boolean;
  renderedSource?: string;
  waitingForImage?: boolean;
}

export function insertImageTextTranslation(tracked: TrackedImageText, element: HTMLElement): void {
  const image = tracked.image;
  const anchor = image.closest("picture") ?? image;
  const targetId = ensureTranslationTarget(image);
  element.dataset.wupageMode = "block";
  element.dataset.wupageContainer = "image-text";
  element.setAttribute(TRANSLATION_TARGET_ATTR, targetId);
  if (anchor.hasAttribute("slot")) element.setAttribute("slot", anchor.getAttribute("slot")!);
  anchor.after(element);
  image.setAttribute(TRANSLATED_ATTR, "true");
}

export function renderInterleavedImageText(
  tracked: TrackedImageText,
  element: HTMLElement,
  translation: string,
  displayMode: TranslationDisplayMode
): boolean {
  const paragraphs = tracked.sourceValue.split(/\r?\n/).map(normalizeText).filter(Boolean);
  const blocks = translation.split(/\r?\n\s*\r?\n/).map((text) => text.trim()).filter(Boolean);
  const translated = blocks.length === paragraphs.length
    ? blocks
    : translation.split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
  if (translated.length !== paragraphs.length) return false;
  tracked.waitingForImage = !tracked.image.complete;
  const layout = readImageTextLayout(tracked.image, paragraphs.length);
  if (!layout) return false;
  const source = tracked.image.currentSrc || tracked.image.src;
  element.dataset.wupageImageLayout = "interleaved";
  setTranslationTextColor(element, layout.foreground);
  element.style.setProperty("--wupage-image-font-size", `clamp(14px, ${layout.fontRatio * 100}cqw, 32px)`);
  // The original is now represented by the individual image slices. Keep
  // those alternatives accessible, hiding only the bilingual translation.
  element.removeAttribute("aria-hidden");
  paragraphs.forEach((text, index) => {
    const row = document.createElement("span");
    row.className = "wupage-image-text-row";
    if (displayMode !== "replace") {
      const slice = layout.slices[index];
      const original = document.createElement("span");
      original.className = "wupage-image-text-original";
      original.style.aspectRatio = `${layout.width} / ${slice.bottom - slice.top}`;
      const image = document.createElement("img");
      image.src = source;
      image.alt = text;
      image.draggable = false;
      image.style.transform = `translateY(${-slice.top / layout.height * 100}%)`;
      original.append(image);
      row.append(original);
    }
    const result = document.createElement("span");
    result.className = "wupage-image-text-result";
    result.textContent = translated[index];
    if (displayMode !== "replace") result.setAttribute("aria-hidden", "true");
    if (displayMode === "emphasis") result.dataset.wupageEmphasisLayout = "block";
    if (displayMode === "bilingual-accent") {
      const channels = layout.foreground.match(/\d+/g)!.map(Number);
      const background = channels.reduce((sum, value) => sum + value, 0) > 384
        ? "rgb(23, 32, 38)" : "rgb(255, 255, 255)";
      applyImageTextAccent(result, layout.foreground, background);
    }
    row.append(result);
    element.append(row);
  });
  if (!tracked.image.classList.contains(REPLACED_SOURCE_CLASS)) {
    tracked.image.classList.add(REPLACED_SOURCE_CLASS);
    tracked.replaced = true;
  }
  tracked.renderedSource = source;
  return true;
}

export function restoreImageTextSource(tracked: TrackedImageText): void {
  if (tracked.replaced) tracked.image.classList.remove(REPLACED_SOURCE_CLASS);
  tracked.replaced = false;
  tracked.renderedSource = undefined;
  tracked.waitingForImage = false;
}
