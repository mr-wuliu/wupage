import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { estimateForegroundColor, toCssRgb, type ForegroundColorSample, type RgbColor } from "./colors";
import { createEditableTranslationBlock, restoreTranslationBlockEdit, type EditableTranslationBlockOptions } from "./editor";
import { applyTranslationFit, fitTranslationBlocks, type TranslationFit } from "./text-fit";
import { validateTranslationLayout } from "./layout-quality";
import {
  findAvailableHorizontalLeft, findAvailableHorizontalRight, findAvailableVerticalBottom, getTranslatedBlockLayout
} from "./layout";
import type { PdfTextBlock } from "./model";
import { createFormulaImages, getFormulaViewportRect } from "./math-rendering";
import type { PdfPageState } from "./page-view";

// Only retain the latest scale's sampled colors. Canvas pixels, formula
// images and editable nodes must be releasable when a page leaves the view.
interface BlockColors {
  foreground: string;
  titleBackground?: RgbColor;
  formulaBackgrounds: RgbColor[];
}
const pageColors = new WeakMap<PdfPageState, { scale: number; colors: BlockColors[] }>();

// A completed translation owns its array until the translation settings
// change. Cache only initial fits, before collision repair. Always validate
// the live text again, including its inline formulas, on every mount.
const pageFits = new WeakMap<string[], { scale: number; transform: string; fits: TranslationFit[] }>();

function fitInsertedBlocks(page: PdfPageState, inserted: HTMLElement[], scale: number): void {
  if (!inserted.length) return;
  const { translations, translationLayer } = page;
  if (!translations || page.layoutEdits?.size || translationLayer.childElementCount !== inserted.length) {
    fitTranslationBlocks(inserted);
    return;
  }
  const transform = translationLayer.style.transform;
  const cached = pageFits.get(translations);
  if (cached && cached.scale === scale && cached.transform === transform && cached.fits.length === inserted.length) {
    inserted.forEach((block, index) => applyTranslationFit(block, cached.fits[index]));
    return;
  }
  const fits = fitTranslationBlocks(inserted);
  if (fits.length === inserted.length) pageFits.set(translations, { scale, transform, fits });
}

