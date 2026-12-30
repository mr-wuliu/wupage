import type { PdfTextItemLike } from "./model";
import { itemSize } from "./text-metrics";

interface Row {
  start: number;
  end: number;
  runs: PdfTextItemLike[];
  size: number;
  baseline: number;
}

// Keep raised affiliation keys with their line before math detection sees
// isolated letters, digits and the corresponding-author asterisk.
function visualRows(items: readonly PdfTextItemLike[]): Row[] {
  const rows: Row[] = [];
  for (const [index, item] of items.entries()) {
    if (!item.str.trim()) continue;
    const x = item.transform[4], y = item.transform[5], size = itemSize(item);
    const row = rows.at(-1);
    const last = row?.runs.at(-1);
    const em = Math.max(size, row?.size ?? 0);
    if (!row || !last || Math.abs(y - row.baseline) > em * 0.55
      || x < last.transform[4] - em * 0.25 || x > last.transform[4] + (last.width ?? 0) + em * 3) {
      rows.push({ start: index, end: index, runs: [item], size, baseline: y });
      continue;
    }
    row.runs.push(item);
    row.end = index;
    if (size > row.size) { row.size = size; row.baseline = y; }
  }
  return rows;
}

function raisedKey(item: PdfTextItemLike, row: Row): string | undefined {
  const rise = (item.transform[5] - row.baseline) / row.size;
  const key = item.str.trim();
  if (rise >= 0.15 && itemSize(item) < row.size * 0.9 && /^(?:[a-z]|\d{1,2})$/u.test(key)) return key;
}

function follows(previous: Row, next: Row): boolean {
  const gap = (previous.baseline - next.baseline) / previous.size;
  return gap >= 0.7 && gap <= 2.6 && !next.runs.some(item => item.preserveOriginal || item.tableCell);
}

function authorKeys(row: Row): string[] {
  const first = row.runs.findIndex(run => raisedKey(run, row) !== undefined);
  if (first <= 0) return [];
  // A regular sentence can also end with a numbered footnote. Check the
  // name before the first superscript rather than counting capitals in prose.
  const name = row.runs.slice(0, first).map(run => run.str.trim()).join(" ");
  if (!/^(?:\p{Lu}[\p{L}\p{M}.’'-]*\s+)+\p{Lu}[\p{L}\p{M}.’'-]*$|^\p{Script=Han}{2,}$/u.test(name)) return [];
  return row.runs.slice(first).map(run => raisedKey(run, row)).filter(key => key !== undefined);
}

function joinRuns(runs: PdfTextItemLike[]) {
  const first = runs[0];
  let str = "", right = first.transform[4];
  for (const run of runs) {
    const word = run.str.trim();
    if (run.transform[4] - right > itemSize(run) * 0.12 && !/^[,;.)]/u.test(word)) str += " ";
    str += word;
    right = Math.max(right, run.transform[4] + (run.width ?? 0));
  }
  return { ...first, str, width: right - first.transform[4], glyphs: undefined };
}

function preserveRow(row: Row): PdfTextItemLike {
  const line = joinRuns(row.runs);
  const top = Math.max(...row.runs.map(run => run.transform[5] + itemSize(run) * 0.95));
  const bottom = row.baseline - row.size * 0.28;
  const padding = row.size * 0.08;
  return {
    ...line, height: row.size, preserveOriginal: true,
    sourceBounds: { x: line.transform[4] - padding, y: bottom, width: line.width + padding * 2, height: top - bottom }
  };
}

// Only recognize a byline when the superscripts after the names recur as
// prefixes of smaller address lines below. A font change alone is ambiguous.
export function protectPdfByline(items: readonly PdfTextItemLike[]): readonly PdfTextItemLike[] {
  const rows = visualRows(items);
  for (let start = 1; start < rows.length; start++) {
    const size = rows[start].size;
    if (rows[start - 1].size < size * 1.08) continue;
    const keys = new Set<string>();
    let end = start;
    while (end < rows.length && follows(rows[end - 1], rows[end]) && Math.abs(rows[end].size / size - 1) < 0.1) {
      const labels = authorKeys(rows[end]);
      if (!labels.length) break;
      for (const label of labels) keys.add(label);
      end++;
    }
    if (!keys.size) continue;
    const addresses: Row[] = [];
    for (let i = end; i < rows.length && follows(rows[i - 1], rows[i]); i++) {
      const row = rows[i];
      const key = raisedKey(row.runs[0], row);
      if (row.size >= size * 0.95 || !key || !keys.has(key) || !row.runs.some(run => /\p{L}{2}/u.test(run.str))) break;
      addresses.push(row);
    }
    if (!addresses.length) continue;

    // One original crop per author line keeps names, punctuation and ID
    // icons aligned. Each preserved address key starts a separate paragraph.
    // Joining its text keeps short italic institution names out of math runs.
    return [
      ...items.slice(0, rows[start].start),
      ...rows.slice(start, end).map(preserveRow),
      ...addresses.flatMap(row => [{ ...row.runs[0], preserveOriginal: true }, joinRuns(row.runs.slice(1))]),
      ...items.slice(addresses.at(-1)!.end + 1)
    ];
  }
  return items;
}
