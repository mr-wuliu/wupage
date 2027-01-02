// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import type { sendRuntimeMessage } from "../src/shared/messaging";
import type { ExtensionSettings, RuntimeRequest, TranslateBatchRequest } from "../src/shared/types";
import type { OcrStatus } from "../src/shared/ocr";
import { sessionDraftStorage, setupQuickTranslate, type QuickTranslateController } from "../src/shared/quick-translate";
import type { PreparedImage } from "../src/shared/quick-image";

const DRAFT_KEY = "wupage.quick-translate.draft";
const IMAGE: PreparedImage = { dataUrl: "data:image/png;base64,iVBORw0KGgo=", width: 320, height: 120 };

type Handler = (request: RuntimeRequest) => unknown;

function q<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

function mountDom(): { target: HTMLSelectElement; source: HTMLSelectElement } {
  const html = readFileSync(resolve(process.cwd(), "popup.html"), "utf8");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const section = parsed.querySelector("#quickTranslate");
  if (!section) throw new Error("popup.html is missing #quickTranslate");
  document.body.replaceChildren(document.importNode(section, true));
  const source = document.createElement("select");
  source.innerHTML = '<option value="auto">自动检测</option><option value="zh-CN">中文</option>';
  const target = document.createElement("select");
  target.innerHTML = '<option value="zh-CN">中文</option><option value="en">English</option>';
  document.body.append(source, target);
  return { target, source };
}

function makeRequest(overrides: Partial<Record<RuntimeRequest["type"], Handler>> = {}) {
  const calls: RuntimeRequest[] = [];
  const request = vi.fn(async <T,>(req: RuntimeRequest): Promise<T> => {
    calls.push(req);
    const override = overrides[req.type];
    if (override) return await override(req) as T;
    if (req.type === "GET_OCR_STATUS") return { state: "installed", downloaded: 100, total: 100, revision: "v1" } as T;
    if (req.type === "RECOGNIZE_IMAGE_TEXT") return { text: "Recognized text", lineCount: 1 } as T;
    if (req.type === "TRANSLATE_BATCH") return { translations: req.texts.map((text) => `译:${text}`), cached: 0 } as T;
    return undefined as T;
  });
  return { request: request as unknown as typeof sendRuntimeMessage, calls };
}

function pasteEvent(data: { text?: string; file?: File }): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const file = data.file;
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => type === "text/plain" ? data.text ?? "" : "",
      items: file ? [{ kind: "file", type: file.type, getAsFile: () => file }] : [],
      files: file ? [file] : []
    }
  });
  return event;
}

function imageFile(): File {
  return new File([new Uint8Array([137, 80, 78, 71])], "screenshot.png", { type: "image/png" });
}

let controller: QuickTranslateController | undefined;

function mount(options: Partial<Parameters<typeof setupQuickTranslate>[0]> = {}) {
  const { target, source } = mountDom();
  const settings: ExtensionSettings = structuredClone(DEFAULT_SETTINGS);
  const { request, calls } = makeRequest();
  const prepareImage = vi.fn(async () => IMAGE);
  const copyText = vi.fn(async () => undefined);
  controller = setupQuickTranslate({
    root: document,
    pasteTarget: document,
    storage: sessionDraftStorage(),
    getSettings: () => settings,
    targetLangSelect: target,
    sourceLangSelect: source,
    request: options.request ?? request,
    prepareImage: options.prepareImage ?? prepareImage,
    copyText: options.copyText ?? copyText
  });
  return { target, source, settings, request, calls, prepareImage, copyText };
}

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  window.dispatchEvent(new Event("pagehide"));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("lang");
});

