// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupPdfFind } from "../src/pdf/find-bar";
import { findPdfMatches, foldPdfText, pdfMatchRanges, pdfOriginalText, pdfTranslatedText, type PdfSearchPage } from "../src/pdf/search";

function page(number: number, original: string, translation?: string): PdfSearchPage {
  const row = document.createElement("article");
  const originalTextLayer = document.createElement("div");
  const translationLayer = document.createElement("div");
  row.append(originalTextLayer, translationLayer);
  return {
    pageNumber: number, row, originalTextLayer, translationLayer,
    textContent: { items: [{ str: original }] },
    blocks: [{ id: "a", translatable: true }],
    translationDraft: { page: { values: [translation] } }
  };
}

describe("PDF text search", () => {
  it("maps split items, line breaks, ligatures and literal punctuation to the original spans", () => {
    const source = page(1, "");
    source.textContent.items = [
      { str: "An of" }, { str: "ﬁce", hasEOL: true }, { str: "report [v2.0] about trans-", hasEOL: true },
      { str: "lation. 金", hasEOL: true }, { str: "盏花" }
    ];
    const root = source.originalTextLayer;
    root.innerHTML = "<span>An of</span><span>ﬁce</span><br><span>report [v2.0] about trans-</span><br><span>lation. 金</span><br><span>盏花</span>";
    const original = pdfOriginalText(source);
    for (const [query, expected] of [["Office   REPORT", "ofﬁcereport"], ["[v2.0]", "[v2.0]"],
      ["translation", "trans-lation"], ["金盏花", "金盏花"]]) {
      const needle = foldPdfText(query);
      const matches = findPdfMatches(source, needle, original, undefined);
      expect(matches).toHaveLength(1);
      expect(pdfMatchRanges(root, matches, needle.length).get(matches[0])?.toString()).toBe(expected);
    }
    expect(findPdfMatches(source, "", original, undefined)).toEqual([]);
    expect(foldPdfText("real-\ntime  ＰＤＦ  soft\u00ad\nware")).toBe("real-time pdf software");
  });

  it("keeps decomposed accents and following characters aligned with their glyphs", () => {
    const source = page(1, "cafe\u0301ine");
    source.originalTextLayer.textContent = "cafe\u0301ine";
    const matches = findPdfMatches(source, "éin", pdfOriginalText(source), undefined);
    expect(pdfMatchRanges(source.originalTextLayer, matches, 3).get(matches[0])?.toString()).toBe("e\u0301in");
  });

  it("indexes only completed, editable translations and ignores internal markup", () => {
    const source = page(1, "text");
    source.blocks = ["a", "b", "c", "d"].map(id => ({ id, translatable: id !== "b" }));
    source.translationDraft!.page.values = ["⟪WUPAGE0⟫示⟪WUPAGEOPEN1⟫例⟪WUPAGECLOSE1⟫", "原文", undefined, ""];
    const translated = pdfTranslatedText(source);
    expect([...translated.keys()]).toEqual(["a"]);
    expect(findPdfMatches(source, "wupage", undefined, translated)).toHaveLength(0);
    const matches = findPdfMatches(source, "示例", undefined, translated);
    const root = source.translationLayer;
    root.innerHTML = "<canvas></canvas>示<strong>例</strong>";
    const html = root.innerHTML;
    expect(pdfMatchRanges(root, matches, 2).get(matches[0])?.toString()).toBe("示例");
    expect(root.innerHTML).toBe(html);
  });
});

