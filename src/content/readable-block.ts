import type { RenderVisibilitySnapshot } from "./visibility";
import { isDivProseBlock } from "./readable-content";
import { isScientificCitation, isScientificMathImage, legacyScientificProseBlock } from "./legacy-scientific";
import { isTextTranslationOptedOut, NON_PROSE_SELECTOR } from "./content-policy";
import { copyInlineElement } from "./inline-translation";
import { hasInlineKatexLayout, KATEX_SELECTOR } from "./text-flow";
import { expandChemicalFormulas, isNotationScript, protectChemicalFormulas, type FormulaText } from "./chemical-formulas";
import { TRANSLATION_CLASS, REPLACED_SOURCE_CLASS } from "./translation-markup";
import {
  SEMANTIC_TEXT_BLOCK_SELECTOR, NON_BLANK_TEXT, findGroupingBlock, hasPreservedLineBreak, isCompactControlText,
  normalizeText
} from "./text-blocks";
import { shouldSkipElement } from "./text-eligibility";

interface ProtectedToken {
  marker: string;
  node: Element;
  sourceNode: Element | Text;
  script?: boolean;
  katex?: boolean;
  sourceHidden?: { hadClassAttribute: boolean };
  sourceSignature?: string;
}

export interface ReadableBlock extends FormulaText {
  tokens: ProtectedToken[];
}
const IMMUTABLE_INLINE_SELECTOR = "[translate='no' i],.notranslate,math,.katex";

export function restoreProtectedSource(token: ProtectedToken): void {
  if (!token.sourceHidden || !(token.sourceNode instanceof Element)) return;
  token.sourceNode.classList.remove(REPLACED_SOURCE_CLASS);
  if (!token.sourceHidden.hadClassAttribute && token.sourceNode.getAttribute("class") === "") {
    token.sourceNode.removeAttribute("class");
  }
  token.sourceHidden = undefined;
}

// Anything here changes what the plain text of a block means: code and math
// and line breaks become protected tokens, and the rest are stripped from
// the clone. A block carrying none of them can be read without cloning it.
const PLAIN_TEXT_BLOCKER_SELECTOR = [
  IMMUTABLE_INLINE_SELECTOR,
  "sub,sup",
  "code",
  "kbd",
  "samp",
  "br",
  ".MATH",
  ".anchor",
  "rustdoc-toolbar",
  "[title*='Copy item path']",
  "[aria-label*='Copy item path']",
].join(",");

/**
 * True when the visible text of a block equals its raw textContent.
 *
 * Cloning a block is the most expensive step of a scan, and most prose blocks
 * need none of it: no protected inline elements, no <br>, and every non-blank
 * text node already accepted for this very block (so nothing would be stripped
 * from the clone).
 */
function canReadPlainBlockText(block: Element, acceptedText: Set<Text>): boolean {
  if (block.querySelector(PLAIN_TEXT_BLOCKER_SELECTOR)) return false;
  for (const link of block.querySelectorAll("a[href]")) {
    if (isScientificCitation(link)) return false;
  }
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (NON_BLANK_TEXT.test(node.data) && !acceptedText.has(node)) return false;
    if (acceptedText.has(node) && hasPreservedLineBreak(node)) return false;
  }
  return true;
}

