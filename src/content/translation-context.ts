import { isDivProseBlock, READABLE_ROOT_SELECTOR } from "./readable-content";
import { isNonProseElement, isTranslationOptedOut } from "./content-policy";
import { composedParent } from "./dom-roots";

const CONTEXT_BLOCK_SELECTOR = [
  "h1",
  "h2",
  "h3",
  "p",
  "li",
  "blockquote",
  "figcaption",
  "caption",
  "dt",
  "dd"
].join(",");
const EXTENSION_OWNED_SELECTOR = [
  ".wupage-translation",
  "#wupage-floating-hitbox",
  "#wupage-floating-menu",
  "#wupage-debug-panel",
  "#wupage-paragraph-highlight"
].join(",");
const MAX_CONTEXT_CHARS = 2400;
const GLOBAL_EXCERPT_CHARS = 1700;

export function buildTranslationContext(focusElements: Element[] = []): string | undefined {
  // Local titles can contain file paths. Keep manual requests scoped to the requested text.
  if (location.protocol === "file:") return undefined;
  const root = findReadableRoot(focusElements) ?? document.body;
  if (!root) return undefined;

  const eligible = createContextFilter();
  const blockCache = new Map<Element, boolean>();
  const isBlock = (element: Element): boolean => {
    let result = blockCache.get(element);
    if (result === undefined) {
      result = (element.matches(CONTEXT_BLOCK_SELECTOR) || isDivProseBlock(element)) && eligible(element);
      blockCache.set(element, result);
    }
    return result;
  };
  const walk = (scope: Element) => document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT, {
    acceptNode: node => isBlock(node as Element) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
  });
  const walker = walk(root);
  const headings = [...root.querySelectorAll("h1,h2,h3")].reverse();
  if (root.matches("h1,h2,h3")) headings.push(root);
  const textByBlock = new Map<Element, string>();
  const textOf = (block: Element): string => {
    const cached = textByBlock.get(block);
    if (cached !== undefined) return cached;
    const text = readSourceText(block, eligible);
    textByBlock.set(block, text);
    return text;
  };
  const excerpts: string[] = [];
  const seen = new Set<string>();
  let excerptLength = 0;

  const addExcerpt = (value: string): void => {
    const text = normalizeText(value).slice(0, MAX_CONTEXT_CHARS - 280 - excerptLength);
    if (text.length < 2 || seen.has(text)) return;
    seen.add(text);
    excerpts.push(text);
    excerptLength += text.length;
  };

  for (const focus of focusElements) {
    if (excerptLength >= MAX_CONTEXT_CHARS - 281) break;
    if (!root.contains(focus) && !focus.contains(root)) continue;
    const start = focus.contains(root) ? root : focus;
    let block: Element | null = null;
    for (let parent: Element | null = start; parent; parent = parent.parentElement) {
      if (isBlock(parent)) block = parent;
      if (parent === root) break;
    }
    block ??= walk(start).nextNode() as Element | null;
    if (!block) continue;
    addExcerpt(textOf(block));
    const heading = headings.find(h => (h === block || Boolean(h.compareDocumentPosition(block!) & Node.DOCUMENT_POSITION_FOLLOWING)) && eligible(h));
    if (heading) addExcerpt(textOf(heading));
    walker.currentNode = block;
    const previous: Element[] = [];
    for (let i = 0; i < 2; i++) {
      const node = walker.previousNode() as Element | null;
      if (!node || !isBlock(node)) break;
      previous.unshift(node);
    }
    for (const node of previous) addExcerpt(textOf(node));
    walker.currentNode = block;
    for (let i = 0; i < 2; i++) {
      const node = walker.nextNode() as Element | null;
      if (!node) break;
      addExcerpt(textOf(node));
    }
  }

  walker.currentNode = root;
  if (isBlock(root)) addExcerpt(textOf(root));
  while (excerptLength < GLOBAL_EXCERPT_CHARS && walker.nextNode()) {
    addExcerpt(textOf(walker.currentNode as Element));
  }

  const title = normalizeText(document.title).slice(0, 240);
  const sections = [
    title ? `Page title: ${title}` : "",
    excerpts.length ? `Document excerpts:\n${excerpts.join("\n")}` : ""
  ].filter(Boolean);
  if (!sections.length) return undefined;
  return sections.join("\n").slice(0, MAX_CONTEXT_CHARS);
}

function findReadableRoot(focusElements: Element[]): Element | null {
  for (const focus of focusElements) {
    const root = focus.closest(READABLE_ROOT_SELECTOR);
    if (root) return root;
    if (focus.getRootNode() instanceof ShadowRoot) return focus.parentElement ?? focus;
  }
  return document.querySelector(READABLE_ROOT_SELECTOR);
}

function createContextFilter(): (element: Element) => boolean {
  const cache = new WeakMap<Element, boolean>();
  const eligible = (element: Element): boolean => {
    const cached = cache.get(element);
    if (cached !== undefined) return cached;
    const style = window.getComputedStyle(element);
    const parent = composedParent(element);
    const result = !isNonProseElement(element) && !isTranslationOptedOut(element)
      && !element.matches(`${EXTENSION_OWNED_SELECTOR},nav,[role='navigation'],[aria-hidden='true'],[hidden],`
      + "[contenteditable]:not([contenteditable='false']),textarea,input,script,style,noscript")
      && style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse"
      && style.contentVisibility !== "hidden" && style.opacity !== "0"
      && (!parent || eligible(parent));
    cache.set(element, result);
    return result;
  };
  return eligible;
}

function readSourceText(element: Element, eligible: (element: Element) => boolean): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement && eligible(node.parentElement)
      ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
  });
  const parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? "");
  return normalizeText(parts.join(""));
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
