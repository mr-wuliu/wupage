import { t } from "./i18n";
import { normalizeSettings } from "./settings";
import { normalizeElementExclusions } from "./element-exclusions";
import { MAX_GLOSSARY_ENTRIES, MAX_GLOSSARY_GROUPS } from "./glossary";
import { randomId } from "./random-id";
import { MAX_INPUT_TEMPLATES } from "./input-translation";
import { MAX_TRIGGER_AUTO_HIDE_SECONDS } from "./dictionary";
import { BUILT_IN_PROVIDER_IDS, DEFAULT_SETTINGS } from "./defaults";
import { COLOR_FIELDS, DEFAULT_APPEARANCE, FLOATING_SIZE_LIMITS, inputButtonColors, isHexColor, TRANSLATION_EMPHASIS_LIMITS } from "./appearance";
import { DEFAULT_LOCAL_SHORTCUTS, HOVER_BINDINGS, LOCAL_BINDINGS } from "./local-shortcuts";
import { LOCAL_SHORTCUTS, TRANSLATION_SHORTCUTS } from "./shortcuts";
import { TRANSLATION_DISPLAY_MODE_VALUES, type ExtensionSettings, type ProviderConfig } from "./types";
import { parse as parseToml, stringify as stringifyToml, TomlError } from "smol-toml";
import { shareableSettings, withoutSettingsKeys } from "./settings-backup-credentials";

export const SETTINGS_BACKUP_MAX_BYTES = 5 * 1024 * 1024;
export const SETTINGS_BACKUP_KIND = "wupage-settings-backup";
export const SETTINGS_BACKUP_MIME = "application/toml";
const SETTINGS_SYNC_KIND = "wupage-preferences-backup";
const SYNC_PREFERENCES = [
  "targetLang", "sourceLang", "translationDisplayMode", "appearance", "chunkSize", "concurrency",
  "cacheEnabled", "floatingBallEnabled", "floatingBallExcludedSites", "videoFloatingExcludedSites",
  "contextMenuTranslationEnabled", "imageTranslationContextMenuEnabled", "imageTranslationFloatingEnabled",
  "quickTranslatePopupEnabled", "quickTranslateFloatingEnabled",
  "translateCodeComments", "pdfTranslationPageRadius", "selectionTranslation", "frameTranslation",
  "videoTranslation", "autoTranslation", "elementExclusions", "elementInclusions",
  "elementExclusionDefaultsVersion", "glossaryGroups", "shortcuts", "localShortcuts", "shortcutEnabled"
] as const satisfies readonly (keyof ExtensionSettings)[];
type SyncPreferences = Pick<ExtensionSettings, (typeof SYNC_PREFERENCES)[number]>;

export interface SettingsBackup {
  kind: typeof SETTINGS_BACKUP_KIND;
  version: 1;
  includesKeys: boolean;
  extensionVersion: string;
  createdAt: string;
  settings: ExtensionSettings;
}
export interface SettingsSyncBackup {
  kind: typeof SETTINGS_SYNC_KIND;
  version: 1;
  extensionVersion: string;
  createdAt: string;
  settings: SyncPreferences;
}
export interface SettingsImportResult {
  settings: ExtensionSettings;
  imageTranslationDisabled: boolean;
}

export function createSettingsBackup(settings: ExtensionSettings, extensionVersion: string, now = new Date(),
  options: { includeKeys?: boolean } = {}): SettingsBackup {
  const includesKeys = options.includeKeys === true;
  const saved = readSettings(normalizeSettings(settings), false);
  const backup: SettingsBackup = {
    kind: SETTINGS_BACKUP_KIND, version: 1, includesKeys, extensionVersion, createdAt: now.toISOString(),
    settings: includesKeys ? saved : normalizeSettings(shareableSettings(saved))
  };
  checkTree(backup);
  serializeSettingsBackup(backup);
  return backup;
}

export function serializeSettingsBackup(backup: SettingsBackup): string {
  return serializeBackup(backup, `# ${t("backupFileTitle")}\n`
    + `# ${t(backup.includesKeys ? "backupFileIncludesCredentials" : "backupFileOmitsCredentials")}\n`
    + `# ${t("backupFilePdfScope")}\n\n`);
}

export function createSettingsSyncBackup(settings: ExtensionSettings, extensionVersion: string, now = new Date()): SettingsSyncBackup {
  const preferences = pickSyncPreferences(settings);
  return {
    kind: SETTINGS_SYNC_KIND, version: 1, extensionVersion, createdAt: now.toISOString(),
    settings: pickSyncPreferences(readSettings({ ...DEFAULT_SETTINGS, ...preferences }, false))
  };
}

