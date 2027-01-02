// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../src/shared/defaults";
import type { ExtensionSettings, RuntimeRequest, RuntimeResponse } from "../src/shared/types";

describe("popup quick translate option", () => {
  let stored: ExtensionSettings;
  let requests: RuntimeRequest[];
  let settingsChanged: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

  beforeEach(async () => {
    vi.resetModules();
    document.open();
    document.write(readFileSync(resolve(process.cwd(), "popup.html"), "utf8"));
    document.close();
    stored = structuredClone(DEFAULT_SETTINGS);
    requests = [];
    const listeners = new Set<typeof settingsChanged>();
    settingsChanged = (changes, area) => { for (const listener of listeners) listener(changes, area); };
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: async (request: RuntimeRequest): Promise<RuntimeResponse> => {
        requests.push(request);
        if (request.type === "GET_SETTINGS") return { ok: true, data: structuredClone(stored) };
        if (request.type === "GET_OCR_STATUS") return { ok: true, data: { state: "installed", downloaded: 100, total: 100 } };
        if (request.type === "TRANSLATE_BATCH") {
          return { ok: true, data: { translations: request.texts.map((text) => `译:${text}`), cached: 0 } };
        }
        return { ok: true };
      } },
      storage: { onChanged: {
        addListener: (listener: typeof settingsChanged) => { listeners.add(listener); },
        removeListener: (listener: typeof settingsChanged) => { listeners.delete(listener); }
      } },
      tabs: {
        query: async () => [{ id: 4, url: "https://example.com/article" }],
        sendMessage: vi.fn(async (_tabId: number, request: RuntimeRequest): Promise<RuntimeResponse> => {
          if (request.type === "GET_PARAGRAPH_MODE") return { ok: true, data: { enabled: false } };
          if (request.type === "GET_TRANSLATION_STATE") return { ok: true, data: { translated: false } };
          return { ok: true, data: {} };
        })
      }
    });
  });

  afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    vi.unstubAllGlobals();
    document.documentElement.replaceChildren();
  });

  async function start(): Promise<void> {
    await import("../src/popup/index");
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>("#pageToggle")!.disabled).toBe(false));
  }

  const section = () => document.querySelector<HTMLElement>("#quickTranslate")!;

  it("hides the quick translate box by default", async () => {
    await start();
    expect(section().hidden).toBe(true);
    expect(document.querySelector("#quickOutput")?.textContent).toBe("");
  });

  it("shows and translates when enabled in settings", async () => {
    stored.quickTranslatePopupEnabled = true;
    await start();
    expect(section().hidden).toBe(false);
    const input = document.querySelector<HTMLTextAreaElement>("#quickInput")!;
    input.value = "Hello popup";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector<HTMLButtonElement>("#quickTranslateButton")!.click();
    await vi.waitFor(() => expect(document.querySelector("#quickOutput")?.textContent).toBe("译:Hello popup"));
    expect(requests.find((request) => request.type === "TRANSLATE_BATCH")).toMatchObject({
      type: "TRANSLATE_BATCH",
      texts: ["Hello popup"],
      sourceLang: "auto",
      targetLang: "zh-CN",
      providerId: stored.activeProviderId
    });
  });

  it("hides the quick translate box when it is removed from the popup menu", async () => {
    stored.quickTranslatePopupEnabled = true;
    stored.appearance!.popupMenu.hidden = ["quickTranslate"];
    await start();
    expect(section().hidden).toBe(false);
    expect(section().hasAttribute("data-popup-menu-hidden")).toBe(true);
    const menu = stored.appearance!.popupMenu;
    settingsChanged({ [SETTINGS_KEY]: { newValue: { ...stored, appearance: { ...stored.appearance!, popupMenu: { ...menu, hidden: [] } } } } as chrome.storage.StorageChange }, "local");
    await vi.waitFor(() => expect(section().hasAttribute("data-popup-menu-hidden")).toBe(false));
    const input = document.querySelector<HTMLTextAreaElement>("#quickInput")!;
    input.value = "After re-adding";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector<HTMLButtonElement>("#quickTranslateButton")!.click();
    await vi.waitFor(() => expect(document.querySelector("#quickOutput")?.textContent).toBe("译:After re-adding"));
  });

  it("follows the option while the popup is open", async () => {
    await start();
    expect(section().hidden).toBe(true);
    settingsChanged({ [SETTINGS_KEY]: { newValue: { ...stored, quickTranslatePopupEnabled: true } } as chrome.storage.StorageChange }, "local");
    await vi.waitFor(() => expect(section().hidden).toBe(false));
    settingsChanged({ [SETTINGS_KEY]: { newValue: { ...stored, quickTranslatePopupEnabled: false } } as chrome.storage.StorageChange }, "local");
    await vi.waitFor(() => expect(section().hidden).toBe(true));
  });
});
