import { scanTextRootsProgressive } from "./progressive-scan";
import type { ProgressiveScanOptions, TextSegment } from "./text-segments";
import { createRenderVisibilitySnapshot, type RenderVisibilitySnapshot } from "./visibility";
import type { TranslationDisplayMode } from "../shared/types";
import { normalizeProtectedText } from "../shared/protected-text";
import { isDivProseBlock, isUnmarkedProseBlock } from "./readable-content";
import { clearTextFlowSources, isTextFlowMutation, prepareTextFlowParagraphs } from "./text-flow-sources";
import { HEADING_SELECTOR, TextFlowSnapshot } from "./text-flow";
import {
  clearLegacyScientificParagraphs, isLegacyScientificEquation, isScientificMathImage,
  prepareLegacyScientificParagraphs
} from "./legacy-scientific";
import { clearTranslationTypography, linkTranslationTypography } from "./translation-typography";
import { OriginalTextHighlights } from "./original-text";
import { fitParagraphTranslation, releaseParagraphLayout } from "./paragraph-layout";
import { isNonProseElement, isTranslationOptedOut } from "./content-policy";
import {
  composedContains, composedParent, queryTranslationElements, resetShadowRootMisses, sameTranslationNodePath,
  textContainer, translationNodePath
} from "./dom-roots";
import { translationOwner } from "./translation-boundaries";
import { InlineTranslationPlan } from "./inline-translation";
import { SegmentIndex } from "./segment-index";
import { injectContentStyles } from "./styles";
import { forcedTextRoot } from "./element-exclusions";
import { tiktokCommentBody } from "./tiktok-content";
import {
  POST_TEXT_SELECTOR, YOUTUBE_DESCRIPTION_SELECTOR, NON_BLANK_TEXT, resetTextBlockCache, isStructuredListMetadata,
  getRenderMode, isCompactNavigationText, isCompactControlText, normalizeText
} from "./text-blocks";
import {
  type ReadableBlock, restoreProtectedSource, getReadableBlockText, isProtectedSourceCurrent, renderProtectedText
} from "./readable-block";
import {
  TRANSLATION_CLASS, TRANSLATED_ATTR, TARGET_ATTR, TRANSLATION_TARGET_ATTR, REPLACED_SOURCE_CLASS,
  STABLE_REPLACEMENT_CLASS, STABLE_SOURCE_CLASS, ensureTranslationTarget, findTargetTranslations
} from "./translation-markup";
import { noteHiddenScanCandidate, clearHiddenScanCandidates, noteOccluders, takeUncoveredScanRoots } from "./hidden-scan-roots";
import { PARAGRAPH_SELECTOR } from "./paragraph-target";
import { applyTranslationTextAppearance } from "./translation-appearance";
import {
  shouldSkipElement, isTextPolicyCurrent, isInsideCodeBlock, isNonTranslatableFragment, getCodeComment,
  readCommentText
} from "./text-eligibility";
import { insertBlockTranslation, insertYouTubeEmphasisTitle, insertGroupedTranslation } from "./translation-placement";
import { type TrackedNode, type TrackedGroup, groupTextSegments, splitAuthoredLineBreakTextNodes } from "./text-grouping";
import {
  type TrackedImageText, insertImageTextTranslation, renderInterleavedImageText, restoreImageTextSource
} from "./image-text-translation";
import {
  insertPending, createPendingElement, removePendingForId, forgetPendingElements, removeAllPendingElements
} from "./translation-placeholders";

export { ensureTranslationTarget } from "./translation-markup";
export { takeUncoveredScanRoots, takeHiddenScanRoots, releaseDetachedScanRoots } from "./hidden-scan-roots";
export { findTranslatableParagraph } from "./paragraph-target";
export { refreshTranslationColors } from "./translation-appearance";

export type { TextSegment } from "./text-segments";
export { mapTranslationTextColor } from "../shared/translation-colors";

interface TrackedAttribute {
  id: string;
  element: HTMLElement;
  name: "placeholder";
  sourceValue: string;
  sourcePath: Node[];
  translatedValue?: string;
}

interface StableReplacement {
  source: HTMLElement;
  container: HTMLElement;
  sourceHadClass: boolean;
  containerHadClass: boolean;
}

const trackedNodes = new Set<TrackedNode>();
let trackedByText = new WeakMap<Text, TrackedNode>();
type TranslationBinding = TrackedNode | TrackedGroup | TrackedAttribute | TrackedImageText;
const bindingsById = new Map<string, TranslationBinding>();
export let segmentIndex = new SegmentIndex();
const outputIds = new WeakMap<Node, string>();

function indexBinding(segment: TextSegment): void {
  const binding = bindingsById.get(segment.id);
  if (!binding) return;
  const origin = "nodes" in binding ? binding.nodes[0] : binding;
  segmentIndex.add(segment.id, segment.element, origin.sourcePath);
}

export function detachedOutputId(node: Node): string | undefined {
  const id = outputIds.get(node);
  return id && renderedById.get(id) === node && !node.isConnected ? id : undefined;
}

function trackTextNodes(...nodes: TrackedNode[]): void {
  for (const node of nodes) {
    node.sourceOwner = translationOwner(node.sourceParent);
    node.forceRoot = forcedTextRoot(node.sourceParent) ?? undefined;
    trackedByText.set(node.node, node);
    bindingsById.set(node.id, node);
    trackedNodes.add(node);
  }
}
const trackedGroups = new Set<TrackedGroup>();
const trackedAttributes = new Set<TrackedAttribute>();
const trackedImageTexts = new Set<TrackedImageText>();
let trackedElementSources = new WeakSet<Element>();

function trackGroup(group: TrackedGroup): void {
  trackedGroups.add(group);
  for (const node of group.nodes) bindingsById.delete(node.id);
  bindingsById.set(group.id, group);
}

function batchBindings(ids: Iterable<string>) {
  const groups: TrackedGroup[] = [], nodes: TrackedNode[] = [];
  const attributes: TrackedAttribute[] = [], images: TrackedImageText[] = [];
  for (const id of ids) {
    const binding = bindingsById.get(id);
    if (!binding) continue;
    if ("nodes" in binding) groups.push(binding);
    else if ("node" in binding) nodes.push(binding);
    else if ("image" in binding) images.push(binding);
    else attributes.push(binding);
  }
  return { groups, nodes, attributes, images };
}
let protectedBlocksById = new Map<string, ReadableBlock>();
let sourceTextById = new Map<string, string>();
const renderedById = new Map<string, HTMLElement | Text>();
const translatedTextById = new Map<string, string>();
const segmentsShowingOriginal = new Set<string>();
const paragraphSegmentIds = new Set<string>();
let restoredParagraphText: WeakMap<Element, string> | undefined;
const stableReplacementsById = new Map<string, StableReplacement>();
const inlinePlans = new Map<string, InlineTranslationPlan>();
let inlinePlansByBlock = new WeakMap<Element, { id: string; plan: InlineTranslationPlan }>();
const preparedIds = new Set<string>();
const stableReplacementSources = new WeakSet<Element>();
let segmentIdCounter = 0;
let nodeTrackingEpoch = 0;

interface DeferredBlockText {
  block: Element;
  /**
   * Text nodes this block kept when it was scanned. Reading the block later must
   * not depend on where the viewport sits at that moment, so the accepted set is
   * frozen at scan time instead of re-testing visibility.
   */
  accepted: Set<Text>;
  text?: string;
}

/**
 * Reading a block clones it and strips hidden text, which is the most expensive
 * step of a scan. A long page accepts thousands of blocks but only translates
 * the ones near the viewport, so multi-node blocks defer that work until the
 * segment actually reaches a batch.
 */
const deferredBlockTexts = new Map<string, DeferredBlockText>();

function resolveDeferredBlockText(id: string): string {
  const pending = deferredBlockTexts.get(id);
  if (!pending) return sourceTextById.get(id) ?? "";
  if (pending.text === undefined) {
    const readable = getReadableBlockText(
      pending.block,
      createRenderVisibilitySnapshot(),
      pending.accepted
    );
    pending.text = readable.text;
    if (readable.tokens.length) protectedBlocksById.set(id, readable);
    sourceTextById.set(id, readable.text);
  }
  return pending.text ?? "";
}