export function paintTranslatedPage(
  pageState: PdfPageState, onEdit: () => void, beginLayoutEdit?: EditableTranslationBlockOptions["beginLayoutEdit"]
): boolean {
  const renderViewport = pageState.renderViewport;
  const translations = pageState.translations ?? pageState.translationDraft?.page.values;
  if (!renderViewport || !translations) return false;
  const scale = renderViewport.width / pageState.pdfWidth;
  const viewport = {
    scale,
    convertToViewportPoint: (x: number, y: number): number[] => [x * scale, (pageState.pdfHeight - y) * scale]
  };

  const target = pageState.translatedCanvas;
  target.width = pageState.canvas.width;
  target.height = pageState.canvas.height;
  target.style.width = pageState.canvas.style.width;
  target.style.height = pageState.canvas.style.height;
  const context = target.getContext("2d", { alpha: false });
  if (!context) return false;
  context.drawImage(pageState.translatedBaseCanvas, 0, 0);
  if (pageState.backgroundTextCanvas) context.drawImage(pageState.backgroundTextCanvas, 0, 0);

  const originalContext = pageState.canvas.getContext("2d", { alpha: false });
  // PDF.js already measures the browser's enforced minimum font size. Use
  // enlarged text coordinates and an inverse layer transform, as its original
  // text layer does, so small PDF text remains editable at its intended size.
  // Firefox's CJK fallback fonts quantize tiny glyph metrics even when its
  // Latin minimum-font probe reports 1px. Keep fractional PDF text in a larger
  // coordinate space, then scale the whole layer back to the page geometry.
  const coordinateScale = Math.max(4, Number.parseFloat(pageState.originalTextLayer.style.getPropertyValue("--min-font-size")) || 1);
  pageState.translationLayer.dataset.coordinateScale = String(coordinateScale);
  pageState.translatedCanvasShell.className = "canvas-shell translation-canvas-shell is-rendered";
  syncTranslationLayer(pageState);

  const layouts = pageState.blocks.map((block) => ({
    block,
    cellRect: block.tableCell ? { x: block.tableCell.x * scale,
      y: (pageState.pdfHeight - block.tableCell.y - block.tableCell.height) * scale,
      width: block.tableCell.width * scale, height: block.tableCell.height * scale } : undefined,
    lineRects: block.backgroundText ? [] : [
      ...block.lines.map((line) => getViewportLineRect(line, viewport)),
      ...(block.formulas ?? []).map((formula) => getFormulaViewportRect(formula, viewport))
    ]
  }));
  const rectangleGroups = layouts.map((layout) => layout.lineRects);
  const cached = pageColors.get(pageState);
  const reuseColors = cached?.scale === scale;
  const samples = !reuseColors && originalContext
    ? colorSampler(originalContext, layouts.reduce((n, { block, lineRects }) => n + (block.translatable ? lineRects.length : 0), 0))
    : undefined;
  const colors = reuseColors ? cached.colors : layouts.map(({ block, cellRect, lineRects }) => {
    const background = (rect: typeof lineRects[number]): RgbColor =>
      samples ? sampleBackgroundColor(samples, rect, cellRect) : [255, 255, 255];
    const backgrounds = block.translatable ? lineRects.map(background) : [];
    return {
      foreground: samples && block.translatable ? sampleTextColor(samples, lineRects, backgrounds) : "#202826",
      titleBackground: block.tocPart === "title" ? backgrounds[0] : undefined,
      formulaBackgrounds: (block.formulas ?? []).map((formula, index) =>
        backgrounds[block.lines.length + index] ?? background(getFormulaViewportRect(formula, viewport)))
    };
  });
  if (samples) pageColors.set(pageState, { scale, colors });
  const titleBackgrounds: Array<{ x: number; y: number; width: number; height: number; color: RgbColor }> = [];
  // Fraction bars and some symbol outlines are vector paths, so suppressing
  // fillText alone leaves them behind at the formula's old inline position.
  layouts.forEach(({ block }, index) => {
    block.formulas?.forEach((formula, position) => {
      const rect = getFormulaViewportRect(formula, viewport);
      context.fillStyle = toCssRgb(colors[index].formulaBackgrounds[position]);
      context.fillRect(rect.x, rect.y, rect.width, rect.height);
    });
  });
  const translationContext = pageState.translationDraft?.context ?? pageState.translationContext;
  if (pageState.renderedTranslationContext !== translationContext) pageState.layoutEdits = undefined;
  const previousBlocks = new Map(pageState.renderedTranslationContext === translationContext
    ? [...pageState.translationLayer.querySelectorAll<HTMLElement>(".translation-block")].map(block => [block.dataset.blockId!, block] as const) : []);
  pageState.renderedTranslationContext = translationContext;
  for (const child of [...pageState.translationLayer.children]) {
    if (!previousBlocks.has((child as HTMLElement).dataset.blockId ?? "")) child.remove();
  }
  const inserted: HTMLElement[] = [];
  const order = new Map(layouts.map(({ block }, index) => [block.id, index]));
  layouts.forEach((layout, index) => {
    if (!layout.block.translatable || translations[index] === undefined) {
      // Copy original glyphs, including scripts and equation numbers. Replacing
      // them with ordinary canvas text would lose the PDF's math typography.
      // Italic references can paint beyond the extracted horizontal advance.
      const glyphPadding = layout.block.role === "reference" ? layout.block.fontSize * viewport.scale * 0.15 : 0;
      for (const rect of layout.lineRects) {
        const x = Math.max(0, Math.floor(rect.x - glyphPadding));
        const y = Math.max(0, Math.floor(rect.y));
        const width = Math.min(target.width - x, Math.ceil(rect.x + rect.width + glyphPadding) - x);
        const height = Math.min(target.height - y, Math.ceil(rect.y + rect.height) - y);
        if (width > 0 && height > 0) context.drawImage(pageState.canvas, x, y, width, height, x, y, width, height);
      }
      return;
    }
    const text = translations[index] ?? layout.block.text;
    const previousBlock = previousBlocks.get(layout.block.id);
    const reuseBlock = previousBlock?.dataset.translationValue === text;
    if (reuseBlock && layout.block.tocPart !== "title") return;
    const edit = pageState.layoutEdits?.get(layout.block.id);
    const { cellRect } = layout;
    const blockLayout = getTranslatedBlockLayout(
      context,
      !text.trim() && edit ? layout.block.text : text,
      layout.block,
      layout.lineRects,
      viewport.scale,
      findAvailableHorizontalRight(layout.block.tocPart === "title"
        ? rectangleGroups.map((rects, position) => layouts[position].block.tocPart === "leader" ? [] : rects)
        : rectangleGroups, index, target.width),
      target.width,
      findAvailableHorizontalLeft(rectangleGroups, index),
      cellRect
    );
    if (!reuseBlock) previousBlock?.remove();
    if (!blockLayout) return;
    if (layout.block.tocPart === "title") {
      // A longer translated title can use the beginning of the dotted run.
      // Clear that part after copying preserved glyphs, keeping the locator
      // at its original right edge and preventing dots behind the title.
      titleBackgrounds.push({ x: blockLayout.left, y: blockLayout.top, width: blockLayout.width,
        height: blockLayout.height, color: colors[index].titleBackground ?? [255, 255, 255] });
    }
    if (reuseBlock) return;
    const editableBlock = createEditableTranslationBlock(pageState.translationLayer, {
      id: layout.block.id,
      links: layout.block.links,
      beginLayoutEdit,
      text,
      color: colors[index].foreground,
      fontFamily: blockLayout.fontFamily,
      fontSize: blockLayout.fontSize * coordinateScale,
      fontWeight: layout.block.fontWeight,
      lineHeight: blockLayout.lineHeight * coordinateScale,
      textAlign: blockLayout.textAlign,
      hangingIndent: blockLayout.hangingIndent * coordinateScale,
      fontSizeStep: viewport.scale * coordinateScale,
      maximumAutoHeight: (Math.min(findAvailableVerticalBottom(rectangleGroups, index, target.height),
        cellRect ? cellRect.y + cellRect.height - scale * 0.75 : Infinity) - blockLayout.top) * coordinateScale,
      formulaImages: createFormulaImages(layout.block.formulas ?? [], pageState.canvas, viewport),
      left: blockLayout.left * coordinateScale,
      top: blockLayout.top * coordinateScale,
      width: blockLayout.width * coordinateScale,
      height: blockLayout.height * coordinateScale,
      onTextChange: (value) => {
        if (pageState.translations) pageFits.delete(pageState.translations);
        translations[index] = value;
        editableBlock.dataset.translationValue = value;
        onEdit();
      },
      onDelete: () => {
        if (pageState.translations) pageFits.delete(pageState.translations);
        translations[index] = "";
        pageState.layoutEdits?.delete(layout.block.id);
        onEdit();
      }
    });
    editableBlock.dataset.translationValue = text;
    const nextBlock = previousBlocks.size ? [...pageState.translationLayer.children].find(child =>
      (order.get((child as HTMLElement).dataset.blockId!) ?? -1) > index) : null;
    pageState.translationLayer.insertBefore(editableBlock, nextBlock ?? null);
    if (edit) restoreTranslationBlockEdit(editableBlock, edit, scale * coordinateScale);
    inserted.push(editableBlock);
  });
  fitInsertedBlocks(pageState, inserted, scale * coordinateScale);
  for (const rect of titleBackgrounds) {
    context.fillStyle = toCssRgb(rect.color);
    context.fillRect(rect.x, rect.y, rect.width, rect.height);
  }
  validateTranslationLayout(pageState.translationLayer, true);
  syncTranslationLayer(pageState);
  if (!pageState.translationLayerObserver) {
    pageState.translationLayerObserver = new ResizeObserver(() => syncTranslationLayer(pageState));
    pageState.translationLayerObserver.observe(pageState.translatedCanvasShell);
  }

  pageState.translationPrompt.hidden = true;
  pageState.translatedCanvasShell.className = "canvas-shell translation-canvas-shell is-rendered";
  return true;
}

