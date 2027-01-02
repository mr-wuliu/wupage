import { htmlMessage, t } from "../shared/i18n";
import { textNodeAtPoint } from "./text-flow";
import { uiIconMarkup } from "../shared/ui-icons";
import { setHtmlContent } from "../shared/html";
import type { ExtensionSettings, RuntimeRequest, TranslationDisplayMode } from "../shared/types";
import { sendRuntimeRequest } from "./runtime";
import { refreshPageContextState } from "./page-context";
import { localProviderNotice, renderLocalModelNotice } from "../local/notice";
import { enhanceProviderSelect } from "../shared/provider-picker";
import {
  addAutoTranslationWebsite, currentWebsitePattern, excludeAutoTranslationWebsite, hasAutoTranslationRules,
  hasAutoTranslationWebsite, normalizeAutoTranslation, setAutoTranslationEnabled
} from "../shared/auto-translation";
import { normalizeSelectionTranslation } from "../shared/dictionary";
import { setImageTranslationToggle, setupOcrControl } from "../shared/ocr-control-core";
import { doubaoProviderNotice, isDoubaoProviderUnavailable, syncDoubaoTargetControls } from "../shared/doubao-ui";
import { ProviderError } from "../shared/errors";
import { findTranslatableParagraph, hasPageTranslations } from "./dom";
import {
  hidePageTranslation, getPageTranslationState, loadPageTranslationSettings, setPageTranslationDisplayMode,
  startPageTranslation, subscribePageTranslationState
} from "./page-translation";
import { SETTINGS_KEY } from "../shared/defaults";
import { translateParagraph } from "./paragraph-translation";
import { matchesLocalShortcut, matchesParagraphClick, normalizeLocalShortcuts, paragraphClickHint } from "../shared/local-shortcuts";
import { normalizeShortcutEnabled } from "../shared/shortcuts";
import { createSettingsSnapshot } from "../shared/settings-snapshot";
import { observeParagraphMode } from "../shared/paragraph-mode";
import { hasTouchInput, TOUCH_INPUT_QUERY } from "../shared/touch";
import { startTouchParagraph } from "./touch-paragraph";
import { showTouchHint } from "./touch-hint";
import { normalizeAppearance } from "../shared/appearance";
import { hasXFullscreenControl, isXVideoHost } from "../video/x-player";
import { setupQuickTranslate, type QuickTranslateController } from "../shared/quick-translate";
import {
  FLOATING_HITBOX_ID, POSITION_KEY, positionMenu, restorePosition, applyFloatingPosition, keepPositionInViewport,
  getFloatingSize, settlePosition, setButtonPosition, clamp, isFloatingPosition
} from "./floating-position";
import { createFloatingMenuElement } from "./floating-menu";

export { openDebugPanel } from "./debug-panel";

const FLOATING_ID = "wupage-floating-ball";
// Transient extension state must not change page-owned attributes such as class.
const ACTIVE_ATTRIBUTE = "data-wupage-paragraph-active";
const HIGHLIGHT_ID = "wupage-paragraph-highlight";
const MENU_OPEN_DELAY = 500;
const MENU_CLOSE_DELAY = 240;
const DRAG_THRESHOLD = 4;
const TOUCH_DRAG_THRESHOLD = 8;
let activeParagraph: Element | null = null;
let translating = false;
let dragging = false;
let movedDuringDrag = false;
let dragOffsetX = 0;
let dragOffsetY = 0;
let dragStartX = 0;
let dragStartY = 0;
let menuOpenTimer: number | undefined;
let menuCloseTimer: number | undefined;
let longPressTimer: number | undefined;
let activePointerId: number | undefined;
let longPressTriggered = false;
let touchInteraction = false;
let pageActionPending = false;
let followingPageResult = false;
let pageActionVersion = 0;
let menuError: string | null = null;
let menuErrorCode: string | undefined;
let menuRetryAt: number | undefined;
let retryStatusTimer: ReturnType<typeof setTimeout> | undefined;
let settingsSave: Promise<void> = Promise.resolve();
let menuOcr: ReturnType<typeof setupOcrControl> | undefined;
let menuQuickTranslate: QuickTranslateController | undefined;
let menuQuickTranslateSection: HTMLElement | undefined;
let unsubscribeTranslationState: (() => void) | undefined;
let paragraphMode = false;
let paragraphHighlightEnabled = true;
let paragraphModeRevision = 0;
let unsubscribeParagraphMode: (() => void) | undefined;
let floatingBallEnabled = true;
let hiddenOnPage = false;
let excludedOnSite = false;
let xPlayerFullscreen = false;
let currentSite: string | undefined;
let shortcutEnabled = normalizeShortcutEnabled(undefined);
let localShortcuts = normalizeLocalShortcuts(undefined);
let settingsSnapshot = createSettingsSnapshot(readSettings);