/** Source text of a segment, reading a deferred block on first use. */
function readSourceText(id: string): string {
  const inline = inlinePlans.get(id);
  if (inline) return inline.source;
  if (deferredBlockTexts.has(id)) return resolveDeferredBlockText(id);
  return sourceTextById.get(id) ?? "";
}

export function collectParagraphTextSegments(
  element: Element,
  translateCodeComments = true
): TextSegment[] {
  const restored = findRestoredParagraph(element);
  if (restored) restoredParagraphText?.delete(restored);
  discardBindingsIn(element);
  const segments = collectTextSegmentsFromRoot(element, translateCodeComments);
  for (const { id } of segments) paragraphSegmentIds.add(id);
  return segments;
}

export async function collectTextSegmentsProgressive(
  translateCodeComments = true,
  options: ProgressiveScanOptions = {},
  originalParagraphs?: WeakMap<Element, string>
): Promise<TextSegment[]> {
  if (options.signal?.aborted) return [];
  clearNodeTracking();
  resetShadowRootMisses();
  restoredParagraphText = originalParagraphs;
  if (!document.body) return [];
  prepareLegacyScientificParagraphs(document.body);
  return scanTrackedTextRoots([document.body], translateCodeComments, options, true);
}

/** Incremental scans retain existing translations and use the same time budget. */
export function collectAdditionalTextSegmentsProgressive(
  roots: Element[], translateCodeComments = true, options: ProgressiveScanOptions = {}
): Promise<TextSegment[]> {
  return scanTrackedTextRoots(roots, translateCodeComments, options, options.observeChanges ?? true);
}

function scanTrackedTextRoots(
  roots: Element[], translateCodeComments: boolean, options: ProgressiveScanOptions, observeChanges: boolean
): Promise<TextSegment[]> {
  const epoch = nodeTrackingEpoch;
  return scanTextRootsProgressive(roots, { ...options, observeChanges }, {
    isCurrent: () => epoch === nodeTrackingEpoch,
    isParagraph: element => element.matches(PARAGRAPH_SELECTOR + ",[data-wupage-scientific-source]")
      || tiktokCommentBody(element) === element
      || isDivProseBlock(element) || (element.matches("span") && isUnmarkedProseBlock(element))
      || new TextFlowSnapshot().isWhole(element),
    collect: (root, directTextOnly) => {
      const segments = collectTextSegmentsFromRoot(root, translateCodeComments, directTextOnly);
      return restoredParagraphText ? segments.filter(({ element }) => !findRestoredParagraph(element)) : segments;
    },
    clearHiddenCandidates: clearHiddenScanCandidates,
    invalidate: invalidateStaleSegments,
    uncover: takeUncoveredScanRoots
  });
}

// Applications may reuse a text node or discard our rendered output. Release
// its tracking so the next scan can translate the current source again.
export function invalidateStaleSegments(changedRoots: Element[] = [], candidates?: Set<string>): string[] {
  if (candidates?.size === 0) return [];
  const batch = candidates && batchBindings(candidates);
  const groups = batch?.groups ?? trackedGroups;
  const nodes = batch ? [...batch.nodes, ...batch.groups.flatMap(group => group.nodes)] : trackedNodes;
  const stale = new Set<string>();
  for (const id of candidates ?? inlinePlans.keys()) {
    const plan = inlinePlans.get(id);
    if (plan && !plan.isCurrent()) stale.add(id);
  }
  for (const id of candidates ?? protectedBlocksById.keys()) {
    if (protectedBlocksById.get(id)?.tokens.some(token => !isProtectedSourceCurrent(token))) stale.add(id);
  }
  const recovered = recoverRewrittenReplacementSegments(candidates);
  // The host may move an intact source or add another control beside it. Its
  // text nodes can remain unchanged even though our isolated layout is unsafe.
  for (const id of candidates ?? stableReplacementsById.keys()) {
    if (stableReplacementsById.has(id) && !recovered.has(id)) stale.add(id);
  }
  const changed = (tracked: TrackedNode): boolean => !tracked.node.isConnected
    || textContainer(tracked.node) !== tracked.sourceParent
    || !sameTranslationNodePath(tracked.node, tracked.sourcePath)
    || translationOwner(tracked.sourceParent) !== (tracked.sourceOwner ?? null)
    || !isTextPolicyCurrent(tracked)
    || tracked.node.data !== (tracked.replaced ? tracked.replacementValue ?? "" : tracked.sourceValue);
  for (const tracked of nodes) {
    if (recovered.has(tracked.id)) continue;
    if (changed(tracked) || changedRoots.includes(tracked.sourceParent)) stale.add(tracked.id);
  }
  for (const id of candidates ?? renderedById.keys()) {
    const output = renderedById.get(id);
    if (output && !output.isConnected) stale.add(id);
  }
  const currentFlows = new TextFlowSnapshot();
  for (const group of groups) {
    if (recovered.has(group.id)) continue;
    if (!group.block.isConnected || group.nodes.some((node) => !group.block.contains(node.node))
      || (group.flow && !currentFlows.isWhole(group.block, true))
      || stale.has(group.id) || group.nodes.some((node) => stale.has(node.id))
      || changedRoots.some((root) => group.block === root || group.block.contains(root))) {
      stale.add(group.id);
      group.nodes.forEach((node) => stale.add(node.id));
    }
  }
  for (const tracked of batch?.attributes ?? trackedAttributes) {
    if (stale.has(tracked.id) || !tracked.element.isConnected
      || !sameTranslationNodePath(tracked.element, tracked.sourcePath)
      || isTranslationOptedOut(tracked.element)
      || tracked.element.getAttribute(tracked.name) !== (tracked.translatedValue ?? tracked.sourceValue)) {
      stale.add(tracked.id);
      if (tracked.translatedValue !== undefined && tracked.element.getAttribute(tracked.name) === tracked.translatedValue) {
        tracked.element.setAttribute(tracked.name, tracked.sourceValue);
      }
      tracked.element.removeAttribute(TRANSLATED_ATTR);
      trackedAttributes.delete(tracked);
      trackedElementSources.delete(tracked.element);
    }
  }
  for (const tracked of batch?.images ?? trackedImageTexts) {
    const anchor = tracked.image.closest("picture") ?? tracked.image;
    const output = renderedById.get(tracked.id);
    if (!tracked.image.isConnected || tracked.image.getAttribute("alt") !== tracked.sourceValue
      || !sameTranslationNodePath(tracked.image, tracked.sourcePath)
      || isTranslationOptedOut(tracked.image) || isNonProseElement(tracked.image)
      || (tracked.renderedSource && tracked.renderedSource !== (tracked.image.currentSrc || tracked.image.src))
      || (tracked.waitingForImage && tracked.image.complete && tracked.image.naturalWidth > 0)
      || (output && output.parentElement !== anchor.parentElement)) {
      stale.add(tracked.id);
    }
    if (stale.has(tracked.id)) {
      restoreImageTextSource(tracked);
      tracked.image.removeAttribute(TRANSLATED_ATTR);
      tracked.image.removeAttribute(TARGET_ATTR);
      trackedImageTexts.delete(tracked);
      trackedElementSources.delete(tracked.image);
    }
  }
  if (!stale.size) return [];
  for (const id of stale) inlinePlans.get(id)?.restore();
  for (const tracked of nodes) {
    if (!stale.has(tracked.id)) continue;
    // Never overwrite a new value supplied by the host application.
    if (tracked.replaced && tracked.node.data === (tracked.replacementValue ?? "")) tracked.node.data = tracked.sourceValue;
    tracked.replaced = false;
    tracked.replacementValue = undefined;
    if (trackedByText.get(tracked.node) === tracked) trackedByText.delete(tracked.node);
    trackedNodes.delete(tracked);
  }
  for (const group of groups) {
    if (stale.has(group.id)) { restoreGroupedSource(group); trackedGroups.delete(group); }
  }
  for (const id of stale) {
    segmentIndex.remove(id);
    inlinePlans.delete(id);
    preparedIds.delete(id);
    restoreStableReplacement(id);
    removeRenderedTranslation(id);
    paragraphSegmentIds.delete(id);
    removePendingForId(id);
    for (const token of protectedBlocksById.get(id)?.tokens ?? []) {
      restoreProtectedSource(token);
    }
    protectedBlocksById.delete(id);
    sourceTextById.delete(id);
    bindingsById.delete(id);
    deferredBlockTexts.delete(id);
    translatedTextById.delete(id);
    segmentsShowingOriginal.delete(id);
  }
  return [...stale];
}

