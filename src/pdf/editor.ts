import { t } from "../shared/i18n";
import type { PdfLinkSpan } from "./links";
import { readFormulaText, renderFormulaText, type PdfFormulaImage } from "./math-rendering";
import { uiIconMarkup, type UiIconName } from "../shared/ui-icons";
import { growTranslationBlock, numericStyle, refreshTranslationBlockOverflow, setTranslationFontSize } from "./text-fit";

export interface TranslationBlockGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EditableTranslationBlockOptions extends TranslationBlockGeometry {
  id: string;
  text: string;
  color: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  textAlign?: "left" | "center" | "right";
  hangingIndent?: number;
  fontSizeStep?: number;
  maximumAutoHeight?: number;
  formulaImages?: PdfFormulaImage[];
  links?: readonly PdfLinkSpan[];
  onDelete?: () => void;
  onTextChange?: (text: string) => void;
  beginLayoutEdit?: (block: HTMLElement) => () => void;
}

export function createEditableTranslationBlock(
  layer: HTMLElement,
  options: EditableTranslationBlockOptions
): HTMLElement {
  const block = document.createElement("div");
  block.className = "translation-block";
  block.dataset.blockId = options.id;
  block.dataset.testid = "pdf-translation-block";
  block.dataset.preferredFontSize = String(options.fontSize);
  if (options.maximumAutoHeight !== undefined) block.dataset.maximumAutoHeight = String(options.maximumAutoHeight);
  setGeometry(block, options);

  const text = document.createElement("div");
  text.className = "translation-block-text";
  text.contentEditable = "true";
  text.spellcheck = false;
  text.setAttribute("role", "textbox");
  text.setAttribute("aria-label", t("editableTranslation"));
  text.setAttribute("aria-multiline", "true");
  text.style.color = options.color;
  text.style.fontFamily = options.fontFamily;
  text.style.fontSize = `${options.fontSize}px`;
  text.style.fontWeight = String(options.fontWeight);
  text.style.lineHeight = `${options.lineHeight}px`;
  text.style.textAlign = options.textAlign ?? "left";
  if (options.hangingIndent) {
    text.style.paddingLeft = `${options.hangingIndent}px`;
    text.style.textIndent = `${-options.hangingIndent}px`;
  }
  if (options.formulaImages?.length || /⟪WUPAGEOPEN\d+⟫/u.test(options.text)) {
    renderFormulaText(text, options.text, options.formulaImages ?? [], options.fontSize, options.links);
  }
  else text.textContent = options.text;
  text.addEventListener("input", () => {
    block.dataset.userEdited = "true";
    refreshTranslationBlockOverflow(block);
    options.onTextChange?.(readFormulaText(text));
  });

  const moveHandle = createControl("translation-block-move", t("moveTranslationBlock"), "cursor-move");
  bindPointerGesture(moveHandle, block, layer, "move", options.beginLayoutEdit);

  const deleteButton = createControl("translation-block-delete", t("deleteTranslationBlock"), "trash");
  deleteButton.addEventListener("click", () => {
    options.onDelete?.();
    block.remove();
  });

  const resizeHandle = createControl("translation-block-resize", t("resizeTranslationBlock"));
  bindPointerGesture(resizeHandle, block, layer, "resize", options.beginLayoutEdit);

  const decreaseButton = createControl("translation-block-font-decrease", t("decreaseFontSize"), "minus");
  const increaseButton = createControl("translation-block-font-increase", t("increaseFontSize"), "plus");
  for (const [button, direction] of [[decreaseButton, -1], [increaseButton, 1]] as const) {
    button.addEventListener("click", () => {
      const size = numericStyle(text.style.fontSize);
      const minimum = Number(layer.dataset.coordinateScale) || 1;
      const next = Math.max(minimum, size + direction * (options.fontSizeStep ?? 1));
      if (next === size) return;
      const commit = options.beginLayoutEdit?.(block);
      block.dataset.userEdited = "true";
      setTranslationFontSize(block, next);
      if (direction > 0) growTranslationBlock(block, layer, options.maximumAutoHeight);
      refreshTranslationBlockOverflow(block);
      commit?.();
    });
  }

  const toolbar = document.createElement("div");
  toolbar.className = "translation-block-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", t("translationBlockTools"));
  toolbar.append(moveHandle, decreaseButton, increaseButton, deleteButton);
  block.append(text, toolbar, resizeHandle);
  return block;
}

