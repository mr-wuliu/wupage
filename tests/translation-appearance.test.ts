// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearTranslations, clearTranslationsIn, collectParagraphTextSegments, hideTranslations, invalidateStaleSegments,
  refreshTranslationColors, renderTranslationPlaceholders, renderTranslations, restoreTranslations,
  setOriginalTextOpacity, setTranslationDisplayMode
} from "../src/content/dom";
import { getEffectiveBackgroundColor, getReadableTranslationColor, mapTranslationTextColor } from "../src/shared/translation-colors";
import { structuredTranslation } from "./helpers/structured-translation";

afterEach(() => {
  clearTranslations();
  setOriginalTextOpacity(100);
  document.body.replaceChildren();
  refreshTranslationColors();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("original text opacity", () => {
  function setup() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 80));
    const highlights = new Map<string, Highlight>();
    vi.stubGlobal("CSS", { highlights });
    vi.stubGlobal("Highlight", Set);
    return () => [...highlights].flatMap(([name, ranges]) => name.startsWith("wupage-original-") ? [...ranges] : []);
  }

  it("only fades completed sources, preserving rich text, translation nodes and site highlights", () => {
    const ranges = setup();
    const siteHighlight = new Highlight();
    CSS.highlights.set("site-search", siteHighlight);
    document.body.innerHTML = '<p style="color:#345">A quiet <a href="/read" style="color:red">place to read</a> today.</p>';
    const source = document.querySelector("p")!;
    const originals = [source.firstChild, source.querySelector("a")!.firstChild, source.lastChild];
    const [segment] = collectParagraphTextSegments(source);
    const text = structuredTranslation(segment.requestText!, "安静的阅读角");
    renderTranslations([{ id: segment.id, text }]);
    const output = document.querySelector(".wupage-translation");
    expect(output).not.toBeNull();
    expect(ranges()).toHaveLength(0);
    setOriginalTextOpacity(30);
    expect(new Set(ranges().map(range => range.startContainer))).toEqual(new Set(originals));
    expect(CSS.highlights.size).toBe(3);
    for (const range of ranges()) {
      expect(range.endContainer).toBe(range.startContainer);
      expect([range.startOffset, range.endOffset]).toEqual([0, range.startContainer.textContent!.length]);
    }
    expect(source.querySelector("a")!.getAttribute("style")).toBe("color:red");
    setOriginalTextOpacity(0);
    expect(ranges()).toHaveLength(3);
    setOriginalTextOpacity(100);
    expect(CSS.highlights.size).toBe(1);
    expect(CSS.highlights.get("site-search")).toBe(siteHighlight);
    expect(document.querySelector(".wupage-translation")).toBe(output);
  });

  it("leaves pending, invalid, identical and replacement text untouched and follows restore and mode changes", () => {
    const ranges = setup();
    setOriginalTextOpacity(30);
    document.body.innerHTML = "<p>Visible original sentence.</p><p>Another sentence.</p>";
    const [first, second] = document.querySelectorAll("p");
    const [a] = collectParagraphTextSegments(first), [b] = collectParagraphTextSegments(second);
    renderTranslationPlaceholders([a, b]);
    expect(ranges()).toHaveLength(0);
    renderTranslations([{ id: a.id, text: a.text }, { id: b.id, text: "" }]);
    expect(ranges()).toHaveLength(0);
    renderTranslations([{ id: a.id, text: "第一句" }, { id: b.id, text: "第二句" }], "bilingual-accent");
    expect(ranges().map(range => range.startContainer)).toEqual([first.firstChild, second.firstChild]);
    setTranslationDisplayMode("replace");
    expect(ranges()).toHaveLength(0);
    setTranslationDisplayMode("emphasis");
    expect(ranges()).toHaveLength(2);
    clearTranslationsIn(first, { keepOriginal: true });
    expect(ranges().map(range => range.startContainer)).toEqual([second.firstChild]);
    hideTranslations();
    expect(CSS.highlights.size).toBe(0);
    restoreTranslations("bilingual");
    expect(ranges().map(range => range.startContainer)).toEqual([second.firstChild]);
    second.firstChild!.textContent = "Changed by the site.";
    invalidateStaleSegments();
    expect(ranges()).toHaveLength(0);
  });

  it("retains page styles and updates the highlight when the site changes color", async () => {
    const ranges = setup();
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [sheet];
    document.body.innerHTML = '<p style="color: rgb(10, 20, 30)">Original text.</p>';
    const source = document.querySelector("p")!;
    const [segment] = collectParagraphTextSegments(source);
    setOriginalTextOpacity(30);
    renderTranslations([{ id: segment.id, text: "原文" }]);
    const colorRule = () => document.adoptedStyleSheets[1].cssRules[0].cssText;
    expect(colorRule()).toContain("rgb(10, 20, 30)");
    const range = ranges()[0];
    source.style.color = "rgba(90, 80, 70, 0.5)";
    await vi.waitFor(() => expect(colorRule()).toContain("rgba(90, 80, 70, 0.5)"));
    expect(ranges()).toEqual([range]);
    clearTranslationsIn(source);
    expect(document.adoptedStyleSheets).toEqual([sheet]);
    expect(ranges()).toHaveLength(0);
    document.adoptedStyleSheets = [];
  });

  it("fades just the translated comment when a text node includes code", () => {
    const ranges = setup();
    setOriginalTextOpacity(30);
    document.body.innerHTML = "<pre><code>const n = 1;\n// Explain the next line\nprint(n);</code></pre>";
    const [segment] = collectParagraphTextSegments(document.querySelector("pre")!);
    renderTranslations([{ id: segment.id, text: "解释下一行" }]);
    const [range] = ranges();
    expect(range.startContainer.textContent!.slice(range.startOffset, range.endOffset)).toBe("// Explain the next line");
  });
});

