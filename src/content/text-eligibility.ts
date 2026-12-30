import { isElementVisuallyRendered, type RenderVisibilitySnapshot } from "./visibility";
import { HEADING_SELECTOR, KATEX_SELECTOR } from "./text-flow";
import { isLegacyScientificEquation } from "./legacy-scientific";
import { videoPlatform } from "../video/platforms";
import { X_VIDEO_CONTROL_SELECTOR } from "../video/x-player";
import { isNonProseElement, isTextTranslationOptedOut, NON_PROSE_SELECTOR } from "./content-policy";
import { composedParent } from "./dom-roots";
import { forcedTextRoot } from "./element-exclusions";
import { isHackerNewsCommentChrome } from "./hacker-news-content";
import { nexusCommentBody } from "./nexus-content";
import { isTwitchChatIdentity, twitchMessageBody } from "./twitch-content";
import { tiktokCommentBody } from "./tiktok-content";
import { TRANSLATION_CLASS } from "./translation-markup";
import {
  KNOWN_COMPACT_NAV_SELECTOR, DOCUMENT_SEMANTIC_REGION_SELECTOR, SEMANTIC_TEXT_BLOCK_SELECTOR, hasSkippedAncestor,
  isReadableHeading, isInsideReadableSummary, isCompactNavigationText, isCompactControlText, normalizeText
} from "./text-blocks";

// Playback labels share compact-control markup with ordinary navigation, but
// adding bilingual text to these fixed-size rows can cover neighboring buttons.
const VIDEO_CONTROL_SELECTOR = [
  "video", "audio", X_VIDEO_CONTROL_SELECTOR,
  ".ytp-chrome-bottom", ".ytp-chrome-top", ".vjs-control-bar", ".plyr__controls", ".jw-controlbar"
].join(",");
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "BUTTON",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "KBD",
  "SAMP",
  "SVG",
  "CANVAS"
]);
const FORCE_TEXT_SKIP_SELECTOR = [
  `.${TRANSLATION_CLASS}`, "[hidden]", ".sr-only",
  "[class*='hiddenVisually']", "math", ".MATH", "svg", "canvas", "kbd", "samp",
  VIDEO_CONTROL_SELECTOR, NON_PROSE_SELECTOR
].join(",");
// A header can contain the page's main content, including cards and grids.
// Explicit navigation and banner regions still use the rules below.
const SKIP_SELECTORS = [
  "nav",
  "footer",
  "aside",
  "summary",
  "button",
  "a[role='button']",
  "[role='button']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='navigation']",
  "[role='banner']",
  "[role='contentinfo']",
  "[contenteditable]:not([contenteditable='false'])",
  "[hidden]",
  "[aria-hidden='true']",
  "details-menu",
  "details-dialog",
  "modal-dialog",
  ".sr-only",
  "[class*='hiddenVisually']",
  ".rustdoc-breadcrumbs",
  ".breadcrumbs",
  ".breadcrumb",
  "[aria-label*='breadcrumb']",
  "[aria-label*='Breadcrumb']",
  ".IssueLabel",
  ".js-issue-labels",
  ".sidebar-labels",
  ".discussion-sidebar-item",
  "[class*='LabelsList-module__']",
  "[class*='LabelToken-module__']",
  "[class*='prc-Token-']",
  "[data-component='Tooltip']",
  ".gh-header-actions",
  ".tabnav",
  ".UnderlineNav",
  // Primer moves tabs into its overflow menu based on their rendered widths.
  "nav[data-overflow-mode][class*='prc-UnderlineNav-UnderlineWrapper-']",
  ".js-repo-nav"
];
const SKIP_SELECTOR = SKIP_SELECTORS.join(",");
// Chat and comment bodies can be readable prose inside a sidebar aside.
// Keep every other exclusion, including hidden text, controls and editors.
const SIDEBAR_PROSE_SKIP_SELECTOR = SKIP_SELECTORS.filter(selector => selector !== "aside").join(",");
const VISIBLE_ARIA_HIDDEN_SKIP_SELECTOR = SKIP_SELECTORS.filter(
  (selector) => selector !== "[aria-hidden='true']"
).join(",");
const READABLE_SUMMARY_SKIP_SELECTOR = SKIP_SELECTORS.filter((selector) => selector !== "summary").join(",");
const COMPACT_NAV_SKIP_SELECTOR = SKIP_SELECTORS.filter(
  (selector) => ![
    "nav",
    "aside",
    "footer",
    "[role='navigation']",
    "[role='banner']",
    "[role='contentinfo']"
  ].includes(selector)
).join(",");
const COMPACT_CONTROL_SKIP_SELECTOR = SKIP_SELECTORS.filter(
  (selector) => ![
    "nav",
    "footer",
    "aside",
    "button",
    "a[role='button']",
    "[role='button']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='navigation']",
    "[role='banner']",
    "[role='contentinfo']"
  ].includes(selector)
).join(",");
// Reddit distributes comment metadata through named shadow-DOM slots. A
// translation added to that wrapper can become an unslotted avatar-column item.
const REDDIT_METADATA_SELECTOR = [
  "shreddit-comment [slot='commentMeta']",
  "shreddit-comment [slot='authorName']",
  "shreddit-comment [slot='authorFlair']",
  "shreddit-comment [slot='timestamp']",
  "shreddit-post [slot='credit-bar']"
].join(",");
export const CODE_SELECTOR = "pre, code, .highlight, .example-wrap, .blob-code, .react-code-text";

