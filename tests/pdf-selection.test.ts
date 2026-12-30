// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionTranslationController } from "../src/content/selection-translation";
import { pdfSelectionContext } from "../src/pdf/selection";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { requestPdfTranslation } from "../src/shared/pdf-translation";

vi.mock("../src/shared/pdf-translation", () => ({ requestPdfTranslation: vi.fn() }));

const readerSettings = { ...DEFAULT_SETTINGS, sourceLang: "en", targetLang: "fr" };
let websiteUrl: string | undefined;
const context = pdfSelectionContext(() => readerSettings, () => websiteUrl);
let controller: SelectionTranslationController | undefined;

function select(start: string, offset: number, end: string, endOffset: number) {
  const selection = window.getSelection()!;
  selection.setBaseAndExtent(document.querySelector(start)!.firstChild!, offset, document.querySelector(end)!.firstChild!, endOffset);
  document.dispatchEvent(new Event("selectionchange"));
}

beforeEach(() => {
  websiteUrl = "https://papers.example/document.pdf";
  document.body.innerHTML = '<h1>Reader</h1><article class="page-row" data-page="3">'
    + '<div class="original-text-layer"><span id="a">Before trans-</span><br><span id="b">lation in</span><br><span id="c">context. After.</span></div>'
    + '<div id="editor" contenteditable="true">Edited translation</div></article>'
    + '<article class="page-row" data-page="4"><div class="original-text-layer"><span id="other">Next page.</span></div></article>';
});

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.mocked(requestPdfTranslation).mockReset();
});

describe("PDF selection translation", () => {
  it("reads just the selected characters across PDF.js spans and line breaks in either direction", () => {
    select("#a", 7, "#c", 7);
    expect(context.captureSelection()?.text).toBe("translation in context");
    select("#c", 7, "#a", 7);
    expect(context.captureSelection()?.text).toBe("translation in context");
    select("#a", 7, "#b", 6);
    expect(context.captureSelection()?.text).toBe("translation");
    expect(document.querySelector("#a")!.textContent).toBe("Before trans-");
    document.querySelector("#a")!.textContent = "trans\u00ad";
    select("#a", 0, "#b", 6);
    expect(context.captureSelection()?.text).toBe("translation");
    document.querySelector("#a")!.textContent = "術";
    document.querySelector("#b")!.textContent = "語集";
    select("#a", 0, "#b", 1);
    expect(context.captureSelection()?.text).toBe("術語");
  });

  it("ignores the toolbar, editor, mixed panes, cross-page and collapsed selections", () => {
    for (const [start, end] of [["h1", "h1"], ["#editor", "#editor"], ["#a", "#editor"], ["#a", "#other"]]) {
      select(start, 0, end, 3);
      expect(context.captureSelection()).toBeUndefined();
    }
    select("#a", 3, "#a", 3);
    expect(context.captureSelection()).toBeUndefined();
  });

  it("uses the document's glossary, then sends only the selected phrase with the reader's options and lifetime", async () => {
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [new DOMRect(50, 80, 160, 15)] });
    try {
      controller = new SelectionTranslationController({ enabled: true, provider: "bing", style: "dot" }, context);
      controller.updateGlossary([{ id: "papers", name: "Papers", enabled: true, entries: [
        { id: "site", site: "papers.example", source: "translation in context", target: "按论文术语翻译" },
        { id: "global", site: "*", source: "translation in context", target: "通用译文" }
      ] }]);
      const root = document.querySelector("#wupage-selection-tools")!.shadowRoot!;
      const lookup = async () => {
        select("#a", 7, "#c", 7);
        await vi.waitFor(() => expect(root.querySelector(".trigger-dot")).not.toBeNull());
        root.querySelector<HTMLButtonElement>(".trigger-dot")!.click();
      };
      await lookup();
      expect(root.querySelector(".selection-translation")?.textContent).toBe("按论文术语翻译");
      controller.close();
      websiteUrl = undefined;
      await lookup();
      expect(root.querySelector(".selection-translation")?.textContent).toBe("通用译文");
      expect(requestPdfTranslation).not.toHaveBeenCalled();
      controller.close();

      controller.updateGlossary([]);
      websiteUrl = "https://papers.example/next.pdf";
      let finish!: (value: { translations: string[]; cached: number }) => void;
      vi.mocked(requestPdfTranslation).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      await lookup();
      await vi.waitFor(() => expect(requestPdfTranslation).toHaveBeenCalledOnce());
      const [request, page, signal, address] = vi.mocked(requestPdfTranslation).mock.calls[0];
      expect(request).toEqual({ texts: ["translation in context"], sourceLang: "en", targetLang: "fr", providerId: readerSettings.activeProviderId });
      expect([page, address]).toEqual([3, websiteUrl]);
      controller.close(document.querySelector("#other")!.parentElement!);
      expect(signal.aborted).toBe(false);
      controller.close(document.querySelector(".original-text-layer")!);
      expect(signal.aborted).toBe(true);
      finish({ translations: ["Late result"], cached: 0 });
      await Promise.resolve();
      expect(root.querySelector<HTMLElement>(".card")!.hidden).toBe(true);
      expect(root.textContent).not.toContain("Late result");
    } finally {
      delete (Range.prototype as Partial<Range>).getClientRects;
    }
  });
});

it("uses the PDF reader's explicit Japanese source for a Han-only selection", async () => {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [new DOMRect(50, 80, 160, 15)] });
  try {
    const reader = pdfSelectionContext(() => ({ ...readerSettings, sourceLang: "ja", targetLang: "en" }), () => websiteUrl);
    controller = new SelectionTranslationController({ enabled: true, provider: "youdao", style: "dot" }, reader);
    document.querySelector("#a")!.textContent = "手紙";
    vi.mocked(requestPdfTranslation).mockResolvedValue({ translations: ["letter"], cached: 0 });
    select("#a", 0, "#a", 2);
    const root = document.querySelector("#wupage-selection-tools")!.shadowRoot!;
    await vi.waitFor(() => expect(root.querySelector(".trigger-dot")).not.toBeNull());
    root.querySelector<HTMLButtonElement>(".trigger-dot")!.click();
    await vi.waitFor(() => expect(requestPdfTranslation).toHaveBeenCalledOnce());
    expect(vi.mocked(requestPdfTranslation).mock.calls[0][0]).toMatchObject({
      texts: ["手紙"], sourceLang: "ja", targetLang: "en"
    });
  } finally {
    delete (Range.prototype as Partial<Range>).getClientRects;
  }
});