export function getReadableBlockText(
  block: Element,
  visibility: RenderVisibilitySnapshot,
  acceptedText: Set<Text>
): ReadableBlock {
  if (canReadPlainBlockText(block, acceptedText)) {
    return { text: normalizeText(block.textContent ?? ""), tokens: [] };
  }
  const clone = block.cloneNode(true) as Element;
  // A clone has the same element order as its source, so candidates pair up by
  // index. Walking an ancestor path for every candidate was pure overhead.
  const protectedSelector = `:is(br,code,kbd,samp,sub,sup,.MATH,a[href],${IMMUTABLE_INLINE_SELECTOR})`;
  const sourceCandidates = Array.from(block.querySelectorAll(protectedSelector));
  const protectedCandidates = Array.from(clone.querySelectorAll(protectedSelector)).map((
    node,
    index
  ) => ({
    element: node as Element,
    sourceElement: sourceCandidates[index] ?? null
  }));
  const textWithBreaks = prepareReadableCloneText(block, clone, acceptedText);
  clone
    .querySelectorAll(
      [
        `.${TRANSLATION_CLASS}`,
        "script",
        "style",
        "noscript",
        "button",
        "input",
        "textarea",
        "select",
        "option",
        "rustdoc-toolbar",
        // Publishers also use this class for linked chemical notation.
        ".anchor:not(:has(sub,sup))",
        ".sr-only",
        "[class*='hiddenVisually']",
        "[role='button']",
        "[aria-hidden='true']",
        "[hidden]",
        "[contenteditable]:not([contenteditable='false'])",
        "[title*='Copy item path']",
        "[aria-label*='Copy item path']"
      ].join(",")
    )
    .forEach((node) => node.remove());

  const tokens: ProtectedToken[] = [];
  const protectBreak = (sourceNode: Element | Text): string => {
    const marker = `⟪WUPAGEBREAK${tokens.length}⟫`;
    const node = sourceNode instanceof Element ? copyInlineElement(sourceNode, false) : document.createElement("br");
    tokens.push({ marker, node, sourceNode,
      sourceSignature: sourceNode instanceof Element ? protectedSourceSignature(sourceNode) : undefined });
    return ` ${marker} `;
  };
  protectedCandidates.forEach(({ element, sourceElement }) => {
    if (!clone.contains(element)) return;
    if (!sourceElement || sourceElement.parentElement?.closest(KATEX_SELECTOR)) return;
    if (sourceElement.matches("br")) {
      const parent = sourceElement.parentElement;
      // A stylesheet can hide this break at the current width. Keep it in
      // the translation so widening the page can reveal both copies together.
      if (parent && findGroupingBlock(parent) === block && !shouldSkipElement(sourceElement, true, visibility)
        && visibility.isElementStyleVisible(parent)) {
        element.replaceWith(document.createTextNode(protectBreak(sourceElement)));
      } else element.remove();
      return;
    }
    const katex = sourceElement.matches(".katex");
    const immutable = katex || sourceElement.matches("math") || isTextTranslationOptedOut(sourceElement);
    const script = isNotationScript(sourceElement);
    if (!script && !sourceElement.matches("code,kbd,samp") && !immutable
      && !isScientificMathImage(sourceElement) && !isScientificCitation(sourceElement)) return;
    if (sourceElement.closest(NON_PROSE_SELECTOR)) return;
    if (!visibility.isElementVisuallyRendered(sourceElement)) return;
    if (script ? findGroupingBlock(sourceElement) !== block : !isProtectedInlineElement(sourceElement)) return;
    // An opt-out wrapper can contain independently enabled text. That text is
    // translated separately, so cloning the wrapper would duplicate it.
    if (immutable && sourceElement.querySelector("[translate='yes' i],[translate='']")) return;
    const protectedElement = script ? sourceElement : getProtectedRenderElement(sourceElement, block);
    const marker = `⟪WUPAGE${tokens.length}⟫`;
    tokens.push({
      marker,
      node: script || katex ? copyInlineElement(protectedElement) : protectedElement.cloneNode(true) as Element,
      script, katex,
      sourceNode: protectedElement,
      sourceSignature: protectedSourceSignature(protectedElement)
    });
    element.replaceWith(document.createTextNode(script || katex ? marker : ` ${marker} `));
  });
  for (const { source, copy } of textWithBreaks) {
    if (clone.contains(copy)) copy.data = source.data.replace(/\r\n?|\n/gu, () => protectBreak(source));
  }

  return {
    ...protectChemicalFormulas(normalizeText(clone.textContent ?? ""), tokens),
    tokens
  };
}

export function isProtectedSourceCurrent(token: ProtectedToken): boolean {
  return token.sourceNode.isConnected && (!(token.sourceNode instanceof Element)
    || protectedSourceSignature(token.sourceNode, Boolean(token.sourceHidden)) === token.sourceSignature);
}

