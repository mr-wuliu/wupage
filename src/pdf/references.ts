import type { PdfDocumentPage } from "./document";
import { PDF_TOC_LOCATOR, type PdfTextBlock } from "./model";
import { endsReferenceSection, isReferenceHeading } from "./section-headings";

const LABEL = /^(?:\[\s*\d+\s*\]|\(\d+\)|\d{1,3}[.)、]?(?=\s)|[•●▪◦])\s*/u;
const AUTHOR = /^(?:\p{Lu}[\p{L}\p{M}'’‐-]+,?\s+\p{Lu}(?:[.,]|\s+\p{Lu}\b)|(?:\p{Lu}\.\s*){1,4}\p{Lu}\p{Ll})/u;
const AUTHOR_YEAR = /^\p{Lu}[\p{L}\p{M} ,.&'’‐–-]{1,180}\s+(?:\((?:1[5-9]|20)\d{2}[a-z]?\)\.|(?:1[5-9]|20)\d{2}[a-z]?\.\s+\p{Lu})/u;
const YEAR = /(?:^|[^\d.])(?:1[5-9]|20)\d{2}[a-z]?(?!\d|\.\d)/u;
const PUBLICATION = /(?:\bdoi\s*:|doi\.org\s*\/|10\.\d{4,9}\/|\barxiv\s*:|\b(?:isbn|issn)\b|\[(?:J|M|C|D|EB\/OL)\]|\b\d+\s*\(\d+\)\s*[:,]\s*\d+)/iu;
const CAPTION = /^(?:(?:fig(?:ure)?|table|listing|scheme)\.?\s*|[图圖表])(?:[a-z][.‐-])?(?:\d+|[ivxlcdm]+)(?=$|\s|[.():：])/iu;

// With a heading a single entry can suffice. Without one, require a local
// sequence of independent entries with both author/list and publication cues.
function evidence(text: string): "entry" | "fragment" | undefined {
  const label = LABEL.exec(text)?.[0] ?? "";
  const rest = text.slice(label.length);
  const author = AUTHOR.test(rest);
  const publication = PUBLICATION.test(rest);
  const year = YEAR.test(rest);
  const numbered = label && (/^[\[(]/u.test(label) || /[.,，。].*\p{L}/u.test(rest));
  const names = author || /^(?:\p{Lu}[\p{L}’'-]+,|\p{Lu}[\p{L}’'-]+ \p{Lu}[\p{L}’'-]+[.,])/u.test(rest);
  const authorYear = year && AUTHOR_YEAR.test(rest);
  if ((names && authorYear) || ((author || numbered) && (year || publication))) return "entry";
  if (author || publication || authorYear || /^\[\d+\]\s*\p{L}/u.test(text)
    || (label && year) || (year && /^[\p{Script=Han}\p{Script=Hangul}]{2,8}[.，、。]/u.test(rest))) return "fragment";
}

function hasContentsLocator(block: PdfTextBlock, page: PdfDocumentPage): boolean {
  const title = block.lines.at(-1)!;
  return page.blocks.some(({ text, lines }) => lines.length === 1 && PDF_TOC_LOCATOR.test(text.trim())
    && lines[0].x > title.x + title.width && Math.abs(lines[0].baselineY - title.baselineY) < block.fontSize * 0.4);
}

interface Region {
  block: PdfTextBlock;
  left: number;
  right: number;
  top: number;
  heading: boolean;
  boundary: boolean;
  signal: ReturnType<typeof evidence>;
}

function topDown(a: Region, b: Region): number {
  return b.top - a.top || a.left - b.left;
}

// Find disjoint spans of prose, not a projection of every label on the page.
// A centred running header or a table cell can otherwise bridge two columns.
function columnStarts(regions: Region[], width: number): number[] {
  const runs = regions.filter(({ block, signal, left, right }) =>
    (signal || block.lines.length > 1 || block.text.length >= 35) && right - left >= width * 0.2 && right - left < width * 0.56);
  const starts: number[] = [];
  let edge = -Infinity;
  for (const { left, right } of runs.sort((a, b) => a.right - b.right)) {
    if (left < edge) continue;
    if (edge > 0) {
      const end = Math.max(...runs.filter(run => run.right <= left).map(run => run.right));
      const start = Math.min(...runs.filter(run => run.left >= end).map(run => run.left));
      starts.push((end + start) / 2);
    }
    edge = right;
  }
  return starts;
}

// Full-width material divides the page into bands. Read down each column
// within a band without changing the block order used for rendering.
function readingOrder(page: PdfDocumentPage): Region[] {
  const regions: Region[] = [];
  for (const block of page.blocks) {
    const first = block.lines[0];
    if (!first || block.tocPart || block.tableCell || block.backgroundText) continue;
    const line = first.text.trim();
    if (CAPTION.test(line) || !block.translatable) continue;
    const heading = isReferenceHeading(line);
    const boundary = !heading && endsReferenceSection(line);
    if ((heading || boundary) && hasContentsLocator(block, page)) continue;
    const signal = evidence(block.text.trim());
    if (!heading && !boundary && (first.baselineY < page.height * 0.045 || first.baselineY > page.height * 0.94)
      && signal !== "entry") continue;
    regions.push({ block, heading, boundary, signal, top: first.baselineY, left: first.x, right: first.x + first.width });
  }
  const gutters = columnStarts(regions, page.width);
  if (!gutters.length) return regions.sort(topDown);
  const edges = [...gutters, Infinity];
  const column = (item: Region) => edges.findIndex(x => x >= (item.left + item.right) / 2);
  const ordered: Region[] = [], band: Region[] = [];
  const flush = () => {
    ordered.push(...band.sort((a, b) => column(a) - column(b) || topDown(a, b)));
    band.length = 0;
  };
  for (const region of regions.sort(topDown)) {
    const padding = region.block.fontSize * 2;
    if (gutters.some(x => region.left + padding < x && region.right - padding > x)) {
      flush();
      ordered.push(region);
    } else band.push(region);
  }
  flush();
  return ordered;
}

function startsList(regions: Region[], start: number): boolean {
  const first = regions[start];
  if (first.signal !== "entry") return false;
  let entries = 1;
  for (const item of regions.slice(start + 1, start + 8)) {
    if (item.boundary || item.heading) break;
    if (item.signal !== "entry" || Math.abs(item.block.fontSize / first.block.fontSize - 1) > 0.15
      || Math.abs(item.left - first.left) > first.block.fontSize * 2) continue;
    if (++entries >= 3 || (PUBLICATION.test(first.block.text) && PUBLICATION.test(item.block.text))) return true;
  }
  return false;
}

function followsHeading(regions: Region[], next: Region[] | undefined, start: number): boolean {
  const following = regions.slice(start + 1, start + 9);
  if (following.length < 8 && next) following.push(...next.slice(0, 8 - following.length));
  for (const item of following) {
    if (item.boundary || item.heading) break;
    if (item.signal) return true;
  }
  return false;
}

export function preserveReferences(pages: PdfDocumentPage[]): void {
  const sections = pages.map(readingOrder);
  let active = false, entrySize = 0;
  for (const [index, regions] of sections.entries()) {
    // A last entry can end with a short wrapped title on the next page.
    // Do not carry this exception across whole chapters without any entries.
    const continuation = active && !regions.some(item => item.signal);
    if (continuation && (regions.length > 2 || regions.some(item => item.block.lines.length > 3))) active = false;
    for (const [position, item] of regions.entries()) {
      const { block, heading, boundary, signal } = item;
      if (heading) {
        active = followsHeading(regions, sections[index + 1], position);
        entrySize = 0;
        continue;
      }
      const prominentTitle = !signal && block.fontWeight >= 600 && block.lines.length <= 2
        && block.fontSize > entrySize * 1.08 && block.text.length < 140;
      if (boundary || (active && entrySize && prominentTitle)) {
        active = false;
        continue;
      }
      if (!active && !startsList(regions, position)) continue;
      // Captions can be surrounded by small diagram labels or running headers.
      // Leave those independent of the bibliography flowing around them.
      if (active && !signal && entrySize && Math.abs(block.fontSize / entrySize - 1) > 0.2) continue;
      active = true;
      if (signal) entrySize = block.fontSize;
      block.translatable = false;
      block.preserveOriginal = true;
      block.role = "reference";
    }
    if (continuation && !regions.some(item => item.heading)) active = false;
  }
}
