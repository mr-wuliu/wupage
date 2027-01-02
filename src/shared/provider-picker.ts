import { t, htmlMessage } from "./i18n";
import { providerIconMarkup } from "./provider-icons";
import type { ProviderConfig } from "./types";
import { uiIconMarkup } from "./ui-icons";
import { htmlFragment, setHtmlContent } from "./html";

const pickers = new WeakMap<HTMLSelectElement, () => void>();
let openPicker: { root: HTMLElement; close: (focus?: boolean) => void; position: () => void } | undefined;
let nextId = 0;
let listeningForDismissal = false;

/** Enhance a native select while retaining its value, options and change events. */
export function enhanceProviderSelect(select: HTMLSelectElement, providers: ProviderConfig[]): void {
  enhanceProviderPicker(select, providers, 220);
}

export function enhanceDisplayModeSelect(select: HTMLSelectElement): void {
  enhanceProviderPicker(select, undefined, 160, true);
}

function enhanceProviderPicker(select: HTMLSelectElement, providers: ProviderConfig[] | undefined, minimumWidth: number, displayMode = false): void {
  listenForPickerDismissal();
  if (providers) select.dataset.providerTypes = JSON.stringify(Object.fromEntries(providers.map(({ id, type }) => [id, type])));
  const refresh = pickers.get(select);
  if (refresh) { refresh(); return; }

  select.hidden = true;
  const root = document.createElement("div");
  root.className = displayMode ? "wupage-provider-picker wupage-display-picker" : "wupage-provider-picker";
  const ariaLabel = htmlMessage(displayMode ? "displayMode" : "translationService");
  setHtmlContent(root, `<button type="button" class="wupage-provider-trigger" aria-label="${ariaLabel}" aria-haspopup="listbox" aria-expanded="false"></button><div class="wupage-provider-list" role="listbox" aria-label="${ariaLabel}" popover="manual" hidden></div>`);
  select.after(root);
  const trigger = root.querySelector<HTMLButtonElement>("button")!;
  const list = root.querySelector<HTMLDivElement>("[role='listbox']")!;
  list.id = `wupage-provider-list-${++nextId}`;
  trigger.setAttribute("aria-controls", list.id);

  const close = (focus = false): void => {
    const wasOpen = !list.hidden;
    if (!list.hidden && list.hidePopover && list.matches(":popover-open")) list.hidePopover();
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (openPicker?.root === root) openPicker = undefined;
    if (focus) trigger.focus();
    if (wasOpen) root.dispatchEvent(new Event("wupage-provider-close", { bubbles: true }));
  };
  let lastSignature = "";
  const render = (): void => {
    const signature = `${select.disabled}|${select.value}|${select.dataset.providerTypes ?? ""}|${Array.from(select.options, option => `${option.value}\u0000${option.textContent}\u0000${option.disabled}`).join("\u0001")}`;
    if (signature === lastSignature) return;
    lastSignature = signature;
    close();
    const types = displayMode ? undefined : JSON.parse(select.dataset.providerTypes!) as Record<string, ProviderConfig["type"]>;
    const markup = (option: HTMLOptionElement): string => {
      if (!option.value || !types) return "";
      return providerIconMarkup(types[option.value] ? { type: types[option.value] } : undefined);
    };
    const selected = select.selectedOptions[0];
    const selectedLabel = selected?.textContent ?? (displayMode ? t("chooseDisplayMode") : t("chooseTranslationService"));
    trigger.setAttribute("aria-label", t(displayMode ? "selectedDisplayModeLabel" : "selectedServiceLabel", selectedLabel));
    trigger.title = selectedLabel;
    setHtmlContent(trigger, selected ? markup(selected) : displayMode ? "" : providerIconMarkup(undefined));
    const label = document.createElement("span");
    label.className = "wupage-provider-name";
    label.textContent = selectedLabel;
    trigger.append(label);
    trigger.append(htmlFragment(`<span class="wupage-provider-arrow" aria-hidden="true">${uiIconMarkup("arrow-down-03")}</span>`, trigger.ownerDocument));
    trigger.disabled = select.disabled;
    list.replaceChildren(...Array.from(select.options, (option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "wupage-provider-choice";
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(option.selected));
      button.tabIndex = -1;
      button.disabled = option.disabled;
      button.dataset.value = option.value;
      setHtmlContent(button, markup(option));
      const name = document.createElement("span");
      name.className = "wupage-provider-name";
      name.textContent = option.textContent;
      button.append(name);
      if (displayMode) button.append(htmlFragment(`<span class="wupage-display-check" aria-hidden="true">${uiIconMarkup("tick")}</span>`, button.ownerDocument));
      button.addEventListener("click", (event) => {
        event.preventDefault(); event.stopPropagation();
        const changed = select.value !== option.value;
        select.value = option.value;
        close(true);
        render();
        if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      return button;
    }));
  };
  const choices = (): HTMLButtonElement[] => Array.from(list.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const position = (): void => {
    const rect = trigger.getBoundingClientRect();
    const { innerWidth, innerHeight } = window;
    const below = innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const upwards = below < 180 && above > below;
    const maxHeight = Math.max(80, Math.min(280, upwards ? above : below));
    const width = Math.min(Math.max(rect.width, minimumWidth), innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, innerWidth - width - 8));
    for (const [key, value] of Object.entries({
      left: `${left}px`, width: `${width}px`,
      top: upwards ? "auto" : `${rect.bottom + 4}px`, bottom: upwards ? `${innerHeight - rect.top + 4}px` : "auto",
      "max-height": `${maxHeight}px`
    })) list.style.setProperty(key, value, "important");
    const menu = list.getBoundingClientRect();
    // A fixed popover's origin can be inset by a reserved scrollbar gutter.
    const offset = menu.left - left;
    if (menu.width && Math.abs(offset) > 0.5) {
      list.style.setProperty("left", `${left - offset}px`, "important");
    }
  };
  const open = (): void => {
    openPicker?.close();
    list.hidden = false;
    list.showPopover?.();
    position();
    trigger.setAttribute("aria-expanded", "true");
    openPicker = { root, close, position };
    const selected = choices().find((button) => button.getAttribute("aria-selected") === "true") ?? choices()[0];
    selected?.focus();
    selected?.scrollIntoView?.({ block: "nearest" });
  };
  trigger.addEventListener("click", (event) => {
    event.preventDefault(); event.stopPropagation();
    if (list.hidden) open(); else close(true);
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !list.hidden) { event.stopPropagation(); event.preventDefault(); close(true); return; }
    if (event.key === "Tab") { close(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    if (list.hidden) { open(); return; }
    const buttons = choices();
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
    buttons[next].scrollIntoView?.({ block: "nearest" });
  });
  select.addEventListener("change", render);
  pickers.set(select, render);
  render();
}

function listenForPickerDismissal(): void {
  if (listeningForDismissal) return;
  listeningForDismissal = true;
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !openPicker?.root.contains(event.target)) openPicker?.close();
  });
  document.addEventListener("scroll", (event) => {
    if (event.target instanceof Node && !openPicker?.root.contains(event.target)) openPicker?.close();
  }, true);
  window.addEventListener("resize", () => {
    if (!openPicker) return;
    // Opening the list can resize Firefox's toolbar popup.
    if (openPicker.root.isConnected) openPicker.position();
    else openPicker.close();
  });
  window.addEventListener("pagehide", () => openPicker?.close());
}
