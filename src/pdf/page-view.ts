import { t } from "../shared/i18n";
import { TextLayer, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { readTranslationBlockEdit } from "./editor";
import type { PdfTextBlock } from "./model";
import type { PdfDocumentParagraphInput } from "./paragraph-flow";
import type { PdfQueuePage, PdfQueuePageStatus } from "./translation-queue";

export interface PdfPageState {
  pageNumber: number;
  row: HTMLElement;
  pdfWidth: number;
  pdfHeight: number;
  blocks: PdfTextBlock[];
  textContent: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
  canvas: HTMLCanvasElement;
  canvasShell: HTMLElement;
  originalTextLayer: HTMLElement;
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
  exporting?: boolean;
  layoutEdits?: Map<string, ReturnType<typeof readTranslationBlockEdit>>;
  translationPending?: boolean;
  translationProgress?: PdfQueuePageStatus;
  translationDraft?: { context: string; page: PdfQueuePage; inputs: Map<number, PdfDocumentParagraphInput> };
  renderViewport?: ReturnType<PDFPageProxy["getViewport"]>;
}

export function createPageState(
  rows: DocumentFragment,
  page: PDFPageProxy,
  pageNumber: number,
  blocks: PdfTextBlock[],
  textContent: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
  onRetry: (pageNumber: number) => void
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
  originalTextLayer.setAttribute("aria-label", t("originalTextLayerForPage", pageNumber));
  canvasShell.append(canvas, originalTextLayer);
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
  return {
    pageNumber,
    row,
    pdfWidth: viewport.width,
    pdfHeight: viewport.height,
    blocks,
    textContent,
    canvas,
    canvasShell,
    originalTextLayer,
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