describe("popup quick input translation", () => {
  it("translates typed text to the selected target language and reports the service", async () => {
    const { target, calls } = mount();
    expect(q<HTMLButtonElement>("#quickTranslateButton").title).toContain("译为 中文");
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.value = "Hello world";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(q("#quickResult").hidden).toBe(false));
    expect(q("#quickOutput").textContent).toBe("译:Hello world");
    expect(q("#quickMeta").textContent).toBe("Microsoft 翻译 → 中文");
    expect(q("#quickStatus").textContent).toBe("翻译完成。");
    expect(q<HTMLButtonElement>("#quickTranslateButton").disabled).toBe(false);
    expect(calls.find((call) => call.type === "TRANSLATE_BATCH")).toEqual({
      type: "TRANSLATE_BATCH",
      texts: ["Hello world"],
      sourceLang: "auto",
      targetLang: "zh-CN",
      providerId: "microsoft-web-translate"
    });

    target.value = "en";
    target.dispatchEvent(new Event("change", { bubbles: true }));
    expect(q<HTMLButtonElement>("#quickTranslateButton").title).toContain("译为 English");
    input.value = "你好，世界";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:你好，世界"));
    expect(q("#quickMeta").textContent).toBe("Microsoft 翻译 → English");
    const translations = calls.filter((call): call is TranslateBatchRequest & { type: "TRANSLATE_BATCH" } => call.type === "TRANSLATE_BATCH");
    expect(translations.at(-1)).toMatchObject({ targetLang: "en", texts: ["你好，世界"] });
  });

  it("asks for input instead of calling the service when both text and image are empty", async () => {
    const { calls } = mount();
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(q("#quickStatus").textContent).toBe("请先输入或粘贴文字，或粘贴一张图片。"));
    expect(q("#quickStatus").dataset.state).toBe("error");
    expect(calls.some((call) => call.type === "TRANSLATE_BATCH")).toBe(false);
  });

  it("recognizes a pasted image and translates its text without filling the input", async () => {
    const { calls, prepareImage } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Recognized text"));
    expect(prepareImage).toHaveBeenCalledOnce();
    expect(q("#quickImage").hidden).toBe(false);
    expect(q<HTMLImageElement>('[data-quick="preview"]').getAttribute("src")).toBe(IMAGE.dataUrl);
    expect(input.value).toBe("");
    expect(input.readOnly).toBe(true);
    expect(calls.map((call) => call.type)).toEqual(["GET_OCR_STATUS", "RECOGNIZE_IMAGE_TEXT", "TRANSLATE_BATCH"]);
    expect(calls[1]).toEqual({ type: "RECOGNIZE_IMAGE_TEXT", dataUrl: IMAGE.dataUrl, width: IMAGE.width, height: IMAGE.height });
    expect(calls[2]).toMatchObject({ texts: ["Recognized text"], targetLang: "zh-CN" });
    expect(q("#quickStatus").textContent).toBe("翻译完成。");
  });

  it("blocks pasting an image while the input contains text", async () => {
    const { prepareImage } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.value = "已输入的文字";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    expect(prepareImage).not.toHaveBeenCalled();
    expect(q("#quickImage").hidden).toBe(true);
    expect(q("#quickStatus").textContent).toBe("请先清空输入框，再粘贴图片。");
    expect(q("#quickStatus").dataset.state).toBe("error");
    expect(input.value).toBe("已输入的文字");
  });

  it("locks text entry while an image is attached and unlocks after removing it", async () => {
    const { calls, prepareImage } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Recognized text"));
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute("aria-readonly")).toBe("true");

    const pagePaste = pasteEvent({ text: "typed while image attached" });
    document.body.dispatchEvent(pagePaste);
    expect(pagePaste.defaultPrevented).toBe(true);
    expect(q("#quickStatus").textContent).toBe("已粘贴图片，请先移除图片再输入文字。");
    expect(input.value).toBe("");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(q("#quickStatus").textContent).toBe("已粘贴图片，请先移除图片再输入文字。");

    q<HTMLButtonElement>("#quickImageRemove").click();
    expect(input.readOnly).toBe(false);
    expect(input.value).toBe("");
    expect(prepareImage).toHaveBeenCalledOnce();
    expect(calls.filter((call) => call.type === "TRANSLATE_BATCH")).toHaveLength(1);
  });

  it("still allows replacing an attached image with another image", async () => {
    let count = 0;
    const { request } = makeRequest({
      RECOGNIZE_IMAGE_TEXT: () => ({ text: ++count === 1 ? "First image text" : "Second image text", lineCount: 1 })
    });
    mount({ request });
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:First image text"));
    expect(input.readOnly).toBe(true);
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Second image text"));
    expect(input.value).toBe("");
    expect(input.readOnly).toBe(true);
  });

  it("offers to install OCR models once and continues the pending image after installation", async () => {
    let state: OcrStatus = { state: "missing", downloaded: 0, total: 100 };
    const { request, calls } = makeRequest({
      GET_OCR_STATUS: () => {
        if (state.state === "installing") state = { state: "installed", downloaded: 100, total: 100, revision: "v1" };
        return state;
      },
      INSTALL_OCR: () => {
        state = { state: "installing", downloaded: 50, total: 100 };
        return state;
      }
    });
    mount({ request });
    q<HTMLTextAreaElement>("#quickInput").dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOcrInstall").hidden).toBe(false));
    expect(q("#quickOcrMessage").textContent).toContain("20.5 MB");
    expect(q<HTMLButtonElement>("#quickOcrInstallButton").hidden).toBe(false);
    expect(calls.some((call) => call.type === "RECOGNIZE_IMAGE_TEXT")).toBe(false);
    expect(q<HTMLButtonElement>("#quickTranslateButton").disabled).toBe(false);

    q<HTMLButtonElement>("#quickOcrInstallButton").click();
    await vi.waitFor(() => expect(q("#quickOcrMessage").textContent).toBe("正在下载 OCR 模型 · 50%"));
    expect(q<HTMLProgressElement>("#quickOcrProgress").hidden).toBe(false);
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Recognized text"), { timeout: 3000 });
    expect(q("#quickOcrInstall").hidden).toBe(true);
    expect(calls.some((call) => call.type === "INSTALL_OCR")).toBe(true);
    expect(q<HTMLTextAreaElement>("#quickInput").value).toBe("");
  });

  it("keeps the image for retry when no text is recognized", async () => {
    let text = "   ";
    const { request, calls } = makeRequest({ RECOGNIZE_IMAGE_TEXT: () => ({ text, lineCount: 1 }) });
    mount({ request });
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickStatus").textContent).toBe("未能从图片中识别出文字，请换一张更清晰的图片。"));
    expect(q("#quickStatus").dataset.state).toBe("error");
    expect(calls.some((call) => call.type === "TRANSLATE_BATCH")).toBe(false);
    expect(q("#quickImage").hidden).toBe(false);

    text = "Recovered text";
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Recovered text"));
    expect(calls.filter((call) => call.type === "RECOGNIZE_IMAGE_TEXT")).toHaveLength(2);
  });

  it("keeps the input empty when translating an attached image again", async () => {
    const { calls } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Recognized text"));
    expect(input.value).toBe("");
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(calls.filter((call) => call.type === "TRANSLATE_BATCH")).toHaveLength(2));
    expect(input.value).toBe("");
    expect(q("#quickOutput").textContent).toBe("译:Recognized text");
    expect(calls.filter((call) => call.type === "RECOGNIZE_IMAGE_TEXT")).toHaveLength(1);
  });

  it("replaces the previous image's recognized text when another image is pasted", async () => {
    let count = 0;
    const { request } = makeRequest({
      RECOGNIZE_IMAGE_TEXT: () => ({ text: ++count === 1 ? "First image text" : "Second image text", lineCount: 1 })
    });
    mount({ request });
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:First image text"));
    expect(input.value).toBe("");
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Second image text"));
    expect(input.value).toBe("");
  });

  it("copies the translation and clears the input, image and result", async () => {
    const { copyText } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.value = "Hello world";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Hello world"));
    q<HTMLButtonElement>("#quickCopy").click();
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledWith("译:Hello world"));
    expect(q("#quickCopy").textContent).toBe("已复制");

    q<HTMLButtonElement>("#quickClear").click();
    input.dispatchEvent(pasteEvent({ file: imageFile() }));
    await vi.waitFor(() => expect(q("#quickImage").hidden).toBe(false));
    q<HTMLButtonElement>("#quickClear").click();
    expect(input.value).toBe("");
    expect(q("#quickImage").hidden).toBe(true);
    expect(q("#quickResult").hidden).toBe(true);
    expect(q("#quickStatus").textContent).toBe("");
    expect(q("#quickOutput").textContent).toBe("");
  });

  it("pastes clipboard text into the quick input when no field is focused, but leaves text pastes inside the input to the browser", () => {
    const { prepareImage } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    const bodyPaste = pasteEvent({ text: "Pasted from clipboard" });
    document.body.dispatchEvent(bodyPaste);
    expect(bodyPaste.defaultPrevented).toBe(true);
    expect(input.value).toBe("Pasted from clipboard");

    const inField = pasteEvent({ text: " ignored", file: imageFile() });
    input.dispatchEvent(inField);
    expect(inField.defaultPrevented).toBe(false);
    expect(prepareImage).not.toHaveBeenCalled();
  });

  it("restores a session draft with its image without refilling saved OCR text", async () => {
    const store: Record<string, unknown> = {
      [DRAFT_KEY]: { text: "Saved text", output: "已保存译文", meta: "Microsoft 翻译 → 中文", image: IMAGE, ocrDone: false }
    };
    vi.stubGlobal("chrome", {
      storage: { session: {
        get: async (key: string) => ({ [key]: store[key] }),
        set: async (items: Record<string, unknown>) => { Object.assign(store, items); },
        remove: async (key: string) => { delete store[key]; }
      } }
    });
    mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    await vi.waitFor(() => expect(q("#quickImage").hidden).toBe(false));
    expect(input.value).toBe("");
    expect(input.readOnly).toBe(true);
    expect(q("#quickOutput").textContent).toBe("已保存译文");
    expect(q("#quickStatus").textContent).toBe("已恢复图片，点击“翻译”继续识别。");
    q<HTMLButtonElement>("#quickClear").click();
    await vi.waitFor(() => expect(store[DRAFT_KEY]).toBeUndefined());
  });

  it("reuses stored OCR text for a restored image without showing it in the input", async () => {
    const store: Record<string, unknown> = {
      [DRAFT_KEY]: { text: "", output: "已保存译文", meta: "Microsoft 翻译 → 中文", image: IMAGE, ocrDone: true, ocrText: "Saved OCR" }
    };
    vi.stubGlobal("chrome", {
      storage: { session: {
        get: async (key: string) => ({ [key]: store[key] }),
        set: async (items: Record<string, unknown>) => { Object.assign(store, items); },
        remove: async (key: string) => { delete store[key]; }
      } }
    });
    const { calls } = mount();
    const input = q<HTMLTextAreaElement>("#quickInput");
    await vi.waitFor(() => expect(q("#quickImage").hidden).toBe(false));
    expect(input.value).toBe("");
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(q("#quickOutput").textContent).toBe("译:Saved OCR"));
    expect(input.value).toBe("");
    expect(calls.filter((call) => call.type === "RECOGNIZE_IMAGE_TEXT")).toHaveLength(0);
  });

  it("shows provider failures without leaving the translate button busy", async () => {
    const { request } = makeRequest({ TRANSLATE_BATCH: () => { throw new Error("翻译服务暂时不可用"); } });
    mount({ request });
    const input = q<HTMLTextAreaElement>("#quickInput");
    input.value = "Hello";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    q<HTMLButtonElement>("#quickTranslateButton").click();
    await vi.waitFor(() => expect(q("#quickStatus").textContent).toBe("翻译服务暂时不可用"));
    expect(q("#quickStatus").dataset.state).toBe("error");
    expect(q("#quickResult").hidden).toBe(true);
    expect(q<HTMLButtonElement>("#quickTranslateButton").disabled).toBe(false);
    expect(q("#quickTranslateButton span").textContent).toBe("翻译");
  });
});