export function shouldSkipElement(
  element: Element,
  includeNavigation = false,
  visibility?: RenderVisibilitySnapshot
): boolean {
  // A scan asks this question once per text node, so sibling nodes under the
  // same parent repeat the whole ancestor-closest chain. The answer only
  // depends on the element and on the snapshot used to judge aria-hidden text.
  if (!visibility || !includeNavigation) return decideSkipElement(element, includeNavigation, visibility);
  const memoized = visibility.decisions.get(element);
  if (memoized !== undefined) return memoized;
  const skip = decideSkipElement(element, includeNavigation, visibility);
  visibility.decisions.set(element, skip);
  return skip;
}

function decideSkipElement(
  element: Element,
  includeNavigation: boolean,
  visibility?: RenderVisibilitySnapshot
): boolean {
  if (element.closest(`.${TRANSLATION_CLASS},kbd,samp,${KATEX_SELECTOR}`)) return true;
  const forceRoot = forcedTextRoot(element);
  if (isNonProseElement(element) || isTextTranslationOptedOut(element, forceRoot)) return true;
  if (isLegacyScientificEquation(element)) return true;
  if (element.closest(VIDEO_CONTROL_SELECTOR)) return true;
  if (element.closest(videoPlatform()?.captions ?? ".vjs-text-track-display,.plyr__captions,.jw-captions")) return true;
  if (forceRoot) return hasForcedTextSkipAncestor(element);
  if (isHackerNewsCommentChrome(element)) return true;
  if (isTwitchChatIdentity(element)) return true;
  if (element.closest(REDDIT_METADATA_SELECTOR)) return true;
  if (twitchMessageBody(element) || tiktokCommentBody(element) || nexusCommentBody(element)) {
    return hasSkippedAncestor(element, SIDEBAR_PROSE_SKIP_SELECTOR);
  }
  if (isInsideCodeBlock(element)) return false;
  if (isCompactControlText(element)) {
    return hasSkippedAncestor(element, COMPACT_CONTROL_SKIP_SELECTOR);
  }
  if (SKIP_TAGS.has(element.tagName.toUpperCase())) return true;
  if (isCompactNavigationText(element)) {
    if (!includeNavigation && !element.closest(KNOWN_COMPACT_NAV_SELECTOR)) return true;
    return hasSkippedAncestor(element, COMPACT_NAV_SKIP_SELECTOR);
  }
  if (isInsideDocumentSemanticText(element)) {
    return hasSkippedAncestor(element, COMPACT_NAV_SKIP_SELECTOR);
  }
  if (isInsideReadableHeadingContent(element)) {
    return hasSkippedAncestor(element, READABLE_SUMMARY_SKIP_SELECTOR);
  }
  if (isInsideReadableSummary(element)) {
    return hasSkippedAncestor(element, READABLE_SUMMARY_SKIP_SELECTOR);
  }
  const skipSelector = isVisuallyRenderedAriaHiddenText(element, visibility)
    ? VISIBLE_ARIA_HIDDEN_SKIP_SELECTOR
    : SKIP_SELECTOR;
  return hasSkippedAncestor(element, skipSelector);
}

