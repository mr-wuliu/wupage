import translationCss from "../../src/content/translation.css?raw";
import emphasisCss from "../../src/shared/translation-emphasis.css?raw";

/** jsdom does not apply the browser's manifest content styles. */
export function loadTranslationStyles(): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = `${translationCss}\n${emphasisCss}`;
  document.head.append(style);
  return style;
}
