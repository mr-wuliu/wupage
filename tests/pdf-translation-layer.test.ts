// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PdfPageState } from "../src/pdf/page-view";
import { paintTranslatedPage } from "../src/pdf/translation-layer";
import { setupPdfLayoutHistory } from "../src/pdf/layout-history";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function preview() {
  const canvas = document.createElement("canvas");
  const readPixels = vi.fn((_x: number, _y: number, w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4).fill(255)
  }));
  const context = { canvas, getImageData: readPixels, drawImage: vi.fn(), measureText: () => ({ width: 60 }) };
  const translatedCanvas = document.createElement("canvas");
  for (const target of [canvas, translatedCanvas]) {
    vi.spyOn(target, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  }
  const measure = vi.fn(() => new DOMRect(0, 0, 60, 20));
  const validate = vi.fn(() => []);
  vi.spyOn(document, "createRange").mockImplementation(() => ({
    selectNodeContents: vi.fn(), getBoundingClientRect: measure, getClientRects: validate
  }) as unknown as Range);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(30);
  const translationLayer = document.createElement("div");
  document.body.append(translationLayer);
  const page = {
    pageNumber: 1, canvas, translatedCanvas, translatedBaseCanvas: document.createElement("canvas"),
    originalTextLayer: document.createElement("div"), translationLayer, translationLayerObserver: {},
    translatedCanvasShell: document.createElement("div"), translationPrompt: document.createElement("p"),
    pdfWidth: 300, pdfHeight: 150, renderViewport: { width: 300 },
    translations: ["译文"], translationContext: "first",
    blocks: [{ id: "1", text: "Sample", translatable: true, fontSize: 12, fontFamily: "Arial", fontWeight: 400,
      lines: [{ text: "Sample", x: 20, baselineY: 120, width: 100, height: 12 }] }]
  } as unknown as PdfPageState;
  const history = setupPdfLayoutHistory();
  history.setDocument([page]);
  const remount = () => {
    translationLayer.replaceChildren();
    expect(paintTranslatedPage(page, () => {}, block => history.begin(page, block))).toBe(true);
    return translationLayer.querySelector<HTMLElement>(".translation-block-text");
  };
  return { page, measure, validate, readPixels, remount, history };
}

function shortcut(key = "z", options: KeyboardEventInit = {}, target: EventTarget = document.activeElement!) {
  const event = new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function drag(block: HTMLElement, distance: number, tool = "move", end = "pointerup") {
  block.querySelector(`.translation-block-${tool}`)!.dispatchEvent(new MouseEvent("pointerdown", { button: 0 }));
  for (const step of [0.25, 0.5, 1]) {
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: distance * step, clientY: distance * step }));
  }
  window.dispatchEvent(new MouseEvent(end));
}

describe("PDF layout shortcuts", () => {
  it("undoes each complete gesture once and discards redo after a different change", () => {
    const { remount } = preview();
    const text = remount()!, block = text.parentElement!;
    const initial = [block.style.left, block.style.top, block.style.width, block.style.height];
    drag(block, 40);
    const moved = [block.style.left, block.style.top];
    drag(block, 25, "resize");
    const resized = block.style.width;
    expect(shortcut()).toBe(true);
    expect([block.style.left, block.style.top]).toEqual(moved);
    expect([block.style.width, block.style.height]).toEqual(initial.slice(2));
    expect(shortcut("z", { metaKey: true, ctrlKey: false })).toBe(true);
    expect([block.style.left, block.style.top]).toEqual(initial.slice(0, 2));
    expect(shortcut()).toBe(false);
    expect(shortcut("Z", { shiftKey: true })).toBe(true);
    expect(shortcut("y")).toBe(true);
    expect(block.style.width).toBe(resized);
    shortcut();
    drag(block, 5);
    expect(shortcut("y")).toBe(false);
    expect(text.textContent).toBe("译文");
  });

  it("ignores cancellations, no-ops, text inputs and composing keystrokes", () => {
    const { remount } = preview();
    const text = remount()!, block = text.parentElement!;
    const initial = block.style.left;
    drag(block, 12, "move", "pointercancel");
    drag(block, 0);
    expect(block.style.left).toBe(initial);
    expect(block.dataset.userEdited).toBeUndefined();
    expect(shortcut()).toBe(false);
    drag(block, 12);
    const input = document.createElement("input");
    document.body.append(input);
    text.setAttribute("contenteditable", "true");
    expect(shortcut("z", {}, input)).toBe(false);
    expect(shortcut("z", {}, text)).toBe(false);
    expect(shortcut("z", { isComposing: true })).toBe(false);
    expect(shortcut("z", { altKey: true })).toBe(false);
    expect(block.style.left).not.toBe(initial);
    expect(shortcut()).toBe(true);
    expect(block.style.left).toBe(initial);
  });

  it("restores PDF coordinates after releasing the page, without reusing a previous translation's history", () => {
    const { page, remount, history } = preview();
    const block = remount()!.parentElement!;
    const initial = parseFloat(block.style.left);
    drag(block, 24);
    const moved = parseFloat(block.style.left);
    page.translationLayer.replaceChildren();
    page.renderViewport = undefined;
    expect(shortcut()).toBe(true);
    page.renderViewport = { width: 600 } as PdfPageState["renderViewport"];
    const restored = remount()!.parentElement!;
    expect(parseFloat(restored.style.left)).toBeCloseTo(initial * 2);
    expect(shortcut("y")).toBe(true);
    expect(parseFloat(restored.style.left)).toBeCloseTo(moved * 2);
    page.translationContext = "second";
    const replacement = remount()!.parentElement!;
    expect(shortcut()).toBe(false);
    drag(replacement, 20);
    history.setDocument([]);
    expect(shortcut()).toBe(false);
  });

  it("reverses font changes and skips deleted blocks", () => {
    const { remount } = preview();
    const text = remount()!, block = text.parentElement!;
    const size = text.style.fontSize;
    block.querySelector<HTMLButtonElement>(".translation-block-font-increase")!.click();
    expect(text.style.fontSize).not.toBe(size);
    expect(shortcut()).toBe(true);
    expect(text.style.fontSize).toBe(size);
    block.querySelector<HTMLButtonElement>(".translation-block-delete")!.click();
    expect(shortcut("y")).toBe(false);
    expect(remount()).toBeNull();
  });
});

