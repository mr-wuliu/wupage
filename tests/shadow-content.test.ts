// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTranslations,
  collectAdditionalTextSegmentsProgressive,
  collectTextSegmentsProgressive,
  hasPageTranslations,
  hideTranslations,
  invalidateStaleSegments,
  renderTranslations,
  restoreTranslations,
  setTranslationDisplayMode
} from "../src/content/dom";
import { buildTranslationContext } from "../src/content/translation-context";
import { injectContentStyles } from "../src/content/styles";
import { componentShadowRoot, discoverShadowRoots, projectedSlot, translationNodePath, translationRoots } from "../src/content/dom-roots";
import { sampleDocumentText } from "../src/content/frame-sample";
import { layoutDisplay } from "./helpers/layout-display";

beforeEach(() => {
  vi.spyOn(window, "getComputedStyle").mockImplementation(element => ({ display: layoutDisplay(element), visibility: "visible", opacity: "1",
    ...(element.hasAttribute("hidden") ? { display: "none" } : {}) }) as CSSStyleDeclaration);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 600, height: 20, top: 0, right: 600, bottom: 20, left: 0 } as DOMRect);
});
afterEach(() => { clearTranslations(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function mount() {
  document.body.innerHTML = '<main><p>Light DOM prose.</p><article-card></article-card></main>';
  const host = document.querySelector("article-card")!;
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<article><p id="text">Read <code>guide()</code> before continuing.</p><input placeholder="Search documents"><nested-card></nested-card></article>';
  const nested = root.querySelector("nested-card")!.attachShadow({ mode: "open" });
  nested.innerHTML = '<p>Nested component prose.</p><p class="notranslate">Private component text.</p>';
  return { host, root, nested };
}

describe("Chromium shadow-root API traffic", () => {
  it("does not probe Chromium for closed roots while sampling, translating and rechecking ordinary prose", async () => {
    const readRoot = vi.fn(() => null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    document.body.innerHTML = "<main>" + "<div><p><span>Read this paragraph.</span></p></div>".repeat(40) + "</main>";
    expect(sampleDocumentText()).toContain("Read this paragraph.");
    const segments = await collectTextSegmentsProgressive();
    expect(segments).toHaveLength(40);
    renderTranslations(segments.map(({ id }) => ({ id, text: "阅读这一段。" })), "bilingual");
    for (let pass = 0; pass < 5; pass++) expect(invalidateStaleSegments()).toEqual([]);
    expect(readRoot.mock.calls.length).toBe(0);
  });

  it("reuses closed roots and misses during DOM churn and still resolves default slots", () => {
    document.body.innerHTML = '<main><x-card>Label</x-card><x-plain></x-plain><div></div></main>';
    const host = document.querySelector("x-card")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = "<button><slot></slot></button>";
    const plain = document.querySelector("x-plain")!;
    const readRoot = vi.fn((element: Element) => element === host ? root : null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    const list = document.querySelector("div")!;
    for (let pass = 0; pass < 20; pass++) {
      list.innerHTML = "<div><span></span></div>".repeat(50);
      expect(discoverShadowRoots(document.body)).toEqual([root]);
      const label = host.firstChild as Text;
      expect(projectedSlot(label)).toBe(root.querySelector("slot"));
      expect(translationNodePath(label)).toContain(root);
    }
    const opened = plain.attachShadow({ mode: "open" });
    expect(discoverShadowRoots(document.body)).toEqual([root, opened]);
    expect(readRoot.mock.calls).toEqual([[host], [plain]]);
  });

  it("rechecks a custom element when it upgrades and a sampled mount when translation starts", async () => {
    document.body.innerHTML = '<main><late-reader></late-reader><div id="mount"></div></main>';
    const host = document.querySelector("late-reader")!;
    const mount = document.getElementById("mount")!;
    const closed = new WeakMap<Element, ShadowRoot>();
    const readRoot = vi.fn((element: Element) => closed.get(element) ?? null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    sampleDocumentText();
    expect(readRoot.mock.calls).toEqual([[host], [mount]]);
    customElements.define("late-reader", class extends HTMLElement {
      constructor() {
        super();
        closed.set(this, this.attachShadow({ mode: "closed" }));
      }
    });
    expect(discoverShadowRoots(document.body)).toEqual([closed.get(host)]);
    const root = mount.attachShadow({ mode: "closed" });
    root.innerHTML = "<p>Delayed component content.</p>";
    closed.set(mount, root);
    expect((await collectTextSegmentsProgressive()).map(s => s.text)).toContain("Delayed component content.");
    expect(readRoot.mock.calls).toEqual([[host], [mount], [host], [mount]]);
  });

  it("keeps named slots and a targeted frame lookup on ordinary closed hosts", () => {
    document.body.innerHTML = '<div><span slot="label">Label</span></div><div></div>';
    const [card, frameHost] = document.querySelectorAll("div");
    const cardRoot = card.attachShadow({ mode: "closed" });
    cardRoot.innerHTML = '<slot name="label"></slot>';
    const frameRoot = frameHost.attachShadow({ mode: "closed" });
    frameRoot.append(document.createElement("iframe"));
    const readRoot = vi.fn((element: Element) => element === card ? cardRoot : element === frameHost ? frameRoot : null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    expect(discoverShadowRoots(document.body)).toEqual([cardRoot]);
    expect(projectedSlot(card.firstElementChild!)).toBe(cardRoot.querySelector("slot"));
    expect(componentShadowRoot(frameHost, "frame")).toBe(frameRoot);
    expect(discoverShadowRoots(document.body)).toEqual([cardRoot, frameRoot]);
    expect(readRoot.mock.calls).toEqual([[card], [frameHost]]);
  });

  it("finds a closed root added after a full translation even when the host keeps the same dimensions", async () => {
    document.body.innerHTML = '<late-widget style="width:550px;height:60px"></late-widget>';
    const host = document.body.firstElementChild!;
    let root: ShadowRoot | null = null;
    const readRoot = vi.fn(() => root);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    await collectTextSegmentsProgressive();
    for (let pass = 0; pass < 10; pass++) await collectAdditionalTextSegmentsProgressive([document.body]);
    expect(readRoot).toHaveBeenCalledOnce();
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = "<p>Content loaded later.</p>";
    expect((await collectTextSegmentsProgressive()).map(segment => segment.text)).toContain("Content loaded later.");
    expect(componentShadowRoot(host, "selection")).toBe(root);
    await collectTextSegmentsProgressive();
    expect(readRoot).toHaveBeenCalledTimes(2);
  });

  it("discovers real hosts after long runs of misses of one tag, different tags and slotted elements", async () => {
    const closed = new WeakMap<Element, ShadowRoot>();
    const readRoot = vi.fn((element: Element) => closed.get(element) ?? null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    const slotted = '<div><span slot="title"></span></div>';
    document.body.innerHTML = "<feed-item></feed-item>".repeat(17)
      + Array.from({ length: 80 }, (_, i) => `<x-row-${i}></x-row-${i}>`).join("")
      + "<article-reader></article-reader>" + slotted.repeat(20);
    const hosts = [document.querySelectorAll("feed-item")[16], document.querySelector("article-reader")!, document.body.lastElementChild!];
    const texts = ["Article in the seventeenth card.", "Article after many tags.", "Article after many slots."];
    hosts.forEach((host, index) => {
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `<p>${texts[index]}</p>`;
      closed.set(host, root);
    });
    expect((await collectTextSegmentsProgressive()).map(segment => segment.text)).toEqual(expect.arrayContaining(texts));
    expect(readRoot).toHaveBeenCalledTimes(118);
  });

  it("shares misses between the frame bridge and incremental lookups, and retries at a selection boundary", async () => {
    vi.resetModules();
    const bridge = await import("../src/content/dom-roots");
    const closed = new WeakMap<Element, ShadowRoot>();
    const readRoot = vi.fn((element: Element) => closed.get(element) ?? null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    document.body.innerHTML = "<feed-item></feed-item>".repeat(2880);
    discoverShadowRoots(document.body);
    for (const element of document.body.children) bridge.componentShadowRoot(element, "frame");
    expect(readRoot).toHaveBeenCalledTimes(2880);
    const host = document.body.lastElementChild!;
    const root = host.attachShadow({ mode: "closed" });
    closed.set(host, root);
    expect(componentShadowRoot(host, "selection")).toBe(root);
    expect(bridge.componentShadowRoot(host, "frame")).toBe(root);
    expect(readRoot).toHaveBeenCalledTimes(2881);
  });

  it("widens only the explicit full scan to unmarked standard hosts and retains discovered roots", async () => {
    document.body.innerHTML = "<div></div>";
    const host = document.body.firstElementChild!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = "<p>Anonymous component content.</p>";
    const readRoot = vi.fn((element: Element) => element === host ? root : null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    expect(await collectTextSegmentsProgressive()).toEqual([]);
    expect(readRoot).not.toHaveBeenCalled();
    const full = await collectTextSegmentsProgressive(true, { fullShadowScan: true });
    expect(full.map(segment => segment.text)).toContain("Anonymous component content.");
    expect(readRoot.mock.calls.filter(([element]) => element === host)).toHaveLength(1);
    readRoot.mockClear();
    expect((await collectTextSegmentsProgressive()).map(segment => segment.text)).toContain("Anonymous component content.");
    expect(readRoot).not.toHaveBeenCalled();
  });

  it("caches every successful closed-root discovery", () => {
    document.body.innerHTML = "<closed-reader></closed-reader>".repeat(96);
    const closed = new Map([...document.body.children].map(host => [host, host.attachShadow({ mode: "closed" })]));
    const readRoot = vi.fn((element: Element) => closed.get(element) ?? null);
    vi.stubGlobal("chrome", { runtime: { id: "test" }, dom: { openOrClosedShadowRoot: readRoot } });
    expect(discoverShadowRoots(document.body)).toHaveLength(96);
    expect(discoverShadowRoots(document.body)).toHaveLength(96);
    expect(readRoot).toHaveBeenCalledTimes(96);
  });
});

describe("open component prose", () => {
  it.each([false, true])("collects nested roots and restores every display mode, progressive=%s", async progressive => {
    const { root, nested } = mount();
    injectContentStyles();
    const segments = progressive ? await collectTextSegmentsProgressive() : (await collectTextSegmentsProgressive());
    expect(segments.map(segment => segment.text).sort()).toEqual([
      "Light DOM prose.", "Read ⟪WUPAGE0⟫ before continuing.", "Search documents", "Nested component prose."
    ].sort());
    const translations = segments.map(segment => ({ id: segment.id, text: `译文：${segment.text}` }));
    renderTranslations(translations, "replace");
    expect(root.querySelector(".wupage-translation code")?.textContent).toBe("guide()");
    expect(nested.querySelector(".wupage-translation")?.textContent).toBe("译文：Nested component prose.");
    expect(root.querySelector("#wupage-translation-style")).not.toBeNull();
    for (const mode of ["bilingual", "replace", "bilingual-accent"] as const) {
      setTranslationDisplayMode(mode);
      expect(root.querySelectorAll(".wupage-translation")).toHaveLength(1);
      expect(nested.querySelectorAll(".wupage-translation")).toHaveLength(1);
    }
    hideTranslations();
    expect(hasPageTranslations()).toBe(false);
    expect(root.querySelector("p")?.textContent).toBe("Read guide() before continuing.");
    expect(root.querySelector("input")?.placeholder).toBe("Search documents");
    expect(nested.querySelector("p")?.textContent).toBe("Nested component prose.");
    restoreTranslations("replace");
    expect(hasPageTranslations()).toBe(true);
    expect(nested.querySelector(".wupage-translation")).not.toBeNull();
  });

  it.each(["hidden", "contenteditable", "translate", "class"])("respects host %s across nested roots", async attribute => {
    const { host, nested } = mount();
    host.setAttribute(attribute, attribute === "translate" ? "no" : attribute === "class" ? "notranslate" : "");
    expect((await collectTextSegmentsProgressive()).some(segment => segment.text.includes("Nested component"))).toBe(false);
    expect(buildTranslationContext([nested.querySelector("p")!]) ?? "").not.toContain("Nested component");
  });

  it("excludes extension panels from incremental scans and shadow observation", async () => {
    mount();
    const hosts = ["wupage-selection-tools", "wupage-image-context-notice", "wupage-touch-hint"].map(id => {
      const host = document.createElement("div");
      host.id = id;
      host.attachShadow({ mode: "open" }).innerHTML = "<section><p>Extension panel text.</p></section>";
      document.documentElement.append(host);
      return host;
    });
    try {
      const segments = await collectAdditionalTextSegmentsProgressive([document.documentElement]);
      expect(segments.map(segment => segment.text)).toContain("Nested component prose.");
      expect(segments.map(segment => segment.text)).not.toContain("Extension panel text.");
      for (const host of hosts) expect(translationRoots()).not.toContain(host.shadowRoot);
    } finally {
      for (const host of hosts) host.remove();
    }
  });

  it("withdraws translated prose and placeholders when a host opts out", async () => {
    const { host, root } = mount();
    const segments = (await collectTextSegmentsProgressive());
    renderTranslations(segments.map(segment => ({ id: segment.id, text: `译文：${segment.text}` })), "replace");
    host.setAttribute("translate", "no");
    expect(invalidateStaleSegments().length).toBeGreaterThan(0);
    expect(root.querySelector(".wupage-translation")).toBeNull();
    expect(root.querySelector("p")?.textContent).toBe("Read guide() before continuing.");
    expect(root.querySelector("input")?.placeholder).toBe("Search documents");
  });
});