function createControl(className: string, label: string, icon?: UiIconName): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `translation-block-control ${className}`;
  button.setAttribute("aria-label", label);
  button.title = label;
  if (icon) button.innerHTML = uiIconMarkup(icon);
  return button;
}

function setGeometry(element: HTMLElement, geometry: TranslationBlockGeometry): void {
  element.style.left = `${geometry.left}px`;
  element.style.top = `${geometry.top}px`;
  element.style.width = `${geometry.width}px`;
  element.style.height = `${geometry.height}px`;
}

export function readTranslationBlockEdit(block: HTMLElement, scale: number) {
  const text = block.querySelector<HTMLElement>(".translation-block-text")!;
  return {
    left: numericStyle(block.style.left) / scale, top: numericStyle(block.style.top) / scale,
    width: numericStyle(block.style.width) / scale, height: numericStyle(block.style.height) / scale,
    fontSize: numericStyle(text.style.fontSize) / scale, paddingTop: numericStyle(text.style.paddingTop) / scale
  };
}

export function restoreTranslationBlockEdit(block: HTMLElement, edit: ReturnType<typeof readTranslationBlockEdit>, scale: number): void {
  setGeometry(block, { left: edit.left * scale, top: edit.top * scale, width: edit.width * scale, height: edit.height * scale });
  setTranslationFontSize(block, edit.fontSize * scale);
  block.querySelector<HTMLElement>(".translation-block-text")!.style.paddingTop = `${edit.paddingTop * scale}px`;
  block.dataset.userEdited = "true";
}

function bindPointerGesture(
  handle: HTMLElement,
  block: HTMLElement,
  layer: HTMLElement,
  mode: "move" | "resize",
  beginLayoutEdit: EditableTranslationBlockOptions["beginLayoutEdit"]
): void {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || block.classList.contains("is-interacting")) return;
    event.preventDefault();
    event.stopPropagation();

    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = numericStyle(block.style.left);
    const startTop = numericStyle(block.style.top);
    const startWidth = numericStyle(block.style.width);
    const startHeight = numericStyle(block.style.height);
    const layerWidth = numericStyle(layer.style.width) || layer.offsetWidth;
    const layerHeight = numericStyle(layer.style.height) || layer.offsetHeight;
    const visualWidth = layer.getBoundingClientRect().width;
    const scale = visualWidth > 0 && layerWidth > 0 ? visualWidth / layerWidth : 1;
    const ownerWindow = block.ownerDocument.defaultView;
    if (!ownerWindow) return;

    const commit = beginLayoutEdit?.(block);
    block.classList.add("is-interacting");
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const deltaX = (moveEvent.clientX - startX) / scale;
      const deltaY = (moveEvent.clientY - startY) / scale;
      if (mode === "move") {
        block.style.left = `${clamp(startLeft + deltaX, 0, Math.max(0, layerWidth - startWidth))}px`;
        block.style.top = `${clamp(startTop + deltaY, 0, Math.max(0, layerHeight - startHeight))}px`;
        return;
      }
      block.style.width = `${clamp(startWidth + deltaX, 32, Math.max(32, layerWidth - startLeft))}px`;
      block.style.height = `${clamp(startHeight + deltaY, 18, Math.max(18, layerHeight - startTop))}px`;
    };
    const onEnd = (end: PointerEvent): void => {
      if (end.pointerId !== event.pointerId) return;
      block.classList.remove("is-interacting");
      ownerWindow.removeEventListener("pointermove", onMove);
      ownerWindow.removeEventListener("pointerup", onEnd);
      ownerWindow.removeEventListener("pointercancel", onEnd);
      if (end.type === "pointercancel") {
        setGeometry(block, { left: startLeft, top: startTop, width: startWidth, height: startHeight });
        return;
      }
      if (numericStyle(block.style.left) === startLeft && numericStyle(block.style.top) === startTop
        && numericStyle(block.style.width) === startWidth && numericStyle(block.style.height) === startHeight) return;
      // pointerdown prevents selection, so focus can still be in the editor.
      // A completed drag should undo the layout, not previously typed text.
      handle.focus({ preventScroll: true });
      block.dataset.userEdited = "true";
      refreshTranslationBlockOverflow(block);
      commit?.();
    };

    ownerWindow.addEventListener("pointermove", onMove);
    ownerWindow.addEventListener("pointerup", onEnd);
    ownerWindow.addEventListener("pointercancel", onEnd);
  });
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
