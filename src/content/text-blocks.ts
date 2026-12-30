import { isDivProseBlock, isUnmarkedProseBlock, READABLE_ROOT_SELECTOR } from "./readable-content";
import { HEADING_SELECTOR, TEXT_FLOW_SOURCE_SELECTOR, TextFlowSnapshot } from "./text-flow";
import { isLegacyScientificProseBlock, legacyScientificProseBlock } from "./legacy-scientific";
import { isTextTranslationOptedOut } from "./content-policy";
import { knownShadowRoot, projectedSlot } from "./dom-roots";
import { constrainTranslationOwner } from "./translation-boundaries";
import { isSteamContentCard, steamItemTitle } from "./steam-content";
import { forcedTextRoot } from "./element-exclusions";
import { isNexusModsDocument, NEXUS_COMMENT_SELECTOR } from "./nexus-content";
import { twitchMessageBody } from "./twitch-content";
import { tiktokCommentBody } from "./tiktok-content";

export type RenderMode = "block" | "inline" | "code-comment";
export const KNOWN_COMPACT_NAV_SELECTOR = "nav.sidebar, #rustdoc-toc, .sidebar-elems";
const NAVIGATION_CONTAINER_SELECTOR = [
  "nav",
  "aside",
  "[role='navigation']",
  "[task-menu]",
  KNOWN_COMPACT_NAV_SELECTOR
].join(",");
const COMPACT_CONTROL_SELECTOR = "button,a,[role='button'],[role='tab'],[role='menuitem'],"
  + "[role='menuitemradio'],[role='menuitemcheckbox'],[role='option']";
export const DOCUMENT_SEMANTIC_REGION_SELECTOR = [
  "header",
  "aside",
  "footer",
  "[role='banner']",
  "[role='contentinfo']"
].join(",");
export const SEMANTIC_TEXT_BLOCK_SELECTOR = [
  "p",
  "blockquote",
  HEADING_SELECTOR,
  "figcaption",
  "caption",
  "dt",
  "dd",
  "th",
  "td"
].join(",");
export const DISCORD_MESSAGE_SELECTOR = "[id^='message-content-']";
// Posts whose inline spans contain authored paragraph and line breaks.
export const POST_TEXT_SELECTOR = `[data-testid='tweetText'], ${DISCORD_MESSAGE_SELECTOR}`;
export const YOUTUBE_DESCRIPTION_SELECTOR = [
  "#description-inline-expander .ytAttributedStringHost",
  "ytd-expandable-video-description-body-renderer .ytAttributedStringHost",
  "#description yt-formatted-string.content"
].join(",");
// Comment bodies use inline attributed strings in both YouTube renderers.
// Their height/display describes the source text, not a compact UI label.
export const YOUTUBE_COMMENT_SELECTOR = "ytd-comment-view-model #content-text, ytd-comment-renderer #content-text";
const NEXUS_SUMMARY_SELECTOR = ".tile-content .desc";

export const NON_BLANK_TEXT = /\S/;

let groupingBlockCache = new WeakMap<Element, Element | null>();
let textFlows = new TextFlowSnapshot();

/** Computed style and grouping results are valid only within one prepared DOM scan. */
export function resetTextBlockCache(): void {
  groupingBlockCache = new WeakMap();
  textFlows = new TextFlowSnapshot();
}

export function isWholeTextFlow(block: Element): boolean {
  return textFlows.isWhole(block);
}

export function findGroupingBlock(element: Element | null): Element | null {
  if (!element) return null;
  if (groupingBlockCache.has(element)) return groupingBlockCache.get(element) ?? null;
  const candidate = constrainTranslationOwner(element, computeGroupingBlock(element));
  // An explicitly re-enabled child of translate=no owns its own text. Never
  // aggregate it into an opted-out paragraph and replace that paragraph.
  const forceRoot = forcedTextRoot(element);
  const block = candidate && forcedTextRoot(candidate) === forceRoot && !isTextTranslationOptedOut(candidate, forceRoot)
    ? candidate : null;
  groupingBlockCache.set(element, block);
  return block;
}

