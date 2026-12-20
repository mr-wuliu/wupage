import { OPS, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractTextBlocks, normalizePdfTextItems, type PdfTextBlock } from "./model";
import { filterVisiblePdfText, type PdfGlyphPosition } from "./visibility";
import { readPdfPageGeometry } from "./math-structure";

export async function preparePdfPages(
  documentProxy: PDFDocumentProxy,
  signal: AbortSignal,
  onProgress: (count: number) => void
) {
  const optionalContent = await documentProxy.getOptionalContentConfig?.({ intent: "display" });
  signal.throwIfAborted();
  const parsedPages = Array<{
    page: PDFPageProxy;
    operatorCount: number;
    blocks: PdfTextBlock[];
    textContent: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
  }>(documentProxy.numPages);
  let parseCursor = 1;
  let parsedCount = 0;
  async function parseWorker(): Promise<void> {
    while (parseCursor <= documentProxy.numPages) {
      signal.throwIfAborted();
      const pageNumber = parseCursor;
      parseCursor += 1;
      const page = await documentProxy.getPage(pageNumber);
      const textContent = await page.getTextContent();
      signal.throwIfAborted();
      // The fallback CSS family hides the distinction between prose and math
      // fonts. Load the real font metadata before identifying formula runs.
      const operators = await page.getOperatorList?.();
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
      const viewport = page.getViewport({ scale: 1 });
      const geometry = readPdfPageGeometry(operators, OPS, viewport, optionalContent);
      parsedPages[pageNumber - 1] = {
        page,
        operatorCount: operators?.fnArray.length ?? 0,
        blocks: extractTextBlocks(normalizePdfTextItems(textItems, viewport), pageNumber, measureContext ? (item, text) => {
          measureContext.font = `${item.height || Math.abs(Number(item.transform[3])) || 10}px "${item.fontFace}"`;
          return measureContext.measureText(text);
        } : undefined, geometry.rules, geometry.cells, geometry.tableCells),
        textContent: { ...textContent, items: visibleItems }
      };
      parsedCount += 1;
      onProgress(parsedCount);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, documentProxy.numPages) }, () => parseWorker()));
  return parsedPages;
}
