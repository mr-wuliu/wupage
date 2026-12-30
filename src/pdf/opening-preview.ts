import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { t } from "../shared/i18n";
import type { PdfPageState } from "./page-view";
import { originalPageView, paintOriginalPage } from "./rendering";
import { createPreviewQueue, findReadingPage } from "./scheduling";

type Viewport = ReturnType<PDFPageProxy["getViewport"]>;
interface PreviewPage {
  pageNumber: number;
  row: HTMLElement;
  shell: HTMLElement;
  visible: boolean;
  painted?: { canvas: HTMLCanvasElement; viewport: Viewport };
}

// A page only needs a size to participate in scrolling. Don't wait for its
// text, fonts, drawing operators or the document-wide translation plan.
export function showOpeningPreview(host: HTMLElement, pdf: PDFDocumentProxy, first: Viewport) {
  const previous = Array.from(host.childNodes);
  const previousView = host.dataset.view!;
  const previousOffset = window.scrollY;
  const rows = document.createDocumentFragment();
  const pages = Array.from({ length: pdf.numPages }, (_, index): PreviewPage => {
    const row = document.createElement("article");
    row.className = "page-row";
    row.dataset.page = String(index + 1);
    const panel = document.createElement("section");
    panel.className = "page-panel original-panel";
    const shell = document.createElement("div");
    shell.className = "canvas-shell";
    shell.style.aspectRatio = `${first.width} / ${first.height}`;
    panel.append(shell);
    row.append(panel);
    if (previousView === "both") {
      const right = document.createElement("section");
      right.className = "page-panel translated-panel";
      const prompt = document.createElement("p");
      prompt.className = "translation-prompt";
      prompt.textContent = t("readingDocumentStructure");
      right.append(prompt);
      row.append(right);
    }
    rows.append(row);
    return { pageNumber: index + 1, row, shell, visible: false };
  });
  let stopped = false;
  const at = (y: number) => findReadingPage(pages, page => page.row.getBoundingClientRect(), y)!;
  function size(number: number, viewport: Viewport) {
    pages[number - 1].shell.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
  }
  const queue = createPreviewQueue<PreviewPage>(() => at(window.innerHeight / 3).pageNumber, async slot => {
    const needed = () => !stopped && slot.visible;
    if (slot.painted || !needed()) return;
    try {
      const page = await pdf.getPage(slot.pageNumber);
      if (!needed()) return;
      size(slot.pageNumber, page.getViewport({ scale: 1 }));
      const { viewport } = originalPageView(page, slot.shell.clientWidth);
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-label", t("pdfPage", slot.pageNumber));
      await paintOriginalPage(page, canvas, viewport, needed);
      if (!needed()) return;
      slot.painted = { canvas, viewport };
      slot.shell.append(canvas);
      slot.shell.classList.add("is-rendered");
    } catch {
      // Offscreen renders are cancelled. The full reader retries visible pages
      // and reports actual rendering failures through its normal error UI.
    }
  }, slot => {
    if (!slot.painted) return;
    const { canvas } = slot.painted;
    canvas.remove();
    canvas.width = canvas.height = 0;
    slot.painted = undefined;
    slot.shell.classList.remove("is-rendered");
  });
  const observer = new IntersectionObserver(entries => {
    if (stopped) return;
    for (const entry of entries) {
      const slot = pages[Number((entry.target as HTMLElement).dataset.page) - 1];
      slot.visible = entry.isIntersecting;
      slot.shell.classList.toggle("is-previewing", slot.visible);
      if (slot.visible) queue.add(slot);
      else queue.remove(slot);
    }
  }, { rootMargin: "600px 0px" });
  const onScroll = () => queue.scroll(window.scrollY, window.innerHeight, performance.now());
  if (previousView === "translation") host.dataset.view = "original";
  host.replaceChildren(rows);
  window.scrollTo({ top: 0, behavior: "instant" });
  window.addEventListener("scroll", onScroll, { passive: true });
  for (const page of pages) observer.observe(page.row);

  function stop() {
    stopped = true;
    observer.disconnect();
    queue.clear();
    window.removeEventListener("scroll", onScroll);
    host.dataset.view = previousView;
  }
  return {
    size,
    cancel() {
      stop();
      host.replaceChildren(...previous);
      window.scrollTo({ top: previousOffset, behavior: "instant" });
    },
    commit(next: PdfPageState[], rows: DocumentFragment) {
      const top = document.querySelector(".topbar")!.getBoundingClientRect().bottom;
      const anchor = at(top);
      const before = anchor.row.getBoundingClientRect();
      const fraction = before.height ? Math.max(0, (top - before.top) / before.height) : 0;
      stop();
      for (const slot of pages) {
        if (!slot.visible || !slot.painted) continue;
        const page = next[slot.pageNumber - 1];
        // The preview includes baked-in PDF annotations. Redraw marked pages
        // with the editable overlays once their annotation IDs are known.
        if (page.importedMarks.length) continue;
        const { canvas, viewport } = slot.painted;
        page.canvas.replaceWith(canvas);
        page.canvas = canvas;
        page.openingScale = viewport.scale;
        page.renderViewport = viewport;
        page.canvasShell.classList.add("is-rendered");
      }
      host.replaceChildren(rows);
      const after = next[anchor.pageNumber - 1].row.getBoundingClientRect();
      const delta = after.top - before.top + fraction * (after.height - before.height);
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
    }
  };
}