describe("paragraph typography", () => {
  const translate = () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 600, height: 80, top: 0, left: 0,
      bottom: 80, right: 600, x: 0, y: 0, toJSON: () => ({}) });
    const source = document.querySelector<HTMLElement>("#source")!;
    const segments = collectParagraphTextSegments(source);
    renderTranslations(segments.map(({ id, text }) => ({ id, text: structuredTranslation(text, "完整的段落译文应保留原文的字号。") })));
    return { source, output: document.querySelector<HTMLElement>(".wupage-translation")! };
  };

  it("keeps a rich paragraph's typography when its translation is outside the source", () => {
    document.body.innerHTML = '<main style="font:16px Arial"><p id="source" style="font:italic 500 28px/1.4 Georgia;letter-spacing:.4px">A complete <em>paragraph with emphasis</em> retains its typography.</p></main>';
    const { source, output } = translate();
    expect(output).not.toBeNull();
    expect(source.contains(output)).toBe(false);
    expect(output.style.fontSize).toBe("28px");
    expect(output.style.fontFamily).toBe("Georgia");
    expect(output.style.fontWeight).toBe("500");
    expect(output.style.fontStyle).toBe("italic");
    expect(output.style.letterSpacing).toBe("0.4px");
    expect(output.style.getPropertyPriority("font-size")).toBe("important");
  });

  it("updates an existing sibling after the host changes typography without replacing the result", async () => {
    document.body.innerHTML = '<div><span id="source" style="font-family:Georgia;font-size:24px;font-weight:600">First authored sentence with enough text.<br>Second sentence on its own line.<br></span></div>';
    const { source, output } = translate();
    expect(source.contains(output)).toBe(false);
    expect(output.style.fontSize).toBe("24px");
    source.style.fontSize = "31px";
    source.style.fontWeight = "700";
    await vi.waitFor(() => {
      expect(output.style.fontSize).toBe("31px");
      expect(output.style.fontWeight).toBe("700");
    });
    expect(document.querySelector(".wupage-translation")).toBe(output);
    clearTranslations();
    expect(document.querySelector(".wupage-translation")).toBeNull();
    expect(source.style.fontSize).toBe("31px");
    expect(source.querySelectorAll("br")).toHaveLength(2);
  });

  it("leaves a descendant translation free to inherit responsive source styles", () => {
    document.body.innerHTML = '<h2 id="source" style="font:400 42px Georgia">A language empowering everyone<br>to build reliable software.</h2>';
    const { source, output } = translate();
    expect(source.contains(output)).toBe(true);
    expect(output.dataset.wupageContainer).toBe("heading");
    expect(output.style.fontSize).toBe("");
    expect(output.style.fontWeight).toBe("");
  });
});