export function initFloatingBall(): void {
  if (document.getElementById(FLOATING_ID)) return;
  hiddenOnPage = excludedOnSite = xPlayerFullscreen = false;
  currentSite = currentWebsitePattern(window.location.href);
  cancelMenuOpen();
  cancelMenuClose();
  cancelLongPress();
  activePointerId = undefined;
  dragging = movedDuringDrag = longPressTriggered = touchInteraction = false;
  menuError = null;
  menuErrorCode = undefined;
  menuRetryAt = undefined;
  clearTimeout(retryStatusTimer);
  settingsSave = Promise.resolve();
  settingsSnapshot = createSettingsSnapshot(readSettings);
  menuOcr?.dispose();
  menuOcr = undefined;
  disposeQuickTranslate();

  const hitbox = document.createElement("div");
  hitbox.id = FLOATING_HITBOX_ID;
  hitbox.lang = t("interfaceLanguage");
  const button = document.createElement("button");
  button.id = FLOATING_ID;
  button.type = "button";
  button.title = floatingBallTitle(t("translatePage"));
  button.setAttribute("aria-label", t("translatePage"));
  button.setAttribute("aria-controls", "wupage-floating-menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-haspopup", "dialog");
  const label = document.createElement("span");
  label.className = "wupage-floating-label";
  label.textContent = t("translateBadge");
  button.append(label);
  button.addEventListener("selectstart", event => event.preventDefault());
  button.addEventListener("click", (event) => {
    cancelMenuOpen();
    cancelLongPress();
    if (movedDuringDrag) {
      event.preventDefault();
      movedDuringDrag = false;
      return;
    }
    void togglePageTranslationFromFloating();
  });
  button.addEventListener("pointerdown", startDrag);
  button.addEventListener("contextmenu", (event) => {
    if ("pointerType" in event && event.pointerType === "mouse") return;
    if (touchInteraction) event.preventDefault();
  });
  button.addEventListener("focus", () => {
    if (shortcutEnabled["floating-controls"] && button.matches(":focus-visible")) openMenu();
  });
  button.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const activate = shortcutEnabled["floating-controls"] && matchesLocalShortcut(event, localShortcuts["floating-activate"]);
    const menu = shortcutEnabled["floating-controls"] && matchesLocalShortcut(event, localShortcuts["floating-menu"]);
    // Suppress native button activation after changing or disabling its keyboard binding.
    if (["Enter", " ", "ArrowDown"].includes(event.key) || activate || menu) event.preventDefault();
    if (event.repeat) return;
    if (activate) { event.stopPropagation(); void togglePageTranslationFromFloating(); }
    else if (menu) {
      event.stopPropagation(); openMenu();
      document.querySelector<HTMLSelectElement>("#wupage-floating-menu select")?.focus();
    }
  });
  hitbox.addEventListener("pointerenter", (event) => {
    touchInteraction = event.pointerType === "touch";
    if (touchInteraction) cancelMenuClose();
    else scheduleMenuOpen();
  });
  hitbox.addEventListener("pointerleave", scheduleMenuClose);
  hitbox.addEventListener("focusout", scheduleMenuClose);

  hitbox.append(button);
  document.documentElement.append(hitbox);
  createHighlight();
  createMenu();
  unsubscribeTranslationState?.();
  unsubscribeTranslationState = subscribePageTranslationState(refreshTranslationState);
  refreshTranslationState();
  hitbox.hidden = true;
  void initializeFloatingBall(button);
  unsubscribeParagraphMode?.();
  unsubscribeParagraphMode = observeParagraphMode(enabled => {
    if (paragraphMode !== enabled || document.documentElement.classList.contains("wupage-paragraph-mode") !== enabled) {
      void setParagraphMode(enabled, false);
    }
  });
  subscribeToPositionChanges(button);
  document.addEventListener("mousemove", handleParagraphPreview, { passive: true });
  document.addEventListener("click", handleDocumentClick, true);
  const fitButton = () => { if (!dragging) keepPositionInViewport(button); };
  window.addEventListener("resize", fitButton);
  const ballSize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fitButton);
  ballSize?.observe(button);
  const positionVisibleMenu = () => {
    const menu = document.getElementById("wupage-floating-menu");
    if (menu && !menu.hidden) positionMenu(menu, button);
  };
  window.visualViewport?.addEventListener("resize", positionVisibleMenu);
  window.visualViewport?.addEventListener("scroll", positionVisibleMenu);
  window.addEventListener("scroll", updateHighlight, { passive: true });
  document.addEventListener("fullscreenchange", applyFloatingBallVisibility);
  let xFullscreenFrame: number | undefined;
  const updateXFullscreen = () => {
    const fullscreen = hasXFullscreenControl(document);
    if (fullscreen === xPlayerFullscreen) return;
    xPlayerFullscreen = fullscreen;
    applyFloatingBallVisibility();
  };
  const xFullscreenObserver = isXVideoHost() ? new MutationObserver(() => {
    if (xFullscreenFrame !== undefined) return;
    xFullscreenFrame = window.requestAnimationFrame(() => {
      xFullscreenFrame = undefined;
      updateXFullscreen();
    });
  }) : undefined;
  if (xFullscreenObserver) {
    updateXFullscreen();
    xFullscreenObserver.observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, attributeFilter: ["data-testid", "hidden", "class", "style"]
    });
  }
  document.addEventListener("click", closeMenuOnOutsideClick, true);
  document.addEventListener("keydown", (event) => {
    if (!shortcutEnabled["dismiss-overlays"] || !matchesLocalShortcut(event, localShortcuts["dismiss-overlays"])) return;
    cancelMenuOpen();
    cancelLongPress();
    const menu = document.getElementById("wupage-floating-menu");
    if (!menu || menu.hidden) return;
    event.preventDefault();
    if (menu.contains(document.activeElement)) button.focus({ preventScroll: true });
    setMenuOpen(menu, false);
  });
  window.addEventListener("pagehide", (event) => {
    cancelLongPress();
    cancelMenuOpen();
    cancelMenuClose();
    window.visualViewport?.removeEventListener("resize", positionVisibleMenu);
    window.visualViewport?.removeEventListener("scroll", positionVisibleMenu);
    if (!event.persisted) {
      window.removeEventListener("resize", fitButton);
      ballSize?.disconnect();
      xFullscreenObserver?.disconnect();
      if (xFullscreenFrame !== undefined) window.cancelAnimationFrame(xFullscreenFrame);
    }
  });
}

async function initializeFloatingBall(button: HTMLElement): Promise<void> {
  await Promise.allSettled([
    restorePosition(button),
    syncFloatingBallFromSettings()
  ]);
  const hitbox = document.getElementById(FLOATING_HITBOX_ID);
  if (!hitbox) return;
  hitbox.dataset.positionReady = "true";
  applyFloatingBallVisibility();
  if (hasTouchInput()) void showTouchHint(button);
}

function subscribeToPositionChanges(button: HTMLElement): void {
  if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    const settings = changes[SETTINGS_KEY]?.newValue as ExtensionSettings | undefined;
    if (settings) {
      settingsSnapshot.receive(settings);
      localShortcuts = normalizeLocalShortcuts(settings.localShortcuts);
      shortcutEnabled = normalizeShortcutEnabled(settings.shortcutEnabled, settings.shortcuts, localShortcuts);
      syncParagraphHighlight(settings);
      if (!shortcutEnabled["paragraph-click"]) setActiveParagraph(null);
      applyMenuSettings(document.getElementById("wupage-floating-menu"), settings);
    }
    if (dragging) return;
    const position = changes[POSITION_KEY]?.newValue;
    if (isFloatingPosition(position)) applyFloatingPosition(button, position);
  });
}

function handleParagraphPreview(event: MouseEvent): void {
  if (!paragraphMode || !shortcutEnabled["paragraph-click"]) return;
  const target = event.composedPath().find(node => node instanceof Element) as Element | undefined;
  if (!target || target.closest(`#${FLOATING_ID}, #${FLOATING_HITBOX_ID}, #wupage-floating-menu`)) {
    return;
  }

  const paragraph = findTranslatableParagraph(target, textNodeAtPoint(document, event.clientX, event.clientY) ?? undefined);
  if (paragraph === activeParagraph) return;

  setActiveParagraph(paragraph);
}

async function translateActiveParagraph(): Promise<void> {
  if (!activeParagraph || translating) return;
  translating = true;
  const button = document.getElementById(FLOATING_ID);
  button?.classList.add("wupage-is-loading");

  try {
    const target = activeParagraph;
    await translateParagraph(target);
    setActiveParagraph(target);
  } finally {
    translating = false;
    refreshTranslationState();
  }
}

