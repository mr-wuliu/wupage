// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import type { ExtensionSettings, RuntimeRequest } from "../src/shared/types";

vi.mock("../src/content/runtime", () => ({
  sendRuntimeRequest: vi.fn()
}));

import { initFloatingBall, openDebugPanel } from "../src/content/floating";
import { sendRuntimeRequest } from "../src/content/runtime";
import { loadFloatingStyles } from "./helpers/floating-styles";

describe("floating language controls", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(sendRuntimeRequest).mockReset();
    document.documentElement.replaceChildren();
  });

  it("renders and saves the source-to-target language pair", async () => {
    let stored: ExtensionSettings = structuredClone(DEFAULT_SETTINGS);
    vi.mocked(sendRuntimeRequest).mockImplementation(async (request: RuntimeRequest) => {
      if (request.type === "GET_SETTINGS") return stored;
      if (request.type === "SAVE_SETTINGS") {
        stored = structuredClone(request.settings);
        return undefined;
      }
      return undefined;
    });
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } }
    });

    initFloatingBall();
    const source = query<HTMLSelectElement>("[data-role='source-lang']");
    const target = query<HTMLSelectElement>("[data-role='target-lang']");
    const sourceValue = query<HTMLElement>("[data-role='source-lang-value']");
    const targetValue = query<HTMLElement>("[data-role='target-lang-value']");
    expect(source.options[0]?.textContent).toBe("自动检测");
    expect(target.value).toBe("zh-CN");
    expect(sourceValue.textContent).toBe("自动检测");
    expect(targetValue.textContent).toBe("中文");

    source.value = "en";
    target.value = "ko";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(stored).toMatchObject({ sourceLang: "en", targetLang: "ko" });
      expect(sourceValue.textContent).toBe("English");
      expect(targetValue.textContent).toBe("한국어");
    });
    const provider = query<HTMLSelectElement>("[data-role='provider']");
    provider.value = "zhipu-glm";
    provider.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(stored.activeProviderId).toBe("zhipu-glm");
      expect(document.querySelector(".wupage-provider-trigger [data-provider-icon='zhipu-color']")).not.toBeNull();
      expect(document.querySelector(".wupage-provider-trigger .wupage-provider-name")?.textContent).toBe("Zhipu GLM");
    });
    expect(document.querySelector("[data-role='provider-value']")).toBeNull();
    const automatic = query<HTMLButtonElement>("[data-action='auto-translation']");
    automatic.click();
    await vi.waitFor(() => expect(automatic.getAttribute("aria-pressed")).toBe("true"));
    expect(stored.autoTranslation).toMatchObject({ enabled: true, nonTargetLanguage: false });
    await vi.waitFor(() => expect(automatic.disabled).toBe(false));
    expect(query("[data-role='translation-status']").textContent).toContain("添加当前网站");
    automatic.click();
    await vi.waitFor(() => expect(automatic.getAttribute("aria-pressed")).toBe("false"));
    expect(stored.autoTranslation?.nonTargetLanguage).toBe(false);
    expect(query("[data-role='translation-status']").textContent).not.toContain("添加当前网站");
  });

  it("isolates the floating control from host positioning and button typography", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } }
    });
    const hostStyle = document.createElement("style");
    hostStyle.textContent = `
      div { position: static !important; left: 0 !important; top: 0 !important; }
      button { font-style: italic; transform: skewX(-18deg); text-transform: uppercase; }
      button > span { font-style: italic !important; transform: rotate(-12deg) !important; }
    `;
    document.documentElement.append(hostStyle);

    loadFloatingStyles();
    initFloatingBall();

    const ball = query<HTMLElement>("#wupage-floating-ball");
    const hitbox = query<HTMLElement>("#wupage-floating-hitbox");
    const label = query<HTMLElement>(".wupage-floating-label");
    await vi.waitFor(() => expect(hitbox.hidden).toBe(false));
    expect(getComputedStyle(hitbox).position).toBe("fixed");
    expect(hitbox.style.getPropertyPriority("left")).toBe("important");
    expect(hitbox.style.getPropertyPriority("top")).toBe("important");
    expect(ball.textContent).toBe("译");
    expect(getComputedStyle(label).fontStyle).toBe("normal");
    expect(getComputedStyle(label).transform).toBe("none");
    expect(getComputedStyle(label).writingMode).toBe("horizontal-tb");
  });

  it("isolates the floating menu from host form styles", () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } }
    });
    const hostStyle = document.createElement("style");
    hostStyle.textContent = `
      label {
        float: left;
        width: 180px;
        padding-top: 6px;
        text-align: right;
      }
      select {
        width: 160px !important;
        min-width: 160px !important;
        max-width: calc(100% - 20px) !important;
        padding: 4px !important;
        box-shadow: inset 0 1px 3px #000 !important;
        transform: translateY(8px) !important;
      }
      span {
        position: relative !important;
        top: 7px !important;
        margin-left: 12px !important;
      }
      button {
        text-align: center;
        text-shadow: 0 1px #fff;
        background: linear-gradient(#fff, #ddd);
      }
    `;
    document.documentElement.append(hostStyle);

    loadFloatingStyles();
    initFloatingBall();

    const menu = query<HTMLElement>("#wupage-floating-menu");
    const languageLabel = query<HTMLElement>(".wupage-language-select");
    const languageSelect = query<HTMLSelectElement>("[data-role='source-lang']");
    const languageValue = query<HTMLElement>("[data-role='source-lang-value']");
    const direction = query<HTMLElement>(".wupage-language-direction");
    const chevron = query<HTMLElement>(".wupage-language-chevron");
    const menuButton = query<HTMLButtonElement>("[data-action='page-toggle']");
    menu.hidden = false;

    expect(getComputedStyle(menu).boxSizing).toBe("border-box");
    expect(getComputedStyle(menu).width).toBe("296px");
    expect(getComputedStyle(languageLabel).float).toBe("none");
    expect(getComputedStyle(languageLabel).width).toBe("auto");
    expect(getComputedStyle(languageLabel).paddingTop).toBe("0px");
    expect(getComputedStyle(languageLabel).textAlign).toBe("left");
    expect(getComputedStyle(languageSelect).maxWidth).toBe("none");
    expect(getComputedStyle(languageSelect).boxShadow).toBe("none");
    expect(getComputedStyle(languageSelect).height).toBe("40px");
    expect(getComputedStyle(languageSelect).transform).toBe("none");
    expect(getComputedStyle(languageSelect).whiteSpace).toBe("nowrap");
    expect(getComputedStyle(languageSelect).color).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(languageValue).display).toBe("block");
    expect(getComputedStyle(languageValue).alignItems).toBe("center");
    expect(getComputedStyle(languageValue).justifyContent).toBe("flex-start");
    expect(getComputedStyle(languageValue).textAlign).toBe("left");
    expect(getComputedStyle(direction).position).toBe("static");
    expect(getComputedStyle(direction).width).toBe("18px");
    expect(getComputedStyle(direction).height).toBe("40px");
    expect(getComputedStyle(direction).transform).toBe("none");
    expect(getComputedStyle(chevron).position).toBe("absolute");
    expect(getComputedStyle(chevron).marginLeft).toBe("0px");
    expect(getComputedStyle(menuButton).textAlign).toBe("center");
    expect(["none", "rgba(0, 0, 0, 0)"]).toContain(getComputedStyle(menuButton).textShadow);
  });

  it("shows the translated-page toggle as a visible button", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } }
    });
    const existingTranslation = document.createElement("span");
    existingTranslation.className = "wupage-translation";
    existingTranslation.textContent = "已有译文";
    document.documentElement.append(existingTranslation);

    const stylesheet = loadFloatingStyles();
    initFloatingBall();
    query<HTMLElement>("#wupage-floating-hitbox").dispatchEvent(new Event("pointerenter"));
    await vi.waitFor(() => expect(query<HTMLElement>("#wupage-floating-menu").hidden).toBe(false));

    const pageToggle = query<HTMLButtonElement>("[data-action='page-toggle']");
    const style = getComputedStyle(pageToggle);
    expect(pageToggle.tagName).toBe("BUTTON");
    expect(pageToggle.textContent).toBe("显示原文");
    expect(style.display).toBe("flex");
    // jsdom does not resolve custom properties in background/border shorthands.
    const rule = Array.from(stylesheet.sheet!.cssRules)
      .find((rule): rule is CSSStyleRule => "selectorText" in rule
        && rule.selectorText === '#wupage-floating-menu button[data-action="page-toggle"]')!;
    expect(rule.style.getPropertyValue("background")).toBe("var(--wp-accent, #116466)");
    expect(rule.style.getPropertyValue("border")).toBe("1px solid var(--wp-accent, #116466)");
    expect(style.textAlign).toBe("center");
  });

  it("hides the menu while dragging without triggering the click action", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: {
        local: {
          get: vi.fn(async () => ({
            "wupage.floating.position": { left: 500, top: 400, edge: null }
          })),
          set: vi.fn(async () => undefined)
        }
      }
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

    initFloatingBall();
    const hitbox = query<HTMLElement>("#wupage-floating-hitbox");
    const button = query<HTMLButtonElement>("#wupage-floating-ball");
    const menu = query<HTMLElement>("#wupage-floating-menu");
    Object.defineProperty(button, "offsetWidth", { configurable: true, value: 42 });
    Object.defineProperty(menu, "offsetWidth", { configurable: true, value: 240 });
    Object.defineProperty(menu, "offsetHeight", { configurable: true, value: 200 });
    button.setPointerCapture = vi.fn();
    button.releasePointerCapture = vi.fn();
    vi.spyOn(button, "getBoundingClientRect").mockImplementation(() => {
      const left = (Number.parseFloat(hitbox.style.left) || 484) + 16;
      const top = (Number.parseFloat(hitbox.style.top) || 384) + 16;
      return {
        left,
        top,
        width: 42,
        height: 42,
        right: left + 42,
        bottom: top + 42,
        x: left,
        y: top,
        toJSON: () => ({})
      } as DOMRect;
    });

    await vi.waitFor(() => expect(hitbox.style.left).toBe("484px"));
    hitbox.dispatchEvent(new Event("pointerenter"));
    await vi.waitFor(() => expect(menu.hidden).toBe(false));
    expect(menu.style.left).toBe("550px");
    expect(menu.style.top).toBe("321px");

    button.dispatchEvent(pointerEvent("pointerdown", 521, 421));
    button.dispatchEvent(pointerEvent("pointermove", 621, 321));

    expect(hitbox.style.left).toBe("584px");
    expect(hitbox.style.top).toBe("284px");
    expect(menu.hidden).toBe(true);

    button.dispatchEvent(pointerEvent("pointerup", 621, 321));
    button.click();
    expect(menu.hidden).toBe(true);
    expect(vi.mocked(sendRuntimeRequest).mock.calls.every(([request]) => ["GET_SETTINGS", "GET_OCR_STATUS", "PAGE_TRANSLATION_STATE_CHANGED"].includes(request.type))).toBe(true);
    hitbox.dispatchEvent(new Event("pointerenter"));
    await vi.waitFor(() => expect(menu.hidden).toBe(false));
  });

  it("restores and synchronizes one floating position across pages", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
    let resolvePosition!: (value: Record<string, unknown>) => void;
    const storedPosition = new Promise<Record<string, unknown>>((resolve) => {
      resolvePosition = resolve;
    });
    let notifyStorageChange: ((
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void) | undefined;
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: {
        local: {
          get: vi.fn(() => storedPosition),
          set: vi.fn(async () => undefined)
        },
        onChanged: {
          addListener: vi.fn((listener) => {
            notifyStorageChange = listener;
          })
        }
      }
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

    initFloatingBall();
    const hitbox = query<HTMLElement>("#wupage-floating-hitbox");
    const button = query<HTMLElement>("#wupage-floating-ball");
    Object.defineProperty(button, "offsetWidth", { configurable: true, value: 42 });
    Object.defineProperty(button, "offsetHeight", { configurable: true, value: 42 });

    expect(hitbox.hidden).toBe(true);
    resolvePosition({
      "wupage.floating.position": { left: 500, top: 400, edge: null }
    });
    await vi.waitFor(() => {
      expect(hitbox.hidden).toBe(false);
      expect(hitbox.style.left).toBe("484px");
      expect(hitbox.style.top).toBe("384px");
    });

    notifyStorageChange?.({
      "wupage.floating.position": {
        newValue: { left: 700, top: 260, edge: null }
      }
    }, "local");
    expect(hitbox.style.left).toBe("684px");
    expect(hitbox.style.top).toBe("244px");
  });

  it("resizes the debug panel from its bottom-right handle", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue({
      tasks: [],
      activeCount: 0,
      queuedCount: 0
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

    await openDebugPanel();
    const panel = query<HTMLElement>("#wupage-debug-panel");
    const handle = query<HTMLElement>(".wupage-debug-resize");
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 100,
      width: 360,
      height: 300,
      right: 460,
      bottom: 400,
      x: 100,
      y: 100,
      toJSON: () => ({})
    } as DOMRect);

    handle.dispatchEvent(pointerEvent("pointerdown", 460, 400));
    window.dispatchEvent(pointerEvent("pointermove", 560, 500));

    expect(panel.style.width).toBe("460px");
    expect(panel.style.height).toBe("400px");
    window.dispatchEvent(pointerEvent("pointerup", 560, 500));
    query<HTMLButtonElement>("[data-action='close-debug']").click();
  });
});

function query<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

function pointerEvent(type: string, clientX: number, clientY: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientX: { value: clientX },
    clientY: { value: clientY },
    pointerId: { value: 1 }
  });
  return event;
}
