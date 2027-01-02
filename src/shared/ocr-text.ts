import type { OcrLine } from "./ocr";

const CJK_CHARACTER = /[\u2e80-\u2fff\u3000-\u303f\u3040-\u30ff\u3100-\u312f\u31a0-\u31bf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;
const MEANINGFUL_CHARACTER = /[\p{L}\p{N}]/u;
/** Trailing punctuation that shows the sentence continues on the next line. */
const CONTINUATION_END = /[,，、;；:：\-–—]$/u;

interface TextBox {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
}

function toTextBox(line: OcrLine): TextBox | undefined {
  if (!line || typeof line.text !== "string" || (typeof line.score === "number" && line.score < 0.6)) return undefined;
  const text = line.text.replace(/\s+/g, " ").trim();
  if (!text || !MEANINGFUL_CHARACTER.test(text) || !Array.isArray(line.poly) || line.poly.length !== 4) return undefined;
  let left = Number.POSITIVE_INFINITY, top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY, bottom = Number.NEGATIVE_INFINITY;
  for (const point of line.poly) {
    if (!Array.isArray(point) || point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return undefined;
    left = Math.min(left, point[0]);
    right = Math.max(right, point[0]);
    top = Math.min(top, point[1]);
    bottom = Math.max(bottom, point[1]);
  }
  const height = bottom - top;
  if (!(height > 0) || !(right > left)) return undefined;
  return { text, left, right, top, bottom, height };
}

/** Join two fragments of continuous prose, undoing visual line wraps. */
function joinText(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  // A hyphenated word wrapped onto the next line: "transla-" + "tion".
  if (/[A-Za-z]-$/.test(left) && /^[a-z]/.test(right)) return left.slice(0, -1) + right;
  const last = left.at(-1) ?? "";
  const first = right[0] ?? "";
  if (CJK_CHARACTER.test(last) || CJK_CHARACTER.test(first)) return left + right;
  return `${left} ${right}`;
}

/**
 * Convert raw OCR lines from an image into readable plain text.
 * Lines are ordered top-to-bottom and left-to-right, wrapped lines are joined
 * back into paragraphs, and paragraph breaks are inferred from vertical gaps,
 * first-line indentation and short sentence-ending lines.
 */
export function ocrLinesToText(lines: OcrLine[]): string {
  const boxes = lines.flatMap((line) => {
    const box = toTextBox(line);
    return box ? [box] : [];
  });
  if (!boxes.length) return "";
  const heights = boxes.map((box) => box.height).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] || 1;

  const sorted = [...boxes].sort((a, b) => a.top - b.top || a.left - b.left);
  const rows: TextBox[][] = [];
  for (const box of sorted) {
    const row = rows.at(-1);
    const anchor = row?.[0];
    if (row && anchor) {
      const overlap = Math.min(anchor.bottom, box.bottom) - Math.max(anchor.top, box.top);
      if (overlap >= Math.min(anchor.height, box.height) * 0.5) { row.push(box); continue; }
    }
    rows.push([box]);
  }

  const merged: TextBox[] = rows.map((row) => {
    row.sort((a, b) => a.left - b.left);
    let text = row[0]!.text;
    for (let index = 1; index < row.length; index++) {
      text = joinText(text, row[index]!.text);
    }
    const rowHeights = row.map((item) => item.height).sort((a, b) => a - b);
    return {
      text,
      left: Math.min(...row.map((item) => item.left)),
      right: Math.max(...row.map((item) => item.right)),
      top: Math.min(...row.map((item) => item.top)),
      bottom: Math.max(...row.map((item) => item.bottom)),
      height: rowHeights[Math.floor(rowHeights.length / 2)] || median
    };
  });

  const columnRight = Math.max(...merged.map((line) => line.right));
  const paragraphs: string[] = [];
  let current: TextBox[] = [];
  const flush = () => {
    if (!current.length) return;
    paragraphs.push(current.map((line) => line.text).reduce((text, value) => joinText(text, value), ""));
    current = [];
  };
  for (const line of merged) {
    const previous = current.at(-1);
    if (previous) {
      const blockLeft = current[0]!.left;
      const gap = line.top - previous.bottom;
      const indented = line.left - blockLeft > median * 1.6;
      // A heading set in a larger type than the body starts a new paragraph.
      const fontChanged = Math.max(line.height, previous.height) > Math.min(line.height, previous.height) * 1.35;
      // A line that stops well short of the column edge ends a paragraph unless
      // its trailing punctuation shows the sentence continues below.
      const shortPrevious = previous.right < columnRight - median * 2.5 && !CONTINUATION_END.test(previous.text);
      if (gap > median * 0.9
        || fontChanged
        || (indented && gap > -median * 0.2)
        || (shortPrevious && gap > median * 0.15 && line.left < blockLeft + median * 0.8)) {
        flush();
      }
    }
    current.push(line);
  }
  flush();
  return paragraphs.join("\n\n");
}
