// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { normalizeSettings } from "../src/shared/settings";
import type { ExtensionSettings, RuntimeRequest } from "../src/shared/types";

afterEach(() => { window.dispatchEvent(new Event("pagehide")); vi.unstubAllGlobals(); vi.resetModules(); document.documentElement.replaceChildren(); });

async function openOptions(initial: ExtensionSettings): Promise<{ stored: () => ExtensionSettings }> {
  document.open(); document.write(readFileSync("options.html", "utf8")); document.close();
  let stored = structuredClone(initial);
  vi.stubGlobal("chrome", {
    runtime: { sendMessage: async (request: RuntimeRequest) => {
      if (request.type === "GET_SETTINGS") return { ok: true, data: structuredClone(stored) };
      if (request.type === "SAVE_SETTINGS") { stored = normalizeSettings(request.settings); return { ok: true }; }
      if (request.type === "GET_OCR_STATUS") return { ok: true, data: { state: "installed", downloaded: 100, total: 100 } };
      return { ok: true };
    } },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } }
  });
  await import("../src/options/index");
  await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#quickTranslatePopupEnabled")).not.toBeNull());
  return { stored: () => structuredClone(stored) };
}

describe("quick translate options", () => {
  it("defaults both quick translate options to off", () => {
    const settings = normalizeSettings({});
    expect(settings.quickTranslatePopupEnabled).toBe(false);
    expect(settings.quickTranslateFloatingEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.quickTranslatePopupEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.quickTranslateFloatingEnabled).toBe(false);
  });

  it("groups both switches in their own sidebar section", async () => {
    await openOptions(DEFAULT_SETTINGS);
    const nav = document.querySelector<HTMLAnchorElement>('a[href="#quickTranslateSettings"]');
    expect(nav?.textContent).toContain("快捷翻译框");
    const panel = document.querySelector("#quickTranslateSettings");
    expect(panel?.querySelector("#quickTranslatePopupEnabled")).not.toBeNull();
    expect(panel?.querySelector("#quickTranslateFloatingEnabled")).not.toBeNull();
    expect(document.querySelector("#inputTranslationSettings #quickTranslatePopupEnabled")).toBeNull();
    expect(document.querySelector("#appearanceSettings #quickTranslateFloatingEnabled")).toBeNull();
  });

  it("keeps both options unchecked by default and saves them when enabled", async () => {
    const { stored } = await openOptions(DEFAULT_SETTINGS);
    const popup = document.querySelector<HTMLInputElement>("#quickTranslatePopupEnabled")!;
    const floating = document.querySelector<HTMLInputElement>("#quickTranslateFloatingEnabled")!;
    expect(popup.checked).toBe(false);
    expect(floating.checked).toBe(false);
    popup.checked = true;
    floating.checked = true;
    document.querySelector<HTMLButtonElement>("#save")!.click();
    await vi.waitFor(() => expect(document.querySelector("#status")?.textContent).toBe("已保存。"));
    expect(stored()).toMatchObject({ quickTranslatePopupEnabled: true, quickTranslateFloatingEnabled: true });
  });

  it("shows saved values when reopening the options page", async () => {
    const { stored } = await openOptions({ ...structuredClone(DEFAULT_SETTINGS), quickTranslatePopupEnabled: true, quickTranslateFloatingEnabled: true });
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#quickTranslatePopupEnabled")!.checked).toBe(true));
    expect(document.querySelector<HTMLInputElement>("#quickTranslateFloatingEnabled")!.checked).toBe(true);
    expect(document.querySelector<HTMLElement>("#popupMenuPreviewQuick")!.hidden).toBe(false);
    expect(stored().quickTranslatePopupEnabled).toBe(true);
  });

  it("shows the quick translate card in the appearance menu preview when enabled", async () => {
    await openOptions({ ...structuredClone(DEFAULT_SETTINGS), quickTranslatePopupEnabled: false });
    expect(document.querySelector<HTMLElement>("#popupMenuPreviewQuick")!.hidden).toBe(true);
    const popup = document.querySelector<HTMLInputElement>("#quickTranslatePopupEnabled")!;
    popup.checked = true;
    document.querySelector<HTMLButtonElement>("#save")!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>("#popupMenuPreviewQuick")!.hidden).toBe(false));
    expect(document.querySelector("#popupMenuPreviewQuick")?.textContent).toContain("输入文字，或者粘贴图片。");
  });
});
