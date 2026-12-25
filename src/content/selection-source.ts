import { t } from "../shared/i18n";
import { componentShadowRoot, composedParent, isExtensionUi } from "./dom-roots";

const OWNED = "#wupage-selection-tools,#wupage-floating-hitbox,#wupage-floating-menu,#wupage-debug-panel,#wupage-image-tools,#wupage-touch-paragraph,#wupage-touch-hint";
const CONTROLS = "input,textarea,select,button";
const EDITORS = "[contenteditable]:not([contenteditable='false']),[role='textbox']";
const COMPLEX_EDITORS = ".ProseMirror,.monaco-editor,.cm-editor,[data-slate-editor],[data-lexical-editor]";
const PRIVATE_INPUT = "[autocomplete~='one-time-code' i],[autocomplete~='current-password' i],[autocomplete~='new-password' i],[autocomplete*='cc-' i]";
const BLOCKED_INPUT = PRIVATE_INPUT + ",[aria-readonly='true'],[aria-disabled='true']";
type TextControl = HTMLInputElement | HTMLTextAreaElement;

function supportedControl(element: TextControl): boolean {
  return !element.matches(":disabled") && (!(element instanceof HTMLInputElement) || ["text", "search", "url", "tel"].includes(element.type));
}

export type SelectionSource = {
  kind: "control"; element: TextControl; value: string; start: number; end: number; text: string;
} | {
  kind: "range"; range: Range; text: string; editor?: HTMLElement; markup?: string;
  startNode: Node; start: number; endNode: Node; end: number;
};
type RangeSource = Extract<SelectionSource, { kind: "range" }>;

function closest(element: Element | null, selector: string): Element | null {
  for (let current = element; current; current = composedParent(current)) {
    if (current.matches(selector)) return current;
  }
  return null;
}

function activeElement(): Element | null {
  let element = document.activeElement;
  while (element) {
    const nested = componentShadowRoot(element, "selection")?.activeElement;
    if (!nested) break;
    element = nested;
  }
  return element;
}

function editingHost(node: Node): HTMLElement | undefined {
  let host: HTMLElement | undefined;
  for (let element = node instanceof Element ? node : node.parentElement; element; element = composedParent(element)) {
    const value = element.getAttribute("contenteditable")?.toLowerCase();
    if (value === "false") break;
    if (element instanceof HTMLElement && (value === "" || value === "true" || value === "plaintext-only")) host = element;
  }
  return host;
}

/** Resolve only the roots at the selection boundaries, without scanning the page. */
function composedSelectionRange(selection: Selection, allowCollapsed: boolean): Range | undefined {
  const roots = new Set<ShadowRoot>();
  let legacy = false;
  const read = () => {
    if (!legacy) {
      try { return selection.getComposedRanges({ shadowRoots: [...roots] }); }
      catch { legacy = true; }
    }
    // Early implementations accepted individual roots rather than an options object.
    return (selection.getComposedRanges as unknown as (...roots: ShadowRoot[]) => StaticRange[]).call(selection, ...roots);
  };
  const include = (node: Node | undefined) => {
    if (!node) return;
    const tree = node.getRootNode();
    if (tree instanceof ShadowRoot) roots.add(tree);
    if (node instanceof Element) {
      const root = componentShadowRoot(node, "selection");
      if (root) roots.add(root);
    }
  };
  for (let depth = 0; depth < 32; depth++) {
    const ranges = read();
    if (ranges.length !== 1) return;
    const snapshot = ranges[0], count = roots.size;
    for (const [node, offset] of [[snapshot.startContainer, snapshot.startOffset], [snapshot.endContainer, snapshot.endOffset]] as const) {
      include(node);
      include(node.childNodes[offset]);
      include(node.childNodes[offset - 1]);
    }
    if (roots.size !== count) continue;
    // A DOM Range cannot retain endpoints in different component trees. Do not
    // silently collapse it or submit surrounding, unselected component content.
    if (snapshot.collapsed && !allowCollapsed || snapshot.startContainer.getRootNode() !== snapshot.endContainer.getRootNode()) return;
    const range = document.createRange();
    range.setStart(snapshot.startContainer, snapshot.startOffset);
    range.setEnd(snapshot.endContainer, snapshot.endOffset);
    return range;
  }
}