function hasForcedTextSkipAncestor(element: Element): boolean {
  for (let current: Element | null = element; current; current = composedParent(current)) {
    if (current.matches(FORCE_TEXT_SKIP_SELECTOR)) return true;
  }
  return false;
}

function isVisuallyRenderedAriaHiddenText(
  element: Element,
  visibility?: RenderVisibilitySnapshot
): boolean {
  const hiddenContainer = element.closest("[aria-hidden='true']");
  if (!hiddenContainer || hiddenContainer.matches("svg,canvas")) return false;
  const isRendered = visibility?.isElementVisuallyRendered ?? isElementVisuallyRendered;
  if (!isRendered(element) || !isRendered(hiddenContainer)) return false;

  const sourceText = normalizeText(hiddenContainer.textContent ?? "");
  const semanticBlock = hiddenContainer.closest(`p,blockquote,li,${HEADING_SELECTOR}`)
    ?? hiddenContainer.parentElement;
  if (!sourceText || !semanticBlock) return false;

  return Array.from(semanticBlock.querySelectorAll("*")).some((candidate) =>
    candidate !== hiddenContainer &&
    !hiddenContainer.contains(candidate) &&
    !candidate.contains(hiddenContainer) &&
    normalizeText(candidate.textContent ?? "") === sourceText &&
    isVisuallyHiddenElement(candidate)
  );
}

function isVisuallyHiddenElement(element: Element): boolean {
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return true;
  }
  if (style.clipPath && style.clipPath !== "none") return true;
  const rect = element.getBoundingClientRect();
  return rect.width <= 2 && rect.height <= 2;
}

export function isInsideCodeBlock(element: Element | null): boolean {
  if (!element) return false;
  return Boolean(element.closest(CODE_SELECTOR));
}

export function isNonTranslatableFragment(text: string, forced = false): boolean {
  // Standalone counts/dates carry no language. Numbers inside prose are
  // recovered by completeGroupedSourceNodes and remain in that sentence.
  if (!/\p{L}/u.test(text)) return true;
  if (forced) return false;
  if (/^<?'?[a-zA-Z]>?$/.test(text)) return true;
  if (/^(::|->|=>|for|of)$/i.test(text)) return true;
  if (/^impl(?:<[^>]+>)?$/i.test(text)) return true;
  return false;
}

function isInsideDocumentSemanticText(element: Element): boolean {
  const block = element.closest(SEMANTIC_TEXT_BLOCK_SELECTOR);
  return Boolean(block?.closest(DOCUMENT_SEMANTIC_REGION_SELECTOR));
}

function isInsideReadableHeadingContent(element: Element): boolean {
  const heading = element.closest(HEADING_SELECTOR);
  return Boolean(heading && isReadableHeading(heading));
}

export function getCodeComment(node: Text): { text: string; prefix: string } | null {
  const parent = node.parentElement;
  if (!parent || !isInsideCodeBlock(parent)) return null;
  const raw = node.textContent ?? "";
  const lines = raw.split(/\r?\n/);
  const comments = lines.map(readCommentText).filter((comment): comment is { text: string; prefix: string } =>
    Boolean(comment)
  );
  if (comments.length !== 1) return null;
  return comments[0];
}

export function readCommentText(line: string): { text: string; prefix: string } | null {
  const trimmed = line.trim();
  const match =
    trimmed.match(/^\/\/\s*(.+)$/) ??
    trimmed.match(/^#\s*(.+)$/) ??
    trimmed.match(/^--\s*(.+)$/) ??
    trimmed.match(/^;\s*(.+)$/) ??
    trimmed.match(/^\/\*\s*(.+?)\s*\*\/$/) ??
    trimmed.match(/^\*\s+(.+)$/);
  if (!match) return null;
  const prefix = trimmed.startsWith("/*") ? "/*" : trimmed.match(/^(\/\/|#|--|;|\*)/)?.[1] ?? "//";
  const text = normalizeText(match[1]);
  if (!text || !/\p{L}/u.test(text)) return null;
  return { text, prefix };
}

export function isTextPolicyCurrent(entry: { sourceParent: Element; forceRoot?: Element }): boolean {
  const element = entry.sourceParent;
  const forceRoot = forcedTextRoot(element);
  return forceRoot === (entry.forceRoot ?? null) && !isNonProseElement(element)
    && !isTextTranslationOptedOut(element, forceRoot) && (!forceRoot || !hasForcedTextSkipAncestor(element));
}
