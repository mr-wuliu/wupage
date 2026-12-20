// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createPageState, renderOriginalTextLayer, type PdfPageState } from "../src/pdf/page-view";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  TextLayer: class {
    constructor(private readonly options: { container: HTMLElement }) {}
    render() { this.options.container.append(document.createElement("span")); }
  }
}));

afterEach(() => { vi.unstubAllGlobals(); });

function originalPage(count: number) {
  const pdf = { getViewport: () => ({ width: 600, height: 800, scale: 1 }) } as unknown as PDFPageProxy;
  const items = [{ str: "A" }, { type: "beginMarkedContent" }, { str: " ﬁ-", hasEOL: true },
    ...Array.from({ length: count }, () => ({ str: "中" })), { str: "文", hasEOL: true }];
  const page = createPageState(document.createDocumentFragment(), pdf, 1, 100, [],
    { items, styles: {} } as PdfPageState["textContent"], vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  return { page, viewport: pdf.getViewport({ scale: 1 }) };
}

describe("PDF original text for assistive technology", () => {
  it("keeps an unmodified reading copy separate from dense selection and highlight spans", async () => {
    const { page, viewport } = originalPage(500);
    for (let mount = 0; mount < 2; mount++) {
      await renderOriginalTextLayer(page, viewport);
      expect(page.originalTextLayer.getAttribute("aria-hidden")).toBe("true");
      expect(page.originalTextLayer.childElementCount).toBe(1);
      expect(page.readableText?.parentElement).toBe(page.canvasShell);
      expect(page.readableText?.closest("[aria-hidden]")).toBeNull();
      expect(page.readableText?.textContent).toBe("A ﬁ-\n" + "中".repeat(500) + "文\n");
      expect(page.readableText?.childNodes).toHaveLength(1);
    }
  });

  it("exposes short positioned text directly", async () => {
    const { page, viewport } = originalPage(3);
    await renderOriginalTextLayer(page, viewport);
    expect(page.originalTextLayer.getAttribute("aria-hidden")).toBeNull();
    expect(page.readableText).toBeUndefined();
  });
});