/** Only isolate one complete, noninteractive text element in a simple wrapper. */
function stableReplacementSource(nodes: TrackedNode[]): HTMLElement | undefined {
  const parents = new Set(nodes.filter((node) => node.sourceValue.trim()).map((node) => node.sourceParent));
  if (parents.size !== 1) return undefined;
  const source = parents.values().next().value;
  if (!(source instanceof HTMLElement) || !source.isConnected || !source.matches("span,p,div")) return undefined;
  if (nodes.some(({ sourcePath }) => sourcePath[1] instanceof ShadowRoot)) return undefined;
  if (source.matches("[role],[tabindex],[contenteditable],[slot]")
    || [...source.attributes].some((attribute) => attribute.name.startsWith("on"))) return undefined;
  if ([...source.childNodes].some((node) => node instanceof Element && !node.matches(`.${TRANSLATION_CLASS}`))) {
    return undefined;
  }
  const container = source.parentElement;
  if (!(container instanceof HTMLElement) || !container.matches("p,div")
    || container.matches("[contenteditable],[slot]")) return undefined;
  if (container.style.display && container.style.display !== "block") return undefined;
  const alreadyIsolated = [...stableReplacementsById.values()].some((entry) => entry.source === source && entry.container === container);
  if (!alreadyIsolated && window.getComputedStyle(container).display !== "block") return undefined;
  if ([...container.childNodes].some((node) => node !== source
    && node.nodeType !== Node.COMMENT_NODE
    && !(node instanceof Text && !node.data.trim())
    && !(node instanceof Element && node.matches(`.${TRANSLATION_CLASS}`)))) return undefined;
  // Moving output outside a hidden or positioned source would bypass its
  // layout boundary. Only our own reversible visibility change is expected.
  const style = window.getComputedStyle(source);
  if (style.display === "none" || Number.parseFloat(style.opacity) === 0
    || (style.visibility === "hidden" && !source.classList.contains(STABLE_SOURCE_CLASS))
    || style.position === "absolute" || style.position === "fixed"
    || (style.clip && style.clip !== "auto")
    || (style.clipPath && style.clipPath !== "none")) return undefined;
  return source;
}

function directSourceTextNodes(source: Element): Text[] {
  return [...source.childNodes].filter((node): node is Text => node instanceof Text);
}

// A resize-driven host can restore or rebuild its text after replacement clears
// it. Preserve the logical result and stop editing the host's measured contents.
function recoverRewrittenReplacementSegments(candidates?: Set<string>): Set<string> {
  const recovered = new Set<string>();
  // Rebinding can replace an entry in renderedById during this pass.
  for (const id of candidates ?? [...renderedById.keys()]) {
    const output = renderedById.get(id);
    if (!output || output instanceof Text || output.getAttribute("data-wupage-display-mode") !== "replace") continue;
    const binding = bindingsById.get(id);
    if (!binding || !("nodes" in binding || "node" in binding)) continue;
    const group = "nodes" in binding ? binding : undefined;
    const oldNodes = "node" in binding ? [binding] : binding.nodes;
    const translation = translatedTextById.get(id);
    if (!translation || (!stableReplacementsById.has(id) && !oldNodes.some((node) => node.replaced))) continue;
    const stable = stableReplacementsById.get(id);
    if (stable && (!stable.container.isConnected || stable.source.parentElement !== stable.container
      || (output.isConnected && output.parentElement !== stable.container))) continue;
    if (protectedBlocksById.has(id) || group?.authoredLines || group?.insertionBefore || group?.insertionAfter
      || oldNodes.some((node) => node.mode === "code-comment")) continue;
    if (oldNodes.some(node => !isTextPolicyCurrent(node))) continue;
    const source = stableReplacementSource(oldNodes);
    if (!source) continue;
    // The page scheduler retains the original group element as its viewport
    // anchor. A move out of that block is new content, not a same-place rewrite.
    if (group && (!group.block.isConnected || !group.block.contains(source))) continue;
    const nodes = directSourceTextNodes(source);
    const text = normalizeText(nodes.map((node) => node.data).join(""));
    if (!text || text !== normalizeText(sourceTextById.get(id) ?? "")) continue;
    stableReplacementSources.add(source);
    let rebound = oldNodes;
    if (nodes.length !== oldNodes.length || nodes.some((node, index) => oldNodes[index].node !== node
      || oldNodes[index].sourceValue !== node.data || oldNodes[index].replaced)) {
      rebound = nodes.map((node): TrackedNode => ({
        id, node, mode: oldNodes[0].mode, sourceValue: node.data, sourceParent: source,
        sourcePath: translationNodePath(node)
      }));
      for (const entry of oldNodes) { trackedByText.delete(entry.node); trackedNodes.delete(entry); }
      trackTextNodes(...rebound);
      if (group) { group.nodes = rebound; bindingsById.set(id, group); }
      else if (rebound.length > 1) {
        trackGroup({ id, nodes: rebound, block: source, mode: rebound[0].mode });
      }
      segmentIndex.remove(id);
      indexBinding({ id, text, element: group?.block ?? source });
    }
    recovered.add(id);
    if (output?.isConnected) {
      renderStableReplacement(id, rebound, output);
    } else {
      renderTranslations([{ id, text: translation }], "replace");
    }
  }
  return recovered;
}

function renderStableReplacement(id: string, nodes: TrackedNode[], output: HTMLElement): boolean {
  const source = stableReplacementSource(nodes);
  if (!source || !stableReplacementSources.has(source)) return false;
  const container = source.parentElement!;
  const existing = stableReplacementsById.get(id);
  if (existing && (existing.source !== source || existing.container !== container)) restoreStableReplacement(id);
  if (!stableReplacementsById.has(id)) {
    stableReplacementsById.set(id, {
      source, container, sourceHadClass: source.hasAttribute("class"), containerHadClass: container.hasAttribute("class")
    });
  }
  if (!source.classList.contains(STABLE_SOURCE_CLASS)) source.classList.add(STABLE_SOURCE_CLASS);
  if (!container.classList.contains(STABLE_REPLACEMENT_CLASS)) container.classList.add(STABLE_REPLACEMENT_CLASS);
  if (output.getAttribute("data-wupage-container") !== "stable-replacement") {
    output.setAttribute("data-wupage-container", "stable-replacement");
  }
  const targetId = ensureTranslationTarget(source);
  if (output.getAttribute(TRANSLATION_TARGET_ATTR) !== targetId) output.setAttribute(TRANSLATION_TARGET_ATTR, targetId);
  if (source.getAttribute(TRANSLATED_ATTR) !== "true") source.setAttribute(TRANSLATED_ATTR, "true");
  // A sibling cannot inherit the source's typography. Refresh it on recovery
  // (including resize), without generating mutations when nothing changed.
  const style = window.getComputedStyle(source);
  for (const name of ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-variant",
    "line-height", "letter-spacing", "word-spacing", "text-transform", "color"]) {
    const value = style.getPropertyValue(name);
    if (value && (output.style.getPropertyValue(name) !== value || output.style.getPropertyPriority(name) !== "important")) {
      output.style.setProperty(name, value, "important");
    }
  }
  if (output.parentElement !== container) source.after(output);
  return true;
}