export function serializeSettingsSyncBackup(backup: SettingsSyncBackup): string {
  return serializeBackup({ ...backup, settings: pickSyncPreferences(backup.settings) }, "");
}

export function parseSettingsSyncBackup(text: string): SettingsSyncBackup {
  const { document, settings, extensionVersion, createdAt } = readBackupDocument(text, SETTINGS_SYNC_KIND);
  if (Object.keys(document).some(key => !["kind", "version", "extensionVersion", "createdAt", "settings"].includes(key))
    || Object.keys(settings).some(key => !SYNC_PREFERENCES.some(preference => preference === key))) {
    invalid("settings");
  }
  const preferences = Object.fromEntries(SYNC_PREFERENCES.map(key => [key, settings[key]]));
  const normalized = readSettings({ ...DEFAULT_SETTINGS, ...preferences }, true);
  return { kind: SETTINGS_SYNC_KIND, version: 1, extensionVersion, createdAt, settings: pickSyncPreferences(normalized) };
}

function pickSyncPreferences(settings: SyncPreferences): SyncPreferences {
  return Object.fromEntries(SYNC_PREFERENCES.map(key => [key, settings[key]])) as SyncPreferences;
}

function serializeBackup(backup: SettingsBackup | SettingsSyncBackup, prefix: string): string {
  // TOML has no null. Keep the internal null meaning explicit on disk.
  const document = { ...backup, settings: { ...backup.settings,
    pdfTranslationPageRadius: backup.settings.pdfTranslationPageRadius ?? "all" } };
  const text = prefix + formatMultilineStrings(stringifyToml(document));
  checkSettingsSize(text);
  return text;
}

export function parseSettingsBackup(text: string): SettingsBackup {
  const { document, settings: input, extensionVersion, createdAt } = readBackupDocument(text, SETTINGS_BACKUP_KIND);
  const { includesKeys } = document;
  if (typeof includesKeys !== "boolean") invalid("includesKeys");
  const settings = readSettings(input, true);
  if (!includesKeys && !sameValue(settings, withoutSettingsKeys(settings))) invalid("settings.credentials");
  return { kind: SETTINGS_BACKUP_KIND, version: 1, includesKeys, extensionVersion, createdAt, settings };
}

export function parseSettingsToml(text: string): Record<string, unknown> {
  checkSettingsSize(text);
  let value: Record<string, unknown>;
  try { value = parseToml(text.replace(/^\uFEFF/u, ""), { unsafeKeyBehaviour: "throw", maxDepth: 24 }); }
  catch (error) {
    const position = error instanceof TomlError ? t("lineColumn", error.line, error.column) : "";
    // Parser messages contain source excerpts, which may contain credentials.
    throw new Error(t("couldNotReadBackupChooseAValidToml", position));
  }
  checkTree(value);
  return value;
}

function readBackupDocument(text: string, kind: typeof SETTINGS_BACKUP_KIND | typeof SETTINGS_SYNC_KIND) {
  const value = parseSettingsToml(text);
  if (value.kind !== kind) {
    throw new Error(t(kind === SETTINGS_BACKUP_KIND ? "thisIsNotAWupageSettingsBackup" : "settingsSyncInvalidBackup"));
  }
  if (value.version !== 1) throw new Error(t("unsupportedBackupFormatVersionUseAVersionOf"));
  const { createdAt, extensionVersion } = value;
  if (typeof createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T/u.test(createdAt)
    || !Number.isFinite(Date.parse(createdAt)) || typeof extensionVersion !== "string"
    || !/^\d+\.\d+\.\d+(?:[.\-+][\w.\-]+)?$/u.test(extensionVersion)) invalid(t("backupInformation"));
  if (!isRecord(value.settings)) invalid("settings");
  const settings: Record<string, unknown> = { ...value.settings };
  if (settings.pdfTranslationPageRadius === "all") settings.pdfTranslationPageRadius = null;
  return { document: value, createdAt, extensionVersion, settings };
}

/** Keep the library's escaping, expanding only escaped newlines into TOML
 * multiline basic strings. Escaped backslashes and quote delimiters stay safe. */
