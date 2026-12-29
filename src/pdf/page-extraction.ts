import { OPS, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfDocumentPage } from "./document";
import { extractTextBlocks, isRotatedPdfText, normalizePdfTextItems } from "./model";
import { filterVisiblePdfText, type PdfGlyphPosition } from "./visibility";
import { readPdfPageGeometry } from "./math-structure";
import { createPdfLinkReader, type PdfLink } from "./links";
import { readPdfMarks, type PdfMark } from "./annotations";

export async function preparePdfPages(
  documentProxy: PDFDocumentProxy,
  signal: AbortSignal,
  onProgress: (count: number, pageNumber: number, viewport: ReturnType<PDFPageProxy["getViewport"]>) => void
) {
  const optionalContent = await documentProxy.getOptionalContentConfig?.({ intent: "display" });
  signal.throwIfAborted();
  const readLinks = createPdfLinkReader(documentProxy);
  const parsedPages = Array<PdfDocumentPage & {
    page: PDFPageProxy;
    links: PdfLink[];
    marks: PdfMark[];
    operatorCount: number;
    textContent: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
  }>(documentProxy.numPages);
  let parseCursor = 1;
  let parsedCount = 0;
  let lastYield = performance.now();
  async function parseWorker(): Promise<void> {
    while (parseCursor <= documentProxy.numPages) {
      signal.throwIfAborted();
      const pageNumber = parseCursor;
      parseCursor += 1;
      const page = await documentProxy.getPage(pageNumber);
      signal.throwIfAborted();
      const textContent = await page.getTextContent();
      signal.throwIfAborted();
      const viewport = page.getViewport({ scale: 1 });
      // The fallback CSS family hides the distinction between prose and math
      // fonts. Load the real font metadata before identifying formula runs.
      const [operators, annotations] = await Promise.all([page.getOperatorList?.(),
        page.getAnnotations?.({ intent: "display" }).catch(() => []) ?? []]);
      const links = await readLinks(page, viewport, annotations);
      signal.throwIfAborted();
      const fonts = new Map(Object.keys(textContent.styles).flatMap((name) =>
        page.commonObjs?.has(name) ? [[name, page.commonObjs.get(name)] as const] : []
      ));
      const positions = new Map<typeof textContent.items[number], PdfGlyphPosition[]>();
      const visibleItems = filterVisiblePdfText(textContent.items, operators, OPS, optionalContent, fonts, positions);
      const measureContext = fonts.size ? document.createElement("canvas").getContext("2d") : null;
      const textItems = visibleItems.flatMap((item) => {
        if (!("str" in item)) return [];
        const fontFamily = textContent.styles[item.fontName]?.fontFamily || "Arial, sans-serif";
        return [{
          ...item,
          glyphs: positions.get(item),
          fontFamily,
          fontName: fonts.get(item.fontName)?.name ?? item.fontName,
          fontFace: item.fontName,
          fontAscent: textContent.styles[item.fontName]?.ascent,
          fontDescent: textContent.styles[item.fontName]?.descent,
          fontWeight: /bold|black|heavy|semibold|demi|CMBX|(?:NimbusRomNo9L|TimesNewRomanPS)-Medi/iu.test(`${fonts.get(item.fontName)?.name ?? item.fontName} ${fontFamily}`)
            ? 700
            : 400
        }];
      });
      const geometry = readPdfPageGeometry(operators, OPS, viewport, optionalContent);
      parsedPages[pageNumber - 1] = {
        page,
        links,
        marks: readPdfMarks(annotations, viewport),
        width: viewport.width,
        height: viewport.height,
        sourceText: normalizePdfTextItems(visibleItems.flatMap(item => "str" in item ? [item] : []), viewport)
          .filter(item => !isRotatedPdfText(item.transform)).map(item => item.str).join(" "),
        operatorCount: operators?.fnArray.length ?? 0,
        blocks: extractTextBlocks(normalizePdfTextItems(textItems, viewport), pageNumber, measureContext ? (item, text) => {
          measureContext.font = `${item.height || Math.abs(Number(item.transform[3])) || 10}px "${item.fontFace}"`;
          return measureContext.measureText(text);
        } : undefined, geometry.rules, geometry.cells, geometry.tableCells, links),
        textContent: { ...textContent, items: visibleItems }
      };
      parsedCount += 1;
      onProgress(parsedCount, pageNumber, viewport);
      // Cached PDF.js data can keep workers in a chain of microtasks. Leave
      // room for input, intersection callbacks and painting during extraction.
      if (performance.now() - lastYield >= 16 && parseCursor <= documentProxy.numPages) {
        lastYield = performance.now();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, documentProxy.numPages) }, () => parseWorker()));
  return parsedPages;
}