function handleDocumentClick(event: MouseEvent): void {
  if (!paragraphMode || !shortcutEnabled["paragraph-click"] || !matchesParagraphClick(event, localShortcuts["paragraph-click"])) return;
  const target = event.composedPath().find(node => node instanceof Element) as Element | undefined;
  if (!target || target.closest(`#${FLOATING_ID}, #${FLOATING_HITBOX_ID}, #wupage-floating-menu`)) return;

  const paragraph = findTranslatableParagraph(target, textNodeAtPoint(document, event.clientX, event.clientY) ?? undefined);
  if (!paragraph) return;
  event.preventDefault();
  event.stopPropagation();
  setActiveParagraph(paragraph);
  void translateActiveParagraph().catch(showMenuError);
}

function startDrag(event: PointerEvent): void {
  if ((event.button !== 0 && event.button !== undefined) || event.isPrimary === false
    || activePointerId !== undefined) return;
  const button = event.currentTarget as HTMLElement;
  activePointerId = event.pointerId;
  touchInteraction = event.pointerType === "touch";
  if (touchInteraction) void showTouchHint(button);
  longPressTriggered = false;
  dragging = true;
  movedDuringDrag = false;
  const rect = button.getBoundingClientRect();
  dragOffsetX = event.clientX - rect.left;
  dragOffsetY = event.clientY - rect.top;
  dragStartX = event.clientX;
  dragStartY = event.clientY;
  const menu = document.getElementById("wupage-floating-menu");
  if (menu) setMenuOpen(menu, false);
  button.setPointerCapture(event.pointerId);
  button.addEventListener("pointermove", drag);
  button.addEventListener("pointerup", stopDrag);
  button.addEventListener("pointercancel", stopDrag);
  button.addEventListener("lostpointercapture", stopDrag);
  if (touchInteraction) {
    longPressTimer = window.setTimeout(() => {
      longPressTimer = undefined;
      if (!dragging || movedDuringDrag) return;
      longPressTriggered = true;
      dragging = false;
      openMenu();
    }, MENU_OPEN_DELAY);
  }
}

function drag(event: PointerEvent): void {
  if (!dragging || event.pointerId !== activePointerId) return;
  const button = event.currentTarget as HTMLElement;
  const threshold = touchInteraction ? TOUCH_DRAG_THRESHOLD : DRAG_THRESHOLD;
  if (!movedDuringDrag && Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY) < threshold) return;
  cancelLongPress();
  movedDuringDrag = true;
  button.classList.add("is-dragging");
  delete button.dataset.edge;
  const size = getFloatingSize(button);
  const nextLeft = clamp(event.clientX - dragOffsetX, 0, window.innerWidth - size);
  const nextTop = clamp(event.clientY - dragOffsetY, 0, window.innerHeight - size);
  setButtonPosition(button, nextLeft, nextTop);
}

function stopDrag(event: PointerEvent): void {
  if (event.pointerId !== activePointerId) return;
  activePointerId = undefined;
  cancelLongPress();
  const button = event.currentTarget as HTMLElement;
  dragging = false;
  button.classList.remove("is-dragging");
  button.removeEventListener("pointermove", drag);
  button.removeEventListener("pointerup", stopDrag);
  button.removeEventListener("pointercancel", stopDrag);
  button.removeEventListener("lostpointercapture", stopDrag);
  if (button.hasPointerCapture?.(event.pointerId)) button.releasePointerCapture(event.pointerId);
  if (movedDuringDrag) settlePosition(button);
  // Consume the click synthesized on release after dragging, cancellation or a long press.
  if (longPressTriggered || event.type !== "pointerup") movedDuringDrag = true;
  longPressTriggered = false;
}

function cancelLongPress(): void {
  window.clearTimeout(longPressTimer);
  longPressTimer = undefined;
}

function createMenu(): void {
  if (document.getElementById("wupage-floating-menu")) return;
  const menu = createFloatingMenuElement(currentSite);
  const pointerMedia = window.matchMedia?.(TOUCH_INPUT_QUERY);
  const updateTouchControls = () => { touchInteraction = hasTouchInput(); syncTouchMenu(menu); };
  updateTouchControls();
  pointerMedia?.addEventListener("change", updateTouchControls);
  window.addEventListener("pagehide", () => pointerMedia?.removeEventListener("change", updateTouchControls), { once: true });
  menu.addEventListener("pointerenter", (event) => {
    touchInteraction = event.pointerType === "touch";
    cancelMenuClose();
  });
  menu.addEventListener("pointerdown", (event) => {
    touchInteraction = event.pointerType === "touch";
  });
  menu.addEventListener("pointerleave", scheduleMenuClose);
  menu.addEventListener("wupage-provider-close", scheduleMenuClose);
  menu.addEventListener("focusin", cancelMenuClose);
  menu.addEventListener("focusout", scheduleMenuClose);
  menu.addEventListener("change", (event) => {
    const target = event.target instanceof HTMLSelectElement ? event.target : null;
    if (!target) return;
    if (target.dataset.role === "source-lang" || target.dataset.role === "target-lang") {
      syncSelectValue(target);
      void updateLanguages(menu).catch(showMenuError);
    }
    if (target.dataset.role === "provider") {
      void updateFloatingSettings(menu, { activeProviderId: target.value }).catch(showMenuError);
    }
    if (target.dataset.role === "display-mode") void updateDisplayMode(menu, target).catch(showMenuError);
    if (target.dataset.role === "floating-visibility") {
      const scope = target.value;
      target.value = "";
      if (scope === "page") {
        hiddenOnPage = true;
        applyFloatingBallVisibility();
      } else if (scope === "site" && currentSite) {
        const site = currentSite;
        void updateFloatingSettings(menu, settings => ({
          floatingBallExcludedSites: [...new Set([...(settings.floatingBallExcludedSites ?? []), site])]
        })).catch(showMenuError);
      }
    }
  });
  menu.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    if (!target || target.disabled) return;
    const action = target.dataset.action;
    if (!action) return;
    event.preventDefault();
    if (action === "more") {
      const expanded = menu.toggleAttribute("data-more-open");
      target.setAttribute("aria-expanded", String(expanded));
      target.querySelector("span")!.textContent = expanded ? t("showLess") : t("moreFeatures");
      const ball = document.getElementById(FLOATING_ID);
      if (ball) positionMenu(menu, ball);
      return;
    }
    if (action === "settings" || action === "doubao-settings") {
      void sendRuntimeRequest({ type: "OPEN_OPTIONS_PAGE" }).catch(showMenuError);
      return;
    }
    if (action === "close") {
      void setFloatingBallEnabled(false).catch(showMenuError);
      return;
    }
    if (action === "context-menu-translation") void toggleContextMenuTranslation(menu).catch(showMenuError);
    if (action === "auto-translation") void toggleAutoTranslation(menu).catch(showMenuError);
    if (action === "add-auto-site") void toggleCurrentAutoTranslationSite(menu).catch(showMenuError);
    if (action === "selection-translation") void toggleReadingFeature(menu, "selection").catch(showMenuError);
    if (action === "image-translation") void toggleReadingFeature(menu, "image").catch(showMenuError);
    if (action === "page-toggle") void togglePageTranslationFromFloating();
    if (action === "paragraph-mode") void toggleMenuParagraphMode(menu, target).catch(showMenuError);
    if (action === "retranslate") void togglePageTranslationFromFloating(true);
  });
  document.documentElement.append(menu);
  const menuSize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
    const ball = document.getElementById(FLOATING_ID);
    if (!menu.hidden && ball) positionMenu(menu, ball, true);
  });
  menuSize?.observe(menu);
  window.addEventListener("pagehide", () => menuSize?.disconnect(), { once: true });
}

