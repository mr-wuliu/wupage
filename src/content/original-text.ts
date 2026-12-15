import { renderedParent } from "./dom-roots";
import type { SegmentIndex } from "./segment-index";

interface ColorGroup {
  name: string;
  highlight: Highlight;
  rule: CSSRule;
}

interface OriginalRange {
  range: StaticRange;
  element: Element;
  color: string;
}

// A translation often shares a parent with its source. Highlighting the source
// ranges leaves the site's nodes, inline styles and the translation untouched.
export class OriginalTextHighlights {
  private readonly segments = new Map<string, OriginalRange[]>();
  private readonly colors = new Map<string, ColorGroup>();
  private readonly sheet = new CSSStyleSheet();
  private readonly roots = new Set<Document | ShadowRoot>();
  private nextColor = 0;
  private readonly changed = new Set<string>();
  private timer?: number;
  private readonly observer = new MutationObserver(records => {
    const index = this.index();
    for (const { target } of records) {
      if (!(target instanceof Element) || target.closest(".wupage-translation,[id^='wupage-']")) continue;
      index.collectSubtree(target, this.changed);
      index.collectOwners(target, this.changed);
    }
    if (this.changed.size) this.scheduleRefresh();
  });

  constructor(private readonly index: () => SegmentIndex) {}

  add(id: string, node: Text, startOffset = 0, endOffset = node.length): void {
    const element = renderedParent(node);
    if (!element) return;
    const root = node.getRootNode() as Document | ShadowRoot;
    if (!this.roots.has(root)) {
      if (!this.roots.size) window.addEventListener("resize", this.refresh);
      this.roots.add(root);
      root.adoptedStyleSheets = [...(root.adoptedStyleSheets ?? []), this.sheet];
      this.observer.observe(root, { subtree: true, attributes: true,
        attributeFilter: ["class", "style", "data-theme", "data-color-mode", "data-dark-theme", "data-light-theme"] });
    }
    const range = new StaticRange({ startContainer: node, startOffset, endContainer: node, endOffset });
    const color = getComputedStyle(element).color;
    this.group(color).highlight.add(range);
    const entries = this.segments.get(id) ?? [];
    entries.push({ range, element, color });
    this.segments.set(id, entries);
  }

  remove(id: string): void {
    const entries = this.segments.get(id);
    if (!entries) return;
    for (const entry of entries) this.release(entry);
    this.segments.delete(id);
    if (!this.segments.size) this.clear();
  }

  clear(): void {
    this.observer.disconnect();
    window.removeEventListener("resize", this.refresh);
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.changed.clear();
    for (const root of this.roots) root.adoptedStyleSheets = root.adoptedStyleSheets.filter(sheet => sheet !== this.sheet);
    this.roots.clear();
    for (const group of this.colors.values()) this.unregister(group);
    this.sheet.replaceSync("");
    this.colors.clear();
    this.segments.clear();
  }

  private group(color: string): ColorGroup {
    const existing = this.colors.get(color);
    if (existing) return existing;
    // currentColor in ::highlight can inherit the parent highlight's already
    // faded color. Mix each actual foreground with transparent exactly once.
    let name: string;
    do { name = `wupage-original-${this.nextColor++}`; } while (CSS.highlights.has(name));
    const index = this.sheet.insertRule(`::highlight(${name}) { color: color-mix(in srgb, ${color} var(--wp-original-text-opacity, 100%), transparent); }`);
    const highlight = new Highlight();
    highlight.priority = -1;
    CSS.highlights.set(name, highlight);
    const group = { name, highlight, rule: this.sheet.cssRules[index] };
    this.colors.set(color, group);
    return group;
  }

  private release({ color, range }: OriginalRange): void {
    const group = this.colors.get(color)!;
    group.highlight.delete(range);
    if (group.highlight.size) return;
    this.unregister(group);
    this.colors.delete(color);
    const index = [...this.sheet.cssRules].indexOf(group.rule);
    if (index >= 0) this.sheet.deleteRule(index);
  }

  private unregister({ name, highlight }: ColorGroup): void {
    if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
  }

  refresh = (): void => {
    for (const id of this.segments.keys()) this.changed.add(id);
    if (this.changed.size) this.scheduleRefresh();
  };

  private scheduleRefresh(): void {
    this.timer ??= window.setTimeout(() => {
      this.timer = undefined;
      for (const id of this.changed) {
        for (const entry of this.segments.get(id) ?? []) {
          const color = getComputedStyle(entry.element).color;
          if (color === entry.color) continue;
          this.release(entry);
          entry.color = color;
          this.group(color).highlight.add(entry.range);
        }
      }
      this.changed.clear();
    }, 50);
  }
}