describe("custom bilingual colors", () => {
  const colors = { light: "#aa3344", dark: "#f3c97a" };
  it("keeps a sibling translation legible on an unpainted dark canvas", () => {
    document.body.innerHTML = '<div style="color-scheme:dark"></div>';
    const background = getEffectiveBackgroundColor(document.body.firstElementChild!);
    expect(getReadableTranslationColor("#bbddff", "#ffffff", background)).toBe("#bbddff");
    expect(getReadableTranslationColor("#172026", "#ffffff", background)).toBe("#ffffff");
  });
  it("selects colors using the webpage background, independently of interface mode", () => {
    expect(mapTranslationTextColor("rgb(30, 30, 30)", "rgb(255, 255, 255)", colors)).toBe("rgb(170, 51, 68)");
    expect(mapTranslationTextColor("rgb(240, 240, 240)", "rgb(23, 32, 38)", colors)).toBe("rgb(243, 201, 122)");
  });

  it("adjusts unreadable choices to preserve contrast", () => {
    const color = mapTranslationTextColor("rgb(30, 30, 30)", "rgb(255, 255, 255)", { light: "#ffffff", dark: "#000000" })!;
    const channel = Number(color.match(/\d+/)![0]) / 255;
    const luminance = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    expect(1.05 / (luminance + .05)).toBeGreaterThanOrEqual(4.55);
    expect(mapTranslationTextColor("rgb(240, 240, 240)", "rgb(0, 0, 0)", { light: "#fffefe", dark: "#000000" })).not.toBe("rgb(0, 0, 0)");
  });

  it("preserves configured transparency on both light and dark pages, including zero opacity", () => {
    const transparent = { light: "rgba(170, 51, 68, 0.3)", dark: "rgba(243, 201, 122, 0.25)" };
    expect(mapTranslationTextColor("rgb(30, 30, 30)", "rgb(255, 255, 255)", transparent)).toBe(transparent.light);
    expect(mapTranslationTextColor("rgb(240, 240, 240)", "rgb(23, 32, 38)", transparent)).toBe(transparent.dark);
    expect(mapTranslationTextColor("rgb(30, 30, 30)", "rgb(255, 255, 255)", { ...transparent, light: "rgba(170, 51, 68, 0)" })).toBe("rgba(170, 51, 68, 0)");
  });

  it("keeps the chosen hue distinguishable when the source already uses it", () => {
    const result = mapTranslationTextColor("rgb(15, 118, 110)", "rgb(255, 255, 255)", { light: "#0f766e", dark: "#5eead4" });
    expect(result).not.toBe("rgb(15, 118, 110)");
  });

  it("recolors completed paragraph translations in place while preserving original-color mode", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 80));
    document.body.innerHTML = '<p id="light" style="color:rgb(30,30,30);background:rgb(255,255,255)">Original text.</p><p id="dark" style="color:rgb(240,240,240);background:rgb(23,32,38)">Other original.</p><p id="original" style="color:rgb(30,30,30);background:rgb(255,255,255)">Keep original color.</p>';
    const light = document.querySelector<HTMLElement>("#light")!, dark = document.querySelector<HTMLElement>("#dark")!;
    const translate = (element: Element, text: string, mode: "bilingual" | "bilingual-accent") =>
      renderTranslations(collectParagraphTextSegments(element).map(segment => ({ id: segment.id, text })), mode);
    translate(light, "浅色译文", "bilingual-accent");
    translate(dark, "深色译文", "bilingual-accent");
    translate(document.querySelector("#original")!, "原色译文", "bilingual");
    const rendered = light.querySelector<HTMLElement>(".wupage-translation")!;
    refreshTranslationColors(colors);
    expect(light.querySelector(".wupage-translation")).toBe(rendered);
    expect(rendered.style.color).toBe("rgb(170, 51, 68)");
    expect(rendered.textContent).toBe("浅色译文");
    expect(dark.querySelector<HTMLElement>(".wupage-translation")!.style.color).toBe("rgb(243, 201, 122)");
    expect(document.querySelector<HTMLElement>("#original .wupage-translation")!.style.color).toBe("rgb(30, 30, 30)");
    expect(light.style.color).toBe("rgb(30, 30, 30)");
  });
});