function createHighlight(): void {
  if (document.getElementById(HIGHLIGHT_ID)) return;
  const highlight = document.createElement("div");
  highlight.id = HIGHLIGHT_ID;
  highlight.hidden = true;
  document.documentElement.append(highlight);
}

function setActiveParagraph(paragraph: Element | null): void {
  activeParagraph?.removeAttribute(ACTIVE_ATTRIBUTE);
  activeParagraph = paragraph;
  if (paragraphHighlightEnabled) activeParagraph?.setAttribute(ACTIVE_ATTRIBUTE, "true");
  updateHighlight();
}

function syncParagraphHighlight(settings: ExtensionSettings): void {
  paragraphHighlightEnabled = normalizeAppearance(settings.appearance).paragraphHighlightEnabled;
  setActiveParagraph(activeParagraph);
}

function updateHighlight(): void {
  if (!paragraphHighlightEnabled) {
    document.getElementById(HIGHLIGHT_ID)?.remove();
    return;
  }
  createHighlight();
  const highlight = document.getElementById(HIGHLIGHT_ID);
  if (!highlight) return;

  if (!paragraphMode || !activeParagraph || !document.documentElement.contains(activeParagraph)) {
    highlight.hidden = true;
    return;
  }

  const rect = activeParagraph.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    highlight.hidden = true;
    return;
  }

  highlight.hidden = false;
  highlight.style.left = `${Math.max(0, rect.left - 4)}px`;
  highlight.style.top = `${Math.max(0, rect.top - 4)}px`;
  highlight.style.width = `${rect.width + 8}px`;
  highlight.style.height = `${rect.height + 8}px`;
}

function openMenu(): void {
  cancelMenuOpen();
  cancelMenuClose();
  if (dragging || !canShowFloatingBall()) return;
  const menu = document.getElementById("wupage-floating-menu");
  const button = document.getElementById(FLOATING_ID);
  if (!menu || !button) return;
  setMenuOpen(menu, true);
  positionMenu(menu, button);
  void settingsSave.then(() => updateMenuState(menu)).catch(showMenuError);
}

function scheduleMenuOpen(): void {
  cancelMenuClose();
  cancelMenuOpen();
  const menu = document.getElementById("wupage-floating-menu");
  if (dragging || !canShowFloatingBall() || !menu || !menu.hidden) return;
  menuOpenTimer = window.setTimeout(() => {
    menuOpenTimer = undefined;
    openMenu();
  }, MENU_OPEN_DELAY);
}

function cancelMenuOpen(): void {
  if (menuOpenTimer !== undefined) window.clearTimeout(menuOpenTimer);
  menuOpenTimer = undefined;
}

function cancelMenuClose(): void {
  if (menuCloseTimer !== undefined) window.clearTimeout(menuCloseTimer);
  menuCloseTimer = undefined;
}

function scheduleMenuClose(): void {
  cancelMenuOpen();
  cancelMenuClose();
  if (touchInteraction) return;
  menuCloseTimer = window.setTimeout(() => {
    menuCloseTimer = undefined;
    const menu = document.getElementById("wupage-floating-menu");
    if (menu?.matches(":hover")) return;
    // Keep native language/provider pickers and keyboard navigation usable.
    if (menu?.contains(document.activeElement) &&
      (document.activeElement instanceof HTMLSelectElement || document.activeElement?.matches(":focus-visible"))) return;
    if (menu) setMenuOpen(menu, false);
  }, MENU_CLOSE_DELAY);
}

function closeMenuOnOutsideClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest(`#${FLOATING_ID}, #${FLOATING_HITBOX_ID}, #wupage-floating-menu`)) return;
  const menu = document.getElementById("wupage-floating-menu");
  if (menu) setMenuOpen(menu, false);
}

async function updateMenuState(menu: HTMLElement): Promise<void> {
  syncParagraphModeButton(menu);
  refreshTranslationState();

  const settings = await getSettings();
  applyMenuSettings(menu, settings);
}

