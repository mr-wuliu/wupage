// Observing every label of a long list makes the browser recompute thousands
// of native intersections during paint and hit testing. In a vertical flow,
// the boxes of its first and last rows bound a group of rows. Read those
// endpoints and reserve native clipping/visibility observation for nearby rows.
const MIN_LIST_ROWS = 96;
const ROWS_PER_GROUP = 48;

interface RowGroup {
  parent: Element;
  rows: Map<Element, Set<Element>>;
  first: Element;
  last: Element;
  orderChanged: boolean;
}

export class ListViewport {
  private readonly groups = new Set<RowGroup>();
  private rowGroup = new WeakMap<Element, RowGroup>();
  private tail = new WeakMap<Element, RowGroup>();
  private readonly groupCounts = new Map<Element, number>();
  private resize?: ResizeObserver;
  private readonly targetRows = new Map<Element, Element>();
  private active = new Set<Element>();
  private frame?: number;
  private lists = new WeakMap<Element, boolean>();
  private normalFlow = new WeakMap<Element, boolean>();

  constructor(private observe: (element: Element) => void, private unobserve: (element: Element) => void) {}

  get hasRows(): boolean { return this.groups.size > 0; }

  add(target: Element): boolean {
    const row = this.findRow(target);
    if (!row) return false;
    const parent = row.parentElement!;
    let group = this.rowGroup.get(row);
    if (!group) {
      const adjacent = row.previousElementSibling && this.rowGroup.get(row.previousElementSibling);
      group = adjacent?.parent === parent && adjacent.rows.size < ROWS_PER_GROUP ? adjacent : this.tail.get(parent);
      if (!group || group.rows.size >= ROWS_PER_GROUP) {
        group = { parent, rows: new Map(), first: row, last: row, orderChanged: false };
        this.groups.add(group);
        this.tail.set(parent, group);
        const count = this.groupCounts.get(parent) ?? 0;
        this.groupCounts.set(parent, count + 1);
        if (!count && typeof ResizeObserver !== "undefined") {
          this.resize ??= new ResizeObserver(() => this.schedule());
          this.resize.observe(parent);
        }
      }
      group.rows.set(row, new Set());
      this.rowGroup.set(row, group);
      if (group.first.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING) group.first = row;
      if (group.last.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) group.last = row;
    }
    group.rows.get(row)!.add(target);
    this.targetRows.set(target, row);
    this.schedule();
    return true;
  }

  remove(target: Element): void {
    const row = this.targetRows.get(target);
    if (!row) return;
    this.targetRows.delete(target);
    if (this.active.delete(target)) this.unobserve(target);
    const group = this.rowGroup.get(row)!;
    const targets = group.rows.get(row)!;
    targets.delete(target);
    if (targets.size) {
      // A site can move an intact row among its siblings without changing its
      // binding path. Recheck this group's endpoints after reclassification.
      group.orderChanged = true;
      return;
    }
    group.rows.delete(row);
    this.rowGroup.delete(row);
    if (!group.rows.size) {
      this.groups.delete(group);
      if (this.tail.get(group.parent) === group) this.tail.delete(group.parent);
      const remaining = this.groupCounts.get(group.parent)! - 1;
      if (remaining) this.groupCounts.set(group.parent, remaining);
      else { this.groupCounts.delete(group.parent); this.resize?.unobserve(group.parent); }
    } else if (row === group.first || row === group.last) group.orderChanged = true;
  }

  invalidateStyles(): void {
    this.lists = new WeakMap();
    this.normalFlow = new WeakMap();
  }

  schedule(): void {
    if (!this.groups.size || this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.update();
    });
  }

  disconnect(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.groups.clear();
    this.groupCounts.clear();
    this.resize?.disconnect();
    this.rowGroup = new WeakMap();
    this.tail = new WeakMap();
    this.targetRows.clear();
    this.active.clear();
  }

  private findRow(target: Element): Element | undefined {
    if (target.getRootNode() !== document) return;
    for (let row: Element | null = target; row?.parentElement; row = row.parentElement) {
      const parent: Element = row.parentElement;
      if (parent.childElementCount < MIN_LIST_ROWS || !this.isVerticalList(parent)) continue;
      const style = getComputedStyle(row);
      if (!/^(block|flex|grid|flow-root|list-item)$/u.test(style.display)) continue;
      for (let el: Element | null = target; el !== parent; el = el!.parentElement) {
        if (!el || !this.inNormalFlow(el)) return;
      }
      // A fixed-height row can have normally positioned descendants painted
      // outside its box. Leave those targets to native observation.
      if (row !== target) {
        const bounds = row.getBoundingClientRect(), box = target.getBoundingClientRect();
        if (box.height && (box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1)) return;
      }
      return row;
    }
  }

  private isVerticalList(parent: Element): boolean {
    let result = this.lists.get(parent);
    if (result !== undefined) return result;
    const s = getComputedStyle(parent);
    result = (s.display === "block" || s.display === "flow-root" ||
      (s.display === "flex" && s.flexDirection === "column" && s.flexWrap === "nowrap"))
      && s.writingMode === "horizontal-tb" && s.columnWidth === "auto"
      && (s.columnCount === "auto" || s.columnCount === "1") && s.transform === "none";
    this.lists.set(parent, result);
    return result;
  }

  private inNormalFlow(element: Element): boolean {
    let result = this.normalFlow.get(element);
    if (result !== undefined) return result;
    const s = getComputedStyle(element);
    result = (s.position === "static" || (s.position === "relative" && s.top === "auto" && s.bottom === "auto"))
      && s.cssFloat === "none" && s.transform === "none" && s.order === "0"
      && s.translate === "none" && s.rotate === "none" && s.scale === "none"
      && !(parseFloat(s.marginTop) < 0 || parseFloat(s.marginBottom) < 0);
    this.normalFlow.set(element, result);
    return result;
  }

  private update(): void {
    const wanted = new Set<Element>();
    // Activate native observers before a row reaches the normal prefetch margin.
    const buffer = Math.max(600, window.innerHeight * 1.75);
    const top = -buffer, bottom = window.innerHeight + buffer;
    for (const group of this.groups) {
      if (group.orderChanged) {
        group.first = group.last = group.rows.keys().next().value!;
        for (const row of group.rows.keys()) {
          if (group.first.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING) group.first = row;
          if (group.last.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) group.last = row;
        }
        group.orderChanged = false;
      }
      const first = group.first.getBoundingClientRect(), last = group.last.getBoundingClientRect();
      if (first.height && last.height && first.top <= last.top && (last.bottom < top || first.top > bottom)) continue;
      for (const [row, targets] of group.rows) {
        const rect = row.getBoundingClientRect();
        if (rect.height && (rect.bottom < top || rect.top > bottom)) continue;
        for (const target of targets) wanted.add(target);
      }
    }
    for (const target of this.active) if (!wanted.has(target)) this.unobserve(target);
    for (const target of wanted) if (!this.active.has(target)) this.observe(target);
    this.active = wanted;
  }
}
