import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { BUILT_IN_SCHEMES } from "../src/shared/appearance";
import { normalizeSettings } from "../src/shared/settings";
import { createSettingsBackup, parseSettingsBackup, serializeSettingsBackup, SETTINGS_BACKUP_MAX_BYTES, settingsBackupFilename } from "../src/shared/settings-backup";
import { withoutSettingsKeys } from "../src/shared/settings-backup-credentials";
import type { ExtensionSettings } from "../src/shared/types";
import { stringify as stringifyToml } from "smol-toml";

const now = new Date("2026-11-03T01:02:03.456Z");
function legacyBackup(settings: ExtensionSettings) {
  const backup = createSettingsBackup(settings, "1.6.1", now, { includeKeys: true });
  return { ...backup, includesKeys: false, settings: withoutSettingsKeys(backup.settings) };
}

function fixture(): ExtensionSettings {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.imageTranslationContextMenuEnabled = false;
  settings.imageTranslationFloatingEnabled = false;
  settings.floatingBallExcludedSites = ["docs.example.com", "localhost:443"];
  settings.appearance!.paragraphHighlightEnabled = false;
  settings.appearance!.originalTextOpacity = 30;
  settings.videoTranslation = { enabled: false, showOriginal: false, fontSize: 26, background: "none", preferredSource: "en", enabledSites: ["youtube.com"],
    originalPosition: "below", displayMode: "western", sourceStyle: { fontSize: 18, fontFamily: "serif", fontWeight: 400 },
    translationStyle: { fontSize: 26, fontFamily: "sans-serif", fontWeight: 700 },
    siteLayouts: [{ id: "www.youtube.com", x: 45, bottom: 20, width: 65, fontSize: 28 }] };
  settings.providers.push({ type: "http-template", id: "custom-http", label: "<b>自定义</b>", method: "POST",
    url: "https://user:password@example.com/Api@proxy?signature=short-secret", headers: { "X-Signature2": "opaque-value", "Content-Type": "application/json" },
    bodyTemplate: '{"api_key":"plain-value","q":{{json texts}}}', responsePath: "translations" });
  const deepseek = settings.providers.find(p => p.type === "deepseek")!;
  Object.assign(deepseek, { apiKey: "saved-key", customModels: ["private-model"], requestTemplate: { enabled: true, headers: '{"X-Private":"another-secret"}', body: '{"token":"value"}' } });
  const gemini = settings.providers.find(p => p.type === "gemini")!;
  Object.assign(gemini, { apiKey: "gemini-dummy-key", thinkingMode: "model-default", systemPrompt: "private-gemini-prompt",
    requestTemplate: { enabled: true, headers: "{}", body: '{"context":"private-gemini-context"}' } });
  Object.assign(settings.providers[0], { serviceMode: "api", api: { apiKey: "azure-key", endpoint: "https://api.example.com", region: "eastasia", secretAccessKey: "signing-key" } });
  settings.autoTranslation = { enabled: true, nonTargetLanguage: true, presetSites: ["github.com"], customSites: [{ id: "site-1", pattern: "*.example.com/docs/*", enabled: true }] };
  settings.elementExclusions = [{ id: "exclude-1", name: "菜单", pattern: "example.com", selectors: ["nav"], enabled: true }];
  settings.elementInclusions = [{ id: "include-1", name: "设置弹窗", pattern: "example.com", selectors: [".settings-dialog"], enabled: true }];
  settings.appearance!.customSchemes = [{ ...structuredClone(BUILT_IN_SCHEMES[0]), id: "custom-backup", name: "自定义",
    opacities: { "floating-background": 45, "translation-dark": 0 } }];
  settings.appearance!.lightSchemeId = "custom-backup";
  return normalizeSettings(settings);
}