function selectionFor(active: Element | null): Selection | null {
  const tree = active?.getRootNode();
  const root = tree instanceof ShadowRoot ? tree as ShadowRoot & { getSelection?: () => Selection | null } : undefined;
  return root?.getSelection?.() ?? window.getSelection();
}

function selectedRange(active: Element | null, allowCollapsed = false): Range | undefined {
  const selection = selectionFor(active);
  if (!selection || selection.rangeCount > 1) return;
  try {
    // isCollapsed/getRangeAt can describe a collapsed host boundary even while
    // the user has selected text inside a nested component (e.g. Bilibili comments).
    if (typeof selection.getComposedRanges === "function") return composedSelectionRange(selection, allowCollapsed);
    if ((allowCollapsed || !selection.isCollapsed) && selection.rangeCount === 1) return selection.getRangeAt(0).cloneRange();
  } catch { /* A detached or changing selection must not become a broader query. */ }
}

/** Capture only an explicit selection inside one field/editor, never a draft crossed by a prose selection. */
export function captureSelectionSource(): SelectionSource | undefined {
  const active = activeElement();
  if (closest(active, OWNED)) return;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    if (!supportedControl(active)) return;
    const start = active.selectionStart, end = active.selectionEnd;
    if (start === null || end === null || start === end) return;
    return { kind: "control", element: active, value: active.value, start, end, text: active.value.slice(start, end) };
  }
  if (closest(active, CONTROLS)) return;
  const range = selectedRange(active);
  if (!range || range.collapsed) return;
  const editor = editingHost(range.startContainer);
  if (editor !== editingHost(range.endContainer)) return;
  if (active && editingHost(active) && editingHost(active) !== editor) return;
  for (const node of [range.startContainer, range.endContainer, range.commonAncestorContainer]) {
    const element = node instanceof Element ? node : node.parentElement;
    if (!node.isConnected || closest(element, `${OWNED},${CONTROLS}`)
      || !editor && closest(element, EDITORS)) return;
  }
  if (editor && (!editor.contains(range.startContainer) || !editor.contains(range.endContainer))) return;
  const common = range.commonAncestorContainer;
  if (common instanceof Element && [...common.querySelectorAll(`${OWNED},${CONTROLS},${EDITORS},[contenteditable='false']`)]
    .some(element => element !== editor && !element.contains(editor ?? common) && range.intersectsNode(element))) return;
  return captureRange(range, editor);
}

export function captureRange(range: Range, editor?: HTMLElement, text = range.toString()): SelectionSource {
  return { kind: "range", range: range.cloneRange(), text, editor, markup: editor?.innerHTML,
    startNode: range.startContainer, start: range.startOffset, endNode: range.endContainer, end: range.endOffset };
}

export interface InputDraft {
  element: HTMLElement;
  source: SelectionSource;
  text: string;
  caret?: Range;
  whatsApp?: boolean;
}

// Only the chat composer can opt into Lexical edits. Exclude search, nested
// controls and non-text content such as mentions and inline attachments.
function isWhatsAppComposer(editor: HTMLElement): boolean {
  return location.hostname === "web.whatsapp.com"
    && editor.matches('[role="textbox"][data-lexical-editor="true"]')
    && !!editor.closest('footer,[data-testid="conversation-compose-box-input"]')
    && !editor.querySelector(':not(p,br,span[data-lexical-text="true"]),[contenteditable],[role],[hidden],[data-lexical-decorator]');
}

export function inputTranslationEditor(): HTMLElement | undefined {
  const active = activeElement();
  if (!(active instanceof HTMLElement) || isExtensionUi(active) || closest(active, BLOCKED_INPUT)) return;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    if (!supportedControl(active) || active.readOnly
      || active instanceof HTMLInputElement && !["text", "search"].includes(active.type)) return;
    return active;
  }
  const editor = editingHost(active);
  if (!editor?.isContentEditable) return;
  if (isWhatsAppComposer(editor)) return editor;
  if (!closest(editor, COMPLEX_EDITORS) && !editor.querySelector(":not(div,p,br),[contenteditable],[role]")) return editor;
}