function restoreStableReplacement(id: string): void {
  const replacement = stableReplacementsById.get(id);
  if (!replacement) return;
  for (const [element, name, hadClass] of [
    [replacement.source, STABLE_SOURCE_CLASS, replacement.sourceHadClass],
    [replacement.container, STABLE_REPLACEMENT_CLASS, replacement.containerHadClass]
  ] as const) {
    element.classList.remove(name);
    if (!hadClass && element.getAttribute("class") === "") element.removeAttribute("class");
  }
  stableReplacementsById.delete(id);
}

export function clearTranslationsIn(element: Element, { keepOriginal = false } = {}): void {
  // Image translations follow their picture, so they can sit outside the root
  // being cleared (including when the root is the img itself).
  for (const tracked of trackedImageTexts) {
    if (tracked.image !== element && !element.contains(tracked.image)) continue;
    renderedById.get(tracked.id)?.remove();
    renderedById.delete(tracked.id);
    removePendingForId(tracked.id);
    tracked.image.removeAttribute(TRANSLATED_ATTR);
    tracked.image.removeAttribute(TARGET_ATTR);
  }
  restoreTrackedAttributesIn(element);
  restoreReplacedSourcesIn(element);
  for (const target of [element, ...element.querySelectorAll(`[${TARGET_ATTR}]`)]) {
    const targetId = target.getAttribute(TARGET_ATTR);
    if (targetId) findTargetTranslations(targetId).forEach((node) => node.remove());
    target.removeAttribute(TARGET_ATTR);
  }
  element.querySelectorAll(`.${TRANSLATION_CLASS}`).forEach((node) => node.remove());
  element.querySelectorAll(`[${TRANSLATED_ATTR}]`).forEach((node) => {
    node.removeAttribute(TRANSLATED_ATTR);
  });
  element.removeAttribute(TRANSLATED_ATTR);
  if (keepOriginal) {
    // The progressive scanner skips tracked source nodes. Keep their bindings
    // so a rescan or a late result cannot undo an explicit restore.
    const affected = new Set([
      ...[...trackedNodes].filter(tracked => composedContains(element, tracked.node)).map(tracked => tracked.id),
      ...[...trackedGroups].filter(group => group.nodes.some(tracked => composedContains(element, tracked.node))).map(group => group.id),
      ...[...trackedAttributes].filter(tracked => composedContains(element, tracked.element)).map(tracked => tracked.id),
      ...[...trackedImageTexts].filter(tracked => composedContains(element, tracked.image)).map(tracked => tracked.id)
    ]);
    for (const id of affected) {
      segmentsShowingOriginal.add(id);
      removeRenderedTranslation(id);
      removePendingForId(id);
    }
    // Sites can replace text nodes without changing the paragraph. Carry the
    // original view over to the new bindings until the source itself changes.
    const source = normalizeText(element.textContent ?? "");
    if (source) (restoredParagraphText ??= new WeakMap()).set(element, source);
    return;
  }
  discardBindingsIn(element);
}

function discardBindingsIn(element: Element): void {
  for (const node of trackedNodes) if (element.contains(node.node)) trackedNodes.delete(node);
  for (const group of trackedGroups) if (group.nodes.some(node => element.contains(node.node))) trackedGroups.delete(group);
  for (const attr of trackedAttributes) if (element.contains(attr.element)) trackedAttributes.delete(attr);
  for (const image of trackedImageTexts) if (element.contains(image.image)) trackedImageTexts.delete(image);
  pruneTranslationResults();
}

function findRestoredParagraph(element: Element): Element | undefined {
  const restored = restoredParagraphText;
  if (!restored) return;
  for (let ancestor: Element | null = element; ancestor; ancestor = composedParent(ancestor)) {
    const source = restored.get(ancestor);
    if (source === undefined) continue;
    if (normalizeText(ancestor.textContent ?? "") === source) return ancestor;
    restored.delete(ancestor);
  }
}

export function hasTranslationsIn(element: Element): boolean {
  const targetId = element.getAttribute(TARGET_ATTR);
  if (targetId && findTargetTranslations(targetId).length > 0) {
    return true;
  }
  if (element.querySelector(`.${TRANSLATION_CLASS}`)) return true;
  return element.hasAttribute(TRANSLATED_ATTR) || Boolean(element.querySelector(`[${TRANSLATED_ATTR}]`));
}

export function hasPageTranslations(): boolean {
  return Boolean(
    queryTranslationElements(`.${TRANSLATION_CLASS}`)[0] ||
      queryTranslationElements(`[${TRANSLATED_ATTR}]`)[0] ||
      queryTranslationElements(`[${TRANSLATION_TARGET_ATTR}]`)[0]
  );
}

function collectTextSegmentsFromRoot(
  root: Element | ShadowRoot,
  translateCodeComments: boolean,
  directTextOnly = false
): TextSegment[] {
  // A whole-document scan starts from a clean slate; the progressive scanner
  // already cleared the candidates and its per-chunk results must survive the
  // body sweep.
  if (!directTextOnly && (root === document.body || root === document.documentElement)) {
    clearHiddenScanCandidates();
  }
  // Also prepare a large container's direct text before the progressive walker
  // descends into its children, so rich paragraphs cannot straddle scan chunks.
  if (!directTextOnly) {
    if (root instanceof Element) prepareLegacyScientificParagraphs(root);
    splitAuthoredLineBreakTextNodes(root, POST_TEXT_SELECTOR);
    splitAuthoredLineBreakTextNodes(root, YOUTUBE_DESCRIPTION_SELECTOR, true);
  }
  prepareTextFlowParagraphs(root, directTextOnly);
  resetTextBlockCache();
  const visibility = createRenderVisibilitySnapshot(noteOccluders);
  const acceptsText = (text: Text): boolean => {
    if (!NON_BLANK_TEXT.test(text.data) || trackedByText.has(text)) return false;
    const parent = textContainer(text);
    if (!parent || shouldSkipElement(parent, true, visibility)
      || (!forcedTextRoot(parent) && isStructuredListMetadata(parent))) return false;
    if (!visibility.isTextNodeVisuallyRendered(text)) {
      noteHiddenScanCandidate(parent);
      return false;
    }
    return true;
  };
  const candidates: Text[] = [];
  if (directTextOnly) {
    for (let node = root.firstChild; node; node = node.nextSibling) {
      if (node instanceof Text && acceptsText(node)) candidates.push(node);
    }
  } else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: node => acceptsText(node as Text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    while (walker.nextNode()) candidates.push(walker.currentNode as Text);
  }

  const segments: TextSegment[] = [];
  const textNodes: TrackedNode[] = [];
  for (const node of candidates) {
    const parent = textContainer(node)!;
    const codeComment = translateCodeComments ? getCodeComment(node) : null;
    if (isInsideCodeBlock(node.parentElement) && !codeComment) continue;
    const text = normalizeText(node.textContent ?? "");
    const sourceText = codeComment?.text ?? text;
    const forced = !codeComment && forcedTextRoot(parent) !== null;
    if (codeComment ? sourceText.length < 2 : isNonTranslatableFragment(sourceText, forced)) continue;
    if (node.parentElement?.closest(YOUTUBE_DESCRIPTION_SELECTOR)
      && /^https?:\/\/\S+$/i.test(sourceText)) continue;
    const id = `seg-${Date.now()}-${segmentIdCounter++}`;
    const tracked: TrackedNode = {
      id,
      node,
      mode: codeComment ? "code-comment" : getRenderMode(node.parentElement),
      sourceValue: node.data,
      sourceParent: parent,
      sourcePath: translationNodePath(node),
      commentPrefix: codeComment?.prefix
    };
    trackTextNodes(tracked);
    textNodes.push(tracked);
    segments.push({ id, text: sourceText, element: parent, anchor: node });
  }

  const groupedSegments = groupTextSegments(textNodes, segments, visibility, {
    trackedByText, trackTextNodes, trackGroup, createBlockSegment
  });
  const attributeSegments = directTextOnly ? [] : collectAttributeSegments(root, visibility);
  const imageTextSegments = directTextOnly ? [] : collectImageTextSegments(root, visibility);
  const collectedSegments = [...groupedSegments, ...attributeSegments, ...imageTextSegments];
  collectedSegments.forEach((segment) => {
    indexBinding(segment);
    Object.defineProperty(segment, "requestText", { get: () => {
      if (!preparedIds.has(segment.id)) {
        // Resolve protected tokens before deciding whether the entire inline
        // tree can be represented without touching independent content.
        readSourceText(segment.id);
        preparedIds.add(segment.id);
        const binding = bindingsById.get(segment.id);
        const group = binding && "nodes" in binding ? binding : undefined;
        const tokens = protectedBlocksById.get(segment.id)?.tokens;
        if (group && !group.authoredLines && !tokens?.some(token => token.sourceNode instanceof Text)
          && !group.insertionBefore && !group.insertionAfter) {
          const plan = InlineTranslationPlan.create(group.block, new Set(group.nodes.map(entry => entry.node)), tokens);
          if (plan) { inlinePlans.set(segment.id, plan); inlinePlansByBlock.set(group.block, { id: segment.id, plan }); }
        }
      }
      return readSourceText(segment.id);
    } });
    // Deferred block text is recorded when the segment is finally requested.
    if (deferredBlockTexts.has(segment.id)) return;
    sourceTextById.set(segment.id, segment.text);
  });
  return collectedSegments;
}

