import { query } from "../shared/html";
import { t, type MessageKey } from "../shared/i18n";
import { uiIconMarkup } from "../shared/ui-icons";
import { captureMark, markColors, translatedMarkRects, type PdfMark } from "./annotations";
import type { PdfPageState } from "./page-view";
import type { setupPdfLayoutHistory } from "./layout-history";

type Target = { page: PdfPageState; mark: PdfMark };
type Side = PdfMark["side"];
const mounted = new WeakMap<PdfPageState, HTMLElement[]>();

function position(box: HTMLElement, x: number, y: number) {
  box.hidden = false;
  box.style.left = Math.max(8, Math.min(x, window.innerWidth - box.offsetWidth - 8)) + "px";
  box.style.top = Math.max(8, Math.min(y, window.innerHeight - box.offsetHeight - 8)) + "px";
}

export function unmountMarks(page: PdfPageState) {
  for (const layer of mounted.get(page) ?? []) layer.remove();
  mounted.delete(page);
}

export function paintMarks(page: PdfPageState) {
  unmountMarks(page);
  if (!page.renderViewport || !page.marks.length) return;
  const layers = new Map<Side, HTMLElement>();
  for (const [index, mark] of page.marks.entries()) {
    if (mark.anchor) mark.rects = translatedMarkRects(page, mark);
    if (!mark.rects.length) continue;
    let layer = layers.get(mark.side);
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "pdf-mark-layer";
      layers.set(mark.side, layer);
    }
    if (mark.kind === "Highlight") for (const [x, y, right, bottom] of mark.rects) {
      const strip = document.createElement("div");
      strip.className = "pdf-mark-strip";
      Object.assign(strip.style, { backgroundColor: mark.color, left: x / page.pdfWidth * 100 + "%",
        top: y / page.pdfHeight * 100 + "%", width: (right - x) / page.pdfWidth * 100 + "%",
        height: (bottom - y) / page.pdfHeight * 100 + "%" });
      layer.append(strip);
    }
    if (mark.note || mark.kind === "Text") {
      const [left, top] = mark.rects[0];
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "pdf-mark-pin";
      pin.dataset.index = String(index);
      pin.title = mark.note || t("pdfMarkEdit");
      pin.setAttribute("aria-label", pin.title);
      pin.innerHTML = uiIconMarkup("document");
      // Keep note buttons in the margin so adjacent words remain selectable.
      if (mark.kind === "Text") pin.style.left = "min(calc(100% - 18px), " + left / page.pdfWidth * 100 + "%)";
      else pin.style.right = "3px";
      pin.style.top = "min(calc(100% - 18px), " + top / page.pdfHeight * 100 + "%)";
      pin.style.backgroundColor = mark.color;
      layer.append(pin);
    }
  }
  for (const [side, layer] of layers) (side === "original" ? page.canvasShell : page.translatedCanvasShell).append(layer);
  mounted.set(page, [...layers.values()]);
}

