// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hoverTranslation } from "../src/content/hover-translation";
import { SelectionTranslationController } from "../src/content/selection-translation";
import { sendRuntimeRequest } from "../src/content/runtime";
import { translateParagraph } from "../src/content/paragraph-translation";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";

vi.mock("../src/content/runtime", () => ({ sendRuntimeRequest: vi.fn() }));
vi.mock("../src/content/paragraph-translation", () => ({ translateParagraph: vi.fn() }));

let controller: SelectionTranslationController;
let hover: ReturnType<typeof hoverTranslation>;
let target: Element;
let offset: number;

beforeEach(() => {
  document.body.innerHTML = '<p id="first">Preserve this selection.</p><p id="second">An example sentence.</p>'
    + '<div contenteditable="true"><span>Private</span></div><button>Submit</button><input type="password">';
  target = document.querySelector("#second")!;
  offset = 10;
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true,
    value: () => ({ offsetNode: target.firstChild, offset }) });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true,
    value: () => [new DOMRect(100, 50, 70, 20)] });
  vi.mocked(sendRuntimeRequest).mockImplementation(async request => {
    if (request.type === "GET_SETTINGS") return DEFAULT_SETTINGS;
    if (request.type === "TRANSLATE_BATCH") return { translations: ["译文"] };
    if (request.type === "LOOKUP_DICTIONARY") return { word: request.query, meanings: [], pronunciations: [] };
    return null;
  });
  controller = new SelectionTranslationController({ enabled: true, provider: "youdao", style: "dot" });
  hover = hoverTranslation(controller);
  const range = document.createRange();
  range.selectNodeContents(document.querySelector("#first")!);
  window.getSelection()!.addRange(range);
});
afterEach(() => {
  controller.dispose();
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  delete (document as Partial<Document>).elementFromPoint;
  delete (document as Partial<Document>).caretPositionFromPoint;
  delete (Range.prototype as Partial<Range>).getClientRects;
  vi.resetAllMocks();
});

describe("translation under the mouse", () => {
  it("uses the hovered paragraph regardless of another selection", async () => {
    await hover("hover-paragraph", 152, 58);
    expect(translateParagraph).toHaveBeenCalledWith(target);
    expect(window.getSelection()?.toString()).toBe("Preserve this selection.");
  });
  it("checks the left side of a caret at the end of a word and leaves the selection and focus alone", async () => {
    await hover("hover-word", 169, 58);
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "LOOKUP_DICTIONARY", query: "example" }));
    const root = document.querySelector("#wupage-selection-tools")!.shadowRoot!;
    expect(root.querySelector<HTMLElement>(".card")!.hidden).toBe(false);
    expect(root.querySelector(".trigger-dot")).toBeNull();
    expect(window.getSelection()?.toString()).toBe("Preserve this selection.");
    expect(document.activeElement).toBe(document.body);
  });
  it.each([["zh", "我喜欢翻译。", 4, "翻译"], ["ja", "日本語です。", 1, "日本語"]])(
    "uses the %s word boundary and translation preference", async (lang, text, index, word) => {
      target.setAttribute("lang", String(lang));
      target.textContent = String(text);
      offset = Number(index);
      controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "translation-first" });
      await hover("hover-word", 125, 60);
      expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: [word] }));
    });
  it("ignores blank space, controls, editors, extension UI and disabled lookup", async () => {
    await hover("hover-word", 179, 58);
    for (const selector of ["input", "button", "[contenteditable] span", "#wupage-selection-tools"]) {
      target = document.querySelector(selector)!;
      await hover("hover-word", 125, 60);
      await hover("hover-paragraph", 125, 60);
    }
    target = document.querySelector("#second")!;
    controller.update({ enabled: false, provider: "youdao", style: "dot" });
    await hover("hover-word", 125, 60);
    expect(translateParagraph).not.toHaveBeenCalled();
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
  });
});