function applyMenuSettings(menu: HTMLElement | null, settings: ExtensionSettings): void {
  floatingBallEnabled = settings.floatingBallEnabled;
  excludedOnSite = currentSite !== undefined && settings.floatingBallExcludedSites?.includes(currentSite) === true;
  applyFloatingBallVisibility();
  if (!menu) return;
  const automatic = menu.querySelector<HTMLButtonElement>("[data-action='auto-translation']");
  if (automatic) {
    automatic.setAttribute("aria-pressed", String(settings.autoTranslation?.enabled === true));
    automatic.title = settings.autoTranslation?.nonTargetLanguage ? t("translatePagesInOtherLanguagesAutomaticallyLimitSites") : t("translateAutomaticallyUsingConfiguredSiteRules");
  }
  menu.toggleAttribute("data-auto-needs-rule", !!settings.autoTranslation?.enabled && !hasAutoTranslationRules(settings.autoTranslation));
  menu.dataset.doubaoProvider = String(settings.providers.find((provider) => provider.id === settings.activeProviderId)?.type === "doubao-web");
  updateAutoTranslationSiteButton(menu, settings.autoTranslation);
  const contextMenu = menu.querySelector<HTMLButtonElement>("[data-action='context-menu-translation']");
  if (contextMenu) contextMenu.setAttribute("aria-pressed", String(settings.contextMenuTranslationEnabled === true));
  menu.querySelector("[data-action='selection-translation']")?.setAttribute("aria-pressed", String(normalizeSelectionTranslation(settings.selectionTranslation).enabled));
  const imageToggle = menu.querySelector<HTMLButtonElement>("[data-action='image-translation']");
  if (imageToggle) setImageTranslationToggle(imageToggle, settings.imageTranslationEnabled === true);
  void menuOcr?.refresh();
  menu.querySelector("[data-action='close']")?.setAttribute("aria-pressed", String(settings.floatingBallEnabled));
  let localNotice = menu.querySelector<HTMLElement>("[data-role='local-notice']");
  const noticeText = localProviderNotice(settings) ?? doubaoProviderNotice(settings);
  if (!localNotice && noticeText) {
    localNotice = document.createElement("p");
    localNotice.dataset.role = "local-notice";
    localNotice.setAttribute("role", "status");
    localNotice.className = "wupage-provider-notice";
    menu.querySelector("[data-role='provider']")?.closest("label")?.after(localNotice);
  }
  if (localNotice) {
    localNotice.textContent = noticeText ?? ""; localNotice.hidden = !noticeText;
    renderLocalModelNotice(localNotice, settings, sendRuntimeRequest,
      () => { void sendRuntimeRequest({ type: "OPEN_OPTIONS_PAGE" }).catch(showMenuError); }, () => !menu.hidden);
  }
  const sourceLangSelect = menu.querySelector<HTMLSelectElement>("[data-role='source-lang']");
  if (sourceLangSelect) {
    ensureLanguageOption(sourceLangSelect, settings.sourceLang);
    sourceLangSelect.value = settings.sourceLang;
    syncSelectValue(sourceLangSelect);
  }
  const targetLangSelect = menu.querySelector<HTMLSelectElement>("[data-role='target-lang']");
  if (targetLangSelect) {
    ensureLanguageOption(targetLangSelect, settings.targetLang);
    targetLangSelect.value = settings.targetLang;
    syncSelectValue(targetLangSelect);
  }
  if (targetLangSelect) syncDoubaoTargetControls(settings, targetLangSelect);
  const providerSelect = menu.querySelector<HTMLSelectElement>("[data-role='provider']");
  if (providerSelect) {
    const providers = settings.providers.filter((provider) => provider.enabled !== false);
    const signature = JSON.stringify(providers.map(({ id, label }) => [id, label]));
    if (providerSelect.dataset.options !== signature) {
      providerSelect.replaceChildren(...providers.map((provider) => new Option(provider.label, provider.id)));
      providerSelect.dataset.options = signature;
    }
    if (!providers.some((provider) => provider.id === settings.activeProviderId)) {
      const unavailable = new Option(t("currentServiceUnavailableChooseAnotherService"), settings.activeProviderId);
      unavailable.disabled = true;
      providerSelect.prepend(unavailable);
      delete providerSelect.dataset.options;
    }
    providerSelect.value = settings.activeProviderId;
    for (const option of providerSelect.options) {
      const config = providers.find((provider) => provider.id === option.value);
      if (config) option.disabled = isDoubaoProviderUnavailable(config);
    }
    enhanceProviderSelect(providerSelect, settings.providers);
  }
  const mode = menu.querySelector<HTMLSelectElement>("[data-role='display-mode']");
  if (mode) mode.value = settings.translationDisplayMode;
  syncQuickTranslate(menu, settings);
  syncParagraphModeButton(menu);
  const button = document.getElementById(FLOATING_ID);
  if (button && !menu.hidden) positionMenu(menu, button, true);
  refreshTranslationState();
}

function disposeQuickTranslate(): void {
  menuQuickTranslate?.dispose();
  menuQuickTranslate = undefined;
  menuQuickTranslateSection?.remove();
  menuQuickTranslateSection = undefined;
}

/** Add or remove the opt-in quick translate card so the default menu stays compact. */
function syncQuickTranslate(menu: HTMLElement, settings: ExtensionSettings): void {
  if (settings.quickTranslateFloatingEnabled !== true) {
    disposeQuickTranslate();
    return;
  }
  if (menuQuickTranslate && !menuQuickTranslateSection?.isConnected) disposeQuickTranslate();
  if (!menuQuickTranslateSection) {
    const section = document.createElement("section");
    section.className = "wupage-quick-translate";
    section.setAttribute("aria-label", htmlMessage("quickTranslateTitle"));
    setHtmlContent(section, `
      <div class="wupage-quick-box" data-quick="box">
        <div class="wupage-quick-image" data-quick="image" hidden>
          <button type="button" class="wupage-quick-icon-button" data-quick="remove-image" aria-label="${htmlMessage("quickTranslateRemoveImage")}" title="${htmlMessage("quickTranslateRemoveImage")}">${uiIconMarkup("cross")}</button>
        </div>
        <textarea class="wupage-quick-input" data-quick="input" rows="1" maxlength="5000" spellcheck="false" aria-label="${htmlMessage("quickTranslatePlaceholder")}" placeholder="${htmlMessage("quickTranslatePlaceholder")}"></textarea>
        <div class="wupage-quick-actions">
          <button type="button" class="wupage-quick-primary" data-quick="translate" title="${htmlMessage("quickTranslateShortcutTitle")}"><span data-quick="translate-label">${htmlMessage("quickTranslateAction")}</span></button>
          <button type="button" class="wupage-quick-secondary" data-quick="pick-image" aria-label="${htmlMessage("quickTranslatePickImageTitle")}" title="${htmlMessage("quickTranslatePickImageTitle")}"><span class="wupage-quick-button-icon">${uiIconMarkup("plus")}</span><span>${htmlMessage("quickTranslatePickImage")}</span></button>
          <button type="button" class="wupage-quick-secondary" data-quick="clear">${htmlMessage("quickTranslateClear")}</button>
        </div>
      </div>
      <div class="wupage-quick-ocr-install" data-quick="install" hidden>
        <p class="wupage-quick-ocr-message" data-quick="ocr-message"></p>
        <progress class="wupage-quick-ocr-progress" data-quick="ocr-progress" max="1" value="0" hidden aria-label="${htmlMessage("ocrModelDownloadProgress")}"></progress>
        <button type="button" class="wupage-quick-install-button" data-quick="install-button">${htmlMessage("installOcrModelsAbout205Mb")}</button>
      </div>
      <div class="wupage-quick-result" data-quick="result" hidden>
        <div class="wupage-quick-result-head">
          <span class="wupage-quick-result-label">${htmlMessage("quickTranslateResultLabel")}</span>
          <button type="button" class="wupage-quick-copy" data-quick="copy">${htmlMessage("quickTranslateCopy")}</button>
        </div>
        <div class="wupage-quick-output" data-quick="output" tabindex="0"></div>
        <p class="wupage-quick-meta" data-quick="meta"></p>
      </div>
      <p class="wupage-quick-status" data-quick="status" role="status" aria-live="polite"></p>
    `);
    const anchor = menu.querySelector(".wupage-display-mode-row") ?? menu.querySelector(".wupage-feature-buttons");
    menu.insertBefore(section, anchor);
    menuQuickTranslateSection = section;
  }
  if (!menuQuickTranslate) {
    const targetLangSelect = menu.querySelector<HTMLSelectElement>("[data-role='target-lang']");
    if (!targetLangSelect) return;
    menuQuickTranslate = setupQuickTranslate({
      root: menu,
      pasteTarget: menu,
      getSettings: () => settingsSnapshot.current(),
      targetLangSelect,
      sourceLangSelect: menu.querySelector<HTMLSelectElement>("[data-role='source-lang']") ?? undefined,
      providerSelect: menu.querySelector<HTMLSelectElement>("[data-role='provider']") ?? undefined,
      request: sendRuntimeRequest
    });
  }
  menuQuickTranslate.syncTarget();
}

