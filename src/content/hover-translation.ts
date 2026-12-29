import { componentShadowRoot, isExtensionUi, renderedParent } from "./dom-roots";
import { findTranslatableParagraph } from "./dom";
import { translateParagraph } from "./paragraph-translation";
import { textPositionAtPoint } from "./text-flow";
import type { HoverAction } from "./keyboard-shortcuts";
import type { SelectionTranslationController } from "./selection-translation";

const EXCLUDED = "input,textarea,select,button,[contenteditable]:not([contenteditable='false']),[role='textbox'],[role='combobox'],[role='button'],iframe,img,video,audio,canvas,svg";

function wordAtPoint(node: Text, offset: number, x: number, y: number): Range | undefined {
  const lang = node.parentElement?.closest("[lang]")?.getAttribute("lang");
  let segmenter: Intl.Segmenter;
  try { segmenter = new Intl.Segmenter(lang || undefined, { granularity: "word" }); }
  catch { segmenter = new Intl.Segmenter(undefined, { granularity: "word" }); }
  const words = segmenter.segment(node.data);
  // The caret is the closest insertion point, including on whitespace or past
  // the end of a line. Check both neighbors against their actual line boxes.
  for (const index of [offset, offset - 1]) {
    const word = words.containing(index);
    if (!word?.isWordLike) continue;
    const range = document.createRange();
    range.setStart(node, word.index);
    range.setEnd(node, word.index + word.segment.length);
    if (Array.from(range.getClientRects()).some(rect => x >= rect.left && x < rect.right
      && y >= rect.top && y < rect.bottom)) return range;
  }
}

export function hoverTranslation(selection?: SelectionTranslationController): HoverAction {
  return async (command, x, y) => {
    let element = document.elementFromPoint(x, y);
    if (!element || isExtensionUi(element)) return;
    const roots: ShadowRoot[] = [];
    for (;;) {
      const root = componentShadowRoot(element, "selection");
      if (!root || roots.includes(root)) break;
      roots.push(root);
      const inner = root.elementFromPoint?.(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    if (element === document.body || element === document.documentElement || isExtensionUi(element)) return;
    for (let parent: Element | null = element; parent; parent = renderedParent(parent)) {
      if (parent.matches(EXCLUDED)) return;
    }
    const caret = textPositionAtPoint(document, x, y, roots);
    const text = caret && element.contains(caret.node) ? caret : null;
    if (command === "hover-paragraph") {
      const paragraph = findTranslatableParagraph(element, text?.node);
      if (paragraph) await translateParagraph(paragraph);
    } else if (selection && text) {
      const range = wordAtPoint(text.node, text.offset, x, y);
      if (range) await selection.lookupRange(range);
    }
  };
}
