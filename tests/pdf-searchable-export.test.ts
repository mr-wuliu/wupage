import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import fontkit from "@pdf-lib/fontkit";
import { describe, expect, it, vi } from "vitest";
import { PDFDocument, StandardFonts, PDFName, PDFRawStream, PDFDict, PDFString, degrees, decodePDFRawStream } from "pdf-lib";
import { removePdfText } from "../src/pdf/content-stream";
import { buildSearchablePdf } from "../src/pdf/vector-export";
import { buildRasterPdf, type RasterPdfPage } from "../src/pdf/export";

// fontkit reads OpenType containers rather than standalone PDF CFF streams.
// Reuse the fixture's container, pointing only its CFF record at the exported
// outlines. No checksums or metrics are needed to inspect paths by glyph ID.
function fontWithCff(container: Uint8Array, cff: Uint8Array) {
  const bytes = new Uint8Array(container.length + cff.length);
  bytes.set(container);
  bytes.set(cff, container.length);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const offset = 12 + i * 16;
    if (new TextDecoder().decode(bytes.subarray(offset, offset + 4)) !== "CFF ") continue;
    view.setUint32(offset + 8, container.length);
    view.setUint32(offset + 12, cff.length);
    return fontkit.create(bytes);
  }
  throw new Error("Missing CFF table in the test font");
}

describe("bilingual PDF export", () => {
  it.each([false, true])("renders both panels in order when using images (font fallback: %s)", async searchable => {
    const sample = (color: string) => {
      const canvas = createCanvas(2, 2), context = canvas.getContext("2d");
      context.fillStyle = color;
      context.fillRect(0, 0, 2, 2);
      return new Uint8Array(canvas.toBuffer("image/png"));
    };
    const font = searchable ? new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf")) : undefined;
    const fallback = vi.fn();
    const bytes = await buildRasterPdf([{
      width: 50, height: 80, format: "png", imageBytes: sample("blue"), original: { imageBytes: sample("red") },
      scene: { unchanged: false, transform: [1, 0, 0, -1, 0, 80], images: [],
        text: [{ text: "。", x: 10, y: 20, width: 12, size: 12, color: [0, 0, 0] }] }
    }], "Bilingual", undefined, font, fallback);
    if (searchable) expect(fallback).toHaveBeenCalledWith([1]);
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const output = getDocument({ data: bytes });
    try {
      const page = await (await output.promise).getPage(1);
      expect(page.view).toEqual([0, 0, 100, 80]);
      const canvas = createCanvas(100, 80);
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport: page.getViewport({ scale: 1 }) }).promise;
      const pixel = (x: number) => Array.from(canvas.getContext("2d").getImageData(x, 40, 1, 1).data);
      expect(pixel(25)).toEqual([255, 0, 0, 255]);
      expect(pixel(75)).toEqual([0, 0, 255, 255]);
    } finally { await output.destroy(); }
  });

  it.each([0, 90])("keeps the original and translation searchable in their own halves at %i degrees", async rotation => {
    const source = await PDFDocument.create();
    const page = source.addPage([400, 500]);
    page.setCropBox(40, 60, 200, 300);
    page.setRotation(degrees(rotation));
    page.drawText("Source", { x: 70, y: 120, size: 12, rotate: degrees(rotation) });
    page.node.addAnnot(source.context.register(source.context.obj({
      Type: "Annot", Subtype: "Link", Rect: [30, 90, 80, 110],
      A: { S: "URI", URI: PDFString.of("https://example.invalid/") }
    })));
    source.addPage([100, 200]).drawText("42", { x: 10, y: 30, size: 10 });
    const original = await source.save();
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const input = getDocument({ data: original.slice() });
    const { width, height, transform } = (await (await input.promise).getPage(1)).getViewport({ scale: 1 });
    await input.destroy();
    const loadImage = vi.fn(async () => { throw new Error("Expected vector content"); });
    const font = new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf"));
    const bytes = await buildSearchablePdf([
      { width, height, format: "png", loadImage, original: { loadImage }, scene: {
        unchanged: false, transform: Array.from(transform), images: [],
        text: [{ text: "译文", x: 20, y: 80, width: 30, size: 14, color: [0, 0, 0] }]
      } },
      { width: 100, height: 200, format: "png", loadImage, original: { loadImage },
        scene: { unchanged: true, transform: [1, 0, 0, -1, 0, 200], text: [], images: [] } }
    ], "Bilingual", original, font);
    const output = getDocument({ data: bytes });
    try {
      const pdf = await output.promise;
      expect(pdf.numPages).toBe(2);
      const first = await pdf.getPage(1);
      expect(first.view).toEqual([0, 0, width * 2, height]);
      const text = (await first.getTextContent()).items.flatMap(item =>
        "str" in item && item.str ? [[item.str, item.transform[4], item.transform[5]]] : []);
      expect(text).toEqual([["Source", rotation ? 60 : 30, rotation ? 170 : 60], ["译文", width + 20, height - 80]]);
      const left = rotation ? [30, 160, 50, 200] : [0, 30, 40, 50];
      expect((await first.getAnnotations()).map(link => link.rect)).toEqual([left, [left[0] + width, left[1], left[2] + width, left[3]]]);
      const unchanged = await pdf.getPage(2);
      expect(unchanged.view).toEqual([0, 0, 200, 200]);
      expect((await unchanged.getTextContent()).items.flatMap(item =>
        "str" in item && item.str === "42" ? [item.transform[4]] : [])).toEqual([10, 110]);
      expect(loadImage).not.toHaveBeenCalled();
    } finally { await output.destroy(); }
  });
});