function syncSelectValue(select: HTMLSelectElement): void {
  const value = select.parentElement?.querySelector<HTMLElement>(
    `[data-role="${select.dataset.role}-value"]`
  );
  if (!value) return;
  value.textContent = select.selectedOptions[0]?.textContent?.trim() || select.value;
}

function ensureLanguageOption(select: HTMLSelectElement, language: string): void {
  if (Array.from(select.options).some((option) => option.value === language)) return;
  const option = document.createElement("option");
  option.value = language;
  option.textContent = language;
  select.prepend(option);
}

function setMenuOpen(menu: HTMLElement, open: boolean): void {
  open = open && canShowFloatingBall();
  cancelMenuOpen();
  cancelMenuClose();
  if (!open) cancelLongPress();
  menu.hidden = !open;
  syncTouchMenu(menu);
  if (open) {
    document.getElementById("wupage-touch-hint")?.remove();
    if (menuOcr) void menuOcr.refresh();
    else {
      const toggle = menu.querySelector<HTMLButtonElement>("[data-action='image-translation']")!;
      menuOcr = setupOcrControl(toggle, () => toggle.setAttribute("aria-pressed", "false"), {
        request: sendRuntimeRequest,
        helpId: "wupage-ocr-help",
        shouldPoll: () => menu.isConnected && !menu.hidden && toggle.getAttribute("aria-busy") !== "true",
        elements: {
          action: menu.querySelector<HTMLButtonElement>("[data-role='ocr-action']")!,
          description: menu.querySelector<HTMLElement>("#wupage-ocr-description")!,
          status: menu.querySelector<HTMLElement>("#wupage-ocr-status")!,
          progress: menu.querySelector<HTMLProgressElement>("[data-role='ocr-progress']")!
        }
      });
    }
  } else menuOcr?.pause();
  const button = document.getElementById(FLOATING_ID);
  button?.classList.toggle("is-menu-open", open);
  button?.setAttribute("aria-expanded", String(open));
}

async function togglePageTranslationFromFloating(force = false): Promise<void> {
  const state = getPageTranslationState();
  // Only the explicit "Translate again" action expands component discovery.
  // Retrying a provider error and automatic restarts keep the normal scan.
  const fullShadowScan = force && !state.failed && !state.error && !menuError;
  const busy = pageActionPending || state.pending > 0;
  if ((force || (!busy && !state.active && !hasPageTranslations()))
    && document.getElementById("wupage-floating-menu")?.dataset.doubaoProvider === "true"
    && Math.max(menuRetryAt ?? 0, state.retryAt ?? 0) > Date.now()) {
    refreshTranslationState();
    revealMenu();
    return;
  }
  menuError = null;
  menuErrorCode = undefined;
  menuRetryAt = Math.max(menuRetryAt ?? 0, state.retryAt ?? 0) || undefined;
  if (!force && (busy || state.active || hasPageTranslations())) {
    pageActionVersion += 1;
    pageActionPending = false;
    followingPageResult = false;
    clearPageFromFloating();
    refreshTranslationState();
    return;
  }
  if (busy) return;

  const actionVersion = ++pageActionVersion;
  pageActionPending = true;
  followingPageResult = false;
  refreshTranslationState();
  try {
    await settingsSave;
    if (actionVersion !== pageActionVersion) return;
    const settings = await loadPageTranslationSettings();
    if (actionVersion !== pageActionVersion) return;
    const result = await startPageTranslation(settings, !force, fullShadowScan);
    if (actionVersion !== pageActionVersion) return;
    if (result.failed > 0 || result.error) revealMenu();
    else followingPageResult = !result.cancelled;
  } catch (error) {
    if (actionVersion === pageActionVersion) showMenuError(error);
  } finally {
    if (actionVersion === pageActionVersion) {
      pageActionPending = false;
      refreshTranslationState();
    }
  }
}

export function refreshTranslationState(): void {
  clearTimeout(retryStatusTimer);
  const state = getPageTranslationState();
  if (followingPageResult && (!state.active || !state.pending || state.error)) {
    followingPageResult = false;
    if (state.active && (state.failed > 0 || state.error)) revealMenu();
  }
  const busy = pageActionPending || state.pending > 0;
  const translated = hasPageTranslations();
  const translationEnabled = state.active || translated;
  refreshPageContextState(translationEnabled);
  // Incremental batches change progress, but the action remains restoring the original.
  const actionLabel = busy || translationEnabled ? t("showOriginal") : t("translatePage");
  const ball = document.getElementById(FLOATING_ID);
  ball?.classList.toggle("wupage-is-loading", busy || translating);
  ball?.setAttribute("aria-busy", String(busy));
  ball?.setAttribute("aria-disabled", "false");
  ball?.setAttribute("aria-label", actionLabel);
  if (ball) ball.title = floatingBallTitle(actionLabel);
  const label = ball?.querySelector(".wupage-floating-label");
  const ballLabel = busy || translationEnabled ? t("originalBadge") : t("translateBadge");
  if (label && label.textContent !== ballLabel) label.textContent = ballLabel;

  const menu = document.getElementById("wupage-floating-menu");
  if (!menu) return;
  const errorCode = menuErrorCode ?? state.errorCode;
  const retryAt = menu.dataset.doubaoProvider === "true" ? Math.max(menuRetryAt ?? 0, state.retryAt ?? 0) : 0;
  const retrySeconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
  const recovery = menu.querySelector<HTMLButtonElement>("[data-action='doubao-settings']");
  if (recovery) {
    recovery.hidden = menu.dataset.doubaoProvider !== "true";
    recovery.textContent = errorCode === "login-required" ? t("openSettingsToSignInToDoubaoAnd") : t("doubaoSignInAndConnectionCheck");
  }
  const pageToggle = menu.querySelector<HTMLButtonElement>("[data-action='page-toggle']");
  if (pageToggle) {
    if (pageToggle.textContent !== actionLabel) pageToggle.textContent = actionLabel;
    pageToggle.disabled = retrySeconds > 0 && !translationEnabled && !busy;
  }
  const retry = menu.querySelector<HTMLButtonElement>("[data-action='retranslate']");
  if (retry) {
    retry.hidden = !translationEnabled && state.failed === 0 && !state.error && !menuError;
    retry.disabled = busy || retrySeconds > 0;
    const retryLabel = retrySeconds > 0 ? t("retryInS", retrySeconds) : state.failed > 0 || state.error || menuError ? t("retryTranslation") : t("translateAgain");
    if (retry.textContent !== retryLabel) retry.textContent = retryLabel;
  }
  const status = menu.querySelector<HTMLElement>("[data-role='translation-status']");
  if (status) {
    const needsRule = menu.hasAttribute("data-auto-needs-rule");
    status.toggleAttribute("data-idle", !needsRule && !menuError && !busy && !state.error && !state.failed && !state.translated && !translationEnabled && retrySeconds === 0);
    status.dataset.tone = menuError || state.error || state.failed > 0 ? "error" : "normal";
    let message = menuError
      ?? (busy
        ? t("translatingThisAreaClickSrcToStopAnd", state.translated ? t("paragraphsCompleted", state.translated) : "")
        : state.failed > 0
          ? t("translatedFailed", state.translated, state.failed, state.error ?? t("tryAgain"))
          : state.error ? t("translationIncomplete", state.error) : state.translated > 0
            ? t("paragraphsTranslatedScrollToContinue", state.translated, state.cached ? t("cacheHits", state.cached) : "")
            : translated
              ? t("translationShownClickTheFloatingButtonToRestore")
              : state.active
                ? t("noTextToTranslateInThisAreaScroll")
                : needsRule ? t("automaticTranslationIsOnEnableASiteOr") : t("floatingIdleHint"));
    if (retrySeconds > 0) message += t("waitAboutSecondsBeforeTryingAgain", retrySeconds);
    if (status.textContent !== message) status.textContent = message;
  }
  if (!menu.hidden && retrySeconds > 0) retryStatusTimer = setTimeout(refreshTranslationState, Math.min(retryAt - Date.now() + 10, 1000));
  if (!menu.hidden && ball) positionMenu(menu, ball, true);
}