function formatMultilineStrings(text: string): string {
  return text.split("\n").map(line => {
    const match = /^(systemPrompt|bodyTemplate|headers|body) = (".*")$/u.exec(line);
    if (!match || !(parseToml(line)[match[1]] as string).includes("\n")) return line;
    const escaped = match[2].slice(1, -1);
    let body = "";
    for (let i = 0; i < escaped.length; i++) {
      if (escaped[i] !== "\\") body += escaped[i];
      else { const next = escaped[++i]; body += next === "n" ? "\n" : `\\${next}`; }
    }
    return `${match[1]} = """\n${body}"""`;
  }).join("\n");
}

export function settingsBackupFilename(backup: SettingsBackup): string {
  return `wupage-settings-${backup.createdAt.replace(/[:.]/gu, "-")}.toml`;
}

export function checkSettingsSize(text: string): void {
  if (typeof text !== "string" || text.length > SETTINGS_BACKUP_MAX_BYTES
    || new TextEncoder().encode(text).byteLength > SETTINGS_BACKUP_MAX_BYTES) {
    throw new Error(t("settingsBackupsMustBe5MibOrSmaller"));
  }
}

function checkTree(value: unknown, depth = 0): void {
  if (depth > 24) throw new Error(t("backupStructureIsTooComplex"));
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error(t("backupContainsAnUnsafeProperty"));
    checkTree(child, depth + 1);
  }
}

type Rule = (value: unknown, path: string, strict: boolean) => unknown;
const string: Rule = (v, p) => typeof v === "string" ? v : invalid(p);
const boolean: Rule = (v, p) => typeof v === "boolean" ? v : invalid(p);
const optional = (rule: Rule): Rule => (v, p, s) => v === undefined ? undefined : rule(v, p, s);
const oneOf = (...values: unknown[]): Rule => (v, p) => values.includes(v) ? v : invalid(p);
const number = (min: number, max: number): Rule => (v, p) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : invalid(p);
const array = (rule: Rule, max = 10000): Rule => (v, p, s) =>
  Array.isArray(v) && v.length <= max ? v.map(entry => rule(entry, `${p}[]`, s)) : invalid(p);
const strings = array(string);
const object = (shape: Record<string, Rule>): Rule => (v, p, s) => {
  if (!isRecord(v) || s && Object.keys(v).some(key => !Object.hasOwn(shape, key))) invalid(p);
  const result: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(shape)) {
    const parsed = rule(v[key], `${p}.${key}`, s);
    if (parsed !== undefined) result[key] = parsed;
  }
  return result;
};
const stringMap: Rule = (v, p, s) => {
  if (!isRecord(v)) invalid(p);
  return Object.fromEntries(Object.entries(v).map(([key, value]) => [key, string(value, `${p}.*`, s)]));
};
const fields = (keys: readonly string[], rule: Rule): Record<string, Rule> => Object.fromEntries(keys.map(key => [key, rule]));
const hexColor: Rule = (v, p) => isHexColor(v) ? v : invalid(p);
const readPaletteColors = object(Object.fromEntries(COLOR_FIELDS.map(({ key, group }) =>
  [key, group === "input" ? optional(hexColor) : hexColor])));
const paletteColors: Rule = (v, p, s) => {
  const saved = readPaletteColors(v, p, s) as { accent: string };
  return { ...inputButtonColors(saved.accent), ...saved };
};

const providerBase = {
  id: string, label: string, enabled: optional(boolean), performanceMode: optional(oneOf("inherit", "custom")),
  chunkSize: optional(number(200, 4000)), concurrency: optional(number(1, 8)), customModels: optional(strings)
};
const service = {
  ...providerBase, serviceMode: optional(oneOf("free", "api")),
  api: optional(object(fields(["apiKey", "endpoint", "region", "folderId", "accessKeyId", "secretAccessKey", "model"], optional(string))))
};
const llm = {
  ...providerBase, apiKey: string, model: string, systemPrompt: string,
  requestTemplate: optional(object({ enabled: boolean, headers: string, body: string }))
};
const compatibleLlm = { ...llm, baseURL: string };
// Mapped keys make adding a provider or a settings field a compile-time reminder
// to update the backup format as well. Only declared configuration is exported.
const providerShapes = {
  "google-web-translate": service, "microsoft-web-translate": service,
  "tencent-transmart": service, "yandex-web-translate": service, "volcengine-web-translate": service, mymemory: service,
  "doubao-web": providerBase, "firefox-local": providerBase,
  "microsoft-translator": { ...providerBase, endpoint: string, apiKey: string, region: string },
  "google-cloud-translation": { ...providerBase, apiKey: string },
  deepl: { ...providerBase, endpoint: string, apiKey: string },
  niutrans: { ...providerBase, apiKey: string },
  "index-translate": compatibleLlm,
  "openai-compatible": { ...compatibleLlm, ollamaCompatibility: optional(boolean) },
  "anthropic-compatible": compatibleLlm, deepseek: compatibleLlm, "zhipu-glm": compatibleLlm,
  gemini: { ...llm, thinkingMode: optional(oneOf("low-latency", "model-default")) },
  "http-template": { ...providerBase, method: oneOf("GET", "POST"), url: string, headers: stringMap, bodyTemplate: string, responsePath: string }
} satisfies { [K in ProviderConfig["type"]]: Record<Exclude<keyof Extract<ProviderConfig, { type: K }>, "type">, Rule> };
const provider: Rule = (v, p, s) => {
  if (!isRecord(v) || typeof v.type !== "string" || !Object.hasOwn(providerShapes, v.type)) invalid(p);
  const type = v.type as ProviderConfig["type"];
  return object({ type: oneOf(type), ...providerShapes[type] })(v, p, s);
};

