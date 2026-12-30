import { isCjk, joinPdfLines } from "./model";

export interface PdfSearchPage {
  pageNumber: number;
  row: HTMLElement;
  textContent: { items: readonly ({ str: string; hasEOL?: boolean } | { type: string })[] };
  originalTextLayer: HTMLElement;
  translationLayer: HTMLElement;
  blocks: readonly { id: string; translatable: boolean }[];
  translations?: string[];
  translationDraft?: { page: { values: (string | undefined)[] } };
}

export interface PdfMatch {
  page: PdfSearchPage;
  blockId?: string;
  offset: number;
}

interface TextOffsets { starts: number[]; ends: number[] }
const graphemes = new Intl.Segmenter();

// PDF.js emits one span per text item and a br for each physical line end.
// Keep offsets into the unmodified DOM only for pages being highlighted.
export function foldPdfText(raw: string, offsets?: TextOffsets): string {
  if (!offsets && !/[\u00ad\u200b]|[-‐]\s*\n|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]\s/u.test(raw)) {
    return raw.replace(/\s+/gu, " ").normalize("NFKC").toLowerCase();
  }
  let text = "";
  for (const { 0: part, index } of raw.matchAll(/\u00ad\s*|\u200b|\s+|[^\s\u00ad\u200b]+/gu)) {
    if (part.startsWith("\u00ad") || part === "\u200b") continue;
    if (/^\s/u.test(part)) {
      const next = raw[index + part.length];
      if (isCjk(text.at(-1)) && isCjk(next)) continue;
      if (part.includes("\n") && /[-‐]$/u.test(text) && next) {
        const joined = joinPdfLines(text, next).slice(0, -1);
        if (!joined.endsWith(" ")) {
          text = joined;
          if (offsets) offsets.starts.length = offsets.ends.length = text.length;
          continue;
        }
      }
      text += " ";
      offsets?.starts.push(index);
      offsets?.ends.push(index + part.length);
      continue;
    }
    const folded = part.normalize("NFKC").toLowerCase();
    text += folded;
    if (!offsets) continue;
    if (folded.length === part.length) {
      for (let i = 0; i < folded.length; i++) {
        offsets.starts.push(index + i);
        offsets.ends.push(index + i + 1);
      }
    } else {
      // Ligatures expand and decomposed accents contract. Highlight the
      // whole grapheme even when only one of its letters was matched.
      for (const { segment, index: start } of graphemes.segment(part)) {
        const length = segment.normalize("NFKC").toLowerCase().length;
        for (let i = 0; i < length; i++) {
          offsets.starts.push(index + start);
          offsets.ends.push(index + start + segment.length);
        }
      }
    }
  }
  return text;
}

export function originalReadingText({ items }: PdfSearchPage["textContent"]): string {
  return items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
}

export function pdfOriginalText(page: PdfSearchPage): string {
  return foldPdfText(originalReadingText(page.textContent));
}

export function pdfTranslatedText(page: PdfSearchPage): Map<string, string> {
  const texts = new Map<string, string>();
  const values = page.translations ?? page.translationDraft?.page.values;
  values?.forEach((value, index) => {
    const block = page.blocks[index];
    if (block.translatable && value) {
      // Formatting tokens have no width. Inline equation canvases separate words.
      texts.set(block.id, foldPdfText(value.replace(/⟪WUPAGE(?:OPEN|CLOSE)\d+⟫/gu, "").replace(/⟪WUPAGE\d+⟫/gu, "\ufffc")));
    }
  });
  return texts;
}

export function findPdfMatches(page: PdfSearchPage, needle: string, original: string | undefined,
  translations: Map<string, string> | undefined): PdfMatch[] {
  const matches: PdfMatch[] = [];
  if (!needle) return matches;
  const collect = (text: string, blockId?: string) => {
    let offset = text.indexOf(needle);
    while (offset !== -1) {
      matches.push({ page, blockId, offset });
      offset = text.indexOf(needle, offset + needle.length);
    }
  };
  if (original) collect(original);
  translations?.forEach(collect);
  return matches;
}

// Read each mounted layer once. Never wrap or split text nodes in the editor
// or the original selection layer, both of which have other consumers.
export function pdfMatchRanges(root: HTMLElement, matches: PdfMatch[], length: number): Map<PdfMatch, Range> {
  const ranges = new Map<PdfMatch, Range>();
  const runs: { node: Text; start: number; end: number }[] = [];
  let raw = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && node.length) {
      runs.push({ node, start: raw.length, end: raw.length + node.length });
      raw += node.data;
    } else if (node instanceof HTMLBRElement) raw += "\n";
    else if (node instanceof HTMLCanvasElement) raw += "\ufffc";
  }
  const offsets: TextOffsets = { starts: [], ends: [] };
  foldPdfText(raw, offsets);
  let cursor = 0;
  for (const match of matches) {
    const start = offsets.starts[match.offset], end = offsets.ends[match.offset + length - 1];
    if (start === undefined || end === undefined) continue;
    while (runs[cursor] && runs[cursor].end <= start) cursor++;
    const first = runs[cursor];
    while (runs[cursor] && runs[cursor].end < end) cursor++;
    const last = runs[cursor];
    if (!first || !last || start < first.start || end < last.start) continue;
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    ranges.set(match, range);
  }
  return ranges;
}