export function computeGroupingBlock(element: Element): Element | null {
  const messageBody = twitchMessageBody(element) ?? tiktokCommentBody(element);
  if (messageBody) return messageBody;
  const lineBreakParagraph = element.closest(TEXT_FLOW_SOURCE_SELECTOR);
  if (lineBreakParagraph) return lineBreakParagraph;
  const nexusProse = nexusProseRoot(element);
  if (nexusProse && textFlows.isWhole(nexusProse)) return nexusProse;
  const post = element.closest(POST_TEXT_SELECTOR);
  if (post) return post;
  const description = element.closest(YOUTUBE_DESCRIPTION_SELECTOR);
  if (description) return element.closest("a") ? null : description;
  const comment = element.closest(YOUTUBE_COMMENT_SELECTOR);
  if (comment) return comment;
  const workshopTitle = steamItemTitle(element);
  if (workshopTitle) return workshopTitle;
  const compactControlTarget = getCompactControlTarget(element);
  if (compactControlTarget) return compactControlTarget;
  const compactNavigationTarget = getCompactNavigationTarget(element);
  if (compactNavigationTarget) return compactNavigationTarget;
  const singleLineTarget = getSingleLineTextTarget(element);
  if (singleLineTarget) return constrainGroupingToLayoutSlot(element, singleLineTarget);
  const scientific = element.closest("[data-wupage-scientific-source]");
  if (scientific) return scientific;
  const flow = textFlows.block(element);
  if (flow) return constrainGroupingToLayoutSlot(element, flow);

  const listItem = element.closest("li");
  const readableBlock = element.closest(
    `${SEMANTIC_TEXT_BLOCK_SELECTOR}, label, summary, ${POST_TEXT_SELECTOR}`
  );
  // Layout tables and blockquotes can wrap entire documents. Their semantic
  // boundary must not absorb nearer list items; replacement would empty those
  // items and move their combined translation to the outer container's end.
  // Paragraphs and cells *inside* a list item still own their own content.
  if (readableBlock && (!listItem || listItem.contains(readableBlock))) {
    if (readableBlock.matches("summary") && !isInsideReadableSummary(readableBlock)) return null;
    return constrainGroupingToLayoutSlot(element, readableBlock);
  }
  const scientificBlock = legacyScientificProseBlock(element);
  if (scientificBlock) return scientificBlock;

  // Promotional pages often use a span with authored <br> lines as a whole
  // paragraph. Treating its text runs as inline labels appends each translation
  // to the same nowrap line and sends it into adjacent images or clipped cards.
  let candidate: Element | null = element;
  while (candidate && candidate !== document.body) {
    if (isAuthoredLineTextBlock(candidate)) return candidate;
    if (!candidate.matches("span,em,strong,b,i,u,small,mark,code,a,ruby,rt")) break;
    candidate = candidate.parentElement;
  }

  const div = element.closest("div");
  if (div && isDivProseBlock(div)) return constrainGroupingToLayoutSlot(element, div);

  if (!listItem) {
    // An inline-only widget or comment may have no block wrapper of its own.
    let prose: Element | null = null;
    for (let span = element.closest("span"); span; span = span.parentElement?.closest("span") ?? null) {
      if (isUnmarkedProseBlock(span)) prose = span;
    }
    return prose ?? (element !== document.body && hasDirectPreservedLineBreak(element) ? element : null);
  }
  const slot = constrainGroupingToLayoutSlot(element, listItem);
  if (slot !== listItem) return slot;
  if (isStructuredListItem(listItem)) return null;
  const link = element.closest("a");
  // Tags and icon/link rows give the link its own layout box. Moving its
  // translation to the list item leaves an empty badge or fixed-width link
  // behind, so keep the label (including rich text) inside that same link.
  // Plain inline links within list prose still belong to the full sentence.
  if (link && listItem.contains(link)
    && normalizeText(listItem.textContent ?? "") === normalizeText(link.textContent ?? "")
    && /^(?:block|inline-block|(?:inline-)?(?:flex|grid))$/u.test(window.getComputedStyle(link).display)) {
    return link;
  }
  return listItem;
}

export function isLayoutContainer(element: Element): boolean {
  return /^(?:inline-)?(?:flex|grid)$/u.test(window.getComputedStyle(element).display);
}

