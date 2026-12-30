import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, PDFString, degrees, type PDFDict } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { markColors, readPdfMarks, type PdfMark } from "../src/pdf/annotations";
import { annotatedOriginal } from "../src/pdf/annotation-export";
import { buildRasterPdf } from "../src/pdf/export";
import { paintOriginalPage, renderPageWithoutText } from "../src/pdf/rendering";

async function sample(rotation = 0) {
  const doc = await PDFDocument.create();
  const p = doc.addPage([500, 400]);
  p.setCropBox(10, 40, 400, 300);
  p.setRotation(degrees(rotation));
  p.drawText("Read and annotate.", { x: 30, y: 95, size: 12 });
  const add = (data: PDFDict) => {
    const ref = doc.context.register(data);
    p.node.addAnnot(ref);
    return ref;
  };
  add(doc.context.obj({ Type: "Annot", Subtype: "Highlight", F: 4, Rect: [30, 180, 200, 220], C: [1, 1, 0],
    QuadPoints: [30, 220, 200, 220, 30, 202, 200, 202, 30, 198, 155, 198, 30, 180, 155, 180],
    Contents: PDFString.of("Old note"), T: PDFString.of("Alice") }));
  const parent = add(doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [235, 146, 255, 166], Contents: PDFString.of("Delete this") }));
  add(doc.context.obj({ Type: "Annot", Subtype: "Popup", Rect: [30, 60, 65, 75], Parent: parent }));
  add(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [22, 60, 65, 78], A: { S: "URI", URI: PDFString.of("https://example.org/") } }));
  add(doc.context.obj({ Type: "Annot", Subtype: "Square", Rect: [280, 120, 360, 160], C: [1, 0, 0], IC: [1, 0, 0] }));
  return doc.save();
}

const highlight: PdfMark = { kind: "Highlight", side: "original", color: markColors.pdfMarkPink, note: "复核📝\n下一行",
  quote: "New", rects: [[41, 52, 128, 70], [38, 72, 96, 90]] };

async function load(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, verbosity: 0 });
  const pdf = await task.promise, page = await pdf.getPage(1), view = page.getViewport({ scale: 1 });
  const entries = await page.getAnnotations();
  return { pdf, page, view, entries, marks: readPdfMarks(entries, view), close: () => task.destroy() };
}

describe("PDF annotations", () => {
  it.each([0, 90, 180, 270])("saves original comments in a rotated crop at %i degrees without flattening", async rotation => {
    const source = await load(await sample(rotation));
    try {
      const [old, sticky] = source.marks;
      expect(old).toMatchObject({ kind: "Highlight", color: "#ffff00", note: "Old note", author: "Alice" });
      expect(old.rects).toHaveLength(2);
      expect(sticky).toMatchObject({ kind: "Text", note: "Delete this" });
      const updated = { ...old, color: markColors.pdfMarkGreen, note: "改色 & 编辑" };
      const data = await annotatedOriginal(source.pdf, [{ pageNumber: 1, importedMarks: source.marks, marks: [updated, highlight] }]);
      const result = await load(data);
      try {
        expect(result.view.rotation).toBe(rotation);
        expect(result.marks).toHaveLength(2);
        expect(result.marks[0]).toMatchObject({ rects: old.rects, color: updated.color, note: updated.note, author: "Alice" });
        expect(result.marks[1]).toMatchObject({ rects: highlight.rects, color: highlight.color, note: highlight.note });
        expect(result.entries.map(entry => entry.subtype)).toEqual(expect.arrayContaining(["Link", "Square"]));
        expect(result.entries.some(entry => ["Text", "Popup"].includes(entry.subtype))).toBe(false);
        expect((await result.page.getTextContent()).items).toHaveLength(1);
        const cleared = await load(await annotatedOriginal(result.pdf, [{ pageNumber: 1, importedMarks: result.marks,
          marks: [{ ...result.marks[1], note: "" }] }]));
        try {
          expect(cleared.marks).toHaveLength(1);
          expect(cleared.marks[0]).toMatchObject({ note: "", rects: highlight.rects });
        } finally { await cleared.close(); }
      } finally { await result.close(); }
    } finally { await source.close(); }
  });

  it("removes editable marks from the underlying canvases but still renders other annotations", async () => {
    const source = await load(await sample());
    try {
      for (const paint of [paintOriginalPage, renderPageWithoutText]) {
        const canvas = createCanvas(400, 300);
        const rgb = (x: number, y: number) => Array.from(canvas.getContext("2d").getImageData(x, y, 1, 1).data.slice(0, 3));
        await paint(source.page, canvas as unknown as HTMLCanvasElement, source.view, () => true, source.marks);
        expect(rgb(100, 130)).toEqual([255, 255, 255]);
        expect(rgb(302, 200)).toEqual([255, 0, 0]);
      }
    } finally { await source.close(); }
  });

  it.each([[true, false], [false, false], [true, true], [false, true]])(
    "writes editable highlights and comments to the correct panel (both=%s, searchable=%s)", async (both, searchable) => {
      const bytes = await sample();
      const source = await load(bytes);
      const font = searchable ? new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf")) : undefined;
      const imageBytes = new Uint8Array(createCanvas(2, 2).toBuffer("image/png"));
      const marks = [...source.marks, { ...highlight, side: "translation" as const }];
      await source.close();
      const result = await load(await buildRasterPdf([{
        width: 400, height: 300, format: "png", imageBytes, original: both ? { imageBytes } : undefined, marks,
        scene: { unchanged: false, transform: [1, 0, 0, -1, -10, 340], images: [],
          text: [{ text: "译文", x: 44, y: 65, width: 31, size: 12, color: [0, 0, 0] }] }
      }], "Annotations", searchable ? bytes : undefined, font));
      try {
        expect(result.marks).toHaveLength(both ? 3 : 1);
        if (both) {
          expect(result.marks[0]).toMatchObject({ note: "Old note", rects: marks[0].rects });
          expect(result.marks[1]).toMatchObject({ kind: "Text", note: "Delete this" });
        }
        const dx = both ? 400 : 0;
        expect(result.marks.at(-1)).toMatchObject({ note: highlight.note, color: highlight.color,
          rects: highlight.rects.map(([l, t, r, b]) => [l + dx, t, r + dx, b]) });
        expect(result.entries.filter(entry => entry.subtype === "Highlight").every(entry => entry.hasAppearance)).toBe(true);
      } finally { await result.close(); }
    });
});
