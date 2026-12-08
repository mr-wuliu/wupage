// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { DocumentViewport } from "../src/content/document-viewport";
import { ListViewport } from "../src/content/list-viewport";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("moves the observation window on a distant scroll and leaves out-of-flow content to the native observer", () => {
  document.body.innerHTML = "<main>" + "<article><span>Comment</span></article>".repeat(240) + "</main>";
  const labels = [...document.querySelectorAll("span")];
  const rows = new Map(labels.map((label, i) => [label.parentElement!, i]));
  let offset = 0;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return DOMRect.fromRect({ y: (rows.get(this.closest("article")!) ?? 0) * 64 - offset, width: 300, height: 40 });
  });
  vi.spyOn(window, "getComputedStyle").mockImplementation(el => ({
    display: el.localName === "span" ? "inline" : "block", position: el === labels[200] ? "fixed" : "static",
    cssFloat: "none", transform: "none", translate: "none", rotate: "none", scale: "none", order: "0",
    writingMode: "horizontal-tb", columnWidth: "auto", columnCount: "auto"
  }) as CSSStyleDeclaration);
  let frame!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; return 1; });
  const observed = new Set<Element>();
  const list = new ListViewport(el => observed.add(el), el => observed.delete(el));
  try {
    for (const label of labels) expect(list.add(label)).toBe(label !== labels[200]);
    frame(0);
    expect(observed.has(labels[0])).toBe(true);
    expect(observed.has(labels[160])).toBe(false);
    expect(observed.size).toBeLessThan(80);
    offset = 160 * 64;
    list.schedule();
    frame(16);
    expect(observed.has(labels[0])).toBe(false);
    expect(observed.has(labels[160])).toBe(true);
    list.remove(labels[160]);
    expect(observed.has(labels[160])).toBe(false);
  } finally { list.disconnect(); }
});

it("shares an intersection target and updates membership when a source gains its own box", async () => {
  let report!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  const observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    observe = observe; unobserve = unobserve; disconnect = disconnect;
    constructor(callback: typeof report) { report = callback; }
  });
  document.body.innerHTML = '<p><span style="display:contents">First</span><span style="display:contents">Second</span></p><p>Far away</p>';
  const [first, second] = document.querySelectorAll("span");
  const group = first.parentElement!;
  const [a, b, far] = [first, second, document.body.lastElementChild!].map((element, i) => ({ element, id: String(i), text: element.textContent! }));
  const viewport = new DocumentViewport(vi.fn());
  try {
    for (const s of [a, b, far]) viewport.add(s);
    expect(observe.mock.calls.map(([element]) => element)).toEqual([group, far.element]);
    report([{ target: group, isIntersecting: true, intersectionRect: DOMRect.fromRect({ width: 50, height: 30 }) }]);
    await viewport.ready;
    expect([...viewport.candidateIds([far.id])]).toEqual([a.id, b.id]);
    first.style.display = "block";
    viewport.refresh(first);
    expect([...viewport.candidateIds([])]).toEqual([b.id]);
    expect(observe).toHaveBeenCalledWith(first);
    viewport.remove(b);
    expect(unobserve).toHaveBeenCalledWith(group);
    expect([...viewport.candidateIds([])]).toEqual([]);
  } finally { viewport.disconnect(); }
});
