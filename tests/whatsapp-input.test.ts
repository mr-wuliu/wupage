// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://web.whatsapp.com/"}
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureInputDraft, captureSelectionSource, inputDraftUnchanged, replaceInputDraft, selectionReplacementAvailable
} from "../src/content/selection-source";

afterEach(() => {
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

function composer(text = "你好") {
  document.body.innerHTML = '<div id="main"><p>Chat history</p><footer>'
    + '<div role="textbox" contenteditable="true" data-lexical-editor="true" tabindex="0">'
    + '<p class="selectable-text copyable-text"><span data-lexical-text="true"></span></p></div></footer></div>';
  const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
  Object.defineProperties(editor, {
    isContentEditable: { value: true },
    innerText: { get: () => editor.textContent }
  });
  const node = document.createTextNode(text);
  editor.querySelector("span")!.append(node);
  editor.focus();
  window.getSelection()!.collapse(node, node.length);
  return { editor, node };
}

describe("WhatsApp Web input translation", () => {
  it("lets Lexical clean just the two gesture spaces and replace only the saved draft", async () => {
    const { editor, node } = composer("你好  \u00a0 ");
    const edits: unknown[] = [];
    editor.addEventListener("beforeinput", event => {
      const { inputType, data } = event as InputEvent;
      const selected = window.getSelection()!.toString();
      edits.push([inputType, data, selected]);
      event.preventDefault();
      queueMicrotask(() => {
        node.data = node.data.slice(0, -selected.length) + (data ?? "");
        window.getSelection()!.collapse(node, node.length);
      });
    });
    await replaceInputDraft(captureInputDraft(2)!, "");
    const draft = captureInputDraft()!;
    expect(draft.text).toBe("你好  ");
    expect(inputDraftUnchanged(draft)).toBe(true);
    await replaceInputDraft(draft, "Hello  ");
    expect(edits).toEqual([["deleteContentBackward", null, "\u00a0 "], ["insertReplacementText", "Hello  ", "你好  "]]);
    expect(node.data).toBe("Hello  ");
    expect(inputDraftUnchanged(draft)).toBe(false);
  });

  it("ignores a mid-message caret and keeps ordinary selection replacement disabled", () => {
    const { node } = composer();
    const selection = window.getSelection()!;
    selection.collapse(node, 1);
    expect(captureInputDraft()).toBeUndefined();
    selection.setBaseAndExtent(node, 0, node, 2);
    expect(captureInputDraft()).toBeUndefined();
    expect(selectionReplacementAvailable(captureSelectionSource()!)).toBe(false);
  });

  it("does not enable other sites, search boxes or embedded widgets", () => {
    const { editor } = composer();
    vi.stubGlobal("location", new URL("https://web.whatsapp.com.example.org/"));
    expect(captureInputDraft()).toBeUndefined();
    vi.unstubAllGlobals();
    const parent = editor.parentElement!;
    document.body.append(editor);
    editor.focus();
    window.getSelection()!.collapse(editor, editor.childNodes.length);
    expect(captureInputDraft()).toBeUndefined();
    parent.append(editor);
    editor.focus();
    editor.querySelector("p")!.insertAdjacentHTML("afterbegin", '<span contenteditable="false">@name</span>');
    window.getSelection()!.collapse(editor, editor.childNodes.length);
    expect(captureInputDraft()).toBeUndefined();
  });

  it.each(["changed", "readonly", "detached"])("rejects a %s composer before sending an edit", async change => {
    const { editor, node } = composer();
    const draft = captureInputDraft()!;
    const edit = vi.fn();
    editor.addEventListener("beforeinput", edit);
    if (change === "changed") node.data = "新草稿";
    if (change === "readonly") editor.setAttribute("aria-readonly", "true");
    if (change === "detached") editor.remove();
    expect(inputDraftUnchanged(draft)).toBe(false);
    await expect(replaceInputDraft(draft, "Hello")).rejects.toThrow("原文已变化");
    expect(edit).not.toHaveBeenCalled();
  });

  it("does not overwrite the DOM if Lexical declines an edit", async () => {
    const { editor, node } = composer();
    editor.addEventListener("beforeinput", event => event.preventDefault());
    await expect(replaceInputDraft(captureInputDraft()!, "Hello")).rejects.toThrow("阻止了替换");
    expect(node.data).toBe("你好");
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });
});