// Inbox/result rows put rich text inside a clipped, single-line wrapper.
// Grouping at the surrounding table cell moves the result outside that box.
// Keep the first independent text field (subject, preview, sender) in place.
export function getSingleLineTextTarget(element: Element): Element | null {
  let container: Element | null = element;
  while (container && container !== document.body) {
    const style = window.getComputedStyle(container);
    if (style.whiteSpace === "nowrap"
      && (/(?:hidden|clip)/u.test(`${style.overflow} ${style.overflowX}`) || style.textOverflow === "ellipsis")) {
      let field = container;
      // A single wrapper often sits between the clipping box and its fields.
      // Only descend through wrappers with no authored text of their own.
      while (field.children.length && !Array.from(field.childNodes).some(node =>
        node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()))) {
        const child = Array.from(field.children).find(child => child === element || child.contains(element));
        if (!child) break;
        field = child;
        if (field.parentElement!.children.length > 1) break;
      }
      return field;
    }
    if (container.matches(`${SEMANTIC_TEXT_BLOCK_SELECTOR},li,article,main,[role='main']`)) break;
    container = container.parentElement;
  }
  return null;
}

// A semantic paragraph/list item may itself arrange several independent cells.
// Read and render inside the nearest cell instead of aggregating its siblings
// or introducing another flex/grid item for their combined translation.
function constrainGroupingToLayoutSlot(element: Element, block: Element, respectLinkLayout = false): Element | null {
  let current = element;
  while (current !== block && current.parentElement) {
    // Inline-block badges, statistics links and labels are independent boxes
    // even when their parent is a normal paragraph rather than a flex row.
    if (window.getComputedStyle(current).display === "inline-block"
      && !current.matches("code,kbd,samp,.MATH")
      && !current.querySelector(`${SEMANTIC_TEXT_BLOCK_SELECTOR},div,ul,ol,dl`)) return current;
    const parent = current.parentElement;
    if (textFlows.hasIndependentItems(parent)
      && (respectLinkLayout || !(parent.matches("a") && !parent.querySelector(SEMANTIC_TEXT_BLOCK_SELECTOR)))) {
      return current.querySelector(`${SEMANTIC_TEXT_BLOCK_SELECTOR},div,ul,ol,dl,button,input,select,textarea`)
        ? null : current;
    }
    current = parent;
  }
  return block;
}

export function isAuthoredLineTextBlock(element: Element): boolean {
  // A generated range is already a precise source boundary. Its BRs use the
  // inline plan, which can retain the author's linked/formatted text in place.
  if (element.matches(TEXT_FLOW_SOURCE_SELECTOR)) return false;
  if (!element.matches("span") || !element.querySelector("br")) return false;
  if (hasSkippedAncestor(element, "a,button,nav,[role='navigation'],[role='button'],[role='tab']")) return false;
  if (element.querySelector("div,p,ul,ol,table,img,picture,video,iframe,input,textarea,select,button,[contenteditable]")) return false;
  if (normalizeText(element.textContent ?? "").length < 24) return false;
  if (/^(?:inline-)?(?:flex|grid)$/u.test(window.getComputedStyle(element).display)) return false;
  // Keep a translation inside its existing layout cell rather than creating
  // an extra flex/grid item next to the source.
  if (element.parentElement && /^(?:inline-)?(?:flex|grid)$/u.test(window.getComputedStyle(element.parentElement).display)) return false;
  const lines = element.innerHTML.split(/<br\b[^>]*>/iu).filter((line) => line.replace(/<[^>]*>/gu, "").trim());
  return lines.length >= 2;
}

/**
 * Application timelines and result lists often use a list item as a complete
 * grid/card. Appending a translation to that item makes it another grid child
 * (and can squeeze it into a narrow icon or timeline column). The heading and
 * real paragraphs inside the card remain independently translatable.
 */
function isStructuredListItem(element: Element): boolean {
  return element.matches("li")
    && Boolean(element.querySelector(`${HEADING_SELECTOR},p,blockquote,table,ul,ol,dl`));
}

