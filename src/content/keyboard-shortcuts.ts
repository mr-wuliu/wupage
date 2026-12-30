import { SETTINGS_KEY } from "../shared/defaults";
import { normalizeShortcutEnabled, normalizeShortcuts, TRANSLATION_SHORTCUTS, type ShortcutEnabledSettings, type ShortcutSettings, type TranslationShortcut } from "../shared/shortcuts";
import { ignoresShortcutEvent, shortcutFromEvent, singleModifier } from "../shared/shortcut-keys";
import { HOVER_BINDINGS, normalizeLocalShortcuts, type HoverShortcut } from "../shared/local-shortcuts";
import type { ExtensionSettings } from "../shared/types";
import { sendRuntimeRequest } from "./runtime";

const EDITABLE = "input,textarea,select,[contenteditable]:not([contenteditable='false']),[role='textbox'],[role='combobox'],#wupage-selection-tools,#wupage-floating-hitbox,#wupage-floating-menu";
const TAP_MS = 300;
export type HoverAction = (command: HoverShortcut, x: number, y: number) => Promise<void>;

function ignoreKey(event: KeyboardEvent): boolean {
  return event.defaultPrevented || ignoresShortcutEvent(event) || event.composedPath().some(node =>
    node instanceof Element && (node.matches(EDITABLE) || (node instanceof HTMLElement && node.isContentEditable)));
}

/** A modifier keydown alone can't distinguish a tap from copy, zoom or a modified click. */
class HoverShortcuts {
  private events = new AbortController();
  private point?: { x: number; y: number };
  private pending?: { command: HoverShortcut; key: string; start: number; modifier: boolean };

  constructor(private bindings: Map<string, HoverShortcut>, private execute: HoverAction) {
    const { signal } = this.events;
    const passive = { capture: true, passive: true, signal };
    document.addEventListener("pointermove", this.track, passive);
    document.addEventListener("pointerover", this.track, passive);
    document.addEventListener("pointerout", event => { if (!event.relatedTarget) this.clear(); }, passive);
    document.addEventListener("pointerdown", this.clear, passive);
    document.addEventListener("pointercancel", this.clear, passive);
    document.addEventListener("pointerup", this.track, passive);
    for (const type of ["click", "wheel", "compositionstart"]) {
      document.addEventListener(type, this.cancel, passive);
    }
    window.addEventListener("blur", this.clear, { signal });
    document.addEventListener("visibilitychange", this.clear, { signal });
    document.addEventListener("keyup", this.release, { capture: true, signal });
  }

  update(bindings: Map<string, HoverShortcut>): void {
    this.cancel();
    this.bindings = bindings;
  }
  dispose(): void { this.events.abort(); }
  cancel = (): void => { this.pending = undefined; };
  private clear = (): void => { this.cancel(); this.point = undefined; };
  private track = (event: PointerEvent): void => {
    if (!event.isTrusted) return;
    if (event.pointerType !== "mouse" || event.buttons) { this.clear(); return; }
    this.point = { x: event.clientX, y: event.clientY };
  };

  press(event: KeyboardEvent, shortcut: string | undefined): void {
    if (!this.point || !event.isTrusted || event.repeat) return;
    const binding = shortcut ?? singleModifier(event);
    const command = binding && this.bindings.get(binding);
    if (!command) return;
    this.pending = { command, key: event.code || event.key, start: event.timeStamp, modifier: !shortcut };
    // A bare modifier must stay available to the browser and the page.
    if (shortcut) { event.preventDefault(); event.stopPropagation(); }
  }

  private release = (event: KeyboardEvent): void => {
    const tap = this.pending;
    if (!tap || !event.isTrusted || tap.key !== (event.code || event.key)) return;
    this.cancel();
    if (!this.point || ignoreKey(event) || event.timeStamp - tap.start > TAP_MS
      || (tap.modifier && !singleModifier(event))) return;
    // Pages that saw the modifier go down must also see it go up.
    if (!tap.modifier || event.key === "Alt") event.preventDefault();
    if (!tap.modifier) event.stopPropagation();
    void this.execute(tap.command, this.point.x, this.point.y).catch(error => console.warn("WuPage hover:", error));
  };
}

export class KeyboardShortcutController {
  private bindings?: ShortcutSettings;
  private enabled?: ShortcutEnabledSettings;
  private hover?: HoverShortcuts;
  constructor(private execute: (command: TranslationShortcut) => void | Promise<void>, private onHover?: HoverAction) {
    document.addEventListener("keydown", this.onKeyDown, true);
  }
  update(value: unknown, enabled?: unknown, local?: unknown, selectionEnabled = true): void {
    this.bindings = normalizeShortcuts(value);
    this.enabled = normalizeShortcutEnabled(enabled, this.bindings, local);
    if (!this.onHover) return;
    const bindings = new Map<string, HoverShortcut>();
    if (this.enabled["hover-translation"]) {
      const shortcuts = normalizeLocalShortcuts(local);
      for (const { name } of HOVER_BINDINGS) {
        if (this.enabled[name] && (name !== "hover-word" || selectionEnabled)) bindings.set(shortcuts[name], name);
      }
    }
    if (!bindings.size) {
      this.hover?.dispose();
      this.hover = undefined;
    } else if (this.hover) this.hover.update(bindings);
    else this.hover = new HoverShortcuts(bindings, this.onHover);
  }
  dispose(): void {
    this.hover?.dispose();
    document.removeEventListener("keydown", this.onKeyDown, true);
  }
  private onKeyDown = (event: KeyboardEvent): void => {
    this.hover?.cancel();
    if (!this.bindings || ignoreKey(event)) return;
    const shortcut = shortcutFromEvent(event);
    const command = shortcut && TRANSLATION_SHORTCUTS.find(({ name }) => this.enabled?.[name] && this.bindings![name] === shortcut)?.name;
    if (!command) { this.hover?.press(event, shortcut); return; }
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void Promise.resolve(this.execute(command)).catch(error => console.warn("WuPage shortcut:", error));
  };
}

export function initKeyboardShortcuts(execute: (command: TranslationShortcut) => Promise<void>, onHover?: HoverAction): void {
  if (typeof document === "undefined" || !chrome?.runtime?.id) return;
  const controller = new KeyboardShortcutController(execute, onHover);
  const apply = (settings?: ExtensionSettings) => controller.update(settings?.shortcuts, settings?.shortcutEnabled,
    settings?.localShortcuts, settings?.selectionTranslation?.enabled);
  let revision = 0;
  let disposed = false;
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "local" || !changes[SETTINGS_KEY]) return;
    revision++;
    apply(changes[SETTINGS_KEY].newValue as ExtensionSettings | undefined);
  };
  chrome.storage.onChanged.addListener(changed);
  void sendRuntimeRequest<ExtensionSettings>({ type: "GET_SETTINGS" }).then(settings => {
    if (!revision && !disposed) apply(settings);
  }).catch(() => undefined);
  const hide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    disposed = true; controller.dispose(); chrome.storage.onChanged.removeListener(changed);
    window.removeEventListener("pagehide", hide);
  };
  window.addEventListener("pagehide", hide);
}
