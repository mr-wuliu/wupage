import { t } from "../shared/i18n";
import type { PdfLink, PdfLinkTarget, PdfPageLinks } from "./links";
import type { PdfPageState } from "./page-view";

// Targets come from the source PDF, never from provider output or pasted HTML.
const targets = new WeakMap<HTMLAnchorElement, PdfLinkTarget>();

export function pdfAnchor(target: PdfLinkTarget): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.className = "pdf-link";
  anchor.draggable = false;
  if ("url" in target) {
    anchor.href = target.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.title = target.url;
  } else {
    anchor.href = "#page=" + target.pageNumber;
    anchor.title = t("pdfPage", target.pageNumber);
  }
  targets.set(anchor, target);
  return anchor;
}

export function bindPdfLinks(root: HTMLElement, pageAt: (pageNumber: number) => PdfPageState | undefined): void {
  root.addEventListener("click", event => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a.pdf-link") : null;
    if (!anchor || event.defaultPrevented) return;
    event.preventDefault();
    const target = targets.get(anchor);
    if (!target || event.altKey || window.getSelection()?.isCollapsed === false) return;
    if ("url" in target) {
      // Native link activation is disabled inside a contenteditable host.
      window.open(target.url, "_blank", "noopener,noreferrer");
      return;
    }
    const page = pageAt(target.pageNumber);
    if (!page) return;
    const rect = page.canvasShell.getBoundingClientRect();
    const toolbar = document.querySelector(".topbar")!;
    const top = toolbar.querySelector("#pdfFindBar:not([hidden])") ?? toolbar;
    const y = rect.top + (1 - target.y / page.pdfHeight) * rect.height;
    window.scrollBy({ top: y - top.getBoundingClientRect().bottom - 12, behavior: "instant" });
  });
}

export function mountPdfLinks(page: PdfPageState): void {
  function mount(shell: HTMLElement, links: PdfLink[]) {
    if (!links.length) return;
    const layer = document.createElement("div");
    layer.className = "pdf-link-layer";
    for (const link of links) {
      const anchor = pdfAnchor(link.target);
      anchor.setAttribute("aria-label", anchor.title);
      Object.assign(anchor.style, {
        left: 100 * link.x / page.pdfWidth + "%", bottom: 100 * link.y / page.pdfHeight + "%",
        width: 100 * link.width / page.pdfWidth + "%", height: 100 * link.height / page.pdfHeight + "%"
      });
      layer.append(anchor);
    }
    shell.append(layer);
  }
  mount(page.canvasShell, page.links.original);
  mount(page.translatedCanvasShell, page.links.translated);
}

export function unmountPdfLinks(page: PdfPageState): void {
  page.canvasShell.querySelector(".pdf-link-layer")?.remove();
  page.translatedCanvasShell.querySelector(".pdf-link-layer")?.remove();
}

// A translated link can occupy multiple lines. Read the final layout only on
// download, after text editing, zoom, and manual block moves have settled.
export function collectPdfLinks(page: PdfPageState): PdfPageLinks {
  const layer = page.translationLayer;
  const anchors = layer.querySelectorAll<HTMLAnchorElement>("a.pdf-link");
  if (!anchors.length) return page.links;
  const bounds = layer.getBoundingClientRect();
  const translated = [...page.links.translated];
  for (const anchor of anchors) {
    const target = targets.get(anchor);
    const editor = anchor.closest<HTMLElement>(".translation-block-text");
    if (!target || !editor) continue;
    const scale = bounds.width / (parseFloat(layer.style.width) || bounds.width);
    for (const rect of anchor.getClientRects()) {
      const x = (rect.left - bounds.left + editor.scrollLeft * scale) * page.pdfWidth / bounds.width;
      const y = (bounds.bottom - rect.bottom - editor.scrollTop * scale) * page.pdfHeight / bounds.height;
      const width = rect.width * page.pdfWidth / bounds.width, height = rect.height * page.pdfHeight / bounds.height;
      if (width > 0 && height > 0) translated.push({ x, y, width, height, target });
    }
  }
  return { original: page.links.original, translated };
}
