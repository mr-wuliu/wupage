import { captureRange, type SelectionSource } from "../content/selection-source";
import type { SelectionTranslationContext } from "../content/selection-translation";
import { t } from "../shared/i18n";
import { requestPdfTranslation } from "../shared/pdf-translation";
import { isCjk, joinPdfLines } from "./model";

function originalPage(range: Range): HTMLElement | null {
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(".original-text-layer")?.closest<HTMLElement>(".page-row") ?? null;
}

function capturePdfSelection(): SelectionSource | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  if (document.activeElement?.closest("input,textarea,select,button,[contenteditable]")) return;
  const range = selection.getRangeAt(0);
  if (!originalPage(range)) return;
  if (range.commonAncestorContainer instanceof Text) return captureRange(range);
  // PDF.js marks physical line endings with <br>. Range.toString() drops
  // those breaks and can concatenate unrelated words across adjacent lines.
  const fragment = range.cloneContents();
  for (const br of fragment.querySelectorAll("br")) br.replaceWith("\n");
  const lines = fragment.textContent!.split("\n").map(line => line.trim()).filter(Boolean);
  const text = lines.reduce((previous, next) => {
    if (previous.endsWith("\u00ad")) return previous.slice(0, -1) + next;
    if (isCjk(previous.at(-1)) && isCjk(next[0])) return previous + next;
    return joinPdfLines(previous, next);
  }, "");
  return captureRange(range, undefined, text);
}

export function pdfSelectionContext(
  getSettings: () => Awaited<ReturnType<SelectionTranslationContext["getSettings"]>>,
  websiteUrl: SelectionTranslationContext["websiteUrl"]
): SelectionTranslationContext {
  return {
    captureSelection: capturePdfSelection,
    getSettings,
    getLanguages: getSettings,
    websiteUrl,
    translate(request, source, signal) {
      const page = source.kind === "range" && originalPage(source.range);
      if (!page) throw new Error(t("theSourceTextHasChangedSelectItAgain"));
      return requestPdfTranslation(request, Number(page.dataset.page), signal, websiteUrl());
    }
  };
}