function protectedSourceSignature(element: Element, hiddenByExtension = false): string {
  // Protected nodes are not in trackedNodes. A virtualized page can change a
  // formula, code identifier, brand or citation without touching adjacent prose.
  // Ignore only our own reversible root class and whitespace cleared by replace.
  const markup = [element, ...element.querySelectorAll("*")].map(node => [node.namespaceURI, node.localName,
    [...node.attributes].flatMap(attribute => {
      if (attribute.name !== "class") return [[attribute.name, attribute.value]];
      const classes = [...node.classList].filter(name => node !== element || !hiddenByExtension || name !== REPLACED_SOURCE_CLASS).sort();
      return classes.length ? [["class", classes.join(" ")]] : [];
    }).sort(([left], [right]) => left.localeCompare(right))]);
  return JSON.stringify([normalizeText(element.textContent ?? ""), markup]);
}

function prepareReadableCloneText(
  source: Element,
  clone: Element,
  acceptedText: Set<Text>
): Array<{ source: Text; copy: Text }> {
  const sourceWalker = source.ownerDocument.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  const cloneWalker = clone.ownerDocument.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  // Walk both trees in lockstep. Removed nodes are collected instead of deleted
  // in place: detaching the walker's current node strands it, and the rest of the
  // block would then keep text that was supposed to be dropped.
  const hidden: Text[] = [];
  const withBreaks: Array<{ source: Text; copy: Text }> = [];
  while (sourceWalker.nextNode() && cloneWalker.nextNode()) {
    const node = sourceWalker.currentNode as Text;
    const copy = cloneWalker.currentNode as Text;
    // Replay the exact source nodes accepted by the scan, even after scrolling.
    if (!acceptedText.has(node)) hidden.push(copy);
    else if (hasPreservedLineBreak(node)) withBreaks.push({ source: node, copy });
  }
  for (const node of hidden) node.remove();
  return withBreaks;
}

export function renderProtectedText(container: Element, block: ReadableBlock | undefined, text: string): void {
  if (!block) {
    container.textContent = text;
    return;
  }

  const { tokens } = block;
  const tokenByMarker = new Map(tokens.map((token) => [token.marker, token]));
  const pattern = new RegExp(tokens.map((token) => escapeRegExp(token.marker)).join("|"), "g");
  const normalizedText = expandChemicalFormulas(text, block);
  let cursor = 0;
  for (const match of normalizedText.matchAll(pattern)) {
    const marker = match[0];
    const index = match.index ?? 0;
    if (index > cursor) container.append(document.createTextNode(normalizedText.slice(cursor, index)));
    const token = tokenByMarker.get(marker);
    if (token) container.append(token.node.cloneNode(true));
    cursor = index + marker.length;
  }
  if (cursor < normalizedText.length) container.append(document.createTextNode(normalizedText.slice(cursor)));
}

function isProtectedInlineElement(element: Element): boolean {
  if (element.closest("pre, .highlight, .example-wrap, .blob-code, .react-code-text")) return false;
  if (element.matches(".katex")) return hasInlineKatexLayout(element);
  if (isCompactControlText(element)) return true;
  if (legacyScientificProseBlock(element)) return true;
  const div = element.closest("div");
  return Boolean(element.closest(`li,${SEMANTIC_TEXT_BLOCK_SELECTOR}`) || (div && isDivProseBlock(div)));
}

function getProtectedRenderElement(element: Element, block: Element): Element {
  const link = element.closest("a");
  if (link && link.textContent?.trim() === element.textContent?.trim()) return link;
  // Auto-render leaves empty Text nodes beside its span. Absorb only neutral
  // wrappers, never sibling prose, whitespace, comments or formatting.
  if (element.matches(".katex")) {
    for (let parent = element.parentElement; parent && parent !== block; parent = parent.parentElement) {
      if (parent.localName !== "span" || parent.hasAttributes()
        || ![...parent.childNodes].every(child => child === element || (child instanceof Text && !child.data))) break;
      element = parent;
    }
  }
  return element;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