export function renderTranslations(
  translations: Array<{ id: string; text: string }>,
  displayMode: TranslationDisplayMode = "bilingual"
): string[] {
  injectContentStyles();
  const currentFlows = new TextFlowSnapshot();
  const counts = new Map<string, number>();
  translations.forEach(({ id }) => counts.set(id, (counts.get(id) ?? 0) + 1));
  translations = translations.flatMap(({ id, text }) => {
    if (counts.get(id) !== 1 || typeof text !== "string" || !text.trim()
      || (!sourceTextById.has(id) && !deferredBlockTexts.has(id)) || !isTranslationBindingCurrent(id, currentFlows)) {
      removePendingForId(id);
      return [];
    }
    // A caller can render a segment that never reached a batch, so the deferred
    // block text is resolved first; it is also what registers the tokens.
    const sourceText = readSourceText(id);
    const normalized = normalizeProtectedText(sourceText, text);
    if (normalized !== undefined && (!inlinePlans.has(id) || inlinePlans.get(id)!.accepts(normalized))) {
      return [{ id, text: normalized }];
    }
    // Keep the original visible if an unvalidated result reaches the renderer.
    // Formula/code identity cannot safely be reconstructed from occurrence order.
    removePendingForId(id);
    return [];
  });
  const translationById = new Map<string, string>();
  for (const { id, text } of translations) {
    if (sourceTextById.has(id)) translatedTextById.set(id, text);
    if (!segmentsShowingOriginal.has(id)) translationById.set(id, text);
  }

  const batch = batchBindings(translationById.keys());
  for (const group of batch.groups) {
    const translation = translationById.get(group.id);
    const block = group.block;
    if (!translation || block.closest(`.${TRANSLATION_CLASS}`)) continue;

    removePendingForId(group.id);
    if (isSameTranslation(group.id, translation)) continue;
    removeRenderedTranslation(group.id);
    const targetId = ensureTranslationTarget(block);
    const plan = inlinePlans.get(group.id);
    if (displayMode === "replace" && plan) {
      const anchor = plan.write(translation);
      if (anchor) {
        group.nodes.forEach(entry => { entry.replaced = true; entry.replacementValue = entry.node.data; });
        rememberRenderedTranslation(group.id, block, anchor);
        block.setAttribute(TRANSLATED_ATTR, "true");
      }
      continue;
    }
    if (displayMode === "replace" && renderBoundTextReplacement(group.id, group.nodes, block, translation)) {
      block.setAttribute(TRANSLATED_ATTR, "true");
      continue;
    }
    const element = document.createElement("span");
    element.className = TRANSLATION_CLASS;
    element.dataset.wupageMode = group.mode;
    element.dataset.wupageDisplayMode = displayMode;
    if (group.preserveWhitespace) element.dataset.wupagePreserveWhitespace = "true";
    applyTranslationTextAppearance(element, block, displayMode);
    if (plan) plan.appendCopy(element, translation);
    else renderProtectedText(element, protectedBlocksById.get(group.id), translation);
    element.setAttribute("lang", "translated");
    if (displayMode !== "replace") element.setAttribute("aria-hidden", "true");
    element.setAttribute(TRANSLATION_TARGET_ATTR, targetId);
    block.setAttribute(TRANSLATED_ATTR, "true");
    if (displayMode === "replace" && renderStableReplacement(group.id, group.nodes, element)) {
      if (!isOutputVisible(element)) rollbackInvisibleTranslation(group.id, group.nodes, element);
      else rememberRenderedTranslation(group.id, block, element);
      continue;
    }
    insertGroupedTranslation(group, element, displayMode);
    linkTranslationTypography(element, block);
    if (!isOutputVisible(element)) { rollbackInvisibleTranslation(group.id, group.nodes, element); continue; }
    if (displayMode === "replace") {
      replaceTrackedSource(group.nodes, group.id);
      if (group.authoredLines) {
        group.sourceHidden ??= { hadClassAttribute: group.block.hasAttribute("class") };
        group.block.classList.add(REPLACED_SOURCE_CLASS);
      }
    }
    rememberRenderedTranslation(group.id, block, element);
  }

  for (const tracked of batch.nodes) {
    const translation = translationById.get(tracked.id);
    const parent = textContainer(tracked.node);
    if (!translation || !parent || parent.closest(`.${TRANSLATION_CLASS}`)) continue;

    removePendingForId(tracked.id);
    if (isSameTranslation(tracked.id, translation)) continue;
    removeRenderedTranslation(tracked.id);
    if (displayMode === "replace" && renderBoundTextReplacement(tracked.id, [tracked], parent, translation)) {
      parent.setAttribute(TRANSLATED_ATTR, "true");
      continue;
    }
    const element = document.createElement("span");
    element.className = TRANSLATION_CLASS;
    element.dataset.wupageMode = tracked.mode;
    element.dataset.wupageDisplayMode = displayMode;
    applyTranslationTextAppearance(element, parent, displayMode);
    element.textContent = tracked.mode === "code-comment" ? `${tracked.commentPrefix ?? "//"} ${translation}` : translation;
    element.setAttribute("lang", "translated");
    if (displayMode !== "replace") element.setAttribute("aria-hidden", "true");
    parent.setAttribute(TRANSLATED_ATTR, "true");
    if (displayMode === "replace" && renderStableReplacement(tracked.id, [tracked], element)) {
      if (!isOutputVisible(element)) rollbackInvisibleTranslation(tracked.id, [tracked], element);
      else rememberRenderedTranslation(tracked.id, parent, element);
      continue;
    }
    if (!insertYouTubeEmphasisTitle(parent, element, displayMode)) {
      if (tracked.mode === "block" && parent.matches(HEADING_SELECTOR)) insertBlockTranslation(parent, element);
      else tracked.node.after(element);
    }
    if (displayMode === "emphasis") linkTranslationTypography(element, parent);
    if (!isOutputVisible(element)) { rollbackInvisibleTranslation(tracked.id, [tracked], element); continue; }
    if (displayMode === "replace") replaceTrackedSource([tracked]);
    rememberRenderedTranslation(tracked.id, parent, element);
  }

  for (const tracked of batch.attributes) {
    const translation = translationById.get(tracked.id);
    if (!translation || isSameTranslation(tracked.id, translation)) continue;
    tracked.element.setAttribute(tracked.name, translation);
    tracked.element.setAttribute(TRANSLATED_ATTR, "true");
    tracked.translatedValue = translation;
  }

  for (const tracked of batch.images) {
    const translation = translationById.get(tracked.id);
    if (!translation || !tracked.image.isConnected) continue;
    removePendingForId(tracked.id);
    renderedById.get(tracked.id)?.remove();
    renderedById.delete(tracked.id);
    restoreImageTextSource(tracked);
    if (isSameTranslation(tracked.id, translation)) {
      tracked.image.removeAttribute(TRANSLATED_ATTR);
      tracked.image.removeAttribute(TARGET_ATTR);
      continue;
    }
    const element = document.createElement("span");
    element.className = TRANSLATION_CLASS;
    element.dataset.wupageDisplayMode = displayMode;
    element.setAttribute("lang", "translated");
    if (displayMode !== "replace") element.setAttribute("aria-hidden", "true");
    applyTranslationTextAppearance(element, tracked.image.parentElement ?? tracked.image, displayMode);
    if (!renderInterleavedImageText(tracked, element, translation, displayMode)) {
      element.textContent = translation;
      if (displayMode === "emphasis") element.dataset.wupageEmphasisLayout = "block";
    }
    insertImageTextTranslation(tracked, element);
    renderedById.set(tracked.id, element);
  }
  return translations.filter(({ id, text }) => {
    const binding = bindingsById.get(id);
    return segmentsShowingOriginal.has(id) || renderedById.has(id) || isSameTranslation(id, text)
      || (binding && "name" in binding && binding.translatedValue !== undefined);
  }).map(({ id }) => id);
}

