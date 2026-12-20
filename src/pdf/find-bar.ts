import { t } from "../shared/i18n";
import type { PdfReadingView } from "./reading-view";
import { findPdfMatches, foldPdfText, pdfMatchRanges, pdfOriginalText, pdfTranslatedText,
  type PdfMatch, type PdfSearchPage } from "./search";

interface IndexedPage {
  page: PdfSearchPage;
  original?: string;
  translations?: Map<string, string>;
  matches?: PdfMatch[];
}

export function setupPdfFind(getReadingPage: () => number, renderedPages: () => Set<number>) {
  const toggle = document.querySelector<HTMLButtonElement>("#pdfFindToggle")!;
  const bar = document.querySelector<HTMLElement>("#pdfFindBar")!;
  const input = document.querySelector<HTMLInputElement>("#pdfFindInput")!;
  const scope = document.querySelector<HTMLSelectElement>("#pdfFindScope")!;
  const status = document.querySelector<HTMLOutputElement>("#pdfFindStatus")!;
  const previous = document.querySelector<HTMLButtonElement>("#pdfFindPrevious")!;
  const next = document.querySelector<HTMLButtonElement>("#pdfFindNext")!;
  let pages: IndexedPage[] = [];
  let dualScope = "both";
  let needle = "";
  let active: PdfMatch | undefined;
  let position = 0, total = 0;
  let reveal = false;
  let scrollTarget: number | undefined;
  let frame = 0;
  let typing = 0;

  function clearHighlights(): void {
    globalThis.CSS?.highlights?.delete("pdf-match");
    globalThis.CSS?.highlights?.delete("pdf-current");
  }

  function revealMatch(page: PdfSearchPage, range?: Range): void {
    const top = bar.getBoundingClientRect().bottom;
    const row = page.row.getBoundingClientRect();
    const bounds = range && (range.getClientRects()[0] ?? range.getBoundingClientRect());
    // Keep the reading position on the matched page even for a hit in its
    // first line. A subsequent manual translation must target this page.
    const pageStart = row.top - top - 8;
    const delta = bounds ? Math.max(bounds.top + bounds.height / 2 - (innerHeight + top) / 2, pageStart) : pageStart;
    if (Math.abs(delta) < 1) return;
    window.scrollBy({ top: delta, behavior: "instant" });
    scrollTarget = window.scrollY;
  }

  function paint(): void {
    clearHighlights();
    if (!active) return;
    const others = new Highlight();
    let current: Range | undefined;
    for (const number of renderedPages()) {
      const entry = pages[number - 1];
      if (!entry?.matches?.length) continue;
      const groups = new Map<string | undefined, PdfMatch[]>();
      for (const match of entry.matches) {
        if (!groups.has(match.blockId)) groups.set(match.blockId, []);
        groups.get(match.blockId)!.push(match);
      }
      const layers = new Map<string | undefined, HTMLElement>([[undefined, entry.page.originalTextLayer]]);
      for (const block of entry.page.translationLayer.querySelectorAll<HTMLElement>(".translation-block")) {
        const text = block.querySelector<HTMLElement>(".translation-block-text");
        if (text) layers.set(block.dataset.blockId, text);
      }
      for (const [id, matches] of groups) {
        const layer = layers.get(id);
        if (!layer) continue;
        for (const [match, range] of pdfMatchRanges(layer, matches, needle.length)) {
          if (match === active) current = range;
          else others.add(range);
        }
      }
    }
    CSS.highlights.set("pdf-match", others);
    if (current) CSS.highlights.set("pdf-current", new Highlight(current));
    if (!reveal) return;
    // Scrolling the placeholder triggers the existing IntersectionObserver.
    // Center the exact range once its text layer has been mounted.
    if (current) {
      reveal = false;
      revealMatch(active.page, current);
    } else if (!renderedPages().has(active.page.pageNumber)) {
      revealMatch(active.page);
    }
  }

  function show(positionToShow: number): void {
    position = total ? (positionToShow + total) % total : 0;
    let remaining = position;
    active = undefined;
    for (const { matches } of pages) {
      if (!matches) continue;
      if (remaining < matches.length) { active = matches[remaining]; break; }
      remaining -= matches.length;
    }
    previous.disabled = next.disabled = !active;
    status.value = active ? `${position + 1} / ${total} · ${t(active.blockId === undefined ? "originalPage" : "translatedPage", active.page.pageNumber)}`
      : needle ? t("pdfFindNone") : "";
    paint();
  }

  function refresh(newQuery: boolean): void {
    if (bar.hidden) return;
    const keep = newQuery ? undefined : active;
    const start = keep?.page.pageNumber ?? getReadingPage();
    let first: number | undefined, retained: number | undefined;
    total = 0;
    for (const entry of pages) {
      const { page } = entry;
      if (newQuery || !entry.matches) {
        entry.matches = !needle ? [] : findPdfMatches(page, needle,
          scope.value === "translation" ? undefined : entry.original ??= pdfOriginalText(page),
          scope.value === "original" ? undefined : entry.translations ??= pdfTranslatedText(page));
      }
      if (entry.matches.length && page.pageNumber >= start) first ??= total;
      if (keep?.page === page) {
        const index = entry.matches.findIndex(hit => hit.blockId === keep.blockId && hit.offset === keep.offset);
        if (index >= 0) retained = total + index;
      }
      total += entry.matches.length;
    }
    if (newQuery) reveal = Boolean(needle);
    show(retained ?? first ?? 0);
  }

  function search(): void {
    window.clearTimeout(typing);
    typing = 0;
    needle = foldPdfText(input.value).trim();
    refresh(true);
  }

  function move(step: number): void {
    if (typing) { search(); return; }
    if (!total) return;
    reveal = true;
    show(position + step);
  }

  function open(): void {
    const selection = window.getSelection();
    const selected = selection?.anchorNode && document.getElementById("pages")?.contains(selection.anchorNode)
      ? selection.toString().trim() : "";
    const run = bar.hidden || Boolean(selected);
    bar.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    if (selected) input.value = selected;
    input.focus({ preventScroll: true });
    input.select();
    if (run) search();
  }

  function close(): void {
    if (bar.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    bar.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    window.clearTimeout(typing);
    typing = 0;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    active = undefined;
    needle = "";
    reveal = false;
    for (const entry of pages) entry.matches = undefined;
    clearHighlights();
  }

  function keydown(event: KeyboardEvent): void {
    if (!pages.length || event.defaultPrevented || event.isComposing || event.altKey || document.querySelector("dialog[open]")) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && !event.shiftKey && event.key.toLowerCase() === "f") open();
    else if (bar.hidden) return;
    else if (event.key === "Escape") close();
    else if ((event.key === "Enter" && event.target === input) || event.key === "F3"
      || (command && event.key.toLowerCase() === "g")) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
  }

  toggle.addEventListener("click", () => bar.hidden ? open() : close());
  document.getElementById("pdfFindClose")!.addEventListener("click", close);
  previous.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  scope.addEventListener("change", search);
  input.addEventListener("compositionend", search);
  input.addEventListener("input", event => {
    window.clearTimeout(typing);
    typing = (event as InputEvent).isComposing ? 0 : window.setTimeout(search, 100);
  });
  document.addEventListener("keydown", keydown);
  window.addEventListener("pagehide", () => {
    close();
    document.removeEventListener("keydown", keydown);
  }, { once: true });

  function scheduleRefresh(): void {
    if (!needle || frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      refresh(false);
    });
  }

  return {
    setView(view: PdfReadingView) {
      if (!scope.hidden) dualScope = scope.value;
      scope.hidden = view !== "both";
      scope.value = scope.hidden ? view : dualScope;
      // Only search visible panels. Refilter in place without jumping to
      // another page or treating the view's scroll adjustment as a new read.
      scrollTarget = window.scrollY;
      reveal = false;
      if (needle) {
        for (const entry of pages) entry.matches = undefined;
        refresh(false);
      }
    },
    setDocument(documentPages: PdfSearchPage[]) {
      close();
      input.value = "";
      dualScope = "both";
      if (!scope.hidden) scope.value = dualScope;
      scrollTarget = undefined;
      pages = documentPages.map(page => ({ page }));
      toggle.hidden = !pages.length;
    },
    translationChanged(page: PdfSearchPage) {
      const entry = pages[page.pageNumber - 1];
      if (entry?.page !== page) return;
      entry.translations = undefined;
      if (scope.value === "original") return;
      entry.matches = undefined;
      scheduleRefresh();
    },
    layersChanged: scheduleRefresh,
    // A find jump should not start paid prefetch for a different reading range.
    consumeScroll(): boolean {
      const fromSearch = scrollTarget === window.scrollY;
      scrollTarget = undefined;
      if (!fromSearch) reveal = false;
      return fromSearch;
    }
  };
}
