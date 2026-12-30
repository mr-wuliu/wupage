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
const closedRoots = new WeakMap<HTMLElement, ShadowRoot>();
let missingRoots = new WeakMap<HTMLElement, boolean>();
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
    ?? closedRoots.get(element) ?? null;
}

export function resetShadowRootMisses(): void {
  // A previously sampled host may have attached a closed root before the
  // user started translation. Positive results stay valid for the host's life.
  missingRoots = new WeakMap();
}

type RootLookup = "scan" | "frame" | "selection";

function mayHostClosedRoot(element: HTMLElement, lookup: RootLookup): boolean {
  if (element.localName.includes("-")) return true;
  if (!STANDARD_HOSTS.has(element.localName)) return false;
  // A focus or selection boundary is already a narrow, user-directed lookup.
  // During a scan skip anonymous empty divs/spans churned by dynamic pages.
  if (lookup === "selection" || element.hasAttribute("is") || element.hasAttribute("exportparts")) return true;
  if (!element.hasChildNodes()) return lookup === "frame" || !!element.id;
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    if (child.hasAttribute("slot")) return true;
  }
  return false;
}

export function componentShadowRoot(element: Element, lookup: RootLookup = "scan"): ShadowRoot | null {
  const root = knownShadowRoot(element);
  if (root || !(element instanceof HTMLElement) || !mayHostClosedRoot(element, lookup)) return root;
  // Retry a miss when a custom element upgrades and runs its constructor.
  const defined = element.matches(":defined");
  if (missingRoots.get(element) === defined) return null;
  // Chromium can keep exposing chrome.dom to old scripts after a reload.
  if (!hasExtensionContext() || !chrome.dom?.openOrClosedShadowRoot) return null;
  const closed = chrome.dom.openOrClosedShadowRoot(element);
  if (closed) closedRoots.set(element, closed);
  else missingRoots.set(element, defined);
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
export function discoverShadowRoots(element: Element | ShadowRoot, subtree = true): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  const visit = (candidate: Element) => {
    const root = componentShadowRoot(candidate);
    if (!root || isExtensionUi(candidate)) return;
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