// A site's !important span rule must never leave the replacement blank. Keep
// the source when the generated element cannot be shown; other segments proceed.
function isOutputVisible(element: HTMLElement): boolean {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return !style || (style.display !== "none" && style.visibility !== "hidden"
    && style.visibility !== "collapse" && style.opacity !== "0");
}

function rollbackInvisibleTranslation(id: string, nodes: TrackedNode[], output: HTMLElement): void {
  restoreStableReplacement(id);
  removeRenderedTranslation(id);
  output.remove();
  for (const tracked of nodes) {
    if (tracked.replaced && tracked.node.data === (tracked.replacementValue ?? "")) tracked.node.data = tracked.sourceValue;
    tracked.replaced = false; tracked.replacementValue = undefined;
    tracked.sourceParent.removeAttribute(TRANSLATED_ATTR);
    tracked.sourceParent.removeAttribute(TARGET_ATTR);
  }
}

// Reuse the raw results, including protected markers and image paragraphs.
// Restoring source nodes first makes replacement mode reversible and lets the
// new display inherit the source's color rather than the previous accent.
export function setTranslationDisplayMode(displayMode: TranslationDisplayMode): void {
  invalidateStaleSegments();
  for (const id of renderedById.keys()) {
    if (!translatedTextById.has(id)) continue;
    removeRenderedTranslation(id);
  }
  restoreReplacedSourcesIn(document.documentElement);
  renderTranslations([...translatedTextById].map(([id, text]) => ({ id, text })), displayMode);
}

export function renderTranslationPlaceholders(segments: TextSegment[]): void {
  injectContentStyles();
  const pendingIds = new Set<string>();
  for (const { id } of segments) if (!segmentsShowingOriginal.has(id)) pendingIds.add(id);

  const batch = batchBindings(pendingIds);
  for (const group of batch.groups) {
    const block = group.block;
    if (block.closest(`.${TRANSLATION_CLASS}`)) continue;
    removePendingForId(group.id);
    const targetId = ensureTranslationTarget(block);
    const pending = createPendingElement(group.id, group.mode);
    if (group.preserveWhitespace) pending.dataset.wupagePreserveWhitespace = "true";
    applyTranslationTextAppearance(pending, block, "bilingual");
    pending.setAttribute(TRANSLATION_TARGET_ATTR, targetId);
    insertGroupedTranslation(group, pending);
    linkTranslationTypography(pending, block);
    block.setAttribute(TRANSLATED_ATTR, "true");
  }

  for (const tracked of batch.nodes) {
    const parent = textContainer(tracked.node);
    if (!parent || parent.closest(`.${TRANSLATION_CLASS}`)) continue;
    insertPending(tracked.node, tracked.id, tracked.mode);
    parent.setAttribute(TRANSLATED_ATTR, "true");
  }

  for (const tracked of batch.images) {
    if (!tracked.image.isConnected) continue;
    removePendingForId(tracked.id);
    const pending = createPendingElement(tracked.id, "block");
    insertImageTextTranslation(tracked, pending);
  }
}

export function clearTranslationPlaceholders(segments: TextSegment[]): void {
  for (const segment of segments) {
    removePendingForId(segment.id);
  }
}

export function clearTranslations(): void {
  hideTranslations();
  clearNodeTracking();
}

export function hideTranslations(): void {
  originalHighlights?.clear();
  for (const id of paragraphSegmentIds) releaseParagraphLayout(id);
  clearTranslationTypography();
  restoreTrackedAttributesIn(document.documentElement);
  restoreReplacedSourcesIn(document.documentElement);
  queryTranslationElements(`.${TRANSLATION_CLASS}`).forEach((node) => node.remove());
  queryTranslationElements(`[${TRANSLATED_ATTR}]`).forEach((node) => {
    node.removeAttribute(TRANSLATED_ATTR);
  });
  queryTranslationElements(`[${TARGET_ATTR}]`).forEach((node) => {
    node.removeAttribute(TARGET_ATTR);
  });
  // Virtual lists temporarily detach rows and later reuse the same nodes. A
  // global stop must restore those rows too, before tracking can be discarded.
  for (const output of renderedById.values()) if (output instanceof Element) output.remove();
  const detached = new Set<Node>([
    ...[...trackedNodes].map(tracked => tracked.node.getRootNode()),
    ...[...trackedGroups].map(group => group.block.getRootNode()),
    ...[...trackedAttributes].map(tracked => tracked.element.getRootNode()),
    ...[...trackedImageTexts].map(tracked => tracked.image.getRootNode())
  ]);
  for (const root of detached) {
    if (root === document || root.isConnected || !(root instanceof Element || root instanceof DocumentFragment)) continue;
    root.querySelectorAll(`.${TRANSLATION_CLASS}`).forEach(node => node.remove());
    const elements = [...root.querySelectorAll(`[${TRANSLATED_ATTR}],[${TARGET_ATTR}]`)];
    if (root instanceof Element) elements.push(root);
    for (const element of elements) { element.removeAttribute(TRANSLATED_ATTR); element.removeAttribute(TARGET_ATTR); }
  }
  renderedById.clear();
  forgetPendingElements();
}

export function restoreTranslations(displayMode: TranslationDisplayMode): void {
  renderTranslations([...translatedTextById].map(([id, text]) => ({ id, text })), displayMode);
}

// Keep only plain results while the page is showing the original. A weak key
// distinguishes identical paragraphs without keeping a recycled row alive.
export function snapshotPageTranslations() {
  const saved = new WeakMap<Node, { signature: string; text: string }>();
  const ancestors = new WeakMap<Node, number>();
  let nextAncestor = 0;
  const origin = (id: string) => {
    const binding = bindingsById.get(id);
    if (!binding) return;
    return "nodes" in binding ? binding.nodes[0] : binding;
  };
  const key = (entry: TrackedNode | TrackedAttribute | TrackedImageText) =>
    "node" in entry ? entry.node : "image" in entry ? entry.image : entry.element;
  const signature = (id: string, entry: TrackedNode | TrackedAttribute | TrackedImageText) => {
    const path = entry.sourcePath.filter(node => !(node instanceof Element &&
      node.matches("[data-wupage-prose-source],[data-wupage-scientific-source]"))).map(node => {
      let value = ancestors.get(node);
      if (value === undefined) ancestors.set(node, value = ++nextAncestor);
      return value;
    });
    return JSON.stringify([readSourceText(id), path, inlinePlans.get(id)?.sourceStructure(),
      protectedBlocksById.get(id)?.tokens.map(token => token.sourceSignature),
      [...(protectedBlocksById.get(id)?.formulas ?? [])],
      "image" in entry ? entry.image.currentSrc || entry.image.src : undefined]);
  };
  let size = 0, count = 0;
  for (const [id, text] of translatedTextById) {
    const entry = origin(id);
    if (!entry || !key(entry).isConnected || segmentsShowingOriginal.has(id)) continue;
    const source = signature(id, entry);
    const bytes = 2 * (text.length + source.length);
    if (size + bytes > 2 * 1024 * 1024) continue;
    saved.set(key(entry), { signature: source, text });
    size += bytes;
    if (++count >= 2000) break;
  }
  const lookup = (segment: TextSegment) => {
    const entry = origin(segment.id);
    const hit = entry && saved.get(key(entry));
    if (!entry || !hit) return;
    // Prepare this new binding's inline plan and protected markers.
    void segment.requestText;
    return signature(segment.id, entry) === hit.signature ? hit.text : undefined;
  };
  return { lookup, originalParagraphs: restoredParagraphText };
}

