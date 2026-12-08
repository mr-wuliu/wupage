/** Implicit-root intersection observes clipping through nested browsing contexts. */
import { frameIsRendered } from "./frame-visibility";
import { composedParent } from "./dom-roots";
import { ListViewport } from "./list-viewport";
import type { TextSegment } from "./text-segments";

export function segmentViewportRect(segment: TextSegment): DOMRect | undefined {
  const { element, anchor } = segment;
  if (!element.isConnected) return;
  const rect = element.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) return rect;
  // display:contents has no box even when its text is painted. Measure the
  // source range instead of using the geometry of an unrelated large ancestor.
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(anchor ?? element);
  const bounds = range.getBoundingClientRect?.();
  return bounds && bounds.width > 0 && bounds.height > 0 ? bounds : undefined;
}

const viewportMargin = () => Math.max(240, window.innerHeight * 0.75);

function localPriority(segment: TextSegment): number | null {
  const rect = segmentViewportRect(segment);
  if (!rect) return null;
  const height = Math.max(1, window.innerHeight), margin = viewportMargin();
  if (rect.bottom < -margin || rect.top > height + margin) return null;
  if (rect.bottom >= 0 && rect.top <= height) return Math.max(0, rect.top);
  return height + (rect.bottom < 0 ? -rect.bottom : rect.top - height);
}

export class DocumentViewport {
  private observer?: IntersectionObserver;
  private visible = new Map<Element, DOMRectReadOnly>();
  private targets = new Map<Element, Element>();
  private members = new Map<Element, Set<Element>>();
  private ids = new Map<Element, Set<string>>();
  private readonly nested = window !== window.top;
  private readonly observed = new Set<Element>();
  private readonly lists = new ListViewport(target => this.observeTarget(target), target => this.unobserveTarget(target));
  private order: Element[] = [];
  private positions = new Map<Element, number>();
  private orderChanged = true;
  readonly ready: Promise<void>;
  private resolveReady = () => {};
  private readyTimer?: ReturnType<typeof setTimeout>;
  get deferred(): boolean { return Boolean(this.observer); }
  get hasLargeList(): boolean { return this.lists.hasRows; }
  constructor(private changed: () => void) {
    this.ready = Promise.resolve();
    if (typeof IntersectionObserver !== "undefined") {
      this.ready = new Promise(resolve => { this.resolveReady = resolve; });
      this.observeViewport();
    }
  }
  private observeViewport(): void {
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!this.observed.has(entry.target)) continue;
        if (entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0) {
          this.visible.set(entry.target, entry.intersectionRect);
        } else this.visible.delete(entry.target);
      }
      clearTimeout(this.readyTimer);
      this.resolveReady();
      this.changed();
    }, { threshold: 0, rootMargin: this.nested ? "0px" : `${viewportMargin()}px 0px` });
  }
  add(segment: TextSegment): void {
    if (!this.observer) return;
    const { element, id } = segment;
    const ids = this.ids.get(element);
    if (ids) { ids.add(id); return; }
    this.ids.set(element, new Set([id]));
    this.orderChanged = true;
    this.refresh(element);
    if (!this.readyTimer) this.readyTimer = setTimeout(this.resolveReady, 250);
  }
  refresh(element: Element, layoutChanged = false): void {
    if (!this.observer || !this.ids.has(element)) return;
    let target: Element = element;
    while (getComputedStyle(target).display === "contents") {
      const parent = composedParent(target);
      if (!parent) break;
      target = parent;
    }
    if (this.targets.get(element) === target) {
      if (layoutChanged && !this.nested) {
        this.lists.remove(target);
        if (this.lists.add(target)) this.unobserveTarget(target);
        else this.observeTarget(target);
      }
      return;
    }
    this.removeTarget(element);
    this.targets.set(element, target);
    let members = this.members.get(target);
    if (!members) {
      this.members.set(target, members = new Set());
      if (this.nested || !this.lists.add(target)) this.observeTarget(target);
    }
    members.add(element);
  }
  remove({ id, element }: TextSegment): void {
    const ids = this.ids.get(element);
    if (!ids?.delete(id) || ids.size) return;
    this.ids.delete(element);
    this.orderChanged = true;
    this.removeTarget(element);
  }
  private removeTarget(element: Element): void {
    const target = this.targets.get(element);
    if (!target) return;
    this.targets.delete(element);
    const members = this.members.get(target);
    members?.delete(element);
    if (!members?.size) {
      this.members.delete(target);
      this.lists.remove(target);
      this.unobserveTarget(target);
    }
  }
  resize(): void {
    if (!this.observer || this.nested) return;
    this.observer.disconnect();
    this.visible.clear();
    this.observeViewport();
    for (const target of this.observed) this.observer!.observe(target);
    this.lists.schedule();
  }
  invalidateStyles(): void { this.lists.invalidateStyles(); }
  viewportChanged(): void { this.lists.schedule(); }
  private observeTarget(target: Element): void {
    if (this.observed.has(target)) return;
    this.observed.add(target);
    this.observer?.observe(target);
  }
  private unobserveTarget(target: Element): void {
    if (!this.observed.delete(target)) return;
    this.visible.delete(target);
    this.observer?.unobserve(target);
  }
  candidateIds(fallback: Iterable<string>): Iterable<string> {
    if (!this.observer) return fallback;
    if (this.nested && this.orderChanged) {
      this.order = [...this.ids.keys()];
      this.positions = new Map(this.order.map((element, i) => [element, i]));
      this.orderChanged = false;
    }
    const result = new Set<string>();
    const include = (element?: Element) => {
      if (element) for (const id of this.ids.get(element) ?? []) result.add(id);
    };
    for (const target of this.visible.keys()) for (const element of this.members.get(target) ?? []) {
      include(element);
      if (!this.nested) continue;
      const i = this.positions.get(element)!;
      include(this.order[i - 1]);
      include(this.order[i + 1]);
    }
    return result;
  }
  priority(segment: TextSegment): number | null {
    if (!frameIsRendered()) return null;
    if (!this.observer) return localPriority(segment);
    const { element } = segment;
    const target = this.targets.get(element);
    if (target && target !== element) {
      const visible = this.visible.get(target);
      if (!visible) return null;
      const rect = segmentViewportRect(segment);
      return rect && rect.left < visible.right && rect.right > visible.left
        && rect.top < visible.bottom && rect.bottom > visible.top ? Math.max(0, rect.top) : null;
    }
    if (!this.nested) return this.visible.has(element) ? localPriority(segment) : null;
    if (this.visible.has(element)) return Math.max(0, element.getBoundingClientRect().top);
    // Cross-origin rootMargin is restricted. Prefetch only immediate reading
    // neighbours of an actually intersecting paragraph, never an entire iframe.
    const index = this.positions.get(element) ?? -1;
    const rect = element.getBoundingClientRect();
    const margin = Math.max(240, Math.min(window.innerHeight, 960) * 0.75);
    const neighbour = [this.order[index - 1], this.order[index + 1]].find(candidate => {
      if (!this.visible.has(candidate)) return false;
      const visibleRect = candidate.getBoundingClientRect();
      return rect.top - visibleRect.bottom <= margin && visibleRect.top - rect.bottom <= margin;
    });
    return neighbour ? 100000 + index : null;
  }
  disconnect(): void {
    clearTimeout(this.readyTimer); this.resolveReady(); this.observer?.disconnect();
    this.members.clear(); this.ids.clear(); this.visible.clear(); this.targets.clear(); this.positions.clear(); this.order = [];
    this.lists.disconnect();
    this.observed.clear();
  }
}
