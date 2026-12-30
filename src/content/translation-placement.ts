import type { TranslationDisplayMode } from "../shared/types";
import { HEADING_SELECTOR, TEXT_FLOW_SOURCE_SELECTOR } from "./text-flow";
import { isLegacyScientificProseBlock } from "./legacy-scientific";
import { NEXUS_COMMENT_SELECTOR } from "./nexus-content";
import { tiktokCommentBody } from "./tiktok-content";
import { TRANSLATION_CLASS } from "./translation-markup";
import {
  type RenderMode, DISCORD_MESSAGE_SELECTOR, YOUTUBE_DESCRIPTION_SELECTOR, YOUTUBE_COMMENT_SELECTOR, isLayoutContainer,
  nexusProseRoot
} from "./text-blocks";

const YOUTUBE_VIDEO_TITLE_SELECTOR = "ytd-watch-metadata #title h1";
const youtubeDescriptionLines = new WeakMap<Element, ChildNode>();

// An inline subject can share its line with labels outside the heading.
// Place the bilingual result after those labels, within the same container.
export function inlineHeadingRowEnd(heading: Element): Element | undefined {
  if (!heading.matches(HEADING_SELECTOR) || heading.hasAttribute("slot") || !heading.nextElementSibling
    || !/^(?:inline|inline-block)$/u.test(getComputedStyle(heading).display)) return;
  let end: Element | undefined;
  for (let node = heading.nextSibling; node; node = node.nextSibling) {
    if (node instanceof Text && !node.data.trim()) continue;
    if (!(node instanceof Element) || node.matches(`br,${HEADING_SELECTOR},.${TRANSLATION_CLASS}`)
      || !/^(?:inline(?:-block|-flex|-grid)?|contents)$/u.test(getComputedStyle(node).display)) break;
    end = node;
  }
  return end;
}

export function insertBlockTranslation(block: Element, translation: Element): void {
  // Keep translated text in the same named slot as its source. A sibling
  // without a slot is rendered in the custom element's default slot instead.
  if (block.hasAttribute("slot")) {
    block.append(translation);
    return;
  }
  if (block.matches(HEADING_SELECTOR)) {
    translation.setAttribute("data-wupage-container", "heading");
    // Keep heading anchors and action controls on the original title's row;
    // the bilingual result starts its own row with the same typography.
    block.append(translation);
    return;
  }
  if (block.matches(`li, ${YOUTUBE_COMMENT_SELECTOR}, ${DISCORD_MESSAGE_SELECTOR}`)) {
    block.append(translation);
    return;
  }
  const separator = block.nextSibling;
  if (block.matches(TEXT_FLOW_SOURCE_SELECTOR) && separator instanceof HTMLBRElement
    && getComputedStyle(separator).display !== "none") {
    // The first authored BR ends the source line. Putting a block before it
    // would make that same BR add an empty line after the translation.
    separator.after(translation);
    return;
  }
  if ((block.parentElement && isLayoutContainer(block.parentElement)) || hasParagraphInlineInsets(block)) {
    block.append(translation);
    return;
  }
  block.after(translation);
}

function hasParagraphInlineInsets(block: Element): boolean {
  if (!block.matches("p")) return false;
  const style = window.getComputedStyle(block);
  // A sibling bypasses the paragraph's responsive text edges. Keep flowing
  // prose in its own box, while leaving clipped and positioned layouts alone.
  return /^(?:block|flow-root)$/u.test(style.display)
    && style.overflowX === "visible" && style.overflowY === "visible"
    && !/^(?:absolute|fixed)$/u.test(style.position) && style.cssFloat === "none"
    && [style.marginInlineStart, style.marginInlineEnd, style.paddingInlineStart, style.paddingInlineEnd,
      style.borderInlineStartWidth, style.borderInlineEndWidth].some(value => Boolean(Number.parseFloat(value)));
}

export function insertYouTubeEmphasisTitle(source: Element, translation: HTMLElement, mode: TranslationDisplayMode): boolean {
  if (mode !== "emphasis") return false;
  const title = source.closest(YOUTUBE_VIDEO_TITLE_SELECTOR);
  if (!title) return false;
  // The native heading is line-clamped on narrow video pages.
  translation.dataset.wupageMode = "block";
  translation.dataset.wupageEmphasisLayout = "block";
  title.after(translation);
  return true;
}

function insertYouTubeDescriptionEmphasis(source: ChildNode, translation: HTMLElement): boolean {
  const expander = source.parentElement?.closest("ytd-text-inline-expander#description-inline-expander #snippet")
    ?.closest("ytd-text-inline-expander");
  if (!expander) return false;
  // The snippet is masked and measured by YouTube to position its More button.
  // Preserve source order if translation batches finish out of order.
  let anchor = expander;
  for (let next = expander.nextElementSibling; next; next = next.nextElementSibling) {
    const line = youtubeDescriptionLines.get(next);
    if (!line || (source.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    anchor = next;
  }
  youtubeDescriptionLines.set(translation, source);
  anchor.after(translation);
  return true;
}

export interface GroupPlacement {
  block: Element;
  mode: RenderMode;
  insertionBefore?: ChildNode;
  insertionAfter?: ChildNode;
  authoredLines?: boolean;
}

export function insertGroupedTranslation(
  group: GroupPlacement,
  translation: HTMLElement,
  displayMode: TranslationDisplayMode = "bilingual"
): void {
  const { block, insertionBefore, insertionAfter, mode } = group;
  if (insertYouTubeEmphasisTitle(block, translation, displayMode)) return;
  // TikTok's expandable bodies clip their children and measure their height
  // for the More button. Keep generated siblings out of that measurement.
  if (tiktokCommentBody(block) === block) {
    block.after(translation);
    return;
  }
  // A full source summary consumes all of its clamped lines. Place bilingual
  // output below that box so the card's ellipsis can only clip the source.
  if (displayMode !== "replace" && nexusProseRoot(block) === block && !block.matches(NEXUS_COMMENT_SELECTOR)) {
    block.after(translation);
    return;
  }
  if (group.authoredLines) {
    translation.setAttribute("data-wupage-container", "authored-lines");
    if (displayMode === "emphasis") translation.dataset.wupageEmphasisLayout = "block";
    block.after(translation);
    return;
  }
  if (insertionAfter?.parentNode) {
    if (block.matches(YOUTUBE_DESCRIPTION_SELECTOR)) {
      translation.setAttribute("data-wupage-container", "youtube-description");
      if (displayMode === "emphasis") {
        translation.dataset.wupageEmphasisLayout = "block";
        if (insertYouTubeDescriptionEmphasis(insertionAfter, translation)) return;
      }
    }
    insertionAfter.after(translation);
    return;
  }
  if (insertionBefore?.parentNode) {
    insertionBefore.before(translation);
    return;
  }
  // Legacy title/abstract divs carry their own alignment and typography.
  if (block.matches("div") && isLegacyScientificProseBlock(block)) {
    block.append(translation);
    return;
  }
  if (displayMode === "replace") {
    block.append(translation);
    return;
  }
  if (mode === "inline") {
    block.append(translation);
    return;
  }
  const end = inlineHeadingRowEnd(block);
  if (end) {
    translation.dataset.wupageContainer = "heading";
    end.after(translation);
  } else insertBlockTranslation(block, translation);
}
