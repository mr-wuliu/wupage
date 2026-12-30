import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfPageState } from "./page-view";

// Displayed crop box at scale 1, top left origin. Store no DOM references:
// preview layers may be discarded, resized or rebuilt at any time.
export type MarkRect = [left: number, top: number, right: number, bottom: number];
export interface PdfMark {
  kind: "Highlight" | "Text";
  side: "original" | "translation";
  rects: MarkRect[];
  color: string;
  note: string;
  quote: string;
  sourceId?: string;
  author?: string;
  anchor?: { block: string; offset: number };
}

export const markColors = {
  pdfMarkYellow: "#ffdf20", pdfMarkGreen: "#35dc68", pdfMarkBlue: "#40c9ff",
  pdfMarkPink: "#ff80bd", pdfMarkRed: "#ff5252"
};

type Viewport = ReturnType<PDFPageProxy["getViewport"]>;
export function readPdfMarks(annotations: Awaited<ReturnType<PDFPageProxy["getAnnotations"]>>, viewport: Viewport): PdfMark[] {
  const result: PdfMark[] = [];
  for (const item of annotations) {
    if (item.subtype !== "Highlight" && item.subtype !== "Text" || !item.id
      || item.annotationFlags & (1 | 2 | 32) || item.inReplyTo) continue;
    const rects: MarkRect[] = [];
    const add = (x: number, y: number, x2: number, y2: number) => {
      const [a, b] = viewport.convertToViewportPoint(x, y);
      const [c, d] = viewport.convertToViewportPoint(x2, y2);
      const left = Math.max(0, Math.min(a, c)), top = Math.max(0, Math.min(b, d));
      const right = Math.min(viewport.width, Math.max(a, c)), bottom = Math.min(viewport.height, Math.max(b, d));
      if (right > left && bottom > top) rects.push([left, top, right, bottom]);
    };
    // PDF.js normalizes each quadrilateral to TL, TR, BL, BR.
    const points = item.quadPoints;
    if (points?.length) {
      for (let i = 0; i + 7 < points.length; i += 8) add(points[i], points[i + 1], points[i + 6], points[i + 7]);
    } else if (item.rect?.length === 4) add(item.rect[0], item.rect[1], item.rect[2], item.rect[3]);
    if (!rects.length) continue;
    const color = item.color?.length === 3
      ? "#" + Array.from(item.color as Uint8ClampedArray, value => value.toString(16).padStart(2, "0")).join("")
      : markColors.pdfMarkYellow;
    result.push({ kind: item.subtype, side: "original", sourceId: item.id, color, rects,
      quote: item.overlaidText ?? "", note: item.contentsObj?.str ?? "", author: item.titleObj?.str });
  }
  return result;
}

function rangeRects(range: Range, page: PdfPageState, shell: HTMLElement): MarkRect[] {
  const box = shell.getBoundingClientRect();
  if (!box.width || !box.height) return [];
  const sx = page.pdfWidth / box.width, sy = page.pdfHeight / box.height;
  const rects: MarkRect[] = [];
  for (const rect of range.getClientRects()) {
    const left = Math.max(0, (rect.left - box.left) * sx), top = Math.max(0, (rect.top - box.top) * sy);
    const right = Math.min(page.pdfWidth, (rect.right - box.left) * sx);
    const bottom = Math.min(page.pdfHeight, (rect.bottom - box.top) * sy);
    if (right - left < 0.1 || bottom <= top) continue;
    // A range can include the same span and its text, or one span per glyph.
    // Join adjacent fragments on a line without bridging columns.
    const last = rects.at(-1);
    if (last && Math.abs(last[1] - top) < 0.8 && Math.abs(last[3] - bottom) < 0.8
      && left <= last[2] + 1 && right >= last[0] - 1) {
      last[0] = Math.min(left, last[0]);
      last[2] = Math.max(right, last[2]);
    } else rects.push([left, top, right, bottom]);
  }
  return rects;
}

export function captureMark(pages: PdfPageState[], selection = window.getSelection()) {
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0), common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const root = element?.closest<HTMLElement>(".original-text-layer, .translation-block-text");
  const row = root?.closest<HTMLElement>(".page-row");
  const page = pages[Number(row?.dataset.page) - 1];
  if (!root || !page || page.row !== row) return;
  const original = root === page.originalTextLayer;
  if (!original && !page.translationLayer.contains(root)) return;
  const quote = original ? selection.toString() : range.toString();
  if (!quote.trim()) return;
  const shell = original ? page.canvasShell : page.translatedCanvasShell;
  const rects = rangeRects(range, page, shell);
  if (!rects.length) return;
  const mark: PdfMark = { kind: "Highlight", side: original ? "original" : "translation",
    rects, quote, color: markColors.pdfMarkYellow, note: "" };
  if (!original) {
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    mark.anchor = { block: root.closest<HTMLElement>(".translation-block")!.dataset.blockId!, offset: prefix.toString().length };
  }
  return { page, mark, shell };
}

// Re-anchor after a font change, move, text edit or lazy remount. Never put
// a note over unrelated replacement text if its original quote disappeared.
export function translatedMarkRects(page: PdfPageState, mark: PdfMark): MarkRect[] {
  if (!mark.anchor) return mark.rects;
  const { block, offset } = mark.anchor;
  const root = [...page.translationLayer.children].find(child => (child as HTMLElement).dataset.blockId === block)
    ?.querySelector<HTMLElement>(".translation-block-text");
  if (!root) return [];
  const text = root.textContent ?? "";
  let start = offset;
  if (!text.startsWith(mark.quote, start)) {
    start = text.indexOf(mark.quote);
    if (start < 0 || text.indexOf(mark.quote, start + 1) >= 0) return [];
  }
  const end = start + mark.quote.length, range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let position = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = position + (node as Text).length;
    if (position <= start && start < next) range.setStart(node, start - position);
    if (end <= next) {
      range.setEnd(node, end - position);
      return rangeRects(range, page, page.translatedCanvasShell);
    }
    position = next;
  }
  return [];
}
