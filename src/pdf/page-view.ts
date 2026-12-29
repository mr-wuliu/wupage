import { t } from "../shared/i18n";
import { TextLayer, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { readTranslationBlockEdit } from "./editor";
import type { PdfTextBlock } from "./model";
import type { PdfDocumentParagraphInput } from "./paragraph-flow";
import type { PdfQueuePage, PdfQueuePageStatus } from "./translation-queue";
import { originalReadingText } from "./search";
import type { PdfLink, PdfPageLinks } from "./links";
import type { PdfMark } from "./annotations";

export interface PdfPageState {
  importedMarks: PdfMark[];
  marks: PdfMark[];
  links: PdfPageLinks;
  pageNumber: number;
  operatorCount: number;
  row: HTMLElement;
  pdfWidth: number;
  pdfHeight: number;
  blocks: PdfTextBlock[];
  textContent: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
  canvas: HTMLCanvasElement;
  canvasShell: HTMLElement;
  originalTextLayer: HTMLElement;
  readableText?: HTMLElement;
  originalTextLayerObserver?: ResizeObserver;
  translatedCanvas: HTMLCanvasElement;
  translatedBaseCanvas: HTMLCanvasElement;
  backgroundTextCanvas?: HTMLCanvasElement;
  translatedCanvasShell: HTMLElement;
  translationLayer: HTMLElement;
  translationPrompt: HTMLElement;
  translationRetryButton: HTMLButtonElement;
  translationLayerObserver?: ResizeObserver;
  translations?: string[];
  translationContext?: string;
  renderedTranslationContext?: string;
  previewRequested?: boolean;
  openingScale?: number;
  exporting?: boolean;
  layoutEdits?: Map<string, ReturnType<typeof readTranslationBlockEdit>>;
  translationPending?: boolean;
  translationPaintPending?: boolean;
  translationProgress?: PdfQueuePageStatus;
  translationDraft?: { context: string; page: PdfQueuePage; inputs: Map<number, PdfDocumentParagraphInput> };
  renderViewport?: ReturnType<PDFPageProxy["getViewport"]>;
}

export function createPageState(
  rows: DocumentFragment,
  page: PDFPageProxy,
  pageNumber: number,
  operatorCount: number,
  blocks: PdfTextBlock[],
  textContent: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
  onRetry: (pageNumber: number) => void,
  links: PdfLink[] = [],
  marks: PdfMark[] = []
): PdfPageState {
  const viewport = page.getViewport({ scale: 1 });
  const row = document.createElement("article");
  row.className = "page-row";
  row.dataset.page = String(pageNumber);

  const originalPanel = document.createElement("section");
  originalPanel.className = "page-panel original-panel";
  originalPanel.setAttribute("aria-label", t("originalPage", pageNumber));
  const canvasShell = document.createElement("div");
  canvasShell.className = "canvas-shell";
  canvasShell.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", t("pdfPage", pageNumber));
  const originalTextLayer = document.createElement("div");
  originalTextLayer.className = "textLayer original-text-layer";
  canvasShell.append(canvas, originalTextLayer);
  // PDF.js can position each word, space or glyph in its own element.
  // Keep the exact positioned layer for selections and highlights, but
  // expose the same original text in reading order to accessibility clients.
  const readableText = textContent.items.length >= 256 ? document.createElement("div") : undefined;
  if (readableText) {
    readableText.className = "original-readable-text";
    readableText.setAttribute("role", "group");
    readableText.dir = "auto";
    originalTextLayer.setAttribute("aria-hidden", "true");
    canvasShell.append(readableText);
  }
  (readableText ?? originalTextLayer).setAttribute("aria-label", t("originalTextLayerForPage", pageNumber));
  originalPanel.append(canvasShell);

  const translatedPanel = document.createElement("section");
  translatedPanel.className = "page-panel translated-panel";
  translatedPanel.setAttribute("aria-label", t("translatedPage", pageNumber));
  const translatedCanvasShell = document.createElement("div");
  translatedCanvasShell.className = "canvas-shell translation-canvas-shell is-pending";
  translatedCanvasShell.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
  const translatedCanvas = document.createElement("canvas");
  translatedCanvas.setAttribute("aria-label", t("pdfTranslationPage", pageNumber));
  const translatedBaseCanvas = document.createElement("canvas");
  const translationLayer = document.createElement("div");
  translationLayer.className = "translation-text-layer";
  translationLayer.setAttribute("aria-label", t("editableTranslationForPage", pageNumber));
  const translationViewport = document.createElement("div");
  translationViewport.className = "translation-layer-viewport";
  translationViewport.append(translationLayer);
  const prompt = document.createElement("p");
  prompt.className = "translation-prompt";
  prompt.textContent = blocks.length ? t("thisPageHasNotBeenTranslatedStartTranslation") : t("noTranslatableTextFoundOnThisPage");
  const retryButton = document.createElement("button");
  retryButton.className = "translation-retry";
  retryButton.textContent = t("retryUnfinishedParagraphs");
  retryButton.setAttribute("aria-label", t("retryUnfinishedParagraphsOnPage", pageNumber));
  retryButton.hidden = true;
  retryButton.addEventListener("click", () => onRetry(pageNumber));
  translatedCanvasShell.append(translatedCanvas, translationViewport, prompt, retryButton);
  translatedPanel.append(translatedCanvasShell);

  row.append(originalPanel, translatedPanel);
  rows.append(row);
  // Links on illustrations and preserved source lines keep their PDF rectangles.
  const inline = new Set(blocks.flatMap(block => block.translatable ? block.links?.map(span => span.link) ?? [] : []));
  return {
    importedMarks: marks,
    marks: [...marks],
    links: { original: links, translated: links.filter(link => !inline.has(link)) },
    pageNumber,
    operatorCount,
    row,
    pdfWidth: viewport.width,
    pdfHeight: viewport.height,
    blocks,
    textContent,
    canvas,
    canvasShell,
    originalTextLayer,
    readableText,
    translatedCanvas,
    translatedBaseCanvas,
    translatedCanvasShell,
    translationLayer,
    translationPrompt: prompt,
    translationRetryButton: retryButton
  };
}

export async function renderOriginalTextLayer(
  pageState: PdfPageState,
  viewport: ReturnType<PDFPageProxy["getViewport"]>
): Promise<void> {
  const layer = pageState.originalTextLayer;
  layer.replaceChildren();
  layer.style.setProperty("--total-scale-factor", String(viewport.scale));
  layer.style.setProperty("--scale-round-x", "1px");
  layer.style.setProperty("--scale-round-y", "1px");
  const textLayer = new TextLayer({
    textContentSource: pageState.textContent,
    container: layer,
    viewport
  });
  await textLayer.render();
  if (pageState.readableText) pageState.readableText.textContent = originalReadingText(pageState.textContent);
  syncOriginalTextLayer(pageState, viewport.width);
  if (!pageState.originalTextLayerObserver) {
    pageState.originalTextLayerObserver = new ResizeObserver(() => {
      syncOriginalTextLayer(pageState, viewport.width);
    });
    pageState.originalTextLayerObserver.observe(pageState.canvasShell);
  }
}

function syncOriginalTextLayer(pageState: PdfPageState, internalWidth: number): void {
  if (!internalWidth) return;
  const displayedWidth = pageState.canvasShell.clientWidth || internalWidth;
  pageState.originalTextLayer.style.transform = `scale(${displayedWidth / internalWidth})`;
}
