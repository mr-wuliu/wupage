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
