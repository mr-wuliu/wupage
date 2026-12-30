import { getEffectiveBackgroundColor, mapTranslationTextColor, type TranslationColors } from "../shared/translation-colors";
import type { TranslationDisplayMode } from "../shared/types";
import { isDivProseBlock } from "./readable-content";
import { HEADING_SELECTOR, TEXT_FLOW_SOURCE_SELECTOR } from "./text-flow";
import { isLegacyScientificProseBlock } from "./legacy-scientific";
import { queryTranslationElements } from "./dom-roots";
import {
  POST_TEXT_SELECTOR, YOUTUBE_COMMENT_SELECTOR, isLayoutContainer, getSingleLineTextTarget,
  isCompactNavigationText, isCompactControlText
} from "./text-blocks";

let translationColors: TranslationColors | undefined;
const translationColorSources = new WeakMap<HTMLElement, { source: Element } | { color: string; background: string }>();

/** Recolor existing results in place, including paragraph and image-text translations. */
export function refreshTranslationColors(colors?: TranslationColors): void {
  translationColors = colors;
  for (const result of queryTranslationElements<HTMLElement>(
    '.wupage-translation[data-wupage-display-mode="bilingual-accent"], .wupage-image-text-result'
  )) {
    if (result.dataset.wupageImageLayout === "interleaved") continue;
    const entry = translationColorSources.get(result);
    if (!entry) continue;
    if ("source" in entry) {
      if (entry.source.isConnected) applyTranslationTextColor(result, entry.source, "bilingual-accent");
    } else {
      const color = mapTranslationTextColor(entry.color, entry.background, translationColors);
      if (color) setTranslationTextColor(result, color);
    }
  }
}

export function applyTranslationTextAppearance(
  translation: HTMLElement,
  source: Element,
  displayMode: TranslationDisplayMode
): void {
  applyTranslationWrapping(translation, source);
  applyTranslationTextColor(translation, source, displayMode);
}

function applyTranslationWrapping(translation: HTMLElement, source: Element): void {
  if (translation.dataset.wupageMode === "code-comment"
    || translation.dataset.wupagePreserveWhitespace === "true"
    || window.getComputedStyle(source).whiteSpace !== "nowrap") return;

  // Render mode describes placement, not meaning: a short prose span and an
  // inbox timestamp can both be inline. Respect explicit UI constraints first.
  const cell = source.closest("td,th,[role='cell'],[role='gridcell'],[role='columnheader'],[role='rowheader']");
  const paragraph = source.closest("p,blockquote,figcaption");
  const compact = isCompactNavigationText(source) || isCompactControlText(source)
    || getSingleLineTextTarget(source)
    || (cell && (!paragraph || !cell.contains(paragraph)));
  if (compact) {
    translation.style.setProperty("white-space", "inherit");
    return;
  }

  // Only positively identified flowing prose may override inherited nowrap.
  // Leaf div prose can still use inline placement when its original is short.
  const div = source.closest("div");
  const flowingDiv = div && isDivProseBlock(div)
    && (!div.parentElement || !isLayoutContainer(div.parentElement));
  const prose = paragraph || flowingDiv || source.closest(HEADING_SELECTOR)
    || source.matches(`li,dt,dd,article,[role='article'],${TEXT_FLOW_SOURCE_SELECTOR},${POST_TEXT_SELECTOR},${YOUTUBE_COMMENT_SELECTOR}`)
    || isLegacyScientificProseBlock(source);
  translation.style.setProperty("white-space", prose ? "normal" : "inherit");
}

function applyTranslationTextColor(
  translation: HTMLElement,
  source: Element,
  displayMode: TranslationDisplayMode
): void {
  translationColorSources.set(translation, { source });
  const compact = isCompactNavigationText(source) || isCompactControlText(source);
  if (compact) {
    // Host menus commonly style every span as an icon or collapsed label.
    // Shield inserted text without changing the link, layout cell or icon.
    for (const [name, value] of [
      ["display", "inline"], ["position", "static"], ["float", "none"],
      ["visibility", "visible"], ["opacity", "1"], ["font", "inherit"],
      ["font-size", displayMode === "replace" ? "inherit" : "0.92em"], ["line-height", "inherit"]
    ]) translation.style.setProperty(name, value, "important");
  }
  if (displayMode === "emphasis") {
    const mode = translation.dataset.wupageMode;
    if (mode) {
      const inline = compact || mode === "inline" || (mode === "code-comment" && source.closest(".react-code-text,.blob-code"));
      translation.dataset.wupageEmphasisLayout = inline ? "inline" : "block";
    }
    setTranslationTextColor(translation, "inherit");
    return;
  }
  const sourceStyle = window.getComputedStyle(source);
  const color = sourceStyle.color;
  if (!color || color === "transparent" || color === "rgba(0, 0, 0, 0)") return;
  if (displayMode !== "bilingual-accent") {
    setTranslationTextColor(translation, color);
    return;
  }
  const mapped = mapTranslationTextColor(color, getEffectiveBackgroundColor(source), translationColors);
  setTranslationTextColor(translation, mapped ?? color);
}

export function setTranslationTextColor(translation: HTMLElement, color: string): void {
  // Host pages can force span colors or inherit a fixed WebKit text fill.
  // Keep the selected mode's color visible in both cases.
  translation.style.setProperty("color", color, "important");
  translation.style.setProperty("-webkit-text-fill-color", "currentColor", "important");
}

export function applyImageTextAccent(result: HTMLElement, color: string, background: string): void {
  translationColorSources.set(result, { color, background });
  setTranslationTextColor(result, mapTranslationTextColor(color, background, translationColors) ?? color);
}
