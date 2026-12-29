// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createPageState, type PdfPageState } from "../src/pdf/page-view";
import { captureMark, markColors } from "../src/pdf/annotations";
import { setupPdfMarks, paintMarks, unmountMarks } from "../src/pdf/annotation-view";
import { setupPdfLayoutHistory } from "../src/pdf/layout-history";
import { localizeDocument } from "../src/shared/i18n";

const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
let page: PdfPageState, marks: ReturnType<typeof setupPdfMarks>;
let lines: DOMRect[];
function select(node: Node, from: number, to: number) {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}
function context(target: Node, shiftKey = false) {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, shiftKey, clientX: 150, clientY: 110 });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
function key(key: string) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("pdf.html", "utf8"), "text/html").body.innerHTML;
  localizeDocument(document);
  const viewport = { width: 400, height: 500, scale: 1 } as ReturnType<PDFPageProxy["getViewport"]>;
  const pdf = { getViewport: () => viewport } as unknown as PDFPageProxy;
  const rows = document.createDocumentFragment();
  page = createPageState(rows, pdf, 1, 0, [], { items: [], styles: {}, lang: null }, vi.fn());
  page.renderViewport = viewport;
  page.originalTextLayer.textContent = "A selection here";
  page.translationLayer.innerHTML = '<div class="translation-block" data-block-id="abc"><div class="translation-block-text">选中<strong>这句话</strong></div></div>';
  get("#pages").append(rows);
  for (const shell of [page.canvasShell, page.translatedCanvasShell]) {
    vi.spyOn(shell, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, 800, 1000));
  }
  lines = [new DOMRect(140, 100, 70, 24), new DOMRect(210, 100, 90, 24), new DOMRect(140, 126, 80, 24)];
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => lines },
    getBoundingClientRect: { configurable: true, value: () => lines[0] }
  });
  const dialog = document.querySelector<HTMLDialogElement>("#pdfMarkDialog")!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const history = setupPdfLayoutHistory(paintMarks);
  history.setDocument([page]);
  marks = setupPdfMarks(get("#pages"), history, vi.fn(), vi.fn(), vi.fn(), vi.fn());
  marks.setDocument([page]);
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  window.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  vi.restoreAllMocks();
});

describe("PDF annotation tools", () => {
  it("offers five colors only for a single supported selection and preserves a native menu shortcut", () => {
    const root = page.originalTextLayer;
    expect(context(root)).toBe(false);
    select(root.firstChild!, 2, 11);
    expect(context(root, true)).toBe(false);
    expect(context(root)).toBe(true);
    expect(get("#pdfMarkCopy").textContent).toBe("复制");
    expect(get("#pdfMarkColors").childElementCount).toBe(5);
    get("#pdfMarkColors button:nth-child(3)").click();
    expect(page.marks).toMatchObject([{ color: markColors.pdfMarkBlue, quote: "selection", rects: [[20, 25, 100, 37], [20, 38, 60, 50]] }]);
    expect(get(".pdf-mark-strip").style.width).toBe("20%");
    expect(get("#pdfMarksToggle").classList.contains("has-changes")).toBe(true);
    unmountMarks(page);
    expect(document.querySelector(".pdf-mark-layer")).toBeNull();
    paintMarks(page);
    expect(document.querySelectorAll(".pdf-mark-strip")).toHaveLength(2);
    key("z");
    expect(page.marks).toEqual([]);
    key("y");
    expect(page.marks).toHaveLength(1);
    expect(context(root)).toBe(true);
    get("#pdfMarkDelete").click();
    expect(page.marks).toHaveLength(0);
    key("z");
    expect(page.marks).toHaveLength(1);
    marks.saved("translation");
    expect(get("#pdfMarksToggle").classList.contains("has-changes")).toBe(true);
    marks.saved("original");
    expect(get("#pdfMarksToggle").classList.contains("has-changes")).toBe(false);
  });

  it("edits comments safely, preserves the highlight when clearing a note, and leaves the editor intact", () => {
    const root = get(".translation-block-text");
    select(root.lastChild!.firstChild!, 0, 3);
    get("#pdfMarksToggle").click();
    get("#pdfMarkComment").click();
    const note = document.querySelector<HTMLTextAreaElement>("#pdfMarkDialog textarea")!;
    note.value = "<img src=x> 批注";
    get("#pdfMarkDialog [type=submit]").click();
    expect(page.marks[0]).toMatchObject({ side: "translation", quote: "这句话", note: "<img src=x> 批注" });
    expect(get(".pdf-mark-pin").title).toBe("<img src=x> 批注");
    get(".pdf-mark-pin").click();
    expect(get("#pdfMarkPreview").querySelector("img")).toBeNull();
    get("#pdfMarkComment").click();
    note.value = "修改";
    get("#pdfMarkDialog [type=submit]").click();
    get(".pdf-mark-pin").click();
    get("#pdfMarkComment").click();
    get("#pdfMarkClear").click();
    expect(page.marks[0].note).toBe("");
    expect(root.innerHTML).toBe("选中<strong>这句话</strong>");
    lines = [new DOMRect(200, 130, 100, 30)];
    root.prepend("开头");
    paintMarks(page);
    expect(page.marks[0].rects).toEqual([[50, 40, 100, 55]]);
    root.textContent = "其他内容";
    paintMarks(page);
    expect(page.marks[0].rects).toEqual([]);
    get("#pdfMarksToggle").click();
    expect(get("#pdfMarksList").textContent).toContain("未定位");
    marks.setDocument([]);
    expect(get("#pdfMarksToggle").hidden).toBe(true);
    expect(get("#pdfMarksList").textContent).toBe("");
  });

  it("rejects a selection spanning both panes and leaves unrelated text menus untouched", () => {
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(page.originalTextLayer.firstChild!, 2, get(".translation-block-text").firstChild!, 2);
    expect(captureMark([page])).toBeUndefined();
    expect(context(page.originalTextLayer)).toBe(false);
    expect(context(get("#pdfFindInput"))).toBe(false);
  });
});