function getViewportLineRect(
  line: PdfTextBlock["lines"][number],
  viewport: Pick<ReturnType<PDFPageProxy["getViewport"]>, "convertToViewportPoint">
): { x: number; y: number; width: number; height: number } {
  const start = viewport.convertToViewportPoint(
    line.sourceBounds?.x ?? line.x,
    line.sourceBounds?.y ?? line.baselineY - line.height * 0.24
  );
  const end = viewport.convertToViewportPoint(
    line.sourceBounds ? line.sourceBounds.x + line.sourceBounds.width : line.x + line.width,
    line.sourceBounds ? line.sourceBounds.y + line.sourceBounds.height : line.baselineY + line.height * 0.9
  );
  const rectangle = [start[0], start[1], end[0], end[1]];
  const left = Math.min(rectangle[0], rectangle[2]);
  const top = Math.min(rectangle[1], rectangle[3]);
  return {
    x: left,
    y: top,
    width: Math.max(2, Math.abs(rectangle[2] - rectangle[0])),
    height: Math.max(2, Math.abs(rectangle[3] - rectangle[1]))
  };
}

// Read a text-heavy page once. Bound the transient buffer to 16 MiB and
// keep sparse pages on small region reads. Both use the same sampling grid.
function colorSampler(context: CanvasRenderingContext2D, lines: number) {
  const { canvas } = context;
  const pixels = lines >= 8 && canvas.width * canvas.height <= 4 * 1024 * 1024
    ? context.getImageData(0, 0, canvas.width, canvas.height).data : undefined;
  return {
    canvas,
    region(x: number, y: number, width: number, height: number) {
      return pixels
        ? { pixels, offset: y * canvas.width + x, pitch: canvas.width }
        : { pixels: context.getImageData(x, y, width, height).data, offset: 0, pitch: width };
    }
  };
}