function clearNodeTracking(): void {
  originalHighlights?.clear();
  for (const plan of inlinePlans.values()) plan.restore();
  inlinePlans.clear();
  inlinePlansByBlock = new WeakMap();
  preparedIds.clear();
  nodeTrackingEpoch += 1;
  for (const id of stableReplacementsById.keys()) restoreStableReplacement(id);
  clearLegacyScientificParagraphs();
  clearTextFlowSources();
  trackedNodes.clear();
  trackedByText = new WeakMap();
  segmentIndex = new SegmentIndex();
  removeAllPendingElements();
  bindingsById.clear();
  trackedGroups.clear();
  trackedAttributes.clear();
  trackedImageTexts.clear();
  trackedElementSources = new WeakSet();
  deferredBlockTexts.clear();
  clearHiddenScanCandidates();
  protectedBlocksById = new Map();
  sourceTextById = new Map();
  renderedById.clear();
  translatedTextById.clear();
  for (const id of paragraphSegmentIds) releaseParagraphLayout(id);
  paragraphSegmentIds.clear();
  segmentsShowingOriginal.clear();
  restoredParagraphText = undefined;
}

function pruneTranslationResults(): void {
  const ids = new Set([...trackedNodes, ...trackedGroups, ...trackedAttributes, ...trackedImageTexts].map((entry) => entry.id));
  // A paragraph clear can remove a group while retaining a node outside it.
  bindingsById.clear();
  for (const binding of [...trackedNodes, ...trackedAttributes, ...trackedImageTexts]) bindingsById.set(binding.id, binding);
  trackedByText = new WeakMap([...trackedNodes].map(entry => [entry.node, entry]));
  trackedElementSources = new WeakSet([...trackedAttributes].map(entry => entry.element));
  for (const entry of trackedImageTexts) trackedElementSources.add(entry.image);
  for (const group of trackedGroups) {
    for (const node of group.nodes) bindingsById.delete(node.id);
    bindingsById.set(group.id, group);
  }
  segmentIndex.retain(bindingsById);
  for (const id of renderedById.keys()) if (!bindingsById.has(id)) removeRenderedTranslation(id);
  for (const map of [translatedTextById, sourceTextById, protectedBlocksById, deferredBlockTexts, inlinePlans]) {
    for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
  }
  for (const id of preparedIds) if (!ids.has(id)) preparedIds.delete(id);
  for (const id of segmentsShowingOriginal) if (!ids.has(id)) segmentsShowingOriginal.delete(id);
  for (const id of paragraphSegmentIds) {
    if (ids.has(id)) continue;
    releaseParagraphLayout(id);
    paragraphSegmentIds.delete(id);
  }
}

function collectImageTextSegments(
  root: Element | ShadowRoot,
  visibility: RenderVisibilitySnapshot
): TextSegment[] {
  const candidates = [
    ...(root instanceof Element && root.matches("img[alt]") ? [root] : []),
    ...root.querySelectorAll("img[alt]")
  ];
  const segments: TextSegment[] = [];
  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLImageElement) || trackedElementSources.has(candidate)) continue;
    const sourceValue = candidate.getAttribute("alt") ?? "";
    if (normalizeText(sourceValue).length < 80 || !/\p{L}/u.test(sourceValue)) continue;
    if (isLegacyScientificEquation(candidate)
      || (candidate.closest(".MATH") && isScientificMathImage(candidate.closest(".MATH")!))) continue;
    if (shouldSkipElement(candidate, true, visibility)) continue;
    if (!visibility.isElementVisuallyRendered(candidate)) {
      // A lazy image only gains its first rendered area after it loads or
      // scrolls into view, so the viewport change is the event worth rescanning.
      noteHiddenScanCandidate(candidate);
      continue;
    }
    const text = sourceValue.split(/\r?\n/).map(normalizeText).filter(Boolean).join("\n\n");
    const id = `seg-${Date.now()}-${segmentIdCounter++}`;
    const binding = { id, image: candidate, sourceValue, sourcePath: translationNodePath(candidate) };
    trackedImageTexts.add(binding);
    trackedElementSources.add(candidate);
    bindingsById.set(id, binding);
    segments.push({ id, text, element: candidate });
  }
  return segments;
}

function collectAttributeSegments(
  root: Element | ShadowRoot,
  visibility: RenderVisibilitySnapshot
): TextSegment[] {
  const candidates = [
    ...(root instanceof Element && root.matches("input[placeholder],textarea[placeholder]") ? [root] : []),
    ...root.querySelectorAll("input[placeholder],textarea[placeholder]")
  ];
  const segments: TextSegment[] = [];

  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement) || trackedElementSources.has(candidate)) continue;
    if (isTranslationOptedOut(candidate)) continue;
    if (candidate.closest(`.${TRANSLATION_CLASS}, #wupage-floating-menu, #wupage-debug-panel`)) continue;
    if (!visibility.isElementVisuallyRendered(candidate)) {
      noteHiddenScanCandidate(candidate);
      continue;
    }
    const sourceValue = candidate.getAttribute("placeholder") ?? "";
    const sourceText = normalizeText(sourceValue);
    if (sourceText.length < 2 || isNonTranslatableFragment(sourceText)) continue;
    const id = `seg-${Date.now()}-${segmentIdCounter++}`;
    const binding: TrackedAttribute = { id, element: candidate, name: "placeholder", sourceValue, sourcePath: translationNodePath(candidate) };
    trackedAttributes.add(binding);
    trackedElementSources.add(candidate);
    bindingsById.set(id, binding);
    segments.push({ id, text: sourceText, element: candidate });
  }

  return segments;
}

function restoreTrackedAttributesIn(root: Element): void {
  for (const tracked of trackedAttributes) {
    if (root !== document.documentElement && tracked.element !== root && !composedContains(root, tracked.element)) continue;
    if (
      tracked.translatedValue !== undefined &&
      tracked.element.getAttribute(tracked.name) === tracked.translatedValue
    ) {
      tracked.element.setAttribute(tracked.name, tracked.sourceValue);
    }
    tracked.translatedValue = undefined;
  }
}

function replaceTrackedSource(nodes: TrackedNode[], protectedTokenId?: string): void {
  for (const tracked of nodes) {
    if (tracked.replaced) continue;
    tracked.node.data = "";
    tracked.replaced = true;
  }
  if (!protectedTokenId) return;
  for (const token of protectedBlocksById.get(protectedTokenId)?.tokens ?? []) {
    if (!(token.sourceNode instanceof Element) || token.sourceNode.classList.contains(REPLACED_SOURCE_CLASS)) continue;
    token.sourceHidden = { hadClassAttribute: token.sourceNode.hasAttribute("class") };
    token.sourceNode.classList.add(REPLACED_SOURCE_CLASS);
  }
}