const elementRules = optional(array(object({ id: string, name: string, pattern: string, enabled: boolean, selectors: strings }), 100));

// Hand-written TOML can omit internal IDs and the all-sites wildcard.
// Explicit IDs still go through the duplicate and empty ID checks in readSettings.
const glossaryId: Rule = (v, p, s) => v === undefined ? randomId() : string(v, p, s);
const glossarySite: Rule = (v, p, s) => v === undefined || v === "" ? "*" : string(v, p, s);

// Older backups require all original bindings but predate the opt-in hover actions.
const localKeyRules = fields(LOCAL_BINDINGS.map(entry => entry.name), string);
const shortcutSwitchRules = fields([...TRANSLATION_SHORTCUTS, ...LOCAL_SHORTCUTS].map(entry => entry.name), boolean);
shortcutSwitchRules["hover-translation"] = optional(boolean);
for (const { name } of HOVER_BINDINGS) {
  localKeyRules[name] = (v, p, s) => v === undefined ? DEFAULT_LOCAL_SHORTCUTS[name] : string(v, p, s);
  shortcutSwitchRules[name] = optional(boolean);
}

const settingsShape = {
  targetLang: string, sourceLang: string, activeProviderId: string, chunkSize: number(200, 4000), concurrency: number(1, 8),
  pdfTranslationPageRadius: (v, p, s) => v === null ? null : number(0, 1000)(v, p, s),
  cacheEnabled: boolean, floatingBallEnabled: boolean, floatingBallExcludedSites: optional(strings),
  videoFloatingExcludedSites: optional(strings), translateCodeComments: boolean,
  statisticsEnabled: optional(boolean), contextMenuTranslationEnabled: optional(boolean), imageTranslationEnabled: optional(boolean),
  imageTranslationContextMenuEnabled: optional(boolean), imageTranslationFloatingEnabled: optional(boolean),
  quickTranslatePopupEnabled: optional(boolean), quickTranslateFloatingEnabled: optional(boolean),
  ocr: optional(object({ mode: oneOf("builtin", "http"), endpoint: string, model: string, apiKey: string, modelRevision: string })),
  translationDisplayMode: oneOf(...TRANSLATION_DISPLAY_MODE_VALUES), providers: array(provider, 1000),
  shortcuts: optional(object(fields(TRANSLATION_SHORTCUTS.map(entry => entry.name), string))),
  localShortcuts: optional(object(localKeyRules)),
  shortcutEnabled: optional(object(shortcutSwitchRules)),
  selectionTranslation: optional(object({ enabled: boolean, provider: oneOf("youdao", "bing"), style: oneOf("dot", "underline"),
    queryMode: optional(oneOf("auto", "dictionary-first", "translation-first")),
    triggerAutoHideSeconds: optional(number(0, MAX_TRIGGER_AUTO_HIDE_SECONDS)) })),
  inputTranslation: optional(object({ enabled: boolean, templates: array(object({
    id: string, label: string, enabled: boolean, mode: oneOf("machine", "ai"),
    providerId: string, targetLang: string, prompt: string
  }), MAX_INPUT_TEMPLATES) })),
  frameTranslation: optional(object({ enabled: boolean, excludeMatches: strings })),
  autoTranslation: optional(object({ enabled: boolean, nonTargetLanguage: boolean, presetSites: strings,
    customSites: array(object({ id: string, pattern: string, enabled: boolean })),
    removedPresetSites: optional(strings), excludedSites: optional(strings) })),
  elementExclusions: elementRules, elementInclusions: elementRules,
  glossaryGroups: optional(array(object({ id: glossaryId, name: string, enabled: boolean,
    entries: array(object({ id: glossaryId, site: glossarySite, source: string, target: string }), MAX_GLOSSARY_ENTRIES) }), MAX_GLOSSARY_GROUPS)),
  elementExclusionDefaultsVersion: optional(number(0, Number.MAX_SAFE_INTEGER)),
  openaiModelMigrationVersion: optional(number(0, Number.MAX_SAFE_INTEGER)),
  videoTranslation: optional(object({ enabled: boolean, showOriginal: boolean, fontSize: oneOf(18, 22, 26),
    background: oneOf("soft", "none"), preferredSource: string, enabledSites: strings,
    originalPosition: optional(oneOf("above", "below")),
    displayMode: optional(oneOf("chinese", "western")),
    sourceStyle: optional(object({ fontSize: optional(number(14, 48)), fontFamily: oneOf("sans-serif", "serif", "monospace"), fontWeight: oneOf(400, 600, 700) })),
    translationStyle: optional(object({ fontSize: optional(number(14, 48)), fontFamily: oneOf("sans-serif", "serif", "monospace"), fontWeight: oneOf(400, 600, 700) })),
    siteLayouts: optional(array(object({ id: string, x: number(2, 98), bottom: number(2, 98), width: number(20, 96), fontSize: number(14, 48) }), 100)) })),
  appearance: optional(object({ mode: oneOf("system", "light", "dark"), floatingOpacity: number(0, 100),
    floatingSize: optional(number(FLOATING_SIZE_LIMITS.min, FLOATING_SIZE_LIMITS.max)),
    originalTextOpacity: (v, p, s) => v === undefined ? DEFAULT_APPEARANCE.originalTextOpacity : number(0, 100)(v, p, s),
    translationEmphasis: optional(object(Object.fromEntries(Object.entries(TRANSLATION_EMPHASIS_LIMITS)
      .map(([key, { min, max }]) => [key, optional(number(min, max))])))),
    paragraphHighlightEnabled: (v, p, s) => v === undefined ? DEFAULT_APPEARANCE.paragraphHighlightEnabled : boolean(v, p, s),
    lightSchemeId: string, darkSchemeId: string,
    popupMenu: object({ order: strings, hidden: strings, rows: array(strings) }),
    customSchemes: array(object({ id: string, name: string, tone: oneOf("light", "dark"),
      opacities: optional(object(fields(COLOR_FIELDS.map(field => field.key), optional(number(0, 100))))),
      colors: paletteColors }), 32) }))
} satisfies Record<keyof Required<ExtensionSettings>, Rule>;

