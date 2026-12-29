import { readTranslationBlockEdit, restoreTranslationBlockEdit } from "./editor";
import type { PdfPageState } from "./page-view";
import { refreshTranslationBlockOverflow } from "./text-fit";

type Edit = ReturnType<typeof readTranslationBlockEdit>;
type Change = { apply: (reverse: boolean) => void } | {
  pageNumber: number;
  id: string;
  edits: Map<string, Edit>;
  before: Edit;
  after: Edit;
};

const HISTORY_LIMIT = 100;

// Store PDF coordinates, never the DOM nodes or canvases of released pages.
export function layoutEditScale(page: PdfPageState): number {
  return (page.renderViewport!.width / page.pdfWidth) * (Number(page.translationLayer.dataset.coordinateScale) || 1);
}

export function setupPdfLayoutHistory(onLayout?: (page: PdfPageState) => void) {
  let pages: PdfPageState[] = [];
  let locked = false;
  const undo: Change[] = [], redo: Change[] = [];

  function record(change: Change): void {
    undo.push(change);
    if (undo.length > HISTORY_LIMIT) undo.shift();
    redo.length = 0;
  }

  function begin(page: PdfPageState, block: HTMLElement): () => void {
    const scale = layoutEditScale(page);
    const before = readTranslationBlockEdit(block, scale);
    const id = block.dataset.blockId!;
    return () => {
      if (pages[page.pageNumber - 1] !== page || !page.translationLayer.contains(block)) return;
      const after = readTranslationBlockEdit(block, scale);
      const edits = page.layoutEdits ??= new Map<string, Edit>();
      edits.set(id, after);
      record({ pageNumber: page.pageNumber, id, edits, before, after });
      onLayout?.(page);
    };
  }

  function apply(reverse: boolean): boolean {
    const source = reverse ? undo : redo;
    while (source.length) {
      const change = source.pop()!;
      if ("apply" in change) {
        change.apply(reverse);
        (reverse ? redo : undo).push(change);
        return true;
      }
      const page = pages[change.pageNumber - 1];
      // Retranslating replaces the edits map. Deleting removes its key.
      if (page.layoutEdits !== change.edits || !change.edits.has(change.id)) continue;
      const edit = reverse ? change.before : change.after;
      change.edits.set(change.id, edit);
      const block = page.translationLayer.querySelector<HTMLElement>(`[data-block-id="${change.id}"]`);
      if (block && page.renderViewport) {
        restoreTranslationBlockEdit(block, edit, layoutEditScale(page));
        refreshTranslationBlockOverflow(block);
        onLayout?.(page);
      }
      (reverse ? redo : undo).push(change);
      return true;
    }
    return false;
  }

  function keydown(event: KeyboardEvent): void {
    if (locked || !pages[0]?.translationLayer.isConnected) return;
    if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && !(key === "y" && !event.shiftKey)) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
      || document.querySelector("dialog[open], .translation-block.is-interacting")) return;
    if (apply(key === "z" && !event.shiftKey)) event.preventDefault();
  }

  document.addEventListener("keydown", keydown);
  window.addEventListener("pagehide", () => document.removeEventListener("keydown", keydown), { once: true });
  return {
    begin,
    lock(value: boolean) { locked = value; },
    recordMark(apply: (reverse: boolean) => void) { record({ apply }); },
    setDocument(next: PdfPageState[]) {
      pages = next;
      undo.length = redo.length = 0;
    }
  };
}