describe("settings backup format", () => {
  it("preserves disabled auto-hide, upgrades older backups and rejects invalid delays", () => {
    const settings = fixture();
    settings.selectionTranslation!.triggerAutoHideSeconds = 0;
    const text = serializeSettingsBackup(createSettingsBackup(settings, "1.28.0", now));
    expect(parseSettingsBackup(text).settings.selectionTranslation?.triggerAutoHideSeconds).toBe(0);
    const legacy = text.replace(/^triggerAutoHideSeconds = 0\r?\n/mu, "");
    expect(parseSettingsBackup(legacy).settings.selectionTranslation?.triggerAutoHideSeconds).toBe(2);
    expect(() => parseSettingsBackup(text.replace("triggerAutoHideSeconds = 0", "triggerAutoHideSeconds = 61"))).toThrow();
  });

  it.each(["auto", "dictionary-first", "translation-first"] as const)("round-trips the selection lookup mode %s in preferences and full backups", queryMode => {
    const settings = fixture();
    settings.selectionTranslation!.queryMode = queryMode;
    for (const includeKeys of [false, true]) {
      const backup = createSettingsBackup(settings, "1.25.0", now, { includeKeys });
      expect(parseSettingsBackup(serializeSettingsBackup(backup)).settings.selectionTranslation?.queryMode).toBe(queryMode);
    }
  });

  it("restores custom hover keys and treats old backups as opted out", () => {
    const settings = fixture();
    settings.localShortcuts!["hover-word"] = "Shift+F8";
    settings.shortcutEnabled!["hover-word"] = true;
    const text = serializeSettingsBackup(createSettingsBackup(settings, "1.28.0", now));
    const saved = parseSettingsBackup(text).settings;
    expect(saved.localShortcuts?.["hover-word"]).toBe("Shift+F8");
    expect(saved.shortcutEnabled).toMatchObject({ "hover-translation": false, "hover-word": true });
    const withoutMaster = text.replace(/^hover-translation = false$/mu, "");
    expect(parseSettingsBackup(withoutMaster).settings.shortcutEnabled?.["hover-translation"]).toBe(true);
    const legacy = parseSettingsBackup(withoutMaster.replace(/^hover-(word|paragraph) = .*$/gmu, "")).settings;
    expect(legacy.localShortcuts).toMatchObject({ "hover-word": "Alt", "hover-paragraph": "Ctrl" });
    expect(legacy.shortcutEnabled).toMatchObject({ "hover-translation": false, "hover-word": false, "hover-paragraph": false });
    expect(() => parseSettingsBackup(text.replace('"Shift+F8"', '"Ctrl+Ctrl"'))).toThrow();
  });

  it("uses automatic lookup for older backups and rejects unsupported lookup modes", () => {
    const backup = createSettingsBackup(fixture(), "1.25.0", now);
    const text = serializeSettingsBackup(backup);
    expect(parseSettingsBackup(text.replace(/^queryMode = "auto"\r?\n/mu, "")).settings.selectionTranslation?.queryMode).toBe("auto");
    expect(() => parseSettingsBackup(text.replace('queryMode = "auto"', 'queryMode = "unsupported"'))).toThrow();
  });

  it("preserves input template order and service references while omitting custom prompts from ordinary exports", () => {
    const settings = fixture();
    const [english, meow] = settings.inputTranslation!.templates;
    const rewrite = { ...meow, providerId: "deepseek", prompt: "Use the private draft style.", label: "猫语" };
    settings.inputTranslation!.templates = [rewrite, { ...english, enabled: false }];
    const ordinary = createSettingsBackup(settings, "1.24.1", now);
    const full = createSettingsBackup(settings, "1.24.1", now, { includeKeys: true });
    expect(parseSettingsBackup(serializeSettingsBackup(ordinary)).settings.inputTranslation?.templates)
      .toEqual([{ ...rewrite, prompt: "" }, { ...english, enabled: false }]);
    expect(parseSettingsBackup(serializeSettingsBackup(full)).settings.inputTranslation?.templates)
      .toEqual(settings.inputTranslation!.templates);
  });

  it("round-trips global, wildcard and regex region rules without changing regex escapes", () => {
    const settings = fixture();
    settings.elementExclusions = ["*", "example.*", String.raw`/^https?:\/\/(www\.)?example\.(com|org)\//i`]
      .map((pattern, i) => ({ id: `scope-${i}`, name: `Scope ${i}`, pattern, selectors: [".sidebar"], enabled: true }));
    settings.elementInclusions = [{ ...settings.elementExclusions[2], selectors: [".dialog"] }];
    const backup = createSettingsBackup(settings, "1.23.0", now, { includeKeys: true });
    expect(parseSettingsBackup(serializeSettingsBackup(backup)).settings).toEqual(settings);
  });

  it("round-trips every supported setting and arbitrary credential carrier without modifying its source", () => {
    const settings = fixture(), before = structuredClone(settings);
    const backup = createSettingsBackup(settings, "1.6.1", now, { includeKeys: true });
    const restored = parseSettingsBackup(serializeSettingsBackup(backup));
    expect(restored).toMatchObject({ kind: "wupage-settings-backup", version: 1, includesKeys: true, extensionVersion: "1.6.1", createdAt: now.toISOString() });
    expect(restored.settings).toEqual(settings);
    expect(settings).toEqual(before);
    expect(serializeSettingsBackup(restored)).toContain("short-secret");
    expect(serializeSettingsBackup(restored)).toContain("opaque-value");
    expect(serializeSettingsBackup(restored)).toContain("plain-value");
    expect(settingsBackupFilename(backup)).toBe("wupage-settings-2026-11-03T01-02-03-456Z.toml");
  });

  it("exports only configuration even if storage contains unrelated or obsolete properties", () => {
    const stored = Object.assign(fixture(), { cachedTexts: ["private-page-text"], loginCookie: "cookie-value" });
    Object.assign(stored.providers[0], { sessionCookie: "runtime-cookie" });
    const text = serializeSettingsBackup(createSettingsBackup(stored, "1.6.1", now));
    expect(text).not.toMatch(/private-page-text|cookie-value|runtime-cookie/);
  });

  it("accepts a UTF-8 BOM and fills optional settings from defaults", () => {
    const backup = createSettingsBackup(fixture(), "1.6.1", now);
    delete backup.settings.appearance;
    expect(parseSettingsBackup("\uFEFF" + serializeSettingsBackup(backup)).settings.appearance).toEqual(normalizeSettings({}).appearance);
  });

  it("accepts older appearance backups without paragraph highlight visibility or original text opacity", () => {
    const backup = createSettingsBackup(fixture(), "1.20.0", now);
    const text = serializeSettingsBackup(backup).replace(/^(?:paragraphHighlightEnabled = false|originalTextOpacity = 30)\r?\n/gmu, "");
    expect(parseSettingsBackup(text).settings.appearance).toMatchObject({ paragraphHighlightEnabled: true, originalTextOpacity: 100 });
    expect(parseSettingsBackup(serializeSettingsBackup(backup)).settings.appearance).toMatchObject({ paragraphHighlightEnabled: false, originalTextOpacity: 30 });
  });

  it("round-trips the emphasis mode and quote appearance", () => {
    const settings = normalizeSettings({ ...fixture(), translationDisplayMode: "emphasis",
      appearance: { translationEmphasis: { emphasisBackground: 12, emphasisBorder: 4, emphasisPadding: 60 } } });
    const backup = createSettingsBackup(settings, "1.24.1", now);
    expect(parseSettingsBackup(serializeSettingsBackup(backup)).settings).toMatchObject({
      translationDisplayMode: "emphasis", appearance: {
        translationEmphasis: { emphasisBackground: 12, emphasisBorder: 4, emphasisPadding: 60 }
      }
    });
  });

  it("derives input button colors from the accent when importing an older palette", () => {
    const backup = createSettingsBackup(fixture(), "1.24.1", now);
    backup.settings.appearance!.customSchemes[0].colors.accent = "#b83468";
    const legacy = serializeSettingsBackup(backup).replace(/^input-button-[a-z]+ = .*\r?\n/gmu, "");
    const colors = parseSettingsBackup(legacy).settings.appearance!.customSchemes[0].colors;
    expect(colors).toMatchObject({
      "input-button-background": "#b83468", "input-button-foreground": "#ffffff", "input-button-hover": "#9c2c58"
    });
  });

  it("fills image controls in older backups and keeps explicit disabled controls", () => {
    const text = serializeSettingsBackup(createSettingsBackup(fixture(), "1.23.0", now));
    expect(parseSettingsBackup(text).settings).toMatchObject({
      imageTranslationContextMenuEnabled: false, imageTranslationFloatingEnabled: false
    });
    const older = text.replace(/^imageTranslation(?:ContextMenu|Floating)Enabled = false\r?\n/gmu, "");
    expect(parseSettingsBackup(older).settings).toMatchObject({
      imageTranslationContextMenuEnabled: true, imageTranslationFloatingEnabled: true
    });
  });

  it("migrates legacy region presets and preserves deleted or disabled presets in new backups", () => {
    const settings = normalizeSettings({});
    settings.elementExclusions![1].enabled = false;
    settings.elementExclusions!.splice(2, 1);
    const text = serializeSettingsBackup(createSettingsBackup(settings, "1.23.0", now));
    expect(parseSettingsBackup(text).settings.elementExclusions).toEqual(settings.elementExclusions);
    const legacy = text.replace(/^elementExclusionDefaultsVersion = 2\r?\n/mu, "");
    const restored = parseSettingsBackup(legacy).settings;
    expect(restored.elementExclusions?.map(rule => [rule.id, rule.enabled])).toEqual([
      ["x-sidebar", true], ["x-news", false], ["x-follow", true], ["x-footer", true], ["x-trends", true]
    ]);
    expect(parseSettingsBackup(serializeSettingsBackup(createSettingsBackup(restored, "1.23.0", now))).settings).toEqual(restored);
  });

  it("imports version 1 region settings without restoring a deleted trends preset", () => {
    const settings = normalizeSettings({});
    settings.elementExclusions = settings.elementExclusions!.slice(0, 2);
    const text = serializeSettingsBackup(createSettingsBackup(settings, "1.23.0", now))
      .replace(/^elementExclusionDefaultsVersion = 2$/mu, "elementExclusionDefaultsVersion = 1");
    expect(parseSettingsBackup(text).settings.elementExclusions?.map(rule => rule.id))
      .toEqual(["x-sidebar", "x-news", "x-follow", "x-footer"]);
  });

  it.each([
    ["unclosed TOML string", (b: any) => serializeSettingsBackup(b) + '\nbroken = "saved-key'],
    ["raw settings", (b: any) => stringifyToml(b.settings)],
    ["wrong kind", (b: any) => serializeSettingsBackup({ ...b, kind: "another-extension" })],
    ["future version", (b: any) => serializeSettingsBackup({ ...b, version: 2 })],
    ["missing key policy", (b: any) => { delete b.includesKeys; return serializeSettingsBackup(b); }],
    ["invalid key policy", (b: any) => { b.includesKeys = "false"; return serializeSettingsBackup(b); }],
    ["invalid date", (b: any) => serializeSettingsBackup({ ...b, createdAt: "unknown" })],
    ["missing core setting", (b: any) => { delete b.settings.targetLang; return serializeSettingsBackup(b); }],
    ["wrong nested type", (b: any) => { b.settings.providers[0].api.apiKey = {}; return serializeSettingsBackup(b); }],
    ["invalid color opacity", (b: any) => { b.settings.appearance.customSchemes[0].opacities.accent = 101; return serializeSettingsBackup(b); }],
    ["invalid original text opacity", (b: any) => { b.settings.appearance.originalTextOpacity = -1; return serializeSettingsBackup(b); }],
    ["invalid input button color", (b: any) => { b.settings.appearance.customSchemes[0].colors["input-button-background"] = "transparent"; return serializeSettingsBackup(b); }],
    ["invalid paragraph highlight visibility", (b: any) => { b.settings.appearance.paragraphHighlightEnabled = "false"; return serializeSettingsBackup(b); }],
    ["unknown provider", (b: any) => { b.settings.providers[0].type = "unknown"; return serializeSettingsBackup(b); }],
    ["duplicate provider ID", (b: any) => { b.settings.providers.push(b.settings.providers[0]); return serializeSettingsBackup(b); }],
    ["retyped built-in", (b: any) => { b.settings.providers[0].type = "firefox-local"; return serializeSettingsBackup(b); }],
    ["missing active provider", (b: any) => { b.settings.activeProviderId = "missing"; return serializeSettingsBackup(b); }],
    ["disabled active provider", (b: any) => { b.settings.providers[0].enabled = false; return serializeSettingsBackup(b); }],
    ["unknown setting", (b: any) => { b.settings.futureFeature = true; return serializeSettingsBackup(b); }],
    ["invalid header", (b: any) => { b.settings.providers.at(-1).headers.Authorization = 42; return serializeSettingsBackup(b); }],
    ["invalid shortcut", (b: any) => { b.settings.shortcuts["toggle-page-translation"] = "invalid"; return serializeSettingsBackup(b); }],
    ["invalid site rule", (b: any) => { b.settings.autoTranslation.customSites[0].pattern = "https://"; return serializeSettingsBackup(b); }],
    ["invalid number", (b: any) => { b.settings.concurrency = 100; return serializeSettingsBackup(b); }],
    ["invalid subtitle layout", (b: any) => { b.settings.videoTranslation.siteLayouts[0].width = 200; return serializeSettingsBackup(b); }],
    ["invalid subtitle layout mode", (b: any) => { b.settings.videoTranslation.displayMode = "unknown"; return serializeSettingsBackup(b); }],
    ["polluting key", (b: any) => '__proto__.polluted = true\n' + serializeSettingsBackup(b)],
    ["duplicate TOML key", (b: any) => 'kind = "duplicate"\n' + serializeSettingsBackup(b)],
    ["invalid numeric value", (b: any) => serializeSettingsBackup(b).replace(`concurrency = ${b.settings.concurrency}`, 'concurrency = nan')],
    ["deep tree", (b: any) => serializeSettingsBackup({ ...b, nested: Array.from({ length: 30 }).reduce(value => ({ child: value }), {}) })]
  ])("rejects %s without echoing credential values", (_name, change) => {
    const text = change(createSettingsBackup(fixture(), "1.6.1", now));
    expect(() => parseSettingsBackup(text)).toThrow();
    try { parseSettingsBackup(text); } catch (error) { expect(String(error)).not.toMatch(/saved-key|azure-key|short-secret/); }
    expect(({} as any).polluted).toBeUndefined();
  });

  it("bounds UTF-8 bytes as well as character count", () => {
    expect(() => parseSettingsBackup(" ".repeat(SETTINGS_BACKUP_MAX_BYTES + 1))).toThrow("5 MiB");
    const text = stringifyToml({ note: "汉".repeat(SETTINGS_BACKUP_MAX_BYTES / 2) });
    expect(text.length).toBeLessThan(SETTINGS_BACKUP_MAX_BYTES);
    expect(() => parseSettingsBackup(text)).toThrow("5 MiB");
  });

  it("omits arbitrary request data from the default backup and retains unrelated preferences", () => {
    const settings = fixture();
    settings.imageTranslationEnabled = true;
    settings.ocr = { mode: "http", endpoint: "https://example.invalid/ocr/private-path", apiKey: "ocr-dummy-key",
      model: "private-ocr-model", modelRevision: "private-ocr-revision" };
    const before = structuredClone(settings);
    const backup = createSettingsBackup(settings, "1.6.1", now);
    expect(backup.includesKeys).toBe(false);
    const text = serializeSettingsBackup(backup);
    for (const secret of ["saved-key", "azure-key", "signing-key", "password", "short-secret", "opaque-value", "plain-value",
      "another-secret", "X-Private", "private-path", "ocr-dummy-key", "private-ocr-model", "private-ocr-revision",
      "gemini-dummy-key", "private-gemini-prompt", "private-gemini-context"]) {
      expect(text).not.toContain(secret);
    }
    expect(settings).toEqual(before);
    const restored = parseSettingsBackup(text).settings;
    expect(restored.providers.map(p => [p.id, p.label, "model" in p ? p.model : ""]))
      .toEqual(settings.providers.map(p => [p.id, p.label, "model" in p ? p.model : ""]));
    for (const key of ["appearance", "autoTranslation", "shortcuts", "localShortcuts", "videoTranslation", "elementExclusions", "elementInclusions"] as const) {
      expect(restored[key]).toEqual(settings[key]);
    }
    expect(restored.providers.find(p => p.type === "deepseek")).toMatchObject({ apiKey: "", baseURL: "https://api.deepseek.com" });
    expect(restored.providers[0]).toMatchObject({ serviceMode: "api", api: { region: "eastasia", apiKey: "", secretAccessKey: "" } });
    expect(restored.providers[0]).not.toHaveProperty("api.endpoint");
    expect(restored.providers.find(p => p.id === "custom-http")).toMatchObject({
      url: "", headers: {}, bodyTemplate: "", responsePath: "translations" });
    expect(restored.providers.find(p => p.type === "deepseek")).toMatchObject({ requestTemplate: undefined });
    expect(restored.providers.find(p => p.type === "gemini"))
      .toMatchObject({ apiKey: "", thinkingMode: "model-default", systemPrompt: "", requestTemplate: undefined });
    expect(restored).toMatchObject({ imageTranslationEnabled: false, ocr: { mode: "builtin", endpoint: "", apiKey: "" } });
    expect(restored).toEqual(backup.settings);
  });

  it.each([
    ['{"api_key":"<secret>","q":{{json texts}}}', '{"api_key":"","q":{{json texts}}}'],
    ['q={{texts}}&api_key=<secret>', 'q={{texts}}&api_key='],
    ['<request><api_key><secret></api_key>{{texts}}</request>', '<request><api_key></api_key>{{texts}}</request>'],
    ['opaque text saved-key {{json texts}}', 'opaque text  {{json texts}}']
  ])("removes credential values while preserving the HTTP template dialect: %s", (template, expected) => {
    const settings = fixture();
    const http = settings.providers.find(p => p.id === "custom-http")!;
    Object.assign(http, { headers: { "X-Signature2": "short", "X-Client": "public-client", "Content-Type": "text/plain" },
      url: "https://service.example/path/v2?mode=translate#endpoint", bodyTemplate: template.replace("<secret>", "template-credential") });
    const backup = legacyBackup(settings);
    const text = serializeSettingsBackup(backup);
    expect(text).not.toMatch(/template-credential|saved-key/);
    expect(backup.settings.providers.find(p => p.id === "custom-http"))
      .toMatchObject({ headers: { "X-Signature2": "", "X-Client": "public-client", "Content-Type": "text/plain" },
        url: "https://service.example/path/v2?mode=translate#endpoint", bodyTemplate: expected });
    expect(() => parseSettingsBackup(text)).not.toThrow();
  });

  it("restores custom addresses, prompts, disabled templates and key references from older keyless backups", () => {
    const settings = fixture();
    const llm = settings.providers.find(p => p.type === "deepseek")!;
    Object.assign(llm, { baseURL: "https://key-user:key-pass:more@example.com/api/private-path", systemPrompt: "Translate carefully with context. saved-key",
      requestTemplate: { enabled: false, headers: '{"Authorization":"Bearer {{apiKey}}", "X-Client":"custom"}', body: '{"context":"{{context}}"}' } });
    const file = legacyBackup(settings);
    expect(serializeSettingsBackup(file)).not.toMatch(/key-pass|saved-key/);
    expect(file.settings.providers.find(p => p.type === "deepseek"))
      .toMatchObject({ baseURL: "https://key-user:@example.com/api/private-path", apiKey: "", systemPrompt: "Translate carefully with context. ",
        requestTemplate: { enabled: false, headers: '{"Authorization":"Bearer {{apiKey}}", "X-Client":"custom"}', body: '{"context":"{{context}}"}' } });
    expect(parseSettingsBackup(serializeSettingsBackup(file)).settings).toEqual(file.settings);
  });

  it("rejects keyless metadata that conceals credentials instead of trusting the flag", () => {
    const file = createSettingsBackup(fixture(), "1.6.1", now, { includeKeys: true });
    file.includesKeys = false;
    expect(() => parseSettingsBackup(serializeSettingsBackup(file))).toThrow("settings.credentials");
  });

  it("opens older keyless backups with custom request settings intact", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    Object.assign(settings.providers.find(p => p.type === "deepseek")!, {
      baseURL: "https://proxy.example/CaseSensitive/v1?mode=batch", systemPrompt: "自定义提示词\n{{targetLang}}",
      requestTemplate: { enabled: true, headers: '{"Authorization":"Bearer {{apiKey}}","X-Client":"custom-client"}',
        body: '{"model":"{{model}}","q":{{json texts}},"context":"{{context}}"}' } });
    Object.assign(settings.providers[0], { serviceMode: "api", api: { endpoint: "https://api.example/Translate", region: "eastasia", folderId: "public-folder", model: "custom-model" } });
    settings.providers.push({ type: "http-template", id: "public-template", label: "配置", method: "POST", url: "https://api.example/Translate?mode=batch#config",
      headers: { "Content-Type": "application/json", "X-Client": "custom-client" }, bodyTemplate: '{"text":{{json texts}},"option":true}', responsePath: "data.translations" });
    const normalized = normalizeSettings(settings);
    const backup = legacyBackup(normalized);
    expect(backup.settings).toEqual(normalized);
    expect(parseSettingsBackup(serializeSettingsBackup(backup)).settings).toEqual(normalized);
  });

  it.each(["Authorization", "Proxy-Authorization", "X-Api-Key", "Ocp-Apim-Subscription-Key", "X-Goog-Api-Key", "X-Signature2"])("keeps the %s header name and non-authentication headers while clearing its secret value", name => {
    const settings = fixture();
    Object.assign(settings.providers.find(p => p.id === "custom-http")!, { headers: { [name]: "private-header", "X-Client": "client", "Content-Type": "application/json" } });
    const file = legacyBackup(settings);
    expect(file.settings.providers.find(p => p.id === "custom-http")).toMatchObject({ headers: { [name]: "", "X-Client": "client", "Content-Type": "application/json" } });
    expect(parseSettingsBackup(serializeSettingsBackup(file)).settings).toEqual(file.settings);
  });

  it("preserves URL spelling and encoded key references while clearing encoded credential values", () => {
    const settings = fixture();
    Object.assign(settings.providers.find(p => p.id === "custom-http")!, {
      url: "https://API.example/Keep%2fCase?%61pi_key=encoded%2Bsecret&token=%7B%7BapiKey%7D%7D&mode=fast#config" });
    const backup = legacyBackup(settings);
    expect(backup.settings.providers.find(p => p.id === "custom-http")).toMatchObject({
      url: "https://API.example/Keep%2fCase?%61pi_key=&token=%7B%7BapiKey%7D%7D&mode=fast#config" });
    expect(parseSettingsBackup(serializeSettingsBackup(backup)).settings).toEqual(backup.settings);
  });

  it("does not corrupt ordinary text when a configured key is only one character", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    Object.assign(settings.providers.find(p => p.type === "deepseek")!, { apiKey: "a", systemPrompt: "Translate a paragraph with a model.",
      requestTemplate: { enabled: true, headers: '{"X-Client":"a-client"}', body: '{"api_key":"a","q":{{json texts}}}' } });
    expect(legacyBackup(settings).settings.providers.find(p => p.type === "deepseek"))
      .toMatchObject({ apiKey: "", systemPrompt: "Translate a paragraph with a model.",
        requestTemplate: { enabled: true, headers: '{"X-Client":"a-client"}', body: '{"api_key":"","q":{{json texts}}}' } });
  });

  it("removes escaped copies of configured credentials without corrupting JSON template syntax", () => {
    const settings = structuredClone(DEFAULT_SETTINGS), secret = 'private"key\\secret';
    Object.assign(settings.providers.find(p => p.type === "deepseek")!, { apiKey: secret,
      requestTemplate: { enabled: true, headers: JSON.stringify({ "X-Custom": secret, "X-Client": "custom" }),
        body: '{"opaque":' + JSON.stringify(secret) + ',"q":{{json texts}}}' } });
    const file = legacyBackup(settings);
    expect(file.settings.providers.find(p => p.type === "deepseek"))
      .toMatchObject({ requestTemplate: { enabled: true, headers: '{"X-Custom":"","X-Client":"custom"}', body: '{"opaque":"","q":{{json texts}}}' } });
    expect(parseSettingsBackup(serializeSettingsBackup(file)).settings).toEqual(file.settings);
  });

  it("clears credentials inside nested URL strings without consuming JSON structure or template references", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    Object.assign(settings.providers.find(p => p.type === "deepseek")!, {
      requestTemplate: { enabled: true, headers: '{}',
        body: '{"url":"https://user:private-password@example.com?api_key=private-key&mode=batch","token":"{{ apiKey }}","q":{{json texts}}}' } });
    const file = legacyBackup(settings);
    expect(file.settings.providers.find(p => p.type === "deepseek")).toMatchObject({ requestTemplate: {
      enabled: true, headers: '{}', body: '{"url":"https://user:@example.com?api_key=&mode=batch","token":"{{ apiKey }}","q":{{json texts}}}' } });
    expect(parseSettingsBackup(serializeSettingsBackup(file)).settings).toEqual(file.settings);
  });

  it.each([null, 0, 5, 1000])("round-trips the PDF page radius %s without losing the unlimited value", radius => {
    const settings = fixture(); settings.pdfTranslationPageRadius = radius;
    const text = serializeSettingsBackup(createSettingsBackup(settings, "1.6.1", now));
    expect(text).toContain(`pdfTranslationPageRadius = ${radius === null ? '"all"' : radius}`);
    expect(parseSettingsBackup(text).settings.pdfTranslationPageRadius).toBe(radius);
  });

  it("exports tables and multiline strings that remain editable with comments", () => {
    const settings = fixture();
    const prompt = '\n中文、引号 """、单引号 \'\'\' 和路径 C:\\Users\\test\r\n{{targetLang}}\n字面量 \\n 和末尾反斜杠\\\n';
    const llm = settings.providers.find(p => p.type === "deepseek")!;
    Object.assign(llm, { systemPrompt: prompt, requestTemplate: { enabled: true,
      headers: '{\n  "X-Private": "\\\"quoted\\\""\n}', body: '{\n  "context": "{{context}}"\n}' } });
    const backup = createSettingsBackup(settings, "1.6.1", now, { includeKeys: true });
    const text = serializeSettingsBackup(backup);
    expect(text).toContain("[[settings.providers]]");
    expect(text).toContain('systemPrompt = """\n');
    expect(text).toContain('[settings.shortcuts]');
    const restored = parseSettingsBackup('# 手工添加的注释\n' + text.replace('targetLang = "zh-CN"', 'targetLang = "ja" # 目标语言'));
    expect(restored.settings.targetLang).toBe("ja");
    expect(restored.settings.providers.find(p => p.type === "deepseek")).toMatchObject({ systemPrompt: prompt });
    expect(restored.settings.providers).toEqual(backup.settings.providers);
  });

  it("accepts only TOML, without autodetecting a different backup format", () => {
    expect(() => parseSettingsBackup('{"kind":"wupage-settings-backup","version":1}')).toThrow("TOML");
  });
});
