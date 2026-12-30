import { t } from "../shared/i18n";
import { OPS, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { isRotatedPdfText } from "./model";
import type { PdfMark } from "./annotations";

interface RenderOperatorList {
  fnArray: number[];
  argsArray?: unknown[][];
}

// Skip only the annotation appearances replaced by our editable layer.
// Other annotations (especially form fields and ink) must still be painted.
function annotationFilter(marks: PdfMark[]) {
  const ids = new Set(marks.map(mark => mark.sourceId));
  let skip = false;
  return (list: RenderOperatorList, index: number) => {
    if (list.fnArray[index] === OPS.beginAnnotation) skip = ids.has(list.argsArray?.[index]?.[0] as string);
    const keep = !skip;
    if (list.fnArray[index] === OPS.endAnnotation) skip = false;
    return keep;
  };
}

function renderOperators(task: ReturnType<PDFPageProxy["render"]> | undefined): RenderOperatorList {
  const list = (task?._internalRenderTask as { operatorList?: RenderOperatorList } | undefined)?.operatorList;
  if (!list) throw new Error(t("incompatiblePdfRenderingInterfaceCannotSafelyRemoveThe"));
  return list;
}

// PDF.js yields between chunks of a large display list. Stop at that
// boundary if the user has already scrolled past the page.
export async function finishPdfRender(task: ReturnType<PDFPageProxy["render"]>, needed?: () => boolean): Promise<void> {
  if (needed) task.onContinue = (resume: () => void) => {
    if (needed()) resume();
    else task.cancel();
  };
  await task.promise;
}

export function originalPageView(page: PDFPageProxy, shellWidth: number) {
  const cssWidth = Math.max(320, Math.min(900, shellWidth || 720));
  const outputScale = Math.min(window.devicePixelRatio || 1, 2);
  const cssViewport = page.getViewport({ scale: cssWidth / page.getViewport({ scale: 1 }).width });
  const viewport = page.getViewport({ scale: cssViewport.scale * outputScale });
  return { cssViewport, viewport, outputScale };
}

export async function paintOriginalPage(
  page: PDFPageProxy, canvas: HTMLCanvasElement, viewport: ReturnType<PDFPageProxy["getViewport"]>, needed: () => boolean,
  marks: PdfMark[] = []
): Promise<void> {
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  // Match the transparent rotated-glyph layer's grayscale antialiasing. An
  // opaque source canvas uses LCD color fringes in Chromium on Windows.
  canvas.getContext("2d", { alpha: true });
  const keep = marks.length ? annotationFilter(marks) : undefined;
  let task: ReturnType<PDFPageProxy["render"]> | undefined;
  task = page.render({ canvas, viewport, operationsFilter: keep ? i => keep(renderOperators(task), i) : undefined });
  await finishPdfRender(task, needed);
}

type Matrix = number[];
const identity = (): Matrix => [1, 0, 0, 1, 0, 0];
function multiply(a: Matrix, b: Matrix): Matrix {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}

/** Keep angled original glyphs without copying any surrounding prose pixels. */
export function rotatedTextFilter(viewport: ArrayLike<number>): (operation: number, args: unknown[]) => boolean {
  let state = { matrix: identity(), text: identity(), direction: 1 };
  const saved: typeof state[] = [];
  const textOps = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const paintingOps = new Set([
    OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke,
    OPS.closeFillStroke, OPS.closeEOFillStroke, OPS.shadingFill, OPS.rawFillPath,
    OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageXObject,
    OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup, OPS.paintImageXObjectRepeat,
    OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask
  ]);
  return (operation, args) => {
    if (operation === OPS.save || operation === OPS.paintFormXObjectBegin) {
      saved.push({ ...state });
      if (operation === OPS.paintFormXObjectBegin && args[0]) state.matrix = multiply(state.matrix, Array.from(args[0] as ArrayLike<number>));
    } else if (operation === OPS.restore || operation === OPS.paintFormXObjectEnd) state = saved.pop() ?? state;
    else if (operation === OPS.transform) state.matrix = multiply(state.matrix, args as number[]);
    else if (operation === OPS.beginText) state.text = identity();
    else if (operation === OPS.setTextMatrix) state.text = args.length === 1
      ? Array.from(args[0] as ArrayLike<number>) : args as number[];
    else if (operation === OPS.setFont) state.direction = Number(args[1]) < 0 ? -1 : 1;
    if (textOps.has(operation)) {
      const matrix = multiply(Array.from(viewport), multiply(state.matrix, state.text));
      const a = matrix[0] * state.direction, b = matrix[1] * state.direction;
      return isRotatedPdfText([a, b]);
    }
    // Path construction may include its paint operation in optimized lists.
    // Retain clipping paths, whose final operation consumes rather than paints.
    if (operation === OPS.constructPath) return args[0] === OPS.endPath;
    return !paintingOps.has(operation);
  };
}

export async function renderRotatedPdfText(
  page: PDFPageProxy, canvas: HTMLCanvasElement, viewport: ReturnType<PDFPageProxy["getViewport"]>,
  needed?: () => boolean, marks: PdfMark[] = []
): Promise<void> {
  canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
  const context = canvas.getContext("2d");
  if (!context) return;
  const filter = rotatedTextFilter(viewport.transform);
  const keep = marks.length ? annotationFilter(marks) : undefined;
  let task: ReturnType<PDFPageProxy["render"]> | undefined;
  task = page.render({ canvas: null, canvasContext: context, viewport, background: "rgba(0,0,0,0)",
    operationsFilter: index => {
      const operators = renderOperators(task);
      if (keep && !keep(operators, index)) return false;
      return filter(operators.fnArray[index], operators.argsArray?.[index] ?? []);
    }
  });
  await finishPdfRender(task, needed);
}

export async function renderPageWithoutText(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  needed?: () => boolean, marks: PdfMark[] = []
): Promise<void> {
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return;

  // Type 3 and fallback fonts paint vector paths instead of calling fillText.
  // Filter PDF text-show operations so these glyphs cannot remain underneath
  // the translation, while retaining image and ordinary drawing operations.
  const textOperators = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const keep = marks.length ? annotationFilter(marks) : undefined;
  let task: ReturnType<PDFPageProxy["render"]> | undefined;
  task = page.render({
    canvas: null, canvasContext: context, viewport,
    operationsFilter: (index) => {
      // getOperatorList() is unoptimized, whereas render() merges drawing
      // operations. Their indices diverge on dense diagrams. Read the current
      // render task's own list; never apply indices from the other list.
      const operators = renderOperators(task);
      return (!keep || keep(operators, index)) && !textOperators.has(operators.fnArray[index]);
    }
  });
  await finishPdfRender(task, needed);
}
