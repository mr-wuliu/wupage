// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { TRANSLATION_DISPLAY_MODES } from "../src/shared/display-modes";
import { enhanceDisplayModeSelect } from "../src/shared/provider-picker";

function setup(): HTMLSelectElement {
  const select = document.createElement("select");
  for (const mode of TRANSLATION_DISPLAY_MODES) select.add(new Option(mode.label, mode.value));
  select.value = DEFAULT_SETTINGS.translationDisplayMode;
  document.body.append(select);
  enhanceDisplayModeSelect(select);
  return select;
}

describe("display mode picker", () => {
  afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    document.body.replaceChildren();
  });

  it("replaces the native select with a themed menu while keeping its value and change events", () => {
    const select = setup();
    const onChange = vi.fn();
    select.addEventListener("change", onChange);
    expect(select.hidden).toBe(true);
    expect(document.querySelector(".wupage-display-picker .wupage-provider-trigger [data-provider-icon]")).toBeNull();
    expect(document.querySelector(".wupage-provider-trigger")?.getAttribute("aria-label")).toBe("显示模式：原色");

    document.querySelector<HTMLButtonElement>(".wupage-display-picker .wupage-provider-trigger")!.click();
    const choices = [...document.querySelectorAll<HTMLButtonElement>(".wupage-display-picker .wupage-provider-choice")];
    expect(choices.map(choice => choice.textContent)).toEqual(["替换", "双色", "原色", "强调"]);
    expect(choices.filter(choice => choice.getAttribute("aria-selected") === "true")).toHaveLength(1);
    choices[0].click();

    expect(select.value).toBe("replace");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".wupage-provider-trigger .wupage-provider-name")?.textContent).toBe("替换");
    expect(document.querySelector<HTMLElement>(".wupage-display-picker .wupage-provider-list")!.hidden).toBe(true);
    expect(document.activeElement).toBe(document.querySelector(".wupage-display-picker .wupage-provider-trigger"));
  });

  it("supports keyboard selection and synchronizes external updates without duplicating the menu", () => {
    const select = setup();
    const trigger = document.querySelector<HTMLButtonElement>(".wupage-display-picker .wupage-provider-trigger")!;
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const selected = document.activeElement as HTMLButtonElement;
    expect(selected.dataset.value).toBe("bilingual");
    selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect((document.activeElement as HTMLElement).dataset.value).toBe("emphasis");
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(select.value).toBe("bilingual");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    select.value = "bilingual-accent";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    enhanceDisplayModeSelect(select);
    expect(document.querySelectorAll(".wupage-display-picker")).toHaveLength(1);
    expect(trigger.querySelector(".wupage-provider-name")?.textContent).toBe("双色");
  });
});
