import { t } from "./i18n";
export const TARGET_LANGUAGES = [
  { code: "zh-CN", get label() { return t("chinese"); } },
  { code: "zh-TW", get label() { return t("traditionalChinese"); } },
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "es", label: "Español" },
  { code: "ru", label: "Русский" }
];

export const SOURCE_LANGUAGES = [
  { code: "auto", get label() { return t("detectLanguage"); } },
  ...TARGET_LANGUAGES
];

/** Keep a configured language selectable even when it is outside the presets. */
export function renderLanguageOptions(
  select: HTMLSelectElement,
  value: string,
  languages: ReadonlyArray<{ code: string; label: string }>
): void {
  const options = languages.some(entry => entry.code === value)
    ? languages
    : [{ code: value, label: value }, ...languages];
  select.replaceChildren(...options.map(language => {
    const option = select.ownerDocument.createElement("option");
    option.value = language.code;
    option.textContent = language.label;
    return option;
  }));
  select.value = value;
}
