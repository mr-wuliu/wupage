import type { PdfTextMeasure } from "./math";
import type { PdfTextItemLike } from "./model";
import { normalizePdfGlyphText } from "./visibility";

export function itemSize(item: PdfTextItemLike): number {
  return Math.max(1, item.height || Math.abs(Number(item.transform[3])) || 10);
}

// A justified run may contain a small lowered digit between normal letters.
// Measuring the whole string in the first font misplaces both crop edges.
export function sliceTextItem(item: PdfTextItemLike, start: number, end: number, measure?: PdfTextMeasure): PdfTextItemLike {
  const length = (s: string): number => normalizePdfGlyphText(s).length;
  const glyphs = item.glyphs && item.glyphs.length === length(item.str)
    ? item.glyphs.slice(length(item.str.slice(0, start)), length(item.str.slice(0, end))) : [];
  const str = item.str.slice(start, end);
  if (glyphs.length && glyphs[0].x <= glyphs.at(-1)!.x) {
    const main = glyphs.reduce((a, b) => b.height > a.height ? b : a);
    const left = glyphs[0].x, last = glyphs.at(-1)!;
    return { ...item, str, glyphs, width: last.x + last.width - left, height: main.height,
      transform: [1, 0, 0, main.height, left, main.y], hasEOL: end === item.str.length && item.hasEOL };
  }
  if (start === 0 && end === item.str.length) return item.glyphs ? { ...item, glyphs: undefined } : item;
  const measuredWidth = (text: string): number | undefined => {
    const metrics = measure?.(item, text);
    return typeof metrics === "number" ? metrics : metrics?.width;
  };
  const fullWidth = measuredWidth(item.str) || item.str.length;
  const left = (measuredWidth(item.str.slice(0, start)) ?? start) / fullWidth * (item.width ?? 0);
  const right = (measuredWidth(item.str.slice(0, end)) ?? end) / fullWidth * (item.width ?? 0);
  const transform = Array.from(item.transform);
  transform[4] = Number(transform[4]) + left;
  return { ...item, str, glyphs: undefined, transform, width: right - left, hasEOL: end === item.str.length && item.hasEOL };
}