/** Only plain editable drafts with the caret at their end can consume a gesture. */
export function captureInputDraft(trailingSpaces = 0): InputDraft | undefined {
  const editor = inputTranslationEditor();
  if (!editor) return;
  if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
    const active = editor;
    const value = active.value;
    if (active.selectionStart !== value.length || active.selectionEnd !== value.length) return;
    const start = trailingSpaces ? value.length - trailingSpaces : 0;
    const text = value.slice(start);
    if (trailingSpaces && (start < 0 || !/^ +$/u.test(text))) return;
    return { element: active, source: { kind: "control", element: active, value, start, end: value.length, text }, text };
  }
  const caret = selectedRange(editor, true);
  if (!caret?.collapsed || !editor.contains(caret.startContainer)) return;
  const whatsApp = editor.hasAttribute("data-lexical-editor");
  const range = document.createRange();
  range.selectNodeContents(editor);
  const suffix = range.cloneRange();
  suffix.setStart(caret.startContainer, caret.startOffset);
  if (suffix.toString()) return;
  if (trailingSpaces) {
    const { startContainer: node, startOffset: offset } = caret;
    if (!(node instanceof Text) || offset < trailingSpaces || !/^[ \u00a0]+$/u.test(node.data.slice(offset - trailingSpaces, offset))) return;
    caret.setStart(node, offset - trailingSpaces);
    return { element: editor, source: captureRange(caret, editor), text: caret.toString(), whatsApp };
  }
  return { element: editor, source: captureRange(range, editor), text: editor.innerText, caret, whatsApp };
}

export function inputDraftFocused(draft: InputDraft): boolean {
  return activeElement() === draft.element;
}

export function selectionSourceConnected(source: SelectionSource): boolean {
  return source.kind === "control" ? source.element.isConnected
    : source.range.startContainer.isConnected && source.range.endContainer.isConnected;
}

export function selectionSourceRects(source: SelectionSource): DOMRect[] {
  return source.kind === "control" ? [source.element.getBoundingClientRect()] : Array.from(source.range.getClientRects());
}

export function isEditorSelection(source: SelectionSource): boolean {
  return source.kind === "control" || !!source.editor;
}

export function selectionReplacementAvailable(source: SelectionSource): boolean {
  if (source.kind === "control") return supportedControl(source.element) && !source.element.readOnly;
  return !!source.editor && !closest(source.editor, `${COMPLEX_EDITORS},[aria-readonly='true'],[aria-disabled='true']`);
}

export function selectionSourceUnchanged(source: SelectionSource): boolean {
  if (!selectionSourceConnected(source) || !selectionReplacementAvailable(source)) return false;
  if (source.kind === "control") return source.element.value === source.value;
  return rangeUnchanged(source);
}

function matchesRange(source: RangeSource, range: Range | undefined): boolean {
  return range?.startContainer === source.startNode && range.endContainer === source.endNode
    && range.startOffset === source.start && range.endOffset === source.end;
}

function rangeUnchanged(source: RangeSource): boolean {
  return source.editor?.innerHTML === source.markup && editingHost(source.startNode) === source.editor
    && editingHost(source.endNode) === source.editor && matchesRange(source, source.range) && source.range.toString() === source.text;
}

export function inputDraftUnchanged(draft: InputDraft): boolean {
  if (!draft.whatsApp) return selectionSourceUnchanged(draft.source);
  const { element, source } = draft;
  return source.kind === "range" && source.editor === element && element.isConnected && element.isContentEditable
    && !closest(element, BLOCKED_INPUT) && isWhatsAppComposer(element) && rangeUnchanged(source);
}

function restoreRange(element: HTMLElement, range: Range): void {
  const selection = selectionFor(element);
  if (!selection) throw new Error(t("couldNotRestoreTheSelectionSelectTheText"));
  selection.removeAllRanges(); selection.addRange(range.cloneRange());
}

