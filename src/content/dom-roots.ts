import { hasExtensionContext } from "../shared/extension-context";

export const EXTENSION_UI_SELECTOR = [
  "[data-wupage-video]",
  "[data-wupage-video-toolbar]",
  "[data-wupage-video-native]",
  "#wupage-video-panel",
  "#wupage-video-overlay",
  "#wupage-selection-tools",
  "#wupage-input-translation",
  "#wupage-floating-hitbox",
  "#wupage-floating-menu",
  "#wupage-debug-panel",
  "#wupage-paragraph-highlight",
  "#wupage-image-tools",
  "#wupage-image-context-notice",
  "#wupage-shortcut-notice",
  "#wupage-touch-hint",
  "#wupage-touch-paragraph"
].join(",");

export function isExtensionUi(element: Element): boolean {
  for (let current: Element | null = element; current;) {
    if (current.closest(EXTENSION_UI_SELECTOR)) return true;
    const root = current.getRootNode();
    current = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

// Keep each component's DOM intact. Collection crosses roots; grouping and
// insertion stay inside the original tree so slots and event handlers survive.
const roots = new Set<ShadowRoot>();
const listeners = new Set<(root: ShadowRoot) => void>();

// Edge can log every chrome.dom call to disk. Layout, slot projection and
// binding validation walk the same ancestors many times per paragraph.
type RootLookup = "scan" | "all" | "frame" | "selection";
interface ShadowProbes {
  closedRoots: WeakMap<HTMLElement, ShadowRoot>;
  missingRoots: WeakMap<HTMLElement, { defined: boolean; hinted: boolean; lookup: RootLookup }>;
}
// The early frame bridge and the translator are separate bundles in the same
// isolated world. Share their discoveries for this document.
const scope = globalThis as typeof globalThis & { __wupageShadowProbes?: ShadowProbes };
const probes: ShadowProbes = scope.__wupageShadowProbes ??= {
  closedRoots: new WeakMap(), missingRoots: new WeakMap()
};
const STANDARD_HOSTS = new Set([
  "article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "main", "nav", "p", "section", "span"
]);

/** No extension API calls on the layout path. Open roots may appear at any time. */
export function knownShadowRoot(element: Element): ShadowRoot | null {
  const open = element.shadowRoot;
  if (open) return open;
  if (!(element instanceof HTMLElement)) return null;
  return (element as Element & { openOrClosedShadowRoot?: ShadowRoot }).openOrClosedShadowRoot
    ?? probes.closedRoots.get(element) ?? null;
}

// A closed root can be attached without any light-DOM or size change. Keep
// misses for incremental work only. A new translation always gets a fresh pass.
export function resetShadowRootMisses(): void {
  probes.missingRoots = new WeakMap();
}

export function forgetShadowRootMiss(element: Element): void {
  if (element instanceof HTMLElement) probes.missingRoots.delete(element);
}

function hasShadowHint(element: HTMLElement): boolean {
  if (element.hasAttribute("is") || element.hasAttribute("exportparts")) return true;
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    if (child.hasAttribute("slot")) return true;
  }
  return false;
}

export function componentShadowRoot(element: Element, lookup: RootLookup = "scan"): ShadowRoot | null {
  const root = knownShadowRoot(element);
  if (root || !(element instanceof HTMLElement)) return root;
  const custom = element.localName.includes("-");
  if (!custom && !STANDARD_HOSTS.has(element.localName)) return null;
  const targeted = lookup === "selection" || lookup === "all";
  const hinted = hasShadowHint(element);
  const mount = !element.hasChildNodes() && (lookup === "frame" || !!element.id);
  if (!custom && !targeted && !hinted && !mount) return null;
  const defined = element.matches(":defined");
  const previous = probes.missingRoots.get(element);
  const focusedRetry = lookup === "selection" && previous?.lookup !== "selection";
  if (previous?.defined === defined && !focusedRetry && (!hinted || previous.hinted)) return null;
  // Chromium can keep exposing chrome.dom to old scripts after a reload.
  if (!hasExtensionContext() || !chrome.dom?.openOrClosedShadowRoot) return null;
  const closed = chrome.dom.openOrClosedShadowRoot(element);
  if (closed) probes.closedRoots.set(element, closed);
  else probes.missingRoots.set(element, { defined, hinted, lookup });
  return closed;
}

export function projectedSlot(node: Text | Element): HTMLSlotElement | null {
  if (node.assignedSlot) return node.assignedSlot;
  const root = node.parentElement && knownShadowRoot(node.parentElement);
  // assignedSlot deliberately hides slots inside closed roots. Read the
  // actual assignment through the extension's root instead.
  return root ? [...root.querySelectorAll("slot")].find(slot => slot.assignedNodes().includes(node)) ?? null : null;
}

export function translationNodePath(node: Node): Node[] {
  const path: Node[] = [];
  const seen = new Set<Node>();
  let current: Node | null = node;
  while (current && !seen.has(current)) {
    path.push(current);
    seen.add(current);
    current = (current instanceof Text || current instanceof Element ? projectedSlot(current) : null)
      ?? (current instanceof ShadowRoot ? current.host : current.parentNode);
  }
  return path;
}

export function sameTranslationNodePath(node: Node, expected: Node[]): boolean {
  const actual = translationNodePath(node);
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

export function composedParent(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** Layout follows slot assignment, while content ownership follows the DOM. */
export function renderedParent(node: Element | Text): Element | null {
  return projectedSlot(node) ?? node.parentElement
    ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
}

export function renderedContains(container: Element, node: Element): boolean {
  for (let current: Element | null = node; current; current = renderedParent(current)) {
    if (current === container) return true;
  }
  return false;
}

export function isTopLayer(element: Element): boolean {
  const root = element.getRootNode() as Document | ShadowRoot;
  if (root.fullscreenElement === element) return true;
  // Test separately so an unsupported selector cannot hide another state.
  try { if (element.localName === "dialog" && element.matches(":modal")) return true; } catch { /* Older DOM implementations. */ }
  try { if (element.hasAttribute("popover") && element.matches(":popover-open")) return true; } catch { /* Older DOM implementations. */ }
  return false;
}

/** A bare text node in a shadow tree is laid out by its host. */
export function textContainer(node: Text): Element | null {
  return node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
}

export function composedContains(container: Node, node: Node): boolean {
  if (container.contains(node)) return true;
  let root = node.getRootNode();
  while (root instanceof ShadowRoot) {
    if (container.contains(root.host)) return true;
    root = root.host.getRootNode();
  }
  return false;
}

/** Discover only the supplied subtree; callers budget large scans in chunks. */
export function discoverShadowRoots(element: Element | ShadowRoot, subtree = true, lookup: "scan" | "all" = "scan"): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  const visit = (candidate: Element) => {
    if (lookup === "all" && isExtensionUi(candidate)) return;
    const root = componentShadowRoot(candidate, lookup);
    if (!root || (lookup !== "all" && isExtensionUi(candidate))) return;
    found.push(root);
    if (!roots.has(root)) {
      roots.add(root);
      listeners.forEach(listener => listener(root));
    }
  };
  if (element instanceof Element) visit(element);
  if (!subtree) return found;
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) visit(walker.currentNode as Element);
  return found;
}

export function translationRoots(): Array<Document | ShadowRoot> {
  for (const root of roots) if (!root.host.isConnected) roots.delete(root);
  return [document, ...roots];
}

export function onTranslationRoot(listener: (root: ShadowRoot) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function queryTranslationElements<T extends Element = Element>(selector: string): T[] {
  return translationRoots().flatMap(root => Array.from(root.querySelectorAll<T>(selector)));
}

export function mutationElement(node: Node): Element | null {
  return node instanceof Element ? node : node instanceof ShadowRoot ? node.host
    : node instanceof Text ? textContainer(node) : node.parentElement;
}
