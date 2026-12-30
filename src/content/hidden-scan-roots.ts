import { clearTextFlowSources } from "./text-flow-sources";
import { clearLegacyScientificParagraphs } from "./legacy-scientific";
import { composedContains, composedParent } from "./dom-roots";

/**
 * The elements that held text a full scan rejected only because it was not
 * rendered at that moment. Scrolling can reveal such text without any DOM
 * mutation, so these are the subtrees a viewport change has to revisit instead
 * of walking the whole document again. Candidates stay queued until they scan
 * successfully: a single rescan cannot prove that text which is still covered
 * now will stay covered, and the next scroll may uncover it.
 */
const hiddenScanRoots = new Set<Element>();
const occluders = new Set<Element>();
let untrackedOccluders = false;
/**
 * One scroll can uncover hundreds of subtrees, and rescanning every one of them
 * on the same event made a scroll cost as much as a full scan. A viewport event
 * takes a bounded batch instead; the queue keeps the rest for later events, in
 * insertion order, so no candidate waits forever.
 */
const HIDDEN_SCAN_ROOT_BATCH = 400;
/**
 * Pages that keep thousands of subtrees unrendered would otherwise grow the
 * queue without bound. Past this budget the overflow collapses into the smallest
 * ancestor that covers it, so that text stays reachable from a later scroll
 * instead of being dropped until the next whole-document scan notices it.
 */
const HIDDEN_SCAN_ROOT_BUDGET = 4096;
let hiddenScanOverflowRoot: Element | null = null;
// Re-queued hidden roots must not postpone overflow beyond the current round.
let hiddenScanRootsBeforeOverflow = 0;

export function noteHiddenScanCandidate(element: Element | null): void {
  if (!element || hiddenScanRoots.has(element) || (hiddenScanOverflowRoot && composedContains(hiddenScanOverflowRoot, element))) return;
  // Disconnected candidates are removed when taking a snapshot. Walking the
  // entire queue for every overflowing text node makes collection quadratic.
  if (hiddenScanRoots.size < HIDDEN_SCAN_ROOT_BUDGET) {
    hiddenScanRoots.add(element);
    return;
  }
  if (!hiddenScanOverflowRoot) hiddenScanRootsBeforeOverflow = hiddenScanRoots.size;
  hiddenScanOverflowRoot = commonHiddenScanAncestor(hiddenScanOverflowRoot, element);
}

function commonHiddenScanAncestor(current: Element | null, element: Element): Element {
  if (!current || !current.isConnected) return element;
  for (let ancestor: Element | null = element; ancestor; ancestor = composedParent(ancestor)) {
    if (composedContains(ancestor, current)) return ancestor;
  }
  return element;
}

export function clearHiddenScanCandidates(): void {
  hiddenScanRoots.clear();
  occluders.clear();
  untrackedOccluders = false;
  hiddenScanOverflowRoot = null;
  hiddenScanRootsBeforeOverflow = 0;
}

export function noteOccluders(blockers: Set<Element>): void {
  for (const blocker of blockers) {
    if (occluders.size < HIDDEN_SCAN_ROOT_BUDGET || occluders.has(blocker)) occluders.add(blocker);
    else untrackedOccluders = true;
  }
}

/** An overlay may be removed from a different subtree than the text it hid. */
export function takeUncoveredScanRoots(changed: Element[]): Element[] {
  if (!changed.length || (!occluders.size && !untrackedOccluders)) return [];
  let changedOcclusion = untrackedOccluders;
  untrackedOccluders = false;
  for (const blocker of occluders) {
    if (blocker.isConnected && !changed.some(root => composedContains(root, blocker))) continue;
    occluders.delete(blocker);
    changedOcclusion = true;
  }
  return changedOcclusion ? takeHiddenScanRoots(Number.POSITIVE_INFINITY) : [];
}

/**
 * Hands the next batch of pending candidates to a viewport-driven rescan. Taken
 * candidates leave the queue and the rescan re-adds the ones that are still
 * hidden, so repeated scrolls keep retrying exactly those subtrees instead of
 * the whole document while the queue still advances towards the rest.
 */
export function takeHiddenScanRoots(limit = HIDDEN_SCAN_ROOT_BATCH): Element[] {
  if (limit <= 0) return [];
  const roots: Element[] = [];
  for (const element of hiddenScanRoots) {
    if (roots.length >= limit || (hiddenScanOverflowRoot && hiddenScanRootsBeforeOverflow === 0)) break;
    hiddenScanRoots.delete(element);
    hiddenScanRootsBeforeOverflow = Math.max(0, hiddenScanRootsBeforeOverflow - 1);
    if (element.isConnected) roots.push(element);
  }
  // A hidden root gets re-queued after its retry, so the queue may never empty.
  // Give overflow a turn after the roots that were ahead of it have had theirs,
  // keeping it within the batch limit even when the round ends on a full batch.
  if (hiddenScanOverflowRoot && (!hiddenScanRootsBeforeOverflow || !hiddenScanRoots.size) && roots.length < limit) {
    const overflow = hiddenScanOverflowRoot;
    hiddenScanOverflowRoot = null;
    hiddenScanRootsBeforeOverflow = 0;
    if (overflow.isConnected) roots.push(overflow);
  }
  return roots;
}

export function releaseDetachedScanRoots(): void {
  for (const root of hiddenScanRoots) if (!root.isConnected) hiddenScanRoots.delete(root);
  for (const root of occluders) if (!root.isConnected) occluders.delete(root);
  if (hiddenScanOverflowRoot && !hiddenScanOverflowRoot.isConnected) hiddenScanOverflowRoot = null;
  clearTextFlowSources(true);
  clearLegacyScientificParagraphs(true);
}