function floatingBallTitle(action: string): string {
  const touch = touchInteraction || window.matchMedia?.("(hover: none) and (pointer: coarse)").matches;
  return t("toOpenMenuDragToMove", touch ? t("tap") : t("click"), action, touch ? t("longPress") : t("hover"));
}

function showMenuError(error: unknown): void {
  menuError = error instanceof Error ? error.message : String(error);
  menuErrorCode = error instanceof ProviderError ? error.errorCode : undefined;
  menuRetryAt = error instanceof ProviderError && error.retryAfterMs !== undefined ? Date.now() + error.retryAfterMs : undefined;
  revealMenu();
  refreshTranslationState();
}

function revealMenu(): void {
  const menu = document.getElementById("wupage-floating-menu");
  const ball = document.getElementById(FLOATING_ID);
  if (menu && ball && canShowFloatingBall() && !dragging) {
    const wasOpen = !menu.hidden;
    setMenuOpen(menu, true);
    positionMenu(menu, ball, wasOpen);
  }
}

function clearPageFromFloating(): void {
  hidePageTranslation();
  setActiveParagraph(null);
}

export function getParagraphMode(): boolean {
  return paragraphMode;
}

export function getFloatingBallEnabled(): boolean {
  return floatingBallEnabled;
}

export async function setFloatingBallEnabled(enabled: boolean): Promise<void> {
  const previous = floatingBallEnabled;
  floatingBallEnabled = enabled;
  applyFloatingBallVisibility();
  try {
    const settings = await getSettings();
    if (settings.floatingBallEnabled !== enabled) {
      await sendRuntimeRequest({ type: "SAVE_SETTINGS", settings: { ...settings, floatingBallEnabled: enabled }, previousSettings: settings } satisfies RuntimeRequest);
    }
  } catch (error) {
    floatingBallEnabled = previous;
    applyFloatingBallVisibility();
    throw error;
  }
}

export async function setParagraphMode(enabled: boolean, broadcast = true): Promise<void> {
  const revision = paragraphModeRevision;
  if (broadcast && chrome.runtime?.id) {
    await sendRuntimeRequest({ type: "SET_PARAGRAPH_MODE", enabled });
    // A storage event may already have applied this or a newer global change.
    if (revision !== paragraphModeRevision) return;
  }
  paragraphModeRevision++;
  paragraphMode = enabled;
  document.documentElement.classList.toggle("wupage-paragraph-mode", paragraphMode);
  setActiveParagraph(null);
  const menu = document.getElementById("wupage-floating-menu");
  if (menu) await updateMenuState(menu);
}

async function syncFloatingBallFromSettings(): Promise<void> {
  const settings = await getSettings();
  syncParagraphHighlight(settings);
  localShortcuts = normalizeLocalShortcuts(settings.localShortcuts);
  shortcutEnabled = normalizeShortcutEnabled(settings.shortcutEnabled, settings.shortcuts, localShortcuts);
  applyMenuSettings(document.getElementById("wupage-floating-menu"), settings);
}

function canShowFloatingBall(): boolean {
  return floatingBallEnabled && !hiddenOnPage && !excludedOnSite && !document.fullscreenElement && !xPlayerFullscreen;
}

function applyFloatingBallVisibility(): void {
  const hitbox = document.getElementById(FLOATING_HITBOX_ID);
  const menu = document.getElementById("wupage-floating-menu");
  const visible = canShowFloatingBall();
  if (hitbox) {
    if (!visible && !hitbox.hidden) setActiveParagraph(null);
    hitbox.hidden = !visible || hitbox.dataset.positionReady !== "true";
  }
  if (!visible) {
    document.getElementById("wupage-touch-hint")?.remove();
    cancelMenuOpen();
    cancelLongPress();
    if (menu) setMenuOpen(menu, false);
  }
}

async function updateLanguages(menu: HTMLElement): Promise<void> {
  const sourceLang = menu.querySelector<HTMLSelectElement>("[data-role='source-lang']")?.value;
  const targetLang = menu.querySelector<HTMLSelectElement>("[data-role='target-lang']")?.value;
  if (!sourceLang || !targetLang) return;
  await updateFloatingSettings(menu, { sourceLang, targetLang });
}

async function toggleAutoTranslation(menu: HTMLElement): Promise<void> {
  const button = menu.querySelector<HTMLButtonElement>("[data-action='auto-translation']")!;
  if (button.disabled) return;
  button.disabled = true; button.setAttribute("aria-busy", "true");
  menu.querySelector<HTMLButtonElement>("[data-action='add-auto-site']")!.disabled = true;
  try {
    await updateFloatingSettings(menu, latest => ({
      autoTranslation: setAutoTranslationEnabled(latest.autoTranslation, !latest.autoTranslation?.enabled)
    }));
  } finally {
    button.disabled = false; button.setAttribute("aria-busy", "false");
    await getSettings().then(settings => applyMenuSettings(menu, settings)).catch(() => {});
  }
}

