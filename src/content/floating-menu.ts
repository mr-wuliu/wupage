import { t, htmlMessage } from "../shared/i18n";
import { uiIconMarkup } from "../shared/ui-icons";
import { setHtmlContent } from "../shared/html";
import { TRANSLATION_DISPLAY_MODES } from "../shared/display-modes";
import { SOURCE_LANGUAGES, TARGET_LANGUAGES } from "../shared/languages";

export function createFloatingMenuElement(currentSite: string | undefined): HTMLElement {
  const menu = document.createElement("div");
  menu.id = "wupage-floating-menu";
  menu.lang = t("interfaceLanguage");
  menu.hidden = true;
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", t("wupageTranslation"));
  // NVIDIA's driver search reads the ID of every select in the document, including hidden ones.
  setHtmlContent(menu, `
    <div class="wupage-menu-top">
    <div class="wupage-menu-header">
      <strong>WuPage</strong>
      <button type="button" data-action="more" class="wupage-more-button" aria-expanded="false" hidden><span>${htmlMessage("moreFeatures")}</span>${uiIconMarkup("arrow-down-03")}</button>
      <button type="button" data-action="settings" aria-label="${htmlMessage("openSettings")}" title="${htmlMessage("openSettings")}">
        ${uiIconMarkup("settings")}
      </button>
    </div>
    <div class="wupage-menu-section">
      <div class="wupage-language-pair">
        <label class="wupage-language-select">
          <span class="wupage-visually-hidden">${htmlMessage("sourceLanguage")}</span>
          <select id="wupage-floating-source-lang" data-role="source-lang">
            ${SOURCE_LANGUAGES.map((language) =>
              `<option value="${language.code}">${language.label}</option>`
            ).join("")}
          </select>
          <span class="wupage-language-value" data-role="source-lang-value" aria-hidden="true">${htmlMessage("detectLanguage")}</span>
          <span class="wupage-language-chevron" aria-hidden="true">${uiIconMarkup("arrow-down-03")}</span>
        </label>
        <span class="wupage-language-direction" aria-hidden="true">${uiIconMarkup("arrow-right")}</span>
        <label class="wupage-language-select">
          <span class="wupage-visually-hidden">${htmlMessage("targetLanguage")}</span>
          <select id="wupage-floating-target-lang" data-role="target-lang">
            ${TARGET_LANGUAGES.map((language) =>
              `<option value="${language.code}">${language.label}</option>`
            ).join("")}
          </select>
          <span class="wupage-language-value" data-role="target-lang-value" aria-hidden="true">${htmlMessage("chinese")}</span>
          <span class="wupage-language-chevron" aria-hidden="true">${uiIconMarkup("arrow-down-03")}</span>
        </label>
        <div class="wupage-language-automatic">
          <button type="button" data-action="auto-translation" class="wupage-feature-button wupage-language-auto" aria-label="${htmlMessage("automaticTranslation")}" aria-pressed="false" title="${htmlMessage("translateAutomaticallyUsingSiteOrPageLanguageRules")}">${htmlMessage("auto")}</button>
          <button type="button" data-action="add-auto-site" class="wupage-language-add-site" hidden disabled aria-label="${htmlMessage("addThisSiteToAutomaticTranslation")}" title="${htmlMessage("addThisSiteToAutomaticTranslation")}">${uiIconMarkup("plus")}</button>
        </div>
      </div>
    </div>
    <label class="wupage-menu-field wupage-provider-field">
      <span class="wupage-field-label">${htmlMessage("translationService")}</span>
      <span class="wupage-provider-select">
        <select id="wupage-floating-provider" data-role="provider" aria-label="${htmlMessage("translationService")}" hidden></select>
      </span>
    </label>
    </div>
    <label class="wupage-menu-field wupage-display-mode-row" data-touch-extra>
      <span class="wupage-field-label" id="wupage-display-mode-label">${htmlMessage("displayMode")}</span>
      <select id="wupage-floating-display-mode" data-role="display-mode" aria-labelledby="wupage-display-mode-label">
        ${TRANSLATION_DISPLAY_MODES.map((mode) =>
          `<option value="${mode.value}">${mode.label}</option>`
        ).join("")}
      </select>
    </label>
    <div class="wupage-feature-buttons" role="group" aria-label="${htmlMessage("translationFeatures")}">
      <button type="button" data-action="context-menu-translation" data-touch-extra class="wupage-feature-button" aria-pressed="false" title="${htmlMessage("rightClickAPageToTranslateItOr")}">
        <span>${htmlMessage("contextMenu")}</span>
        <span class="wupage-feature-indicator" aria-hidden="true"></span>
      </button>
      <div class="wupage-floating-feature" data-touch-extra>
        <button type="button" data-action="close" class="wupage-feature-button" aria-pressed="true" title="${htmlMessage("hideTheFloatingButtonTurnItOnAgain")}">
          <span>${htmlMessage("floatingButton")}</span>
        </button>
        <span id="wupage-floating-visibility" title="${htmlMessage("hideFloatingBall")}">
          ${uiIconMarkup("arrow-down-03")}
          <select id="wupage-floating-visibility-select" data-role="floating-visibility" aria-label="${htmlMessage("hideFloatingBall")}">
            <option value="" selected disabled hidden>${htmlMessage("hideFloatingBall")}</option>
            <option value="page">${htmlMessage("hideFloatingBallUntilReload")}</option>
            ${currentSite ? `<option value="site">${htmlMessage("alwaysHideFloatingBallOn", currentSite)}</option>` : ""}
          </select>
        </span>
      </div>
      <button type="button" data-action="selection-translation" class="wupage-feature-button" title="${htmlMessage("showADictionaryOrTranslationShortcutWhenText")}">
        <span>${htmlMessage("selectionTranslation")}</span><span class="wupage-feature-indicator" aria-hidden="true"></span>
      </button>
      <div class="image-feature" data-loading aria-busy="true">
        <div class="image-feature-row">
          <button type="button" data-action="image-translation" class="wupage-feature-button" disabled title="${htmlMessage("useTheButtonBesideAnImageToOverlay")}" aria-describedby="wupage-ocr-description wupage-ocr-status"><span>${htmlMessage("imageTranslation")}</span><span class="wupage-feature-indicator" aria-hidden="true"></span></button>
          <div class="ocr-help-slot"></div>
          <button type="button" class="ocr-model-action" data-role="ocr-action" aria-label="${htmlMessage("installOcrModels")}" disabled></button>
        </div>
        <p id="wupage-ocr-description" class="ocr-description"></p>
        <progress data-role="ocr-progress" class="ocr-model-progress" aria-label="${htmlMessage("ocrModelDownloadProgress")}" hidden></progress>
        <p id="wupage-ocr-status" class="ocr-model-status" role="status"></p>
      </div>
    </div>
    <div class="wupage-translation-actions">
      <button type="button" data-action="page-toggle">${htmlMessage("translatePage")}</button>
      <button type="button" data-action="paragraph-mode" class="wupage-feature-button" aria-pressed="false" aria-describedby="wupage-paragraph-mode-hint">
        <span>${htmlMessage("paragraphTranslation")}</span><span class="wupage-feature-indicator" aria-hidden="true"></span>
      </button>
    </div>
    <p id="wupage-paragraph-mode-hint" class="wupage-menu-hint" hidden>${htmlMessage("onAnyPageHoldCtrlAndClickA")}</p>
    <div class="wupage-translation-feedback">
      <p data-role="translation-status" data-idle role="status" aria-live="polite" aria-atomic="true">${htmlMessage("clickTheFloatingButtonToTranslateThePage")}</p>
      <button type="button" data-action="retranslate" hidden>${htmlMessage("translateAgain")}</button>
      <button type="button" data-action="doubao-settings" hidden>${htmlMessage("doubaoSignInAndConnectionCheck")}</button>
    </div>
  `);
  return menu;
}
