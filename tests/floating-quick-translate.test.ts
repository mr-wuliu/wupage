// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../src/shared/defaults";
import type { ExtensionSettings, RuntimeRequest } from "../src/shared/types";

vi.mock("../src/content/runtime", () => ({ sendRuntimeRequest: vi.fn() }));

import { initFloatingBall } from "../src/content/floating";
import { sendRuntimeRequest } from "../src/content/runtime";
import { injectContentStyles } from "../src/content/styles";

describe("floating menu quick translate", () => {
  let stored: ExtensionSettings;
  let documentListeners: MockInstance<Document["addEventListener"]>;
  let windowListeners: MockInstance<Window["addEventListener"]>;
  let storageListeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>;

  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body><main><p>Read this paragraph.</p><input id='page-input' /></main></body>";
    stored = structuredClone(DEFAULT_SETTINGS);
    storageListeners = [];
    vi.mocked(sendRuntimeRequest).mockImplementation(async (request: RuntimeRequest) => {
      if (request.type === "GET_SETTINGS") return structuredClone(stored) as never;
      if (request.type === "GET_OCR_STATUS") return { state: "installed", total: 100, downloaded: 100 } as never;
      if (request.type === "SAVE_SETTINGS") { stored = structuredClone(request.settings); return undefined as never; }
      if (request.type === "TRANSLATE_BATCH") return { translations: request.texts.map((text) => `译:${text}`), cached: 0 } as never;
      return undefined as never;
    });
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: {
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) },
        onChanged: {
          addListener: vi.fn((listener: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void) => { storageListeners.push(listener); }),
          removeListener: vi.fn()
        }
      }
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return {
        left: 0, top: 100, right: 42, bottom: 142, x: 0, y: 100,
        width: this.id === "wupage-floating-ball" ? 42 : 600, height: 24, toJSON: () => ({})
      } as DOMRect;
    });
    documentListeners = vi.spyOn(document, "addEventListener");
    windowListeners = vi.spyOn(window, "addEventListener");
  });

  afterEach(() => {
    for (const args of documentListeners.mock.calls) document.removeEventListener(...args);
    for (const args of windowListeners.mock.calls) window.removeEventListener(...args);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(sendRuntimeRequest).mockReset();
    document.documentElement.replaceChildren();
  });

  async function start(settings: ExtensionSettings = stored): Promise<HTMLElement> {
    stored = structuredClone(settings);
    injectContentStyles();
    initFloatingBall();
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>("#wupage-floating-hitbox")!.hidden).toBe(false));
    return document.querySelector<HTMLElement>("#wupage-floating-menu")!;
  }

  function withQuick(settings: ExtensionSettings): ExtensionSettings {
    return { ...settings, quickTranslateFloatingEnabled: true };
  }

  it("keeps the floating menu compact by default", async () => {
    const menu = await start();
    expect(stored.quickTranslateFloatingEnabled).toBe(false);
    expect(menu.querySelector(".wupage-quick-translate")).toBeNull();
    expect(menu.querySelector('[data-quick="input"]')).toBeNull();
    expect(menu.querySelector("textarea")).toBeNull();
  });

  it("translates typed text from the floating menu using its language and provider controls", async () => {
    const menu = await start(withQuick(stored));
    const input = menu.querySelector<HTMLTextAreaElement>('[data-quick="input"]')!;
    const button = menu.querySelector<HTMLButtonElement>('[data-quick="translate"]')!;
    expect(menu.querySelector<HTMLButtonElement>('[data-quick="translate"]')?.title).toContain("译为 中文");
    input.value = "Hello from the page";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    button.click();
    await vi.waitFor(() => expect(menu.querySelector('[data-quick="output"]')?.textContent).toBe("译:Hello from the page"));
    expect(menu.querySelector<HTMLElement>('[data-quick="result"]')!.hidden).toBe(false);
    expect(menu.querySelector('[data-quick="meta"]')?.textContent).toContain("中文");
    const translation = vi.mocked(sendRuntimeRequest).mock.calls
      .map(([request]) => request)
      .find((request) => request.type === "TRANSLATE_BATCH");
    expect(translation).toMatchObject({
      type: "TRANSLATE_BATCH",
      texts: ["Hello from the page"],
      targetLang: "zh-CN",
      sourceLang: "auto",
      providerId: stored.activeProviderId
    });
  });

  it("follows the floating menu target language and leaves host page pastes untouched", async () => {
    const menu = await start(withQuick(stored));
    const input = menu.querySelector<HTMLTextAreaElement>('[data-quick="input"]')!;
    const target = menu.querySelector<HTMLSelectElement>("[data-role='target-lang']")!;
    target.value = "en";
    target.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(menu.querySelector<HTMLButtonElement>('[data-quick="translate"]')?.title).toContain("译为 English"));
    input.value = "你好";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    menu.querySelector<HTMLButtonElement>('[data-quick="translate"]')!.click();
    await vi.waitFor(() => expect(menu.querySelector('[data-quick="output"]')?.textContent).toBe("译:你好"));
    const translation = vi.mocked(sendRuntimeRequest).mock.calls
      .map(([request]) => request)
      .filter((request) => request.type === "TRANSLATE_BATCH")
      .at(-1);
    expect(translation).toMatchObject({ targetLang: "en" });

    const pagePaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pagePaste, "clipboardData", { value: { getData: () => "page text", items: [], files: [] } });
    document.body.dispatchEvent(pagePaste);
    expect(pagePaste.defaultPrevented).toBe(false);
    expect(input.value).toBe("你好");

    menu.querySelector<HTMLButtonElement>('[data-quick="clear"]')!.click();
    expect(input.value).toBe("");
    expect(menu.querySelector<HTMLElement>('[data-quick="result"]')!.hidden).toBe(true);
  });

  it("adds and removes the card when the option changes", async () => {
    const menu = await start();
    expect(menu.querySelector(".wupage-quick-translate")).toBeNull();
    const notify = (settings: ExtensionSettings) => {
      for (const listener of storageListeners) listener({ [SETTINGS_KEY]: { newValue: settings } as chrome.storage.StorageChange }, "local");
    };
    notify(withQuick(stored));
    await vi.waitFor(() => expect(menu.querySelector(".wupage-quick-translate")).not.toBeNull());
    expect(menu.querySelector('[data-quick="input"]')).not.toBeNull();
    notify({ ...stored, quickTranslateFloatingEnabled: false });
    await vi.waitFor(() => expect(menu.querySelector(".wupage-quick-translate")).toBeNull());
    expect(menu.querySelector("textarea")).toBeNull();
  });
});
