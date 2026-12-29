import { t } from "../shared/i18n";
import { DEFAULT_SHORTCUTS, DEFAULT_SHORTCUT_ENABLED, formatShortcut, normalizeShortcutEnabled, normalizeShortcuts, shortcutWarning,
  TRANSLATION_SHORTCUTS, type LocalShortcut, type ShortcutEnabledSettings, type ShortcutSettings, type TranslationShortcut } from "../shared/shortcuts";
import { setupLocalShortcutSettings } from "./local-shortcuts";
import { HOVER_BINDINGS, isHoverShortcut, type LocalShortcutSettings } from "../shared/local-shortcuts";
import { showActionStatus } from "./action-feedback";
import { setupShortcutRecorder } from "./shortcut-recorder";

export function setupShortcutSettings(root: HTMLElement): {
  render: (value: unknown, enabled?: unknown, local?: unknown) => void;
  read: () => ShortcutSettings;
  readEnabled: () => ShortcutEnabledSettings;
  readLocal: () => LocalShortcutSettings;
  reset: () => void;
} {
  const bindings = root.querySelector<HTMLElement>("#shortcutBindings")!;
  const status = root.querySelector<HTMLElement>("#shortcutStatus")!;
  const hoverMaster = root.querySelector<HTMLInputElement>("#hoverTranslationEnabled")!;
  const events = new AbortController();
  const mac = /Mac/.test(navigator.platform);
  let values = { ...DEFAULT_SHORTCUTS };
  let enabled = { ...DEFAULT_SHORTCUT_ENABLED };
  let ready = false;
  let recording: TranslationShortcut | undefined;
  let localControls: ReturnType<typeof setupLocalShortcutSettings> | undefined;
  const rows = new Map<TranslationShortcut, { input: HTMLInputElement; error: HTMLElement; reset: HTMLButtonElement; refreshRecorder: (active: boolean) => void }>();
  const switches = new Map<TranslationShortcut | LocalShortcut, { button: HTMLButtonElement; row: HTMLElement }>();

  hoverMaster.addEventListener("change", () => {
    if (!ready) return;
    enabled["hover-translation"] = hoverMaster.checked;
    if (hoverMaster.checked && !HOVER_BINDINGS.some(({ name }) => enabled[name])) {
      for (const { name } of HOVER_BINDINGS) enabled[name] = !localControls!.isEmpty(name);
    }
    refresh();
    status.textContent = t("featureShortcutChangedSaveToApply");
  }, { signal: events.signal });

  function createSwitch(name: TranslationShortcut | LocalShortcut, label: string, row: HTMLElement): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button"; button.className = "shortcut-switch";
    button.dataset.shortcutToggle = name;
    button.setAttribute("role", "switch"); button.setAttribute("aria-label", t("shortcut", label));
    switches.set(name, { button, row });
    button.addEventListener("click", () => {
      if (button.disabled) return;
      enabled[name] = !enabled[name];
      recording = undefined;
      refresh();
      status.textContent = enabled[name] ? t("shortcutsEnabledSaveToApply") : t("shortcutsDisabledExistingKeyBindingsAreKeptSave");
    }, { signal: events.signal });
    return button;
  }

  function refresh(): void {
    hoverMaster.disabled = !ready;
    hoverMaster.checked = enabled["hover-translation"];
    localControls?.refresh(ready);
    for (const [name, row] of rows) {
      row.input.value = recording === name ? "" : formatShortcut(values[name], mac);
      row.input.placeholder = recording === name ? t("pressAKeyCombination") : t("unassigned");
      const characters = Array.from(row.input.value || row.input.placeholder)
        .reduce((width, character) => width + (character.charCodeAt(0) > 255 ? 2 : 1), 0);
      row.input.parentElement!.style.setProperty("--shortcut-width", `${Math.max(10, characters)}ch`);
      row.input.disabled = !ready;
      row.input.dataset.recording = String(recording === name);
      row.refreshRecorder(recording === name);
      row.reset.disabled = !ready || values[name] === DEFAULT_SHORTCUTS[name];
      if (!row.input.hasAttribute("aria-invalid")) row.error.textContent = shortcutWarning(values[name]) ?? "";
    }
    for (const [name, { button, row }] of switches) {
      const empty = name in values ? !values[name as TranslationShortcut] : Boolean(localControls?.isEmpty(name as LocalShortcut));
      const paused = isHoverShortcut(name) && !hoverMaster.checked;
      button.disabled = !ready || empty || paused;
      button.setAttribute("aria-checked", String(enabled[name]));
      button.title = empty ? t("assignAShortcutBeforeEnabling") : paused ? t("hoverShortcutHelp")
        : enabled[name] ? t("disableShortcutAndKeepItsBinding") : t("enableShortcut");
      row.dataset.enabled = String(enabled[name] && !paused);
    }
  }

  function apply(name: TranslationShortcut, value: string): boolean {
    const row = rows.get(name)!;
    const duplicate = value ? TRANSLATION_SHORTCUTS.find(shortcut => shortcut.name !== name && values[shortcut.name] === value) : undefined;
    const duplicateLabel = duplicate?.label ?? localControls?.conflict(value);
    const error = duplicateLabel ? t("alreadyUsedByChooseADifferentCombination", duplicateLabel) : "";
    row.error.textContent = error || "";
    if (error) { row.input.setAttribute("aria-invalid", "true"); status.textContent = error; return false; }
    row.input.removeAttribute("aria-invalid");
    if (!value) enabled[name] = false;
    else if (!values[name]) enabled[name] = true;
    values[name] = value;
    recording = undefined;
    status.textContent = t("shortcutChangedSaveToApply");
    refresh();
    return true;
  }

  for (const shortcut of TRANSLATION_SHORTCUTS) {
    const row = document.createElement("div"); row.className = "shortcut-row";
    const title = document.createElement("dt");
    const label = document.createElement("label"); label.htmlFor = `shortcut-${shortcut.name}`; label.textContent = shortcut.label;
    title.append(label);
    const actions = document.createElement("dd"); actions.className = "shortcut-editor";
    const field = document.createElement("div"); field.className = "shortcut-field";
    const input = document.createElement("input");
    input.id = label.htmlFor; input.type = "text"; input.readOnly = true; input.disabled = true;
    input.autocomplete = "off"; input.spellcheck = false; input.dataset.command = shortcut.name;
    input.setAttribute("aria-describedby", `shortcut-error-${shortcut.name} shortcutRecorderHelp`);
    const error = document.createElement("span"); error.id = `shortcut-error-${shortcut.name}`;
    error.className = "shortcut-error"; error.setAttribute("role", "status");
    field.append(input, error);
    const reset = document.createElement("button"); reset.type = "button"; reset.textContent = t("default"); reset.className = "shortcut-small-button";
    reset.dataset.settingsFeedback = "";
    reset.setAttribute("aria-label", t("restoreDefaultShortcutFor", shortcut.label));
    actions.append(field, reset, createSwitch(shortcut.name, shortcut.label, row)); row.append(title, actions); bindings.append(row);
    const refreshRecorder = setupShortcutRecorder(input, {
      start() {
        recording = shortcut.name;
        status.textContent = t("pressAShortcutEscCancelsAndDeleteClears");
        refresh();
      },
      stop(canceled) {
        if (recording !== shortcut.name) return;
        recording = undefined;
        if (canceled) input.removeAttribute("aria-invalid");
        refresh();
        status.textContent = t(canceled ? "recordingCanceledPreviousShortcutKept" : "clickAShortcutFieldToRecordKeysThen");
      },
      apply: value => apply(shortcut.name, value),
      invalid() {
        error.textContent = t("shortcutKeyUnavailable");
        input.setAttribute("aria-invalid", "true"); status.textContent = error.textContent;
      },
      status, signal: events.signal
    });
    rows.set(shortcut.name, { input, error, reset, refreshRecorder });
    reset.addEventListener("click", () => {
      if (apply(shortcut.name, DEFAULT_SHORTCUTS[shortcut.name])) showActionStatus(status, status.textContent ?? "");
    }, { signal: events.signal });
  }
  localControls = setupLocalShortcutSettings(root, {
    status, createSwitch, getGlobal: () => values, signal: events.signal,
    setEnabled: (name, value) => { enabled[name] = value; },
    changed: () => { recording = undefined; refresh(); }
  });
  window.addEventListener("pagehide", event => { if (!event.persisted) events.abort(); }, { signal: events.signal });
  refresh();
  return {
    reset() {
      values = { ...DEFAULT_SHORTCUTS }; recording = undefined;
      enabled = { ...DEFAULT_SHORTCUT_ENABLED };
      localControls!.reset();
      for (const row of rows.values()) { row.error.textContent = ""; row.input.removeAttribute("aria-invalid"); }
      refresh(); status.textContent = "";
    },
    render(value, activation, local) {
      values = normalizeShortcuts(value); ready = true; recording = undefined;
      localControls!.render(local);
      enabled = normalizeShortcutEnabled(activation, values, localControls!.read());
      for (const row of rows.values()) { row.error.textContent = ""; row.input.removeAttribute("aria-invalid"); }
      refresh(); status.textContent = "";
    },
    read: () => ({ ...values }),
    readEnabled: () => ({ ...enabled }),
    readLocal: () => localControls!.read()
  };
}