export function isStructuredListMetadata(element: Element): boolean {
  const listItem = element.closest("li");
  // Existing heading-based activity cards use the surrounding fields as
  // metadata. A paragraph-only card can have readable labels of its own.
  if (!listItem?.querySelector(HEADING_SELECTOR)) return false;
  // A chat message (Discord: li > h3 name + div body) wraps an ARIA article: its text is the post, not card metadata.
  const article = element.closest("[role='article']");
  if (article && listItem.contains(article)) return false;

  return !element.closest(`p, blockquote, ${HEADING_SELECTOR}`) && !nexusProseRoot(element);
}

export function nexusProseRoot(element: Element): Element | null {
  if (!isNexusModsDocument(element.ownerDocument)) return null;
  const known = element.closest(`${NEXUS_COMMENT_SELECTOR},${NEXUS_SUMMARY_SELECTOR}`);
  if (known) return known;
  // The newer mod cards use Tailwind's line clamp on the summary itself.
  // Clickable titles keep their existing link layout.
  const summary = element.closest("main :is(p,div,span)[class*='line-clamp-']");
  if (!summary || summary.closest(`a,button,${HEADING_SELECTOR}`) || summary.querySelector("a[href],button")) return null;
  return Number(window.getComputedStyle(summary).webkitLineClamp) > 1 ? summary : null;
}

export function hasSkippedAncestor(element: Element, selector: string): boolean {
  let skipped = element.closest(selector);
  while (skipped && isSteamContentCard(skipped)) {
    // Only the navigable-card role is exempt; hidden/editor/navigation rules
    // on the very same element must still apply.
    const otherSelectors = selector.split(",").filter(part => part.trim() !== "[role='button']").join(",");
    if (otherSelectors && skipped.matches(otherSelectors)) return true;
    skipped = skipped.parentElement?.closest(selector) ?? null;
  }
  return Boolean(skipped);
}

export function hasPreservedLineBreak(node: Text): boolean {
  if (!/[\r\n]/u.test(node.data) || !node.parentElement) return false;
  const style = window.getComputedStyle(node.parentElement);
  return /^(?:pre|pre-wrap|pre-line|break-spaces)$/u.test(style.whiteSpace)
    || /^(?:preserve|preserve-breaks|break-spaces)$/u.test(style.whiteSpaceCollapse);
}

export function hasDirectPreservedLineBreak(element: Element): boolean {
  return [...element.childNodes].some(node => node instanceof Text && hasPreservedLineBreak(node));
}

export function getRenderMode(element: Element | null): RenderMode {
  if (!element) return "inline";
  if (element.matches(TEXT_FLOW_SOURCE_SELECTOR)) return "block";
  if (isLegacyScientificProseBlock(element)) return "block";
  if (tiktokCommentBody(element) === element) return "block";
  if (element.matches(POST_TEXT_SELECTOR)) return "block";
  if (element.matches(YOUTUBE_COMMENT_SELECTOR)) return "block";
  if (element.matches("label")) return isChoiceLabel(element) ? "inline" : "block";
  if (element.matches("summary")) return "inline";
  if (isCompactNavigationText(element)) return "inline";
  if (isCompactControlText(element)) return "inline";
  if (getSingleLineTextTarget(element)) return "inline";
  if (element.matches("div,section,article") && new TextFlowSnapshot().isWhole(element)
    && [...element.childNodes].some(node => node instanceof Text && /\p{L}/u.test(node.data))) return "block";
  if (isReadableHeading(element)) return "block";
  if (isCompactUiElement(element)) return "inline";
  return "block";
}

function isChoiceLabel(element: Element): boolean {
  if (!element.matches("label")) return false;
  const nestedControl = element.querySelector("input[type='radio'],input[type='checkbox']");
  if (nestedControl) return true;
  const controlId = element.getAttribute("for");
  const control = controlId ? element.ownerDocument.getElementById(controlId) : null;
  return Boolean(control?.matches("input[type='radio'],input[type='checkbox']"));
}

