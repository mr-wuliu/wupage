// @vitest-environment jsdom
import { expect, it } from "vitest";
import { createCustomProvider, readProviderFromForm } from "../src/options/provider-draft";
import { renderProviderFields } from "../src/options/provider-fields";
import { renderLanguageOptions, TARGET_LANGUAGES } from "../src/shared/languages";

it("round-trips independent HTTP provider drafts with quoted labels and JSON fields", () => {
  const label = `User's <service> & "name"`;
  const draft = createCustomProvider(label, "http", "", 3);
  const form = document.createElement("div");
  form.innerHTML = renderProviderFields(draft);
  expect(form.querySelector("service")).toBeNull();
  expect(readProviderFromForm(form, draft)).toEqual(draft);
  const headers = form.querySelector<HTMLTextAreaElement>('[data-field="headers"]')!;
  headers.value = '{"X-Test":"value"}';
  expect(readProviderFromForm(form, draft)).toMatchObject({ label, headers: { "X-Test": "value" } });
  expect(draft).toMatchObject({ headers: { "Content-Type": "application/json" } });
  headers.value = '{"X-Test":false}';
  expect(() => readProviderFromForm(form, draft)).toThrow();
});

it("keeps a custom language as literal text and removes it when switching back to presets", () => {
  const select = document.createElement("select");
  const value = 'other</option><option value="unexpected">';
  renderLanguageOptions(select, value, TARGET_LANGUAGES);
  expect(select.value).toBe(value);
  expect(select.options[0].textContent).toBe(value);
  expect(select.options).toHaveLength(TARGET_LANGUAGES.length + 1);
  renderLanguageOptions(select, "en", TARGET_LANGUAGES);
  expect(select.options).toHaveLength(TARGET_LANGUAGES.length);
  expect(select.selectedOptions[0].textContent).toBe("English");
});
