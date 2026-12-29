import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfTextItemLike } from "./model";

// Coordinates use the displayed crop box at scale 1, with the origin at the
// bottom left, just like the text extraction and the generated PDF pages.
export type PdfLinkTarget = { url: string } | { pageNumber: number; x: number; y: number };
export interface PdfLink {
  x: number;
  y: number;
  width: number;
  height: number;
  target: PdfLinkTarget;
}
export interface PdfLinkSpan { start: number; end: number; link: PdfLink }
export interface PdfPageLinks { original: PdfLink[]; translated: PdfLink[] }
type Geometry = Pick<ReturnType<PDFPageProxy["getViewport"]>, "width" | "height" | "transform">;
type Viewport = Geometry & Pick<ReturnType<PDFPageProxy["getViewport"]>, "viewBox">;

export function safePdfUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    if (url.protocol === "mailto:" && /^mailto:[\w.+-]+@[\w.-]+$/iu.test(url.href)) return url.href;
  } catch { /* Invalid links should not prevent opening a document. */ }
}

function point(view: Geometry, x: number, y: number) {
  const [a, b, c, d, e, f] = view.transform;
  return { x: a * x + c * y + e, y: view.height - (b * x + d * y + f) };
}

export function pdfLinkRect(view: Geometry, rect: readonly number[], target: PdfLinkTarget): PdfLink | undefined {
  if (rect.length !== 4 || !rect.every(Number.isFinite)) return;
  const a = point(view, rect[0], rect[1]), b = point(view, rect[2], rect[3]);
  const x = Math.max(0, Math.min(a.x, b.x)), y = Math.max(0, Math.min(a.y, b.y));
  const width = Math.min(view.width, Math.max(a.x, b.x)) - x;
  const height = Math.min(view.height, Math.max(a.y, b.y)) - y;
  if (width > 0 && height > 0) return { x, y, width, height, target };
}

// Some typesetters emit a URI annotation for every character of a URL.
// Keep those characters in a single protected run without bridging separate lines.
function joinAdjacentUrls(links: PdfLink[]): PdfLink[] {
  const joined: PdfLink[] = [];
  for (const link of links) {
    const last = joined.at(-1);
    if (last && "url" in last.target && "url" in link.target && last.target.url === link.target.url
      && Math.abs(link.y - last.y) < 0.5 && Math.abs(link.height - last.height) < 0.5
      && link.x >= last.x && link.x <= last.x + last.width + 0.5) {
      last.width = Math.max(last.width, link.x + link.width - last.x);
    } else joined.push(link);
  }
  return joined;
}

export function createPdfLinkReader(pdf: PDFDocumentProxy) {
  let names: ReturnType<PDFDocumentProxy["getDestinations"]> | undefined;
  const indexes = new Map<string, Promise<number>>();
  const views = new Map<number, Promise<Viewport>>();

  async function destination(dest: unknown): Promise<PdfLinkTarget | undefined> {
    if (typeof dest === "string") {
      names ??= pdf.getDestinations().catch(() => new Map());
      dest = (await names).get(dest) ?? await pdf.getDestination(dest);
    }
    if (!Array.isArray(dest)) return;
    const [ref, type, left, top] = dest;
    let index = ref;
    if (Number.isInteger(ref?.num) && Number.isInteger(ref.gen)) {
      const key = ref.num + ":" + ref.gen;
      if (!indexes.has(key)) indexes.set(key, pdf.getPageIndex(ref));
      index = await indexes.get(key);
    }
    if (!Number.isInteger(index) || index < 0 || index >= pdf.numPages) return;
    const pageNumber = index + 1;
    if (!views.has(pageNumber)) views.set(pageNumber, pdf.getPage(pageNumber).then(page => page.getViewport({ scale: 1 })));
    const view = await views.get(pageNumber)!;
    const [x0, , , y1] = view.viewBox;
    let x = x0, y = y1;
    switch (type?.name) {
      case "XYZ": x = left ?? x0; y = top ?? y1; break;
      case "FitH": case "FitBH": y = left ?? y1; break;
      case "FitV": case "FitBV": x = left ?? x0; break;
      case "FitR": x = left; y = dest[5]; break;
      case "Fit": case "FitB": return { pageNumber, x: 0, y: view.height };
      default: return;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const p = point(view, x, y);
    return { pageNumber, x: Math.max(0, Math.min(view.width, p.x)), y: Math.max(0, Math.min(view.height, p.y)) };
  }

  return async (page: PDFPageProxy, viewport: Viewport, entries?: Awaited<ReturnType<PDFPageProxy["getAnnotations"]>>): Promise<PdfLink[]> => {
    const annotations = entries ?? await page.getAnnotations?.({ intent: "display" }).catch(() => []) ?? [];
    const links = await Promise.all(annotations.map(async annotation => {
      if (annotation.subtype !== "Link" || !annotation.rect) return;
      const url = annotation.url && safePdfUrl(annotation.url);
      const target = url ? { url } : await destination(annotation.dest).catch(() => undefined);
      return target && pdfLinkRect(viewport, annotation.rect, target);
    }));
    return joinAdjacentUrls(links.filter((link): link is PdfLink => Boolean(link)));
  };
}

// Match the actual PDF runs, including partial runs. A formula placeholder
// represents a single indivisible image even though its token is many letters.
export function linkSpans(item: PdfTextItemLike, text: string, offset: number, links: readonly PdfLink[]): PdfLinkSpan[] {
  const [x, y] = [item.transform[4], item.transform[5]];
  const width = item.width ?? 0, height = item.height ?? Math.abs(item.transform[3]);
  const spans: PdfLinkSpan[] = [];
  for (const link of links) {
    if (x >= link.x + link.width || x + width <= link.x) continue;
    const overlap = Math.min(y + height * 0.85, link.y + link.height) - Math.max(y - height * 0.2, link.y);
    if (overlap < Math.min(height, link.height) * 0.4) continue;
    const letters = /^⟪WUPAGE\d+⟫$/u.test(text) ? [text] : Array.from(text);
    const glyphs = item.glyphs?.length === letters.length ? item.glyphs : undefined;
    let cursor = offset, start = -1, end = -1;
    for (const [i, letter] of letters.entries()) {
      const glyph = glyphs?.[i];
      const center = glyph ? glyph.x + glyph.width / 2 : x + (i + 0.5) * width / letters.length;
      if (center >= link.x && center < link.x + link.width && letter.trim()) {
        if (start < 0) start = cursor;
        end = cursor + letter.length;
      }
      cursor += letter.length;
    }
    if (start >= 0) spans.push({ start, end, link });
  }
  return spans;
}

export function mergeLinkSpans(text: string, spans: PdfLinkSpan[], boldEnd = 0): PdfLinkSpan[] {
  const output: PdfLinkSpan[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const previous = output.at(-1);
    if (previous && previous.link === span.link && !text.slice(previous.end, span.start).trim()) {
      previous.end = Math.max(previous.end, span.end);
    } else if (!previous || previous.end <= span.start) output.push(span);
  }
  // Formatting pairs must nest, never cross a run-in bold heading.
  return output.flatMap(span => span.start < boldEnd && span.end > boldEnd
    ? [{ ...span, end: boldEnd }, { ...span, start: boldEnd }] : [span]);
}
