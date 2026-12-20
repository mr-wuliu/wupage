// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PdfPageState } from "../src/pdf/page-view";
import { paintTranslatedPage } from "../src/pdf/translation-layer";

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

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
    canvas, translatedCanvas, translatedBaseCanvas: document.createElement("canvas"),
    originalTextLayer: document.createElement("div"), translationLayer, translationLayerObserver: {},
    translatedCanvasShell: document.createElement("div"), translationPrompt: document.createElement("p"),
    pdfWidth: 300, pdfHeight: 150, renderViewport: { width: 300 },
    translations: ["译文"], translationContext: "first",
    blocks: [{ id: "1", text: "Sample", translatable: true, fontSize: 12, fontFamily: "Arial", fontWeight: 400,
      lines: [{ text: "Sample", x: 20, baselineY: 120, width: 100, height: 12 }] }]
  } as unknown as PdfPageState;
  const remount = () => {
    translationLayer.replaceChildren();
    expect(paintTranslatedPage(page, () => {})).toBe(true);
    return translationLayer.querySelector<HTMLElement>(".translation-block-text");
  };
  return { page, measure, validate, readPixels, remount };
}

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