describe("PDF reader find bar", () => {
  const highlights = new Map<string, Set<Range>>();
  const rendered = new Set<number>();
  const input = () => document.querySelector<HTMLInputElement>("#pdfFindInput")!;
  const status = () => document.getElementById("pdfFindStatus")!.textContent;
  const key = (key: string, init: KeyboardEventInit = {}) => input().dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  const type = (value: string) => {
    input().value = value;
    input().dispatchEvent(new InputEvent("input"));
    vi.advanceTimersByTime(110);
  };
  beforeEach(() => {
    document.body.innerHTML = new DOMParser().parseFromString(readFileSync("pdf.html", "utf8"), "text/html").body.innerHTML;
    vi.useFakeTimers();
    vi.stubGlobal("CSS", { highlights });
    vi.stubGlobal("Highlight", class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
    vi.stubGlobal("scrollBy", vi.fn());
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(callback, 16));
    vi.stubGlobal("cancelAnimationFrame", window.clearTimeout);
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true,
      value: () => [new DOMRect(10, 200, 20, 10)] });
  });
  afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    rendered.clear();
    highlights.clear();
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("finds only visible text in single views and restores the previous side-by-side scope", () => {
    const find = setupPdfFind(() => 1, () => rendered);
    find.setDocument([page(1, "sample sample", "sample")]);
    key("f", { ctrlKey: true });
    const scope = document.querySelector<HTMLSelectElement>("#pdfFindScope")!;
    scope.value = "translation";
    type("sample");
    expect(status()).toContain("1 / 1");
    vi.mocked(window.scrollBy).mockClear();
    find.setView("original");
    expect(scope.hidden).toBe(true);
    expect(status()).toContain("1 / 2");
    find.setView("translation");
    expect(status()).toContain("1 / 1");
    find.setView("both");
    expect(scope.hidden).toBe(false);
    expect(scope.value).toBe("translation");
    expect(status()).toContain("1 / 1");
    expect(window.scrollBy).not.toHaveBeenCalled();
  });

  it("finds unmounted pages in both directions, reattaches highlights after rendering and resets on replacement", () => {
    const find = setupPdfFind(() => 1, () => rendered);
    expect(key("f", { ctrlKey: true })).toBe(true);
    const first = page(1, "One sample, another sample");
    const last = page(2, "Final sample");
    first.originalTextLayer.textContent = "One sample, another sample";
    rendered.add(1);
    find.setDocument([first, last]);
    expect(key("f", { metaKey: true })).toBe(false);
    expect(document.activeElement).toBe(input());
    type("Sample");
    expect(status()).toContain("1 / 3");
    expect(highlights.get("pdf-match")?.size).toBe(1);
    expect(key("Enter", { isComposing: true })).toBe(true);
    expect(key("Enter", { shiftKey: true })).toBe(false);
    expect(status()).toContain("3 / 3");
    expect(find.consumeScroll()).toBe(true);
    expect(find.consumeScroll()).toBe(false);
    expect(highlights.has("pdf-current")).toBe(false);
    first.originalTextLayer.replaceChildren();
    rendered.delete(1);
    rendered.add(2);
    last.originalTextLayer.textContent = "Final sample";
    find.layersChanged();
    vi.advanceTimersByTime(20);
    expect([...highlights.get("pdf-current")!][0].toString()).toBe("sample");
    expect(highlights.get("pdf-match")?.size).toBe(0);
    key("Enter");
    expect(status()).toContain("1 / 3");
    find.setDocument([page(1, "Replacement")]);
    expect(input().value).toBe("");
    expect(document.getElementById("pdfFindBar")!.hidden).toBe(true);
    expect(highlights.size).toBe(0);
  });

  it("keeps a match near the page header on the correct side of the reading position", () => {
    const find = setupPdfFind(() => 1, () => rendered);
    const last = page(2, "Marigold");
    const bar = document.getElementById("pdfFindBar")!;
    bar.getBoundingClientRect = () => new DOMRect(0, 80, 550, 52);
    last.row.getBoundingClientRect = () => new DOMRect(0, 1140, 1400, 990);
    find.setDocument([page(1, "Cedarwood"), last]);
    key("f", { ctrlKey: true });
    type("marigold");
    expect(window.scrollBy).toHaveBeenCalledWith({ top: 1000, behavior: "instant" });
    last.row.getBoundingClientRect = () => new DOMRect(0, 140, 1400, 990);
    last.originalTextLayer.textContent = "Marigold";
    rendered.add(2);
    find.layersChanged();
    vi.advanceTimersByTime(20);
    expect(highlights.get("pdf-current")?.size).toBe(1);
    expect(window.scrollBy).toHaveBeenCalledTimes(1);
  });

  it("tracks partial translations, edits, deletion, scope changes and close without moving an existing result", () => {
    const find = setupPdfFind(() => 1, () => rendered);
    const first = page(1, "花");
    const last = page(2, "Marigold", "金盏花");
    find.setDocument([first, last]);
    document.getElementById("pdfFindToggle")!.click();
    type("花");
    expect(status()).toContain("1 / 2");
    const scope = document.querySelector<HTMLSelectElement>("#pdfFindScope")!;
    scope.value = "translation";
    scope.dispatchEvent(new Event("change"));
    expect(status()).toContain("1 / 1");
    first.translationDraft!.page.values[0] = "新花";
    find.translationChanged(first);
    vi.advanceTimersByTime(20);
    expect(status()).toContain("2 / 2");
    last.translations = ["树木"];
    find.translationChanged(last);
    vi.advanceTimersByTime(20);
    expect(status()).toContain("1 / 1");
    first.translations = [""];
    find.translationChanged(first);
    vi.advanceTimersByTime(20);
    expect(status()).toBe("未找到");
    scope.value = "original";
    scope.dispatchEvent(new Event("change"));
    expect(status()).toContain("1 / 1");
    key("Escape");
    expect(highlights.size).toBe(0);
    expect(document.activeElement?.id).toBe("pdfFindToggle");
  });
});