export async function replaceInputDraft(draft: InputDraft, text: string): Promise<void> {
  const { element, source } = draft;
  if (!draft.whatsApp) return replaceSelectionSource(source, text, false);
  if (source.kind !== "range" || !inputDraftUnchanged(draft)) throw new Error(t("theSourceTextHasChangedSelectItAgain"));
  element.focus({ preventScroll: true });
  if (!inputDraftFocused(draft) || !inputDraftUnchanged(draft)) throw new Error(t("theSourceTextHasChangedSelectItAgain"));
  restoreRange(element, source.range);
  if (!matchesRange(source, selectedRange(element))) throw new Error(t("couldNotRestoreTheSelectionSelectTheText"));
  // Lexical owns its document and undo history. It cancels beforeinput even
  // when it accepts the edit, then commits the new DOM in a microtask.
  element.dispatchEvent(new InputEvent("beforeinput", {
    bubbles: true, composed: true, cancelable: true,
    inputType: text ? "insertReplacementText" : "deleteContentBackward", data: text || null
  }));
  await Promise.resolve();
  // If the edit was declined, don't leave the user's message selected for
  // the next keystroke. Space cleanup is also checked against the prior draft.
  if (inputDraftFocused(draft) && matchesRange(source, selectedRange(element))) selectionFor(element)?.collapseToEnd();
  if (text ? element.innerText !== text : element.innerHTML === source.markup) {
    throw new Error(t("thisEditorBlockedReplacementCopyTheTranslationManually"));
  }
}

/** Prefer a browser edit so native undo and framework input handlers see the same operation as typing. */
export function replaceSelectionSource(source: SelectionSource, translation: string, preserveOuterWhitespace = true): void {
  const changed = () => new Error(t("theSourceTextHasChangedSelectItAgain"));
  if (!selectionSourceUnchanged(source)) throw changed();
  const element = source.kind === "control" ? source.element : source.editor!;
  let text = preserveOuterWhitespace
    ? (source.text.match(/^\s*/u)?.[0] ?? "") + translation + (source.text.match(/\s*$/u)?.[0] ?? "")
    : translation;
  if (element instanceof HTMLInputElement) text = text.replace(/[\r\n]+/g, " ");
  if (source.kind === "control") {
    if (source.element.maxLength >= 0 && source.value.length - (source.end - source.start) + text.length > source.element.maxLength) {
      throw new Error(t("theReplacementExceedsTheInputSCharacterLimit"));
    }
  }
  element.focus({ preventScroll: true });
  if (!selectionSourceUnchanged(source)) throw changed();
  if (source.kind === "control") source.element.setSelectionRange(source.start, source.end);
  else restoreRange(element, source.range);
  // Let the page reject an edit, and recheck after its handlers run.
  if (!element.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true, cancelable: true,
    inputType: "insertReplacementText", data: text }))) throw new Error(t("thisEditorBlockedReplacementCopyTheTranslationManually"));
  if (!selectionSourceUnchanged(source)) throw changed();
  if (activeElement() !== element || source.kind === "control"
    && (source.element.selectionStart !== source.start || source.element.selectionEnd !== source.end)) throw changed();
  if (source.kind === "range" && !matchesRange(source, selectedRange(element))) throw changed();
  let notified = false;
  const onInput = () => { notified = true; };
  element.addEventListener("input", onInput, true);
  let executed = false;
  try {
    try { executed = document.execCommand?.(text ? "insertText" : "delete", false, text) ?? false; } catch { /* Fall back only if no edit occurred. */ }
  } finally { element.removeEventListener("input", onInput, true); }
  const modified = source.kind === "control" ? source.element.value !== source.value : source.editor!.innerHTML !== source.markup;
  if (!modified && text !== source.text) {
    if (executed || notified) throw new Error(t("thePageDeclinedTheReplacementCopyTheTranslation"));
    if (!selectionSourceUnchanged(source)) throw changed();
    if (source.kind === "control") source.element.setRangeText(text, source.start, source.end, "end");
    else {
      // Arbitrary DOM writes bypass rich editors' state and undo history.
      throw new Error(t("thisEditorDoesNotSupportReplacementCopyThe"));
    }
  }
  if (!notified) element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: text }));
}