function updateAutoTranslationSiteButton(menu: HTMLElement, value: ExtensionSettings["autoTranslation"]): void {
  const add = menu.querySelector<HTMLButtonElement>("[data-action='add-auto-site']")!;
  const automatic = menu.querySelector<HTMLButtonElement>("[data-action='auto-translation']")!;
  const pattern = currentWebsitePattern(window.location.href);
  const added = hasAutoTranslationWebsite(value, window.location.href);
  add.hidden = !normalizeAutoTranslation(value).enabled;
  add.disabled = !pattern || automatic.getAttribute("aria-busy") === "true" || add.getAttribute("aria-busy") === "true";
  setHtmlContent(add, uiIconMarkup(added ? "tick" : "plus"));
  add.setAttribute("aria-pressed", String(added));
  const label = !pattern ? t("switchToAWebPageToAddA") : added ? t("excludeFromAutomaticTranslation", pattern) : t("addToAutomaticTranslation", pattern);
  add.title = label;
  add.setAttribute("aria-label", label);
}

async function toggleCurrentAutoTranslationSite(menu: HTMLElement): Promise<void> {
  const add = menu.querySelector<HTMLButtonElement>("[data-action='add-auto-site']")!;
  const automatic = menu.querySelector<HTMLButtonElement>("[data-action='auto-translation']")!;
  if (add.disabled || automatic.disabled) return;
  const include = add.getAttribute("aria-pressed") !== "true";
  add.disabled = automatic.disabled = true;
  add.setAttribute("aria-busy", "true"); automatic.setAttribute("aria-busy", "true");
  try {
    await updateFloatingSettings(menu, previous => ({ autoTranslation: include ? addAutoTranslationWebsite(previous.autoTranslation, window.location.href) : excludeAutoTranslationWebsite(previous.autoTranslation, window.location.href) }));
  } finally {
    automatic.disabled = false;
    add.disabled = false;
    add.setAttribute("aria-busy", "false"); automatic.setAttribute("aria-busy", "false");
    await getSettings().then(settings => applyMenuSettings(menu, settings)).catch(() => {});
  }
}

async function toggleContextMenuTranslation(menu: HTMLElement): Promise<void> {
  const button = menu.querySelector<HTMLButtonElement>("[data-action='context-menu-translation']")!;
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    const settings = await getSettings();
    await updateFloatingSettings(menu, { contextMenuTranslationEnabled: settings.contextMenuTranslationEnabled !== true });
  } finally {
    button.disabled = false;
    button.setAttribute("aria-busy", "false");
  }
}

async function toggleReadingFeature(menu: HTMLElement, feature: "selection" | "image"): Promise<void> {
  const button = menu.querySelector<HTMLButtonElement>(`[data-action='${feature}-translation']`)!;
  if (button.disabled) return;
  const enabled = button.getAttribute("aria-pressed") !== "true";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await updateFloatingSettings(menu, previous => feature === "image" ? { imageTranslationEnabled: enabled } : {
      selectionTranslation: { ...normalizeSelectionTranslation(previous.selectionTranslation), enabled }
    });
  } finally {
    button.disabled = false;
    button.setAttribute("aria-busy", "false");
    if (feature === "image") void menuOcr?.refresh();
  }
}

async function updateDisplayMode(menu: HTMLElement, select: HTMLSelectElement): Promise<void> {
  const requested = select.value;
  select.disabled = true;
  select.setAttribute("aria-busy", "true");
  try {
    await updateFloatingSettings(menu, { translationDisplayMode: requested as TranslationDisplayMode });
  } finally {
    select.disabled = false;
    select.setAttribute("aria-busy", "false");
  }
}

function syncParagraphModeButton(menu: HTMLElement): void {
  const button = menu.querySelector<HTMLButtonElement>('[data-action="paragraph-mode"]');
  const touch = menu.dataset.touch === "true";
  if (button) {
    const pressed = String(!touch && paragraphMode);
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    const label = button.querySelector("span")!, text = touch ? t("tapAParagraph") : t("paragraphTranslation");
    if (label.textContent !== text) label.textContent = text;
    const title = touch ? t("tapAParagraphToTranslateItAndExit") : t("enableParagraphTranslation");
    if (button.title !== title) button.title = title;
  }
  const hint = menu.querySelector<HTMLElement>(".wupage-menu-hint");
  if (hint) {
    hint.hidden = touch || !paragraphMode || button?.hidden === true;
    const text = paragraphClickHint(localShortcuts, shortcutEnabled["paragraph-click"]);
    if (hint.textContent !== text) hint.textContent = text;
  }
}

async function toggleMenuParagraphMode(menu: HTMLElement, button: HTMLButtonElement): Promise<void> {
  if (menu.dataset.touch === "true") {
    setMenuOpen(menu, false);
    startTouchParagraph();
    return;
  }
  const previous = paragraphMode;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await setParagraphMode(!previous);
  } catch (error) {
    await setParagraphMode(previous).catch(() => {});
    throw error;
  } finally {
    syncParagraphModeButton(menu);
    button.disabled = button.hidden;
    button.setAttribute("aria-busy", "false");
  }
}

function syncTouchMenu(menu: HTMLElement): void {
  const touch = touchInteraction || hasTouchInput();
  menu.dataset.touch = String(touch);
  const ball = document.getElementById(FLOATING_ID);
  if (ball) ball.dataset.touch = String(touch);
  const more = menu.querySelector<HTMLButtonElement>('[data-action="more"]');
  if (more) more.hidden = !touch;
  syncParagraphModeButton(menu);
}

function updateFloatingSettings(menu: HTMLElement, change: Partial<ExtensionSettings> | ((settings: ExtensionSettings) => Partial<ExtensionSettings>)): Promise<void> {
  const save = settingsSave.catch(() => undefined).then(async () => {
    const previous = await getSettings();
    const patch = typeof change === "function" ? change(previous) : change;
    const settings = { ...previous, ...patch };
    try {
      await sendRuntimeRequest({ type: "SAVE_SETTINGS", settings, previousSettings: previous } satisfies RuntimeRequest);
    } catch (error) {
      applyMenuSettings(menu, settingsSnapshot.current() ?? previous);
      throw error;
    }
    if (patch.translationDisplayMode) setPageTranslationDisplayMode(patch.translationDisplayMode);
    menuError = null;
    menuErrorCode = undefined;
    menuRetryAt = undefined;
    applyMenuSettings(menu, await getSettings());
    refreshTranslationState();
  });
  settingsSave = save;
  void save.catch(() => {
    if (settingsSave === save) settingsSave = Promise.resolve();
  });
  return save;
}

async function getSettings(): Promise<ExtensionSettings> {
  return settingsSnapshot.read();
}

async function readSettings(): Promise<ExtensionSettings> {
  return sendRuntimeRequest<ExtensionSettings>({
    type: "GET_SETTINGS"
  } satisfies RuntimeRequest);
}
