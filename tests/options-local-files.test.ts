// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { normalizeSettings } from "../src/shared/settings";
import type { ExtensionSettings, RuntimeRequest, RuntimeResponse } from "../src/shared/types";

describe("options local files switch", () => {
  afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
    document.documentElement.replaceChildren();
  });

  async function mount(allowed: boolean) {
    document.open();
    document.write(readFileSync(resolve(process.cwd(), "options.html"), "utf8"));
    document.close();
    let stored: ExtensionSettings = normalizeSettings(DEFAULT_SETTINGS);
    const isAllowedFileSchemeAccess = vi.fn(async () => allowed);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (request: RuntimeRequest): Promise<RuntimeResponse> => {
          if (request.type === "GET_OCR_STATUS") return { ok: true, data: { state: "installed", total: 100, downloaded: 100 } };
          if (request.type === "GET_SETTINGS") return { ok: true, data: structuredClone(stored) };
          if (request.type === "SAVE_SETTINGS") {
            stored = normalizeSettings(request.settings);
            return { ok: true, data: null };
          }
          return { ok: true, data: null };
        })
      },
      extension: { isAllowedFileSchemeAccess }
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) { this.setAttribute("open", ""); }
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value(this: HTMLDialogElement) { this.removeAttribute("open"); }
    });
    await import("../src/options/index");
    await vi.waitFor(() => expect(query("#providerTriggerLabel").textContent).toBe("Microsoft 翻译"));
    return { allowed: isAllowedFileSchemeAccess, stored: () => stored };
  }

  it("renders a switch with hover help instead of inline text", async () => {
    await mount(true);
    const toggle = query<HTMLInputElement>("#localFileTranslationEnabled");
    expect(toggle.checked).toBe(false);
    const panel = query<HTMLElement>("#localFileHelpPanel");
    expect(panel.hidden).toBe(true);
    expect(panel.textContent).toContain("允许访问文件网址");
    const help = query<HTMLElement>("#localFileHelp");
    help.dispatchEvent(new MouseEvent("mouseenter"));
    expect(panel.hidden).toBe(false);
    help.dispatchEvent(new MouseEvent("mouseleave"));
    expect(panel.hidden).toBe(true);
  });

  it("accepts callback-style permission APIs used by some browsers", async () => {
    const { stored } = await mount(false);
    (chrome.extension as unknown as { isAllowedFileSchemeAccess: unknown }).isAllowedFileSchemeAccess =
      (callback: (allowed: boolean) => void) => callback(true);
    const toggle = query<HTMLInputElement>("#localFileTranslationEnabled");
    toggle.click();
    await vi.waitFor(() => expect(toggle.checked).toBe(true));
    expect(stored().localFileTranslationEnabled).toBe(false);
  });

  it("blocks the switch and explains the permission when file access is not granted", async () => {
    await mount(false);
    const toggle = query<HTMLInputElement>("#localFileTranslationEnabled");
    const dialog = query<HTMLDialogElement>("#localFilePermissionDialog");
    toggle.click();
    await vi.waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
    expect(toggle.checked).toBe(false);
    expect(dialog.textContent).toContain("允许访问文件网址");
    expect(dialog.textContent).toContain("Firefox");
    query<HTMLButtonElement>("#closeLocalFilePermission").click();
    await vi.waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
  });

  it("keeps the switch as a page draft and saves it with the page button", async () => {
    const { stored } = await mount(true);
    const toggle = query<HTMLInputElement>("#localFileTranslationEnabled");
    toggle.click();
    await vi.waitFor(() => expect(toggle.checked).toBe(true));
    expect(stored().localFileTranslationEnabled).toBe(false);
    query<HTMLButtonElement>("#save").click();
    await vi.waitFor(() => expect(stored().localFileTranslationEnabled).toBe(true));
    toggle.click();
    await vi.waitFor(() => expect(toggle.checked).toBe(false));
    expect(stored().localFileTranslationEnabled).toBe(true);
    query<HTMLButtonElement>("#save").click();
    await vi.waitFor(() => expect(stored().localFileTranslationEnabled).toBe(false));
  });
});

function query<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}