// Prepared controls and custom navigation labels reuse their original Text
// nodes, preserving projection and framework references without a new UI child.
function renderBoundTextReplacement(id: string, nodes: TrackedNode[], source: Element, text: string): boolean {
  const item = source.closest("[role='listitem']");
  const prepared = preparedIds.has(id) && (translationOwner(source) || isCompactControlText(source))
    && nodes.every(node => node.sourceParent === source);
  const shadowText = nodes.length === 1 && nodes[0].node.parentNode instanceof ShadowRoot;
  if (protectedBlocksById.has(id) || nodes.some(node => node.mode !== "inline")
    || (!prepared && !shadowText && (!item?.localName.includes("-") || !isCompactNavigationText(source)))) return false;
  const first = nodes.find(node => node.sourceValue.trim());
  if (!first) return false;
  removeRenderedTranslation(id);
  for (const tracked of nodes) {
    const value = tracked === first ? text : "";
    tracked.replacementValue = value;
    tracked.replaced = true;
    if (tracked.node.data !== value) tracked.node.data = value;
  }
  rememberRenderedTranslation(id, source, first.node);
  return true;
}

export function currentTranslationSegments(segments: TextSegment[]): TextSegment[] {
  const flows = new TextFlowSnapshot();
  return segments.filter(segment => isTranslationBindingCurrent(segment.id, flows));
}

function isTranslationBindingCurrent(id: string, flows: TextFlowSnapshot): boolean {
  const binding = bindingsById.get(id);
  if (!binding) return false;
  if (inlinePlans.has(id) && !inlinePlans.get(id)!.isCurrent()) return false;
  const group = "nodes" in binding ? binding : undefined;
  if (group?.flow && !flows.isWhole(group.block, true)) return false;
  const nodes = group?.nodes ?? ("node" in binding ? [binding] : []);
  if (nodes.some(entry => !entry.node.isConnected || textContainer(entry.node) !== entry.sourceParent
    || !sameTranslationNodePath(entry.node, entry.sourcePath)
    || translationOwner(entry.sourceParent) !== (entry.sourceOwner ?? null)
    || entry.node.data !== (entry.replaced ? entry.replacementValue ?? "" : entry.sourceValue)
    || !isTextPolicyCurrent(entry))) return false;
  if (group && (!group.block.isConnected || nodes.some(entry => !group.block.contains(entry.node)))) return false;
  if (group?.insertionBefore && !group.block.contains(group.insertionBefore)) return false;
  if (group?.insertionAfter && !group.block.contains(group.insertionAfter)) return false;
  if (protectedBlocksById.get(id)?.tokens.some(token => !isProtectedSourceCurrent(token))) return false;
  const attribute = "name" in binding ? binding : undefined;
  if (attribute && (!attribute.element.isConnected || isTranslationOptedOut(attribute.element)
    || !sameTranslationNodePath(attribute.element, attribute.sourcePath)
    || attribute.element.getAttribute(attribute.name) !== (attribute.translatedValue ?? attribute.sourceValue))) return false;
  const image = "image" in binding ? binding : undefined;
  if (!nodes.length && !attribute && !image) return false;
  return !image || (image.image.isConnected && !isTranslationOptedOut(image.image)
    && !isNonProseElement(image.image) && sameTranslationNodePath(image.image, image.sourcePath)
    && image.image.getAttribute("alt") === image.sourceValue);
}

/** Recognize our completed writes by their current bindings, not by a timer. */
export function isTranslationMutation(record: MutationRecord): boolean {
  if (isTextFlowMutation(record)) return true;
  const tracked = record.target instanceof Text ? trackedByText.get(record.target) : undefined;
  if (tracked?.replaced && tracked.node.data === (tracked.replacementValue ?? "")) return true;
  let element = record.target instanceof Element ? record.target : record.target.parentElement;
  while (element) {
    const entry = inlinePlansByBlock.get(element);
    if (entry && inlinePlans.get(entry.id) === entry.plan && entry.plan.isCurrent()) return true;
    element = element.parentElement;
  }
  return false;
}

function rememberRenderedTranslation(id: string, source: Element, output: HTMLElement | Text): void {
  renderedById.set(id, output);
  outputIds.set(output, id);
  highlightOriginalText(id, output);
  if (paragraphSegmentIds.has(id)) fitParagraphTranslation(id, source, output);
}

function removeRenderedTranslation(id: string): void {
  originalHighlights?.remove(id);
  releaseParagraphLayout(id);
  const rendered = renderedById.get(id);
  // Original Text nodes belong to the page and must keep their identity.
  if (rendered instanceof Element) rendered.remove();
  renderedById.delete(id);
}

function restoreGroupedSource(group: TrackedGroup): void {
  if (!group.sourceHidden) return;
  group.block.classList.remove(REPLACED_SOURCE_CLASS);
  if (!group.sourceHidden.hadClassAttribute && group.block.getAttribute("class") === "") {
    group.block.removeAttribute("class");
  }
  group.sourceHidden = undefined;
}

function restoreReplacedSourcesIn(root: Element): void {
  const all = root === document.documentElement;
  for (const plan of inlinePlans.values()) {
    if (all || plan.block === root || composedContains(root, plan.block)) plan.restore();
  }
  for (const [id, replacement] of stableReplacementsById) {
    if (all || replacement.source === root || composedContains(root, replacement.source)) restoreStableReplacement(id);
  }
  for (const group of trackedGroups) {
    if (group.sourceHidden && (all || group.block === root || composedContains(root, group.block))) {
      restoreGroupedSource(group);
    }
  }
  for (const tracked of trackedImageTexts) {
    if (all || tracked.image === root || composedContains(root, tracked.image)) restoreImageTextSource(tracked);
  }
  for (const tracked of trackedNodes) {
    if (!tracked.replaced) continue;
    if (!all && !composedContains(root, tracked.node)) continue;
    if (tracked.node.data === (tracked.replacementValue ?? "")) tracked.node.data = tracked.sourceValue;
    tracked.replaced = false;
    tracked.replacementValue = undefined;
  }
  for (const { tokens } of protectedBlocksById.values()) {
    for (const token of tokens) {
      if (!all && token.sourceNode !== root && !composedContains(root, token.sourceNode)) continue;
      restoreProtectedSource(token);
    }
  }
}

function isSameTranslation(id: string, translation: string): boolean {
  if (!deferredBlockTexts.has(id) && !sourceTextById.has(id)) return false;
  return normalizeText(readSourceText(id)) === normalizeText(translation);
}

let originalHighlights: OriginalTextHighlights | undefined;

export function setOriginalTextOpacity(opacity: number): void {
  if (opacity === 100) {
    originalHighlights?.clear();
    originalHighlights = undefined;
    return;
  }
  // The stylesheet handles percentage changes. A system theme change can
  // also alter the source colors without changing any page attributes.
  if (originalHighlights) return originalHighlights.refresh();
  if (!globalThis.CSS?.highlights || typeof Highlight === "undefined" || typeof StaticRange === "undefined") return;
  originalHighlights = new OriginalTextHighlights(() => segmentIndex);
  for (const [id, output] of renderedById) highlightOriginalText(id, output);
}

function highlightOriginalText(id: string, output: HTMLElement | Text): void {
  if (!originalHighlights || !(output instanceof HTMLElement) || !output.isConnected || output.dataset.wupageDisplayMode === "replace") return;
  const binding = bindingsById.get(id);
  if (!binding) return;
  const nodes = "nodes" in binding ? binding.nodes : "node" in binding ? [binding] : [];
  for (const { node, sourceValue, mode } of nodes) {
    if (!node.isConnected || node.data !== sourceValue || !NON_BLANK_TEXT.test(sourceValue)) continue;
    if (mode === "code-comment") {
      // A single Text node may also contain unrelated lines of code.
      for (const line of sourceValue.matchAll(/[^\r\n]+/gu)) {
        if (readCommentText(line[0])) originalHighlights.add(id, node, line.index, line.index + line[0].length);
      }
    } else originalHighlights.add(id, node);
  }
}

function createBlockSegment(id: string, block: Element, accepted: Set<Text>, readable?: ReadableBlock): TextSegment {
  if (readable) {
    if (readable.tokens.length) protectedBlocksById.set(id, readable);
    return { id, text: readable.text, element: block };
  }
  // Multi-node blocks were accepted during scanning. Resolve their text lazily
  // through the current binding so discarded segments skip the expensive clone.
  deferredBlockTexts.set(id, { block, accepted });
  return { id, element: block, get text() { return resolveDeferredBlockText(id); } };
}
