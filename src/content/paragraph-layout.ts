import { renderedParent } from "./dom-roots";

const EXPANDED = "data-wupage-paragraph-expanded";
const CONTROLS = "a[href],nav,pre,code,button,label,summary,input,textarea,select,[contenteditable]:not([contenteditable='false']),[slot],"
  + "[role='navigation'],[role='button'],[role='link'],[role='tab'],[role='option'],[role^='menuitem']";
const CELLS = "td,th,[role='cell'],[role='gridcell'],[role='columnheader'],[role='rowheader']";
const PROSE_BOX = /^(?:block|flow-root|list-item|inline-block|-webkit-box)$/u;

interface ParagraphLayout {
  source: Element;
  output: Element | Text;
  observed: Element[];
  expanded: Set<HTMLElement>;
}

const layouts = new Map<string, ParagraphLayout>();
const expansionCount = new WeakMap<HTMLElement, number>();
let observer: ResizeObserver | undefined;

function fit({ source, output, expanded }: ParagraphLayout): void {
  if (!output.isConnected || !source.isConnected) return;
  const content = output instanceof Element ? output : source;
  const range = content.ownerDocument.createRange();
  if (typeof range.getBoundingClientRect !== "function") return;
  range.selectNodeContents(content);

  for (let box: Element | null = output instanceof Element ? output : renderedParent(output);
    box instanceof HTMLElement && box !== document.body && box !== document.documentElement; box = renderedParent(box)) {
    if (box.matches(`${CONTROLS},${CELLS}`)) break;
    const style = getComputedStyle(box);
    // A reader can scroll these surfaces. Positioned boxes cannot push the
    // following page content down when they get taller.
    if (/^(?:auto|scroll)$/u.test(style.overflowY) || /^(?:absolute|fixed)$/u.test(style.position)) break;
    const canGrow = PROSE_BOX.test(style.display) || box.classList.contains("wupage-stable-replacement")
      || (style.display === "flex" && style.flexDirection === "column");
    if (!canGrow || expanded.has(box) || style.writingMode.startsWith("vertical")) continue;
    const count = expansionCount.get(box) ?? 0;
    if (!count) {
      if (box.scrollHeight <= box.clientHeight + 1) continue;
      const bounds = box.getBoundingClientRect();
      const scale = box.offsetHeight ? bounds.height / box.offsetHeight : 1;
      const bottom = bounds.top + (box.clientTop + box.clientHeight) * scale;
      const clamped = Number.parseInt(style.getPropertyValue("-webkit-line-clamp"), 10) > 0;
      if (!clamped && range.getBoundingClientRect().bottom <= bottom + 1) continue;
      box.setAttribute(EXPANDED, "");
    }
    expanded.add(box);
    expansionCount.set(box, count + 1);
  }
}

export function fitParagraphTranslation(id: string, source: Element, output: Element | Text): void {
  if (source.closest(CONTROLS) || (output instanceof Element && output.getAttribute("data-wupage-mode") === "code-comment")) return;
  const observed = [source];
  if (output instanceof Element && output !== source) observed.push(output);
  const layout = { source, output, observed, expanded: new Set<HTMLElement>() };
  layouts.set(id, layout);
  fit(layout);
  if (typeof ResizeObserver === "undefined") return;
  observer ??= new ResizeObserver(() => {
    for (const [id, entry] of layouts) {
      if (!entry.output.isConnected || !entry.source.isConnected) releaseParagraphLayout(id);
      else fit(entry);
    }
  });
  for (const element of observed) observer.observe(element);
}

export function releaseParagraphLayout(id: string): void {
  const layout = layouts.get(id);
  if (!layout) return;
  layouts.delete(id);
  for (const box of layout.expanded) {
    const remaining = (expansionCount.get(box) ?? 1) - 1;
    if (remaining) expansionCount.set(box, remaining);
    else {
      expansionCount.delete(box);
      box.removeAttribute(EXPANDED);
    }
  }
  for (const element of layout.observed) {
    if (![...layouts.values()].some(entry => entry.observed.includes(element))) observer?.unobserve(element);
  }
  if (!layouts.size) {
    observer?.disconnect();
    observer = undefined;
  }
}
