// @vitest-environment jsdom

import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { degrees, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { preparePdfTranslation } from "../src/pdf/document";
import { buildRasterPdf, type RasterPdfPage } from "../src/pdf/export";
import { collectPdfLinks, mountPdfLinks, unmountPdfLinks } from "../src/pdf/link-view";
import { createPdfLinkReader, safePdfUrl, type PdfLink } from "../src/pdf/links";
import { renderFormulaText, readFormulaText } from "../src/pdf/math-rendering";
import { extractTextBlocks } from "../src/pdf/model";
import type { PdfPageState } from "../src/pdf/page-view";

const url = "https://example.invalid/paper?q=(ref)&id=1";
const reference: PdfLink = { x: 20, y: 28, width: 25, height: 10, target: { pageNumber: 2, x: 12, y: 60 } };
const website: PdfLink = { x: 65, y: 28, width: 20, height: 10, target: { url } };

describe("PDF hyperlinks", () => {
  it("resolves named and explicit destinations against the target crop and rotation, ignoring broken actions", async () => {
    const source = await PDFDocument.create();
    const first = source.addPage([100, 120]), second = source.addPage([250, 300]);
    second.setCropBox(40, 60, 100, 150);
    second.setRotation(degrees(90));
    source.catalog.set(PDFName.of("Dests"), source.context.obj({ entry: [second.ref, "XYZ", 60, 90, null] }));
    const annotate = (rect: number[], action: object) => first.node.addAnnot(source.context.register(
      source.context.obj({ Type: "Annot", Subtype: "Link", Rect: rect, ...action })));
    annotate([-5, 10, 30, 20], { Dest: "entry" });
    annotate([5, 30, 20, 40], { Dest: [second.ref, "Fit"] });
    annotate([5, 50, 10, 60], { A: { S: "URI", URI: PDFString.of(url) } });
    annotate([10, 50, 15, 60], { A: { S: "URI", URI: PDFString.of(url) } });
    annotate([5, 70, 15, 80], { Dest: "missing" });
    annotate([5, 90, 15, 100], { A: { S: "URI", URI: PDFString.of("javascript:alert(1)") } });
    annotate([5, 90, 5, 100], { Dest: "entry" });
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: await source.save() });
    try {
      const pdf = await task.promise, page = await pdf.getPage(1);
      expect(await createPdfLinkReader(pdf)(page, page.getViewport({ scale: 1 }))).toEqual([
        { x: 0, y: 10, width: 30, height: 10, target: { pageNumber: 2, x: 30, y: 80 } },
        { x: 5, y: 30, width: 15, height: 10, target: { pageNumber: 2, x: 0, y: 100 } },
        { x: 5, y: 50, width: 10, height: 10, target: { url } }
      ]);
    } finally { await task.destroy(); }
    expect(safePdfUrl("mailto:test@example.org")).toBe("mailto:test@example.org");
    for (const unsafe of ["file:///data", "data:text/html,abc", "javascript:alert(1)", "mailto:a@b.org?attach=test"]) {
      expect(safePdfUrl(unsafe)).toBeUndefined();
    }
  });

  it("binds reordered translations to their original targets and exports each visible line at its edited position", () => {
    const [block] = extractTextBlocks([{
      str: "See paper or site", transform: [10, 0, 0, 10, 0, 30], width: 85, height: 10
    }], 1, undefined, [], [], [], [website, reference]);
    const input = preparePdfTranslation(block, new Map());
    expect(input.text).toBe("See ⟪WUPAGEOPEN1⟫paper⟪WUPAGECLOSE1⟫ or ⟪WUPAGEOPEN2⟫site⟪WUPAGECLOSE2⟫");
    expect(() => input.restore("错误的无标记译文")).toThrow();
    const translated = input.restore("请访问⟪WUPAGEOPEN2⟫网站⟪WUPAGECLOSE2⟫或阅读⟪WUPAGEOPEN1⟫论文⟪WUPAGECLOSE1⟫");
    const layer = document.createElement("div"), editor = document.createElement("div");
    editor.className = "translation-block-text";
    layer.append(editor);
    renderFormulaText(editor, translated, [], 12, block.links);
    expect(readFormulaText(editor)).toBe(translated);
    const [web, jump] = layer.querySelectorAll("a");
    expect([web.textContent, web.href, jump.textContent, jump.hash]).toEqual(["网站", url, "论文", "#page=2"]);
    const page = {
      links: { original: [website, reference], translated: [] }, translationLayer: layer,
      pdfWidth: 100, pdfHeight: 120, canvasShell: document.createElement("div"), translatedCanvasShell: document.createElement("div")
    } as unknown as PdfPageState;
    mountPdfLinks(page);
    expect(page.canvasShell.querySelectorAll("a")).toHaveLength(2);
    unmountPdfLinks(page);
    expect(page.canvasShell.querySelectorAll("a")).toHaveLength(0);
    layer.getBoundingClientRect = () => new DOMRect(10, 30, 200, 240);
    web.getClientRects = () => [new DOMRect(170, 50, 20, 20), new DOMRect(30, 70, 20, 20)] as unknown as DOMRectList;
    jump.remove();
    expect(collectPdfLinks(page)).toEqual({
      original: [website, reference],
      translated: [{ ...website, x: 80, y: 100, width: 10 }, { ...website, x: 10, y: 90, width: 10 }]
    });
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    "round trips links on different page sizes (searchable %s, bilingual %s)", async (searchable, bilingual) => {
      const source = await PDFDocument.create();
      const imageBytes = new Uint8Array(createCanvas(2, 2).toBuffer("image/png"));
      const pages = [100, 150].map((width, index): RasterPdfPage => {
        source.addPage([width, 120]).drawText("Sample", { x: 5, y: 20, size: 10 });
        return {
          width, height: 120, format: "png", imageBytes, original: bilingual ? { imageBytes } : undefined,
          scene: { text: [], images: [], unchanged: index === 1, transform: [1, 0, 0, -1, 0, 120] },
          links: index ? { original: [website], translated: [website] }
            : { original: [reference], translated: [{ ...reference, x: 45, y: 40 }] }
        };
      });
      const font = searchable ? new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf")) : undefined;
      const data = await buildRasterPdf(pages, "Links", await source.save(), font);
      const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = getDocument({ data });
      try {
        const pdf = await task.promise;
        const jumps = await (await pdf.getPage(1)).getAnnotations();
        expect(jumps.map(a => a.rect)).toEqual(bilingual ? [[20, 28, 45, 38], [145, 40, 170, 50]] : [[45, 40, 70, 50]]);
        expect(jumps.map(a => a.dest.slice(2))).toEqual(bilingual ? [[12, 60, null], [162, 60, null]] : [[12, 60, null]]);
        for (const jump of jumps) expect(await pdf.getPageIndex(jump.dest[0])).toBe(1);
        const urls = await (await pdf.getPage(2)).getAnnotations();
        expect(urls.map(a => a.url)).toEqual(bilingual ? [url, url] : [url]);
      } finally { await task.destroy(); }
    });
});