describe("searchable PDF export", () => {
  it.each([
    { rotation: 0, bounds: [0, 30, 40, 50], missingGlyph: false },
    { rotation: 90, bounds: [30, 160, 50, 200], missingGlyph: true }
  ])("preserves clickable HTTP links with rotation $rotation and clips to the visible page", async ({ rotation, bounds, missingGlyph }) => {
    const source = await PDFDocument.create(), page = source.addPage([400, 500]);
    page.setCropBox(40, 60, 200, 300);
    page.setRotation(degrees(rotation));
    const url = "https://example.invalid/article?q=report";
    for (const address of [url, "about:blank"]) {
      page.node.addAnnot(source.context.register(source.context.obj({
        Type: "Annot", Subtype: "Link", Rect: [30, 90, 80, 110], A: { S: "URI", URI: PDFString.of(address) }
      })));
    }
    const original = await source.save();
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const input = getDocument({ data: original.slice() });
    const viewport = (await (await input.promise).getPage(1)).getViewport({ scale: 1 });
    await input.destroy();
    const loadImage = vi.fn(async () => new Uint8Array(Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")));
    const font = new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf"));
    async function* pages(): AsyncGenerator<RasterPdfPage> {
      yield { width: viewport.width, height: viewport.height, format: "png", loadImage,
        scene: { unchanged: false, images: [], transform: Array.from(viewport.transform),
          text: [{ text: missingGlyph ? "。" : "译文", x: 20, y: 80, width: 30, size: 14, color: [0, 0, 0] }] } };
      expect(loadImage).toHaveBeenCalledTimes(Number(missingGlyph));
    }
    const output = getDocument({ data: await buildSearchablePdf(pages(), "Linked translation", original, font) });
    try {
      const annotations = await (await (await output.promise).getPage(1)).getAnnotations();
      expect(annotations).toHaveLength(1);
      expect(annotations[0]).toMatchObject({ url, rect: bounds });
    } finally { await output.destroy(); }
  });

  it.each(["译文", ""])("uses the raster preview for missing characters, retaining supported text: %s", async supportedText => {
    const source = await PDFDocument.create(); source.addPage([400,500]);
    const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    const fontBytes = new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf"));
    expect(fontkit.create(fontBytes).hasGlyphForCodePoint("。".codePointAt(0)!)).toBe(false);
    let fallback: number[] = [];
    const bytes = await buildSearchablePdf([{width:400,height:500,imageBytes:png,format:"png",scene:{
      unchanged:false,transform:[1,0,0,-1,0,500],images:[],text:[
        {text:supportedText,x:30,y:80,width:24,size:12,color:[0,0,0]},
        {text:"。",x:54,y:80,width:12,size:12,color:[0,0,0]}
      ]
    }}],"Font fallback",await source.save(),fontBytes,pages=>{fallback=pages;});
    expect(fallback).toEqual([1]);
    const exported=await PDFDocument.load(bytes);
    const streams=exported.context.enumerateIndirectObjects().flatMap(([,object])=>object instanceof PDFRawStream
      ?[new TextDecoder().decode(decodePDFRawStream(object).decode())]:[]);
    if(supportedText)expect(streams.some(text=>text.includes("3 Tr"))).toBe(true);
    expect(streams.some(text=>text.includes("0 Tr"))).toBe(false);
    const {getDocument}=await import("pdfjs-dist/legacy/build/pdf.mjs"),loading=getDocument({data:bytes.slice()}),pdf=await loading.promise;
    const text=(await(await pdf.getPage(1)).getTextContent()).items.flatMap(item=>"str"in item?[item.str]:[]).join("");
    expect(text).toBe(supportedText);
    await loading.destroy();
  });

  it.each([
    "1) 中文译文 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 日本語 한국어 Русский Ελληνικα 繁體𠮷",
    "中文 A 测试 B 日本語 K 한국어 L Русский M Ελληνικα N 繁體 Z 𠮷",
  ])("preserves actual glyph outlines across mixed font dictionaries: %s", async (text) => {
    const fontBytes = new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf"));
    const original = fontkit.create(fontBytes);
    const source = await PDFDocument.create();
    source.addPage([800, 200]);
    const bytes = await buildSearchablePdf([{ width: 800, height: 200, imageBytes: new Uint8Array(), format: "png", scene: {
      unchanged: false, transform: [1, 0, 0, -1, 0, 200], images: [],
      text: [{ text, x: 10, y: 50, width: 780, size: 12, color: [0, 0, 0] }]
    } }], "Mixed glyphs", await source.save(), fontBytes);
    const exported = await PDFDocument.load(bytes);
    const streams = exported.context.enumerateIndirectObjects().flatMap(([, object]) => object instanceof PDFRawStream ? [object] : []);
    const cff = streams.find((stream) => stream.dict.get(PDFName.of("Subtype")) === PDFName.of("CIDFontType0C"))!;
    const embedded = fontWithCff(fontBytes, decodePDFRawStream(cff).decode());
    const cmap = streams.map((stream) => new TextDecoder().decode(decodePDFRawStream(stream).decode()))
      .find((contents) => contents.includes("beginbfchar"))!;
    let compared = 0;
    for (const section of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/gu)) {
      for (const match of section[1].matchAll(/<([\dA-F]+)>\s*<([\dA-F]+)>/giu)) {
        const cid = parseInt(match[1], 16);
        const unicode = String.fromCharCode(...match[2].match(/.{4}/gu)!.map((unit) => parseInt(unit, 16)));
        const glyphs = original.layout(unicode).glyphs;
        expect(glyphs).toHaveLength(1);
        expect(embedded.getGlyph(cid).path.toSVG(), `outline for ${unicode}`).toBe(glyphs[0].path.toSVG());
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it("removes text operands without interpreting operators inside strings, arrays or comments", () => {
    const source = String.raw`q 1 0 0 1 10 20 cm BT /F1 10 Tf (text Tj \(parentheses\)) Tj [<0031> 20 (BT ET)] TJ 1 2 (next) " (line) ' ET
% (comment Tj)
0 0 m 30 40 l S Q`;
    const clean = new TextDecoder().decode(removePdfText(new TextEncoder().encode(source)));
    expect(clean).not.toContain("parentheses");
    expect(clean).not.toContain("0031");
    expect(clean).not.toContain("/F1");
    expect(clean).toContain("0 0 m 30 40 l S");
    expect(clean).toContain("% (comment Tj)");
    expect(removePdfText(new TextEncoder().encode("BI /W 1 /H 1 ID opaque EI"))).toBeUndefined();
    expect(removePdfText(new TextEncoder().encode("BT 7 Tr (mask) Tj ET"))).toBeUndefined();
  });

  it("embeds Unicode text and retains vector graphics while removing the replaced source text", async () => {
    const source = await PDFDocument.create(), page = source.addPage([400, 500]);
    const latin = await source.embedFont(StandardFonts.Helvetica);
    page.drawText("Original words must be removed.", { x: 30, y: 420, size: 12, font: latin });
    page.drawLine({ start: { x: 20, y: 100 }, end: { x: 300, y: 150 }, thickness: 2 });
    const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    const fontBytes = new Uint8Array(await readFile("tests/fixtures/pdf-export-font.otf"));
    const bytes = await buildSearchablePdf([{ width: 400, height: 500, imageBytes: png, format: "png", scene: {
      unchanged: false, transform: [1, 0, 0, -1, 0, 500], images: [], text: [{ text: "中文译文 繁體𠮷 日本語 한국어 Русский Ελληνικα", x: 30, y: 80, size: 12, width: 250, color: [0, 0, 0] }]
    } }], "Searchable translation", await source.save(), fontBytes);
    expect(bytes.byteLength).toBeLessThan(100_000);
    const exported = await PDFDocument.load(bytes);
    expect(exported.getPageCount()).toBe(1);
    const streams = exported.context.enumerateIndirectObjects().flatMap(([, object]) => object instanceof PDFRawStream
      ? [new TextDecoder().decode(decodePDFRawStream(object).decode())] : []);
    expect(streams.some((text) => text.includes("beginbfchar"))).toBe(true);
    expect(streams.some((text) => text.includes(" m\n") && text.includes(" l\n"))).toBe(true);
    expect(exported.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict)).toBeDefined();
    const cffStreams = exported.context.enumerateIndirectObjects().flatMap(([, object]) => object instanceof PDFRawStream
      && object.dict.get(PDFName.of("Subtype")) === PDFName.of("CIDFontType0C") ? [object] : []);
    expect(cffStreams.length).toBeGreaterThan(0);
    for (const stream of cffStreams) {
      const header = decodePDFRawStream(stream).decode().slice(0, 4);
      expect(header[0]).toBe(1);
      expect(header[3]).toBeGreaterThanOrEqual(1);
      expect(header[3]).toBeLessThanOrEqual(4);
    }
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: bytes.slice() }), pdf = await loading.promise;
    const text = (await (await pdf.getPage(1)).getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []).join("");
    expect(text).toBe("中文译文 繁體𠮷 日本語 한국어 Русский Ελληνικα");
    expect(text).not.toContain("Original words");
    await loading.destroy();
  }, 20000);
});
