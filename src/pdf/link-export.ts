import { PDFHexString, type PDFDocument } from "pdf-lib";
import { safePdfUrl, type PdfLink, type PdfPageLinks } from "./links";

// Defer annotations until every destination has an output page reference.
// Keep only small geometry records, not the export scenes or raster buffers.
export class PdfLinkWriter {
  private sheets: Array<{ links?: PdfPageLinks; offset: number }> = [];

  add(links: PdfPageLinks | undefined, translationX: number): void {
    this.sheets.push({ links, offset: translationX });
  }

  write(document: PDFDocument): void {
    const pages = document.getPages();
    const context = document.context;
    this.sheets.forEach(({ links, offset }, index) => {
      if (!links) return;
      const page = pages[index];
      const add = (link: PdfLink, translated: boolean) => {
        const { x, y, width, height, target } = link;
        const dx = translated ? offset : 0;
        const left = Math.max(0, x), bottom = Math.max(0, y);
        const right = Math.min(offset || page.getWidth(), x + width), top = Math.min(page.getHeight(), y + height);
        if (!(right > left && top > bottom)) return;
        const annotation = { Type: "Annot", Subtype: "Link", Border: [0, 0, 0], Rect: [left + dx, bottom, right + dx, top] };
        if ("url" in target) {
          const url = safePdfUrl(target.url);
          if (!url) return;
          const uri = PDFHexString.of(Array.from(new TextEncoder().encode(url), byte => byte.toString(16).padStart(2, "0")).join(""));
          page.node.addAnnot(context.register(context.obj({ ...annotation, A: { Type: "Action", S: "URI", URI: uri } })));
        } else {
          const dest = pages[target.pageNumber - 1];
          if (!dest || !Number.isFinite(target.x + target.y)) return;
          const shift = translated ? this.sheets[target.pageNumber - 1].offset : 0;
          page.node.addAnnot(context.register(context.obj({
            ...annotation, Dest: [dest.ref, "XYZ", target.x + shift, target.y, null]
          })));
        }
      };
      if (offset) for (const link of links.original) add(link, false);
      for (const link of links.translated) add(link, true);
    });
  }
}
