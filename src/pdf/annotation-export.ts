import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString, type PDFPage } from "pdf-lib";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfPageState } from "./page-view";
import type { PdfMark, MarkRect } from "./annotations";
import { t } from "../shared/i18n";

type ToPage = (x: number, y: number) => number[];
const key = PDFName.of;

function applyStyle(page: PDFPage, dict: PDFDict, mark: PdfMark, rects: MarkRect[]) {
  const { context } = page.doc;
  const rgb = [1, 3, 5].map(i => Number.parseInt(mark.color.slice(i, i + 2), 16) / 255);
  dict.set(key("C"), context.obj(rgb));
  dict.set(key("M"), PDFString.fromDate(new Date()));
  dict.delete(key("RC"));
  if (mark.note) dict.set(key("Contents"), PDFHexString.fromText(mark.note));
  else dict.delete(key("Contents"));
  dict.delete(key("AP"));
  if (mark.kind !== "Highlight") return;
  // Supply a standard appearance as well as QuadPoints for readers that
  // don't synthesize highlights. All operators use numeric geometry only.
  const paths = rects.map(([x, y, r, top]) => [x, y, r - x, top - y].map(v => v.toFixed(4)).join(" ") + " re");
  const appearance = context.flateStream(["/GS gs", rgb.join(" ") + " rg", ...paths, "f"].join("\n"), {
    Type: "XObject", Subtype: "Form", FormType: 1, BBox: dict.get(key("Rect"))!,
    Resources: { ExtGState: { GS: { Type: "ExtGState", BM: "Multiply", ca: 0.55 } } }
  });
  dict.set(key("CA"), context.obj(0.55));
  dict.set(key("AP"), context.obj({ N: context.register(appearance) }));
}

function writeMark(page: PDFPage, mark: PdfMark, convert: ToPage, existing?: PDFDict) {
  const { context } = page.doc;
  const rects = mark.rects.map(([left, top, right, bottom]): MarkRect => {
    const [x, y] = convert(left, top), [u, v] = convert(right, bottom);
    return [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)];
  });
  if (!rects.length) return;
  const box = rects.reduce(([x, y, r, t], [a, b, c, d]) =>
    [Math.min(x, a), Math.min(y, b), Math.max(r, c), Math.max(t, d)]);
  const dict = existing ?? context.obj({
    Type: "Annot", Subtype: mark.kind, Rect: box, P: page.ref, F: 4, Border: [0, 0, 0],
    T: PDFHexString.fromText(mark.author || "WuPage"), CreationDate: PDFString.fromDate(new Date()),
    NM: PDFString.of(crypto.randomUUID())
  });
  if (mark.kind === "Highlight") {
    dict.set(key("Rect"), context.obj(box));
    dict.set(key("QuadPoints"), context.obj(rects.flatMap(([x, y, r, t]) => [x, t, r, t, x, y, r, y])));
  } else if (!existing) dict.set(key("Name"), key("Comment"));
  applyStyle(page, dict, mark, rects);
  if (!existing) page.node.addAnnot(context.register(dict));
}

// Only write marks for panels actually included in this export. A source
// highlight has no reliable character-level correspondence in a translation.
export function writePdfMarks(page: PDFPage, marks: PdfMark[] | undefined, translationX: number): void {
  for (const mark of marks ?? []) {
    if (!translationX && mark.side === "original") continue;
    const dx = mark.side === "translation" ? translationX : 0;
    writeMark(page, mark, (x, y) => [x + dx, page.getHeight() - y]);
  }
}

function sourceEntries(page: PDFPage, imported: PdfMark[]) {
  const array = page.node.lookupMaybe(key("Annots"), PDFArray);
  const entries = new Map<string, PDFDict>();
  if (!array) return entries;
  const direct = imported.filter(mark => mark.sourceId?.startsWith("annot_"));
  for (let i = 0; i < array.size(); i++) {
    const dict = array.lookup(i);
    if (!(dict instanceof PDFDict)) continue;
    const ref = array.get(i);
    if (ref instanceof PDFRef) entries.set(ref.objectNumber + "R" + (ref.generationNumber || ""), dict);
    else {
      const index = direct.findIndex(mark => key(mark.kind) === dict.get(key("Subtype")));
      if (index >= 0) entries.set(direct.splice(index, 1)[0].sourceId!, dict);
    }
  }
  return entries;
}

function removeEntries(page: PDFPage, removed: Set<PDFDict>) {
  const array = page.node.lookup(key("Annots"), PDFArray);
  // Popups and threaded replies must not be left pointing at a deleted mark.
  for (let size = -1; size !== removed.size;) {
    size = removed.size;
    for (let i = 0; i < array.size(); i++) {
      const dict = array.lookup(i);
      if (dict instanceof PDFDict && (removed.has(dict.lookup(key("Parent")) as PDFDict)
        || removed.has(dict.lookup(key("IRT")) as PDFDict))) removed.add(dict);
    }
  }
  for (let i = array.size() - 1; i >= 0; i--) {
    if (!removed.has(array.lookup(i) as PDFDict)) continue;
    const ref = array.get(i);
    array.remove(i);
    if (ref instanceof PDFRef) page.doc.context.delete(ref);
  }
}

// Keep the original page tree, crop, rotation, links and other annotation
// subtypes. Only touch edited marks. No translation or font download needed.
export async function annotatedOriginal(pdf: PDFDocumentProxy, pages: Pick<PdfPageState, "pageNumber" | "marks" | "importedMarks">[]) {
  const bytes = await pdf.getData();
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  let changed = false;
  for (const { pageNumber, marks, importedMarks } of pages) {
    const current = marks.filter(mark => mark.side === "original");
    if (current.length === importedMarks.length && current.every((mark, i) => mark === importedMarks[i])) continue;
    changed = true;
    const page = doc.getPage(pageNumber - 1);
    const view = (await pdf.getPage(pageNumber)).getViewport({ scale: 1 });
    const convert: ToPage = (x, y) => view.convertToPdfPoint(x, y);
    const entries = sourceEntries(page, importedMarks);
    const active = new Map(current.map(mark => [mark.sourceId, mark]));
    const removed = new Set<PDFDict>();
    for (const mark of importedMarks) {
      const replacement = active.get(mark.sourceId);
      if (mark === replacement) continue;
      const dict = entries.get(mark.sourceId!);
      if (!dict || dict.get(key("Subtype")) !== key(mark.kind)) throw new Error(t("pdfMarkMissing"));
      if (replacement) writeMark(page, replacement, convert, dict);
      else removed.add(dict);
    }
    if (removed.size) removeEntries(page, removed);
    for (const mark of current) if (!mark.sourceId) writeMark(page, mark, convert);
  }
  return changed ? doc.save({ updateFieldAppearances: false }) : bytes;
}