function isCompactUiElement(element: Element): boolean {
  const style = window.getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  const display = style.display;

  if (element.closest("p")) return false;
  // Normal list items carry prose even when short or composed of one link.
  // Navigation and control labels are classified before reaching this check.
  if (element.matches("li") && display === "list-item") return false;
  if (display === "inline" || display === "inline-block" || display === "inline-flex") {
    return true;
  }
  if (rect.width > 0 && rect.height > 0 && rect.height <= 42) return true;
  if (element.closest("h1,h2,h3,h4,h5,h6")) return true;
  if (element.closest("li,td,th")) return true;
  return false;
}

export function isReadableHeading(element: Element): boolean {
  if (!element.matches(HEADING_SELECTOR)) return false;
  if (isInsideReadableRoot(element)) return true;
  return !element.closest(
    "nav,[role='navigation'],button,[role='button'],[role='tab'],[role='menuitem']"
  );
}

export function isInsideReadableSummary(element: Element): boolean {
  const summary = element.closest("summary");
  return Boolean(summary && isInsideReadableRoot(summary));
}

export function isCompactNavigationText(element: Element): boolean {
  return Boolean(getCompactNavigationTarget(element));
}

function getCompactNavigationTarget(element: Element): Element | null {
  const container = element.closest(NAVIGATION_CONTAINER_SELECTOR);
  if (!container) return null;
  const target = element.closest("a, h2, h3, h4, li, p, [role='listitem']");
  if (!target || !container.contains(target)) return null;
  if (target.matches("button,[role='button']")) return null;
  if (target.querySelector("button,input,select,textarea,[role='button']")) return null;
  const text = normalizeText(target.textContent ?? "");
  if (text.length < 2 || text.length > 80) return null;
  // Navigation links can be fixed-height icon/text rows even when their icons
  // are font glyphs rather than img/svg. Keep rich labels inside the existing
  // text cell so replacement does not land in a clipped extra row/column.
  const slot = constrainGroupingToLayoutSlot(element, target, true);
  if (slot !== target) return slot;
  if (target.matches("a") && target.querySelector("img,svg,canvas")) {
    return getNestedTextHost(element, target);
  }
  return target;
}

export function isCompactControlText(element: Element): boolean {
  return Boolean(getCompactControlTarget(element));
}

function getCompactControlTarget(element: Element): Element | null {
  const control = element.closest(COMPACT_CONTROL_SELECTOR) ?? getSlottedControlHost(element);
  if (!control || control.closest(HEADING_SELECTOR)) return null;
  if (isSteamContentCard(control)) return null;
  if (control.matches("a:not([role='button'],[role='tab'],[role^='menuitem'],[role='option'])") && !control.querySelector("img,svg,canvas")) return null;
  if (control.querySelector("input,select,textarea,[contenteditable='true']")) return null;
  const text = normalizeText(control.textContent ?? "");
  if (text.length < 2 || text.length > 120) return null;
  return getNestedTextHost(element, control);
}

// A custom element may expose its button only inside an open shadow root.
// Its light-DOM label still belongs to that button's slot, not the surrounding
// action row. Check the actual projection so prose beside a button is unaffected.
function getSlottedControlHost(element: Element): Element | null {
  let child: Element | null = null;
  for (let host: Element | null = element; host; child = host, host = host.parentElement) {
    if (!knownShadowRoot(host)) continue;
    const slots = child ? [projectedSlot(child)] : Array.from(host.childNodes).flatMap(node =>
      node instanceof Text ? [projectedSlot(node)] : []);
    if (slots.some(slot => slot?.closest(COMPACT_CONTROL_SELECTOR))) return host;
  }
  return null;
}

function getNestedTextHost(element: Element, container: Element): Element {
  if (element === container) return container;
  let host = element;
  while (host.parentElement && host.parentElement !== container) {
    const parent = host.parentElement;
    // Keep grouped labels in their layout cell instead of adding a new item
    // to the parent's icon/text grid or flex row.
    if (/^(?:inline-)?(?:flex|grid)$/u.test(window.getComputedStyle(parent).display)) break;
    if (parent.querySelector("img,svg,canvas,button,input,select,textarea,[role='button']")) break;
    if (normalizeText(parent.textContent ?? "") !== normalizeText(host.textContent ?? "")) break;
    host = parent;
  }
  return host;
}

function isInsideReadableRoot(element: Element): boolean {
  return Boolean(element.closest(READABLE_ROOT_SELECTOR));
}

export function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