function sampleTextColor(
  context: ReturnType<typeof colorSampler>,
  rectangles: Array<{ x: number; y: number; width: number; height: number }>,
  backgrounds: RgbColor[]
): string {
  const samples: ForegroundColorSample[] = [];
  rectangles.forEach((rectangle, rectangleIndex) => {
    const x = Math.max(0, Math.floor(rectangle.x));
    const y = Math.max(0, Math.floor(rectangle.y));
    const width = Math.min(context.canvas.width - x, Math.max(1, Math.ceil(rectangle.width)));
    const height = Math.min(context.canvas.height - y, Math.max(1, Math.ceil(rectangle.height)));
    if (width <= 0 || height <= 0) return;
    const { pixels, offset, pitch } = context.region(x, y, width, height);
    const stride = Math.max(1, Math.floor((width * height) / 500));
    const background = backgrounds[rectangleIndex] ?? [255, 255, 255];
    for (let i = 0; i < width * height; i += stride) {
      const index = (offset + Math.floor(i / width) * pitch + i % width) * 4;
      const r = pixels[index];
      const g = pixels[index + 1];
      const b = pixels[index + 2];
      const alpha = pixels[index + 3];
      if (alpha < 100) continue;
      samples.push({ color: [r, g, b], background });
    }
  });
  const foreground = estimateForegroundColor(samples);
  return foreground ? toCssRgb(foreground) : "#202826";
}

function sampleBackgroundColor(
  context: ReturnType<typeof colorSampler>,
  rectangle: { x: number; y: number; width: number; height: number },
  cell?: { x: number; y: number; width: number; height: number }
): RgbColor {
  // Keep the sample off the grid lines and out of a differently shaded row.
  const left = Math.max(0, Math.floor(rectangle.x - 3), cell ? Math.ceil(cell.x + 1) : 0);
  const top = Math.max(0, Math.floor(rectangle.y - 3), cell ? Math.ceil(cell.y + 1) : 0);
  const right = Math.min(context.canvas.width - 1, Math.ceil(rectangle.x + rectangle.width + 3),
    cell ? Math.floor(cell.x + cell.width - 1) : Infinity);
  const bottom = Math.min(context.canvas.height - 1, Math.ceil(rectangle.y + rectangle.height + 3),
    cell ? Math.floor(cell.y + cell.height - 1) : Infinity);
  if (right < left || bottom < top) return [255, 255, 255];
  const counts = new Map<string, { color: RgbColor; count: number }>();
  const regionWidth = Math.max(1, right - left + 1);
  const regionHeight = Math.max(1, bottom - top + 1);
  const { pixels, offset, pitch } = context.region(left, top, regionWidth, regionHeight);
  const sample = (x: number, y: number): void => {
    const index = (offset + (y - top) * pitch + (x - left)) * 4;
    if (pixels[index + 3] < 100) return;
    const color: RgbColor = [pixels[index], pixels[index + 1], pixels[index + 2]];
    const key = color.map((channel) => Math.round(channel / 16)).join("-");
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { color, count: 1 });
  };
  const horizontalStep = Math.max(1, Math.floor((right - left) / 24));
  const verticalStep = Math.max(1, Math.floor((bottom - top) / 12));
  for (let x = left; x <= right; x += horizontalStep) {
    sample(x, top);
    sample(x, bottom);
  }
  for (let y = top; y <= bottom; y += verticalStep) {
    sample(left, y);
    sample(right, y);
  }
  const best = [...counts.values()].sort((a, b) => b.count - a.count)[0];
  return best?.color ?? [255, 255, 255];
}

function syncTranslationLayer(pageState: PdfPageState): void {
  const coordinateScale = Number(pageState.translationLayer.dataset.coordinateScale) || 1;
  const internalWidth = pageState.translatedCanvas.width * coordinateScale;
  const internalHeight = pageState.translatedCanvas.height * coordinateScale;
  if (!internalWidth || !internalHeight) return;
  const displayedWidth = pageState.translatedCanvasShell.clientWidth
    || Number.parseFloat(pageState.translatedCanvas.style.width)
    || internalWidth;
  pageState.translationLayer.style.width = `${internalWidth}px`;
  pageState.translationLayer.style.height = `${internalHeight}px`;
  const layerScale = displayedWidth / internalWidth;
  pageState.translationLayer.style.transform = `scale(${layerScale})`;
  pageState.translationLayer.style.setProperty("--translation-ui-scale", String(1 / layerScale));
}