export function setupPdfMarks(
  host: HTMLElement, history: ReturnType<typeof setupPdfLayoutHistory>, closeSelection: () => void,
  reveal: (side: Side) => void, saveOriginal: () => Promise<void>, error: (message: string) => void
) {
  const toggle = query<HTMLButtonElement>("#pdfMarksToggle");
  const panel = query<HTMLElement>("#pdfMarksPanel");
  const list = query<HTMLElement>("#pdfMarksList");
  const save = query<HTMLButtonElement>("#saveAnnotatedOriginal");
  const menu = query<HTMLElement>("#pdfMarkMenu");
  const colors = query<HTMLElement>("#pdfMarkColors");
  const preview = query<HTMLElement>("#pdfMarkPreview");
  const comment = query<HTMLButtonElement>("#pdfMarkComment");
  const copy = query<HTMLButtonElement>("#pdfMarkCopy");
  const remove = query<HTMLButtonElement>("#pdfMarkDelete");
  const dialog = query<HTMLDialogElement>("#pdfMarkDialog");
  const note = dialog.querySelector("textarea")!;
  const clear = query<HTMLButtonElement>("#pdfMarkClear");
  const events = new window.AbortController();
  const signal = events.signal;
  let pages: PdfPageState[] = [];
  let target: Target | undefined;
  let busy = false;
  let currentColor = markColors.pdfMarkYellow;
  let revision = 0;
  const versions = { original: 0, translation: 0 }, saved = { ...versions };
  const dirty = () => versions.original !== saved.original || versions.translation !== saved.translation;
  function updateBadge() { toggle.classList.toggle("has-changes", dirty()); }
  function close() {
    panel.hidden = menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (dialog.open) dialog.close();
    target = undefined;
    list.replaceChildren();
    preview.textContent = note.value = "";
    dialog.querySelector("blockquote")!.textContent = "";
  }

  function change(next?: PdfMark) {
    if (!target || busy) return;
    const { page, mark } = target;
    const index = page.marks.indexOf(mark);
    const previous = index < 0 ? undefined : mark;
    const at = index < 0 ? page.marks.length : index;
    const before = versions[mark.side], after = ++revision;
    function apply(reverse: boolean) {
      close();
      const old = reverse ? next : previous;
      const replacement = reverse ? previous : next;
      page.marks.splice(at, old ? 1 : 0, ...(replacement ? [replacement] : []));
      versions[mark.side] = reverse ? before : after;
      updateBadge();
      paintMarks(page);
    }
    apply(false);
    history.recordMark(apply);
    window.getSelection()?.removeAllRanges();
    toggle.focus({ preventScroll: true });
  }

  for (const [label, value] of Object.entries(markColors)) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = t(label as MessageKey);
    button.setAttribute("aria-label", button.title);
    button.value = value;
    button.style.backgroundColor = value;
    button.addEventListener("click", () => {
      currentColor = value;
      if (target) change({ ...target.mark, color: value });
    });
    colors.append(button);
  }

  function openMenu(item: Target, x: number, y: number) {
    if (busy) return;
    close();
    closeSelection();
    target = item;
    const { page, mark } = item;
    const existing = page.marks.includes(mark);
    if (!existing) mark.color = currentColor;
    for (const button of colors.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(existing && button.value === mark.color));
    }
    query("#pdfMarkTitle").textContent = mark.kind === "Text" ? t("pdfMarks") : t("pdfMarkHighlight");
    preview.hidden = !mark.note;
    preview.textContent = mark.note;
    comment.textContent = mark.note ? t("pdfMarkEdit") : t("pdfMarkAdd");
    remove.hidden = !existing;
    copy.hidden = !mark.quote;
    position(menu, x, y);
    colors.querySelector("button")?.focus({ preventScroll: true });
  }

  function showPanel() {
    close();
    for (const page of pages) for (const mark of page.marks) {
      const button = document.createElement("button");
      const label = document.createElement("small");
      const body = document.createElement("span");
      button.type = "button";
      button.style.borderLeftColor = mark.color;
      label.textContent = [t("pdfPage", page.pageNumber), t(mark.side), !mark.rects.length && t("pdfMarkOrphan")].filter(Boolean).join(" · ");
      body.textContent = mark.note || mark.quote || t("pdfMarkHighlight");
      body.dir = "auto";
      button.append(label, body);
      button.addEventListener("click", () => {
        reveal(mark.side);
        const bounds = page.row.getBoundingClientRect();
        const y = (mark.rects[0]?.[1] ?? 0) * bounds.height / page.pdfHeight;
        window.scrollBy({ top: bounds.top + y - window.innerHeight / 3, behavior: "instant" });
        const rect = toggle.getBoundingClientRect();
        openMenu({ page, mark }, rect.left, rect.bottom + 8);
      });
      list.append(button);
    }
    const rect = toggle.getBoundingClientRect();
    toggle.setAttribute("aria-expanded", "true");
    position(panel, rect.left - 120, rect.bottom + 8);
    panel.querySelector("button")!.focus({ preventScroll: true });
  }

  function hit(event: MouseEvent) {
    if (!(event.target instanceof Element) || event.target.closest(".translation-block-control")) return;
    const shell = event.target.closest<HTMLElement>(".canvas-shell");
    const page = pages[Number(shell?.closest<HTMLElement>(".page-row")?.dataset.page) - 1];
    if (!shell || !page || !page.row.contains(shell)) return;
    const pin = event.target.closest<HTMLElement>(".pdf-mark-pin");
    if (pin) return { page, mark: page.marks[Number(pin.dataset.index)] };
    const side = shell === page.canvasShell ? "original" : "translation";
    const bounds = shell.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * page.pdfWidth / bounds.width;
    const y = (event.clientY - bounds.top) * page.pdfHeight / bounds.height;
    for (let i = page.marks.length - 1; i >= 0; i--) {
      const mark = page.marks[i];
      if (mark.side === side && mark.rects.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b)) {
        return { page, mark };
      }
    }
  }

  host.addEventListener("contextmenu", event => {
    if (busy || event.shiftKey || event.defaultPrevented) return;
    const selection = captureMark(pages);
    const item = selection?.shell.contains(event.target as Node) ? selection : hit(event);
    if (!item) return;
    event.preventDefault();
    if (item === selection) {
      const bounds = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      openMenu(item, event.clientX, bounds.bottom + 6);
      if (bounds.bottom + menu.offsetHeight + 14 > window.innerHeight && bounds.top > menu.offsetHeight + 14) {
        position(menu, event.clientX, bounds.top - menu.offsetHeight - 6);
      }
    } else openMenu(item, event.clientX, event.clientY);
  });
  host.addEventListener("click", event => {
    if (busy || event.defaultPrevented || event.altKey || event.detail > 1 || !window.getSelection()?.isCollapsed) return;
    const item = hit(event);
    if (item) openMenu(item, event.clientX, event.clientY);
  });
  // Keep the selection when the toolbar is used instead of a mouse menu.
  toggle.addEventListener("pointerdown", event => event.preventDefault());
  toggle.addEventListener("click", () => {
    if (!panel.hidden || !menu.hidden) { close(); return; }
    const item = captureMark(pages);
    if (!item) { showPanel(); return; }
    const rect = toggle.getBoundingClientRect();
    openMenu(item, rect.left - 70, rect.bottom + 8);
  });
  document.addEventListener("pointerdown", event => {
    const node = event.target as Node;
    if (dialog.open || panel.hidden && menu.hidden || panel.contains(node) || menu.contains(node) || toggle.contains(node)) return;
    close();
  }, { capture: true, signal });
  document.addEventListener("keydown", event => {
    if (dialog.open || busy || toggle.hidden || event.isComposing) return;
    if (event.key === "Escape" && (!menu.hidden || !panel.hidden)) {
      event.preventDefault();
      close();
      toggle.focus({ preventScroll: true });
    } else if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") {
      const item = captureMark(pages);
      if (!item) return;
      event.preventDefault();
      const rect = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      openMenu(item, rect.left, rect.bottom + 4);
    }
  }, { capture: true, signal });
  for (const root of [panel, menu, dialog]) root.querySelector("[data-dismiss]")!.addEventListener("click", close);
  copy.addEventListener("click", async () => {
    if (!target) return;
    const text = target.mark.quote;
    close();
    try { await navigator.clipboard.writeText(text); } catch { error(t("pdfMarkCopyFailed")); }
  });
  remove.addEventListener("click", () => change());
  comment.addEventListener("click", () => {
    if (!target) return;
    menu.hidden = true;
    const { mark } = target;
    query("#pdfMarkHeading").textContent = comment.textContent;
    const quote = dialog.querySelector("blockquote")!;
    quote.hidden = !mark.quote;
    quote.textContent = mark.quote;
    note.value = mark.note;
    clear.hidden = !mark.note || mark.kind !== "Highlight";
    dialog.showModal();
    note.focus();
  });
  dialog.addEventListener("cancel", close);
  clear.addEventListener("click", () => { if (target) change({ ...target.mark, note: "" }); });
  const form = dialog.querySelector("form")!;
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!target || !note.value.trim()) { note.focus(); return; }
    change({ ...target.mark, note: note.value.trim() });
  });
  note.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  save.addEventListener("click", () => { close(); void saveOriginal(); });
  window.addEventListener("beforeunload", event => {
    if (dirty() || dialog.open && note.value !== target?.mark.note) {
      event.preventDefault();
      event.returnValue = true;
    }
  }, { signal });
  window.addEventListener("pagehide", () => { events.abort(); close(); }, { once: true });
  return {
    close,
    canReplace: () => !dirty() && !dialog.open || window.confirm(t("pdfMarksDiscard")),
    setDocument(next: PdfPageState[]) {
      close();
      pages = next;
      toggle.hidden = !pages.length;
      versions.original = versions.translation = saved.original = saved.translation = 0;
      updateBadge();
    },
    setBusy(value: boolean) {
      if (value) close();
      history.lock(value);
      toggle.disabled = busy = value;
    },
    saved(layout: Side | "bilingual") {
      if (layout !== "translation") saved.original = versions.original;
      if (layout !== "original") saved.translation = versions.translation;
      updateBadge();
    }
  };
}
