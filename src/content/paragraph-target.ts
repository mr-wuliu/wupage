import { isDivProseBlock } from "./readable-content";
import { materializeTextFlow } from "./text-flow-sources";
import { HEADING_SELECTOR, TEXT_FLOW_SOURCE_SELECTOR, TextFlowSnapshot } from "./text-flow";
import { composedParent } from "./dom-roots";
import { steamTextBlock } from "./steam-content";
import { forcedTextRoot } from "./element-exclusions";
import { isHackerNewsCommentChrome } from "./hacker-news-content";
import { twitchMessageBody } from "./twitch-content";
import { tiktokCommentBody } from "./tiktok-content";
import { TRANSLATION_CLASS, TARGET_ATTR, TRANSLATION_TARGET_ATTR } from "./translation-markup";
import {
  POST_TEXT_SELECTOR, YOUTUBE_DESCRIPTION_SELECTOR, YOUTUBE_COMMENT_SELECTOR, resetTextBlockCache, computeGroupingBlock,
  nexusProseRoot, hasDirectPreservedLineBreak, normalizeText
} from "./text-blocks";
import { CODE_SELECTOR, shouldSkipElement, isNonTranslatableFragment, readCommentText } from "./text-eligibility";

const CODE_COMMENT_TARGET_SELECTOR = ".react-code-text, .blob-code, pre, code, .highlight";

export const PARAGRAPH_SELECTOR = [
  TEXT_FLOW_SOURCE_SELECTOR,
  "p",
  "li",
  "blockquote",
  "figcaption",
  "caption",
  "dt",
  "dd",
  "th",
  "td",
  "label",
  HEADING_SELECTOR,
  "[class*='IssueMetadata-module__metadataValue__']",
  ".docblock p",
  ".docblock li",
  ".docblock blockquote",
  ".methods p",
  ".impl-items p",
  ".markdown-body > div",
  ".markdown-body > p",
  ".comment-body p",
  POST_TEXT_SELECTOR,
  YOUTUBE_DESCRIPTION_SELECTOR,
  YOUTUBE_COMMENT_SELECTOR
].join(",");

export function findTranslatableParagraph(start: Element | null, anchor?: Node): Element | null {
  const output = start?.closest(`.${TRANSLATION_CLASS}`);
  if (output) {
    // Block translations can sit beside the source or in another layout slot.
    const id = output.getAttribute(TRANSLATION_TARGET_ATTR);
    if (id) {
      const root = output.getRootNode() as Document | ShadowRoot;
      const escaped = globalThis.CSS?.escape?.(id);
      return escaped ? root.querySelector(`[${TARGET_ATTR}="${escaped}"]`)
        : [...root.querySelectorAll(`[${TARGET_ATTR}]`)].find(element => element.getAttribute(TARGET_ATTR) === id) ?? null;
    }
    start = composedParent(output);
  }
  if (start?.closest(CODE_SELECTOR) && !isInlineCodeInReadableText(start)) {
    return findCodeCommentBlock(start);
  }
  if (start && shouldSkipElement(start)) return null;

  if (start && isHackerNewsCommentChrome(start) && !forcedTextRoot(start)) return null;

  if (start && !shouldSkipElement(start)) {
    const steamBlock = steamTextBlock(start);
    if (steamBlock && !shouldSkipElement(steamBlock)) return steamBlock;
    const messageBody = twitchMessageBody(start) ?? tiktokCommentBody(start);
    if (messageBody && !shouldSkipElement(messageBody)) return messageBody;
    const nexusProse = nexusProseRoot(start);
    if (nexusProse && new TextFlowSnapshot().isWhole(nexusProse) && !shouldSkipElement(nexusProse)) return nexusProse;
    const specialized = start.closest(`${POST_TEXT_SELECTOR},${YOUTUBE_DESCRIPTION_SELECTOR},${YOUTUBE_COMMENT_SELECTOR},[data-wupage-scientific-source]`);
    if (specialized && !shouldSkipElement(specialized)) return specialized;
    const flow = new TextFlowSnapshot().containing(anchor && start.contains(anchor) ? anchor : start);
    const source = flow && materializeTextFlow(flow);
    if (source && !shouldSkipElement(source)) {
      resetTextBlockCache();
      const node = anchor ?? flow!.nodes[0];
      if (!node) return null;
      const element = node instanceof Element ? node : node.parentElement;
      const candidate = element && computeGroupingBlock(element);
      return candidate && source.contains(candidate) ? candidate : source;
    }
  }

  let current: Element | null = start;
  while (current && current !== document.body) {
    if (!shouldSkipElement(current) && current.matches(PARAGRAPH_SELECTOR)) {
      const text = normalizeText(current.textContent ?? "");
      if (!isNonTranslatableFragment(text, forcedTextRoot(current) !== null)) return current;
    }
    current = current.parentElement;
  }
  const fallback = findNearestTextBlock(start);
  // Inline fallback targets must share the renderer's enclosing prose boundary;
  // its translation may be a sibling outside the clicked span or emphasis.
  const block = fallback && computeGroupingBlock(fallback);
  return block && !shouldSkipElement(block) ? block : fallback;
}

function isInlineCodeInReadableText(element: Element): boolean {
  const code = element.closest("code");
  if (!code) return false;
  if (code.closest("pre, .highlight, .example-wrap, .blob-code, .react-code-text")) return false;
  const div = code.closest("div");
  return Boolean(code.closest("p, li, blockquote") || (div && isDivProseBlock(div)));
}

function findNearestTextBlock(start: Element | null): Element | null {
  let current: Element | null = start;
  while (current && current !== document.body) {
    if (!shouldSkipElement(current) && isTextBlockCandidate(current)) return current;
    current = current.parentElement;
  }
  return null;
}

function findCodeCommentBlock(start: Element): Element | null {
  const codeRoot = start.closest(CODE_COMMENT_TARGET_SELECTOR);
  if (!codeRoot) return null;
  const text = codeRoot.textContent ?? "";
  if (!normalizeText(text)) return null;
  return text.split(/\r?\n/).some((line) => readCommentText(line)) ? codeRoot : null;
}

function isTextBlockCandidate(element: Element): boolean {
  if (element === document.body || element.matches("main, article, section")) return false;
  const forced = forcedTextRoot(element);
  if (!forced && element.matches("div") && !isDivProseBlock(element)
    && !element.closest(".docblock, .methods, .impl-items") && !hasDirectPreservedLineBreak(element)) return false;
  const text = normalizeText(element.textContent ?? "");
  if (isNonTranslatableFragment(text, forced !== null) || text.length > 320) return false;
  if (element.querySelector("button,input,select,textarea,[role='button']")) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || rect.height > 140) return false;
  const childTextElements = Array.from(element.children).filter((child) =>
    normalizeText(child.textContent ?? "")
  );
  return childTextElements.length <= 2;
}