function readSettings(value: unknown, strict: boolean): ExtensionSettings {
  const parsed = object(settingsShape)(value, "settings", strict) as ExtensionSettings;
  const ids = new Set<string>();
  for (const entry of parsed.providers) {
    if (!entry.id.trim() || ids.has(entry.id)) throw new Error(t("translationServiceIdsInTheBackupAreEmpty"));
    if (BUILT_IN_PROVIDER_IDS.has(entry.id)
      && DEFAULT_SETTINGS.providers.find(p => p.id === entry.id)?.type !== entry.type) invalid("settings.providers.type");
    ids.add(entry.id);
  }
  if (!parsed.providers.some(p => p.id === parsed.activeProviderId && p.enabled !== false)) {
    throw new Error(t("theActiveTranslationServiceInTheBackupIs"));
  }
  const normalized = normalizeSettings(parsed);
  // Reject malformed rules and shortcuts rather than silently replacing them
  // with defaults. New built-in providers and region presets may be added.
  for (const key of ["autoTranslation", "elementExclusions", "elementInclusions", "glossaryGroups", "inputTranslation", "shortcuts", "localShortcuts", "appearance", "frameTranslation", "videoTranslation"] as const) {
    const validated = key === "elementExclusions" ? normalizeElementExclusions(parsed[key]) : normalized[key];
    if (parsed[key] !== undefined && !sameValue(parsed[key], validated)) invalid(`settings.${key}`);
  }
  return normalized;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((entry, i) => sameValue(entry, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a).filter(key => a[key] !== undefined);
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length
    && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function invalid(path: string): never { throw new Error(t("invalidOrUnsupportedBackupField", path)); }