describe("PDF preview reuse", () => {
  it("uses one bounded page read for many lines without changing the sampled colors", () => {
    function color(lines: number, width: number) {
      const { page, readPixels, remount } = preview();
      page.canvas.width = width;
      page.blocks[0].lines = Array(lines).fill(page.blocks[0].lines[0]);
      readPixels.mockImplementation((x, y, w, h) => {
        const data = new Uint8ClampedArray(w * h * 4).fill(255);
        for (let row = 24; row <= 27; row++) {
          for (let column = 32; column < 70; column++) {
            if (row >= y && row < y + h && column >= x && column < x + w)
              data.set([19, 46, 87, 255], ((row - y) * w + column - x) * 4);
          }
        }
        return { data };
      });
      expect(remount()!.style.color).toBe("rgb(19, 46, 87)");
      return readPixels.mock.calls.length;
    }
    expect(color(1, 300)).toBe(2);
    expect(color(8, 300)).toBe(1);
    expect(color(8, 30_000)).toBe(16);
  });

  it("reuses measurements but still checks live layout, then invalidates on translation or scale changes", () => {
    const { page, measure, validate, readPixels, remount } = preview();
    const style = remount()!.style.cssText;
    expect(readPixels).toHaveBeenCalledTimes(2);
    expect(measure).toHaveBeenCalledOnce();
    expect(remount()!.style.cssText).toEqual(style);
    expect(validate).toHaveBeenCalledTimes(2);
    expect(measure).toHaveBeenCalledOnce();
    expect(readPixels).toHaveBeenCalledTimes(2);
    page.translations = ["Different language"];
    page.translationContext = "second";
    expect(remount()!.textContent).toBe("Different language");
    expect(measure).toHaveBeenCalledTimes(2);
    expect(readPixels).toHaveBeenCalledTimes(2);
    page.renderViewport = { width: 600 } as PdfPageState["renderViewport"];
    remount();
    expect(measure).toHaveBeenCalledTimes(3);
    expect(readPixels).toHaveBeenCalledTimes(4);
  });

  it("keeps manual edits separate from automatic fits and respects deletions after release", () => {
    const { page, remount } = preview();
    const text = remount()!;
    text.textContent = "手动修订";
    text.dispatchEvent(new Event("input"));
    page.layoutEdits = new Map([["1", { left: 5, top: 5, width: 100, height: 20, fontSize: 9, paddingTop: 0 }]]);
    const restored = remount()!;
    expect(restored.textContent).toBe("手动修订");
    expect(restored.style.fontSize).toBe("36px");
    expect(restored.parentElement!.dataset.userEdited).toBe("true");
    page.translationLayer.querySelector<HTMLButtonElement>(".translation-block-delete")!.click();
    expect(remount()).toBeNull();
  });
});
