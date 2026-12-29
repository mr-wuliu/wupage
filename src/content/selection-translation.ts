import { t } from "../shared/i18n";
import { SETTINGS_KEY } from "../shared/defaults";
import { DEFAULT_SELECTION_TRANSLATION, DICTIONARY_LABELS, MAX_SELECTION_TEXT_LENGTH, dictionaryProviderForQuery, dictionarySourceUrl, dictionaryTarget,
  isChineseDictionaryQuery, isDictionarySelection, dictionaryHeadwordKey, normalizeSelectionText, normalizeSelectionTranslation,
  type DictionaryEntry, type DictionaryProvider, type SelectionTranslationSettings } from "../shared/dictionary";
import type { ExtensionSettings, TranslateBatchRequest, TranslateBatchResponse } from "../shared/types";
import { applicableGlossary, glossaryWebsite, lookupGlossary, type GlossaryGroup } from "../shared/glossary";
import { sendRuntimeRequest } from "./runtime";
import { SELECTION_TRANSLATION_STYLES } from "./selection-translation-styles";
import { normalizeShortcutEnabled } from "../shared/shortcuts";
import { formatLocalShortcut, matchesLocalShortcut, normalizeLocalShortcuts } from "../shared/local-shortcuts";
import { uiIconMarkup } from "../shared/ui-icons";
import { setHtmlContent } from "../shared/html";
import { hasTouchInput, visibleViewport } from "../shared/touch";
import { isTopLayer, renderedParent, translationNodePath } from "./dom-roots";
import { captureRange, captureSelectionSource, isEditorSelection, replaceSelectionSource, selectionReplacementAvailable,
  selectionSourceConnected, selectionSourceRects, selectionSourceUnchanged, type SelectionSource } from "./selection-source";
import { createRenderVisibilitySnapshot } from "./visibility";
import { VOCABULARY_MAX_TERM_LENGTH, type VocabularyEntry, type VocabularySnapshot } from "../shared/vocabulary";

const HOST_ID = "wupage-selection-tools";
const QUERY_HINT_DELAY_MS = 150;

type TranslationSettings = Pick<ExtensionSettings, "sourceLang" | "targetLang" | "activeProviderId" | "providers">;

export interface SelectionTranslationContext {
  captureSelection(): SelectionSource | undefined;
  websiteUrl(): string | undefined;
  getLanguages?(): Pick<TranslationSettings, "sourceLang" | "targetLang">;
  getSettings(): TranslationSettings | Promise<TranslationSettings>;
  translate(request: TranslateBatchRequest, source: SelectionSource, signal: AbortSignal): Promise<TranslateBatchResponse>;
}

const webpageSelection: SelectionTranslationContext = {
  captureSelection: captureSelectionSource,
  websiteUrl: () => glossaryWebsite(location.href, document.referrer),
  getSettings: () => sendRuntimeRequest<ExtensionSettings>({ type: "GET_SETTINGS" }),
  translate: request => sendRuntimeRequest({ type: "TRANSLATE_BATCH", ...request })
};

export class SelectionTranslationController {
  private settings: SelectionTranslationSettings;
  private pageLanguages = { sourceLang: "auto", targetLang: "zh-CN" };
  private glossaryGroups?: GlossaryGroup[];
  private shortcutEnabled = normalizeShortcutEnabled(undefined);
  private localShortcuts = normalizeLocalShortcuts(undefined);
  private host: HTMLElement;
  private root: ShadowRoot;
  private triggers: HTMLElement;
  private card: HTMLElement;
  private word: HTMLTextAreaElement;
  private sourceActions: HTMLElement;
  private sourceError: HTMLElement;
  private submitSource: HTMLButtonElement;
  private body: HTMLElement;
  private providerSelect: HTMLSelectElement;
  private translationService: HTMLElement;
  private footer: HTMLElement;
  private source: HTMLAnchorElement;
  private audioStatus: HTMLElement;
  private favoriteButton: HTMLButtonElement;
  private favoriteStatus: HTMLElement;
  private selection?: SelectionSource;
  private resultActions: HTMLElement;
  private replaceButton: HTMLButtonElement;
  private replacementStatus: HTMLElement;
  private translation = "";
  private pendingTranslation?: AbortController;
  private favoriteSnapshot?: VocabularySnapshot;
  // undefined while the saved state is unknown, null after a confirmed miss.
  private favoriteEntryId?: string | null;
  private favoriteBusy = false;
  private replacementInvalidated = false;
  private query = "";
  private version = 0;
  private audioVersion = 0;
  private audioRequested = false;
  private selecting = false;
  private touchSelection = hasTouchInput();
  private disposed = false;
  private selectionTimer?: number;
  private triggerHideTimer?: number;
  private positionFrame?: number;
  private overlayScope?: AbortController;
  private overlayParent?: HTMLElement;

  constructor(settings: SelectionTranslationSettings, private readonly context = webpageSelection) {
    this.settings = normalizeSelectionTranslation(settings);
    this.host = document.createElement("div");
    this.host.lang = t("interfaceLanguage");
    this.host.id = HOST_ID;
    this.host.setAttribute("popover", "manual");
    this.host.style.cssText = "all:initial!important;display:none!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483646!important;";
    this.root = this.host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SELECTION_TRANSLATION_STYLES;
    this.triggers = document.createElement("div");
    this.triggers.className = "triggers";
    this.card = document.createElement("section");
    this.card.className = "card";
    this.card.hidden = true;
    this.card.tabIndex = -1;
    this.card.setAttribute("role", "dialog");
    this.card.setAttribute("aria-label", t("selectionTranslation"));
    this.card.lang = this.host.lang;
    const header = document.createElement("header");
    this.word = document.createElement("textarea");
    this.word.className = "word";
    this.word.lang = "en";
    this.word.rows = 1;
    this.word.spellcheck = false;
    this.word.title = t("editSource");
    this.word.setAttribute("aria-label", t("original"));
    this.word.setAttribute("aria-describedby", "wupage-selection-source-error");
    this.word.addEventListener("input", () => {
      this.version++;
      this.stopAudio();
      this.body.replaceChildren();
      this.body.hidden = true;
      this.body.removeAttribute("aria-busy");
      this.resetTranslation();
      this.footer.hidden = true;
      this.sourceActions.hidden = false;
      this.sourceError.textContent = "";
      this.word.removeAttribute("aria-invalid");
      this.updateSourceAction();
      this.resizeSourceEditor();
    });
    this.word.addEventListener("focus", () => this.resizeSourceEditor());
    this.word.addEventListener("keydown", event => {
      event.stopPropagation();
      if (this.shortcutEnabled["dismiss-overlays"] && matchesLocalShortcut(event, this.localShortcuts["dismiss-overlays"])) { event.preventDefault(); this.close(); return; }
      if (this.shortcutEnabled["selection-submit"] && matchesLocalShortcut(event, this.localShortcuts["selection-submit"])) {
        event.preventDefault();
        if (!event.repeat) this.submitEditedText();
      }
    });
    this.word.addEventListener("keyup", event => event.stopPropagation());
    this.word.addEventListener("keypress", event => event.stopPropagation());
    this.providerSelect = document.createElement("select");
    this.providerSelect.setAttribute("aria-label", t("dictionary"));
    for (const provider of ["youdao", "bing"] as const) {
      const option = document.createElement("option");
      option.value = provider; option.textContent = DICTIONARY_LABELS[provider];
      this.providerSelect.append(option);
    }
    this.providerSelect.addEventListener("change", () => this.submitEditedText(this.providerSelect.value === "glossary"));
    this.translationService = document.createElement("span");
    this.translationService.className = "translation-service";
    this.translationService.hidden = true;
    this.favoriteButton = document.createElement("button");
    this.favoriteButton.type = "button";
    this.favoriteButton.className = "favorite-word";
    this.favoriteButton.hidden = true;
    this.favoriteButton.setAttribute("aria-pressed", "false");
    this.favoriteButton.addEventListener("click", () => { void this.toggleFavorite(this.version); });
    this.favoriteStatus = document.createElement("span");
    this.favoriteStatus.className = "favorite-status";
    this.favoriteStatus.setAttribute("role", "status");
    const close = document.createElement("button");
    close.type = "button"; close.className = "close"; setHtmlContent(close, uiIconMarkup("cross"));
    close.setAttribute("aria-label", t("closeSelectionTranslation"));
    close.addEventListener("click", () => this.close());
    header.append(this.word, this.providerSelect, this.translationService, this.favoriteButton, this.favoriteStatus, close);
    this.sourceActions = document.createElement("div");
    this.sourceActions.className = "source-actions";
    this.sourceActions.hidden = true;
    this.sourceError = document.createElement("span");
    this.sourceError.id = "wupage-selection-source-error";
    this.sourceError.setAttribute("role", "alert");
    this.submitSource = document.createElement("button");
    this.submitSource.type = "button";
    this.submitSource.className = "submit-source";
    this.submitSource.addEventListener("click", () => this.submitEditedText());
    this.sourceActions.append(this.sourceError, this.submitSource);
    this.body = document.createElement("div");
    this.body.className = "body";
    this.body.setAttribute("aria-live", "polite");
    this.footer = document.createElement("footer");
    this.audioStatus = document.createElement("span");
    this.audioStatus.setAttribute("role", "status");
    this.source = document.createElement("a");
    this.source.target = "_blank";
    this.source.rel = "noopener noreferrer";
    this.footer.append(this.audioStatus, this.source);
    this.resultActions = document.createElement("div");
    this.resultActions.className = "result-actions";
    this.resultActions.hidden = true;
    this.replaceButton = document.createElement("button");
    this.replaceButton.type = "button";
    this.replaceButton.className = "replace-selection";
    this.replaceButton.textContent = t("replaceSelection");
    this.replaceButton.addEventListener("click", () => this.replaceSelection());
    this.replacementStatus = document.createElement("span");
    this.replacementStatus.setAttribute("role", "status");
    this.resultActions.append(this.replacementStatus, this.replaceButton);
    this.card.append(header, this.sourceActions, this.body, this.resultActions, this.footer);
    this.root.append(style, this.triggers, this.card);
    // Clicking an entry point must retain the browser selection until its query is captured.
    this.triggers.addEventListener("pointerdown", event => event.preventDefault());
    document.documentElement.append(this.host);
    document.addEventListener("pointerdown", this.onPointerDown, true);
    document.addEventListener("pointerup", this.onPointerUp);
    document.addEventListener("pointercancel", this.onPointerCancel);
    document.addEventListener("selectionchange", this.onSelectionChange, true);
    document.addEventListener("select", this.onSelectionChange, true);
    document.addEventListener("input", this.onSourceInput, true);
    document.addEventListener("keyup", this.onKeyUp);
    document.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("resize", this.onResize);
    window.addEventListener("pagehide", this.onResize);
    window.visualViewport?.addEventListener("resize", this.onViewportChange);
    window.visualViewport?.addEventListener("scroll", this.onViewportChange);
    // Lazy frame activation can finish after the native select/selectionchange events.
    this.scheduleSelection();
  }

  update(settings: SelectionTranslationSettings, targetLang = "zh-CN", sourceLang = "auto"): void {
    settings = normalizeSelectionTranslation(settings);
    const enabling = !this.settings.enabled && settings.enabled;
    const delayChanged = this.settings.triggerAutoHideSeconds !== settings.triggerAutoHideSeconds;
    if (this.settings.enabled !== settings.enabled || this.settings.style !== settings.style || this.settings.provider !== settings.provider
      || this.settings.queryMode !== settings.queryMode || this.pageLanguages.targetLang !== targetLang
      || this.pageLanguages.sourceLang !== sourceLang) this.close();
    this.pageLanguages = { sourceLang, targetLang };
    this.settings = settings;
    if (delayChanged) {
      this.cancelTriggerHide();
      this.scheduleTriggerHide();
    }
    if (enabling) this.scheduleSelection();
  }

  updateGlossary(groups: GlossaryGroup[] | undefined): void {
    if (!this.card.hidden && this.glossaryTarget(this.query) !== this.glossaryTarget(this.query, groups ?? [])) this.close();
    this.glossaryGroups = groups;
  }

  updateShortcuts(value: unknown, bindings?: unknown): void {
    this.localShortcuts = normalizeLocalShortcuts(bindings);
    this.shortcutEnabled = normalizeShortcutEnabled(value, undefined, this.localShortcuts);
    this.updateSourceAction();
  }

  dispose(): void {
    this.close(); this.disposed = true;
    this.host.remove();
    document.removeEventListener("pointerdown", this.onPointerDown, true);
    document.removeEventListener("pointerup", this.onPointerUp);
    document.removeEventListener("pointercancel", this.onPointerCancel);
    document.removeEventListener("selectionchange", this.onSelectionChange, true);
    document.removeEventListener("select", this.onSelectionChange, true);
    document.removeEventListener("input", this.onSourceInput, true);
    document.removeEventListener("keyup", this.onKeyUp);
    document.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("pagehide", this.onResize);
    window.visualViewport?.removeEventListener("resize", this.onViewportChange);
    window.visualViewport?.removeEventListener("scroll", this.onViewportChange);
  }

  private owns(event: Event): boolean { return event.composedPath().includes(this.host); }

  private onPointerDown = (event: PointerEvent): void => {
    if (this.owns(event)) return;
    if (event.pointerType) this.touchSelection = event.pointerType === "touch";
    this.selecting = true;
    this.close();
  };
  private onPointerUp = (event: PointerEvent): void => {
    this.selecting = false;
    if (event.pointerType && !this.owns(event)) this.touchSelection = event.pointerType === "touch";
    if (!this.owns(event) && event.button === 0) this.scheduleSelection();
  };
  private onPointerCancel = (event: PointerEvent): void => {
    this.selecting = false;
    if (event.pointerType === "touch") this.touchSelection = true;
    if (!this.owns(event)) this.scheduleSelection();
  };
  private onSelectionChange = (): void => {
    if (!this.selecting && this.card.hidden) this.scheduleSelection();
  };
  private onSourceInput = (event: Event): void => {
    if (this.owns(event) || !this.selection) return;
    const element = this.selection.kind === "control" ? this.selection.element : this.selection.editor;
    if (!element || !event.composedPath().includes(element)) return;
    this.replacementInvalidated = true;
    if (this.card.hidden) this.close();
    else this.updateReplacement();
  };
  private onKeyUp = (event: KeyboardEvent): void => {
    if (this.owns(event) || event.key === "Escape" || !this.card.hidden) return;
    if (event.key.startsWith("Arrow") || event.key === "Shift" || event.key === "Home" || event.key === "End") this.scheduleSelection();
  };
  private onKeyDown = (event: KeyboardEvent): void => {
    if (this.shortcutEnabled["dismiss-overlays"] && matchesLocalShortcut(event, this.localShortcuts["dismiss-overlays"])) { if (!this.card.hidden) event.preventDefault(); this.close(); }
  };
  private onScroll = (event: Event): void => {
    if (this.owns(event)) return;
    // Blurring a long single-line field can reset its internal horizontal scroll.
    // Its bounding box (our anchor) stays put, so keep the translation card open.
    if (this.selection?.kind === "control" && event.composedPath().includes(this.selection.element)) return;
    if (!this.selection || this.positionFrame !== undefined) return;
    this.positionFrame = window.requestAnimationFrame(() => {
      this.positionFrame = undefined;
      if (this.card.hidden) this.positionTriggers();
      else if (!this.positionCard()) this.close();
    });
  };
  private onResize = (event: Event): void => {
    if (event.type === "pagehide") this.close();
    else this.onViewportChange();
  };
  private onViewportChange = (): void => {
    if (!this.card.hidden) this.resizeSourceEditor();
    else if (this.selection) this.positionTriggers();
  };

  private scheduleSelection(): void {
    // An expiring shortcut must not cancel a new selection during the debounce.
    this.cancelTriggerHide();
    window.clearTimeout(this.selectionTimer);
    this.selectionTimer = window.setTimeout(() => this.captureSelection(), this.touchSelection ? 180 : 30);
  }

  private cancelTriggerHide(): void {
    window.clearTimeout(this.triggerHideTimer);
    this.triggerHideTimer = undefined;
  }

  private scheduleTriggerHide(): void {
    const seconds = this.settings.triggerAutoHideSeconds;
    if (!seconds || this.touchSelection || !this.triggers.childElementCount || this.triggerHideTimer !== undefined) return;
    this.triggerHideTimer = window.setTimeout(() => {
      this.triggerHideTimer = undefined;
      // Allow keyboard activation and a click that started just before expiry.
      if (this.root.activeElement || this.triggers.matches(":active")) this.scheduleTriggerHide();
      else this.close();
    }, seconds * 1000);
  }

  /** Look up a word without replacing the page selection or moving keyboard focus. */
  async lookupRange(range: Range): Promise<void> {
    if (this.disposed || !this.settings.enabled || this.selecting) return;
    const query = normalizeSelectionText(range.toString());
    if (!query) return;
    this.close();
    this.touchSelection = false;
    this.selection = captureRange(range);
    this.query = query;
    this.mountSelectionOverlay(this.selection);
    await this.lookup(this.settings.provider, { focus: false });
  }

  private captureSelection(): void {
    if (this.disposed || !this.settings.enabled || !this.card.hidden) return;
    const selection = this.context.captureSelection();
    const query = normalizeSelectionText(selection?.text);
    if (!selection || !query) { this.close(); return; }
    this.selection = selection; this.query = query;
    this.replacementInvalidated = false;
    this.triggers.replaceChildren();
    this.mountSelectionOverlay(selection);
    this.positionTriggers();
  }

  private mountSelectionOverlay(selection: SelectionSource): void {
    const start = selection.kind === "control" ? selection.element : selection.startNode;
    const path = translationNodePath(start);
    const parent = path.find((node): node is HTMLElement => node instanceof HTMLElement && isTopLayer(node));
    this.overlayScope?.abort();
    this.overlayScope = new AbortController();
    const signal = this.overlayScope.signal;
    // Scroll events from a component's internal scroller do not reach the document.
    for (const node of path) if (node instanceof ShadowRoot) node.addEventListener("scroll", this.onScroll, { capture: true, signal });
    if (parent) {
      const dismiss = () => { if (!isTopLayer(parent)) this.close(); };
      parent.addEventListener("close", dismiss, { signal });
      parent.addEventListener("toggle", dismiss, { signal });
    }
    if (parent !== this.overlayParent || !this.host.isConnected) {
      // Modal dialogs make their siblings inert, and auto popovers dismiss
      // when the user clicks outside them.
      this.overlayParent = parent;
      (parent ?? document.documentElement).append(this.host);
    }
  }

  private setOverlayVisible(visible: boolean): void {
    // Password managers can treat even a click-through, viewport-sized box as an obstruction.
    this.host.style.setProperty("display", visible ? "block" : "none", "important");
    if (!this.host.showPopover || !this.host.isConnected) return;
    try {
      if (visible && !this.host.matches(":popover-open")) this.host.showPopover();
      if (!visible && this.host.matches(":popover-open")) this.host.hidePopover();
    } catch { /* Keep the fixed-position fallback in embedded viewers. */ }
  }

  private positionTriggers(): void {
    if (!this.selection) return;
    if (!selectionSourceConnected(this.selection) || (this.overlayParent && !isTopLayer(this.overlayParent))) { this.close(); return; }
    const rects = this.rects();
    if (!rects.length) {
      this.triggers.replaceChildren();
      this.setOverlayVisible(false);
      return;
    }
    const last = rects[rects.length - 1];
    const view = visibleViewport();
    this.triggers.classList.toggle("touch-triggers", this.touchSelection);
    this.host.style.setProperty("z-index", String(this.touchSelection ? 2147483647 : 2147483646), "important");
    if (this.touchSelection) {
      const width = Math.max(0, Math.min(360, view.width - 24));
      this.triggers.style.cssText = `left:${view.left + (view.width - width) / 2}px;top:${Math.max(view.top + 12, view.bottom - 76)}px;width:${width}px`;
      if (!this.triggers.childElementCount) {
        const button = this.trigger("trigger-touch");
        button.textContent = this.usesTranslation(this.query) ? t("translateSelection") : t("lookUp");
        const preview = document.createElement("span"); preview.className = "selection-preview"; preview.textContent = this.query;
        const dismiss = document.createElement("button"); dismiss.type = "button"; dismiss.className = "dismiss-trigger";
        dismiss.setAttribute("aria-label", t("closeSelectionShortcut")); setHtmlContent(dismiss, uiIconMarkup("cross"));
        dismiss.addEventListener("click", () => this.close());
        this.triggers.append(preview, button, dismiss);
      }
    } else if (this.settings.style === "dot" || this.selection.kind === "control") {
      this.triggers.removeAttribute("style");
      const button = this.triggerAt(0, "trigger-dot");
      button.style.left = `${Math.max(view.left + 8, Math.min(view.right - 36, last.right + 3))}px`;
      button.style.top = `${Math.max(view.top + 8, Math.min(view.bottom - 36, last.bottom - 8))}px`;
    } else {
      this.triggers.removeAttribute("style");
      while (this.triggers.childElementCount > rects.length) this.triggers.lastElementChild?.remove();
      rects.forEach((rect, index) => {
        const button = this.triggerAt(index, "trigger-line");
        button.style.left = `${rect.left}px`; button.style.top = `${rect.bottom - 5}px`; button.style.width = `${rect.width}px`;
        button.tabIndex = index === 0 ? 0 : -1;
      });
    }
    this.setOverlayVisible(true);
    this.scheduleTriggerHide();
  }

  private triggerAt(index: number, className: string): HTMLButtonElement {
    const existing = this.triggers.children[index];
    if (existing instanceof HTMLButtonElement) return existing;
    const button = this.trigger(className);
    this.triggers.append(button);
    return button;
  }

  private rects(): DOMRect[] {
    if (!this.selection || !selectionSourceConnected(this.selection)) return [];
    const anchor = this.selection.kind === "control" ? this.selection.element : this.selection.range.commonAncestorContainer;
    const element = anchor instanceof Element ? anchor
      : anchor instanceof Text ? renderedParent(anchor) : anchor instanceof ShadowRoot ? anchor.host : null;
    const view = visibleViewport();
    const boxes = selectionSourceRects(this.selection);
    const rects = (element ? createRenderVisibilitySnapshot().clipRenderedRects(element, boxes) : boxes)
      .filter(rect => rect.width > 0 && rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom
        && rect.right > view.left && rect.left < view.right);
    const lines: DOMRect[] = [];
    for (const rect of rects) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.top - rect.top) <= 2 && Math.abs(last.bottom - rect.bottom) <= 2 && rect.left <= last.right + 3 && rect.right >= last.left) {
        lines[lines.length - 1] = new DOMRect(Math.min(last.left, rect.left), Math.min(last.top, rect.top),
          Math.max(last.right, rect.right) - Math.min(last.left, rect.left), Math.max(last.bottom, rect.bottom) - Math.min(last.top, rect.top));
      } else lines.push(rect);
    }
    return lines;
  }

  private trigger(className: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button"; button.className = className;
    const action = this.usesTranslation(this.query) ? t("translate") : t("lookUp");
    button.title = action; button.setAttribute("aria-label", `${action}“${this.query.slice(0, 100)}”`);
    button.addEventListener("click", () => {
      // A field can change focus/selection before the debounced entry point catches up.
      // Keyboard activation focuses our own button, so retain its saved selection there.
      if (!this.root.activeElement) this.captureSelection();
      void this.lookup(this.settings.provider);
    });
    return button;
  }

  private async lookup(provider: DictionaryProvider, { forceTranslation = false, focus = true, preferGlossary = true }:
    { forceTranslation?: boolean; focus?: boolean; preferGlossary?: boolean } = {}): Promise<void> {
    if (!this.query || !this.settings.enabled || this.disposed) return;
    this.cancelTriggerHide();
    const version = ++this.version;
    this.stopAudio();
    this.resetTranslation();
    this.triggers.replaceChildren();
    this.card.hidden = false;
    this.setOverlayVisible(true);
    this.sourceActions.hidden = true;
    this.sourceError.textContent = "";
    this.word.removeAttribute("aria-invalid");
    this.body.hidden = false;
    const { sourceLang, targetLang } = this.languages;
    let translating = forceTranslation || this.usesTranslation(this.query, provider);
    const glossaryTarget = this.glossaryTarget(this.query);
    const showGlossary = preferGlossary && glossaryTarget !== undefined;
    const pending = !translating && !showGlossary;
    this.setCardMode(pending ? "pending" : translating ? "translation" : "dictionary");
    this.translationService.textContent = t("translate");
    this.translationService.title = "";
    const chinese = isChineseDictionaryQuery(this.query);
    provider = dictionaryProviderForQuery(provider, this.query);
    this.providerSelect.querySelector<HTMLOptionElement>('option[value="bing"]')!.disabled = chinese || !dictionaryTarget("bing", this.query, targetLang, sourceLang);
    this.providerSelect.title = chinese && targetLang === "zh-CN" ? t("chinesePinyinAndDefinitionsProvidedByYoudao") : "";
    this.providerSelect.querySelector('option[value="glossary"]')?.remove();
    if (glossaryTarget !== undefined && !translating) this.providerSelect.append(new Option(t("glossary"), "glossary"));
    this.providerSelect.value = showGlossary && !translating ? "glossary" : provider;
    this.word.value = this.query;
    this.word.lang = chinese ? "zh-CN" : "";
    this.source.href = dictionarySourceUrl(provider, this.query, targetLang);
    this.source.textContent = t("viewIn", DICTIONARY_LABELS[provider]);
    this.body.textContent = translating ? t("translationInProgress") : "";
    this.body.setAttribute("aria-busy", "true");
    this.resizeSourceEditor();
    if (!this.positionCard()) { this.close(); return; }
    if (focus) this.card.focus({ preventScroll: true });
    const hintTimer = pending ? window.setTimeout(() => {
      if (this.canRender(version)) this.body.textContent = t("lookingUp");
    }, QUERY_HINT_DELAY_MS) : undefined;
    try {
      if (showGlossary) {
        this.card.dataset.mode = "glossary";
        this.footer.hidden = true;
        this.translationService.textContent = t("glossary");
        this.renderTranslation(glossaryTarget, version);
        return;
      }
      if (translating) { await this.translateSelection(version); return; }
      const entry = await sendRuntimeRequest<DictionaryEntry>({
        type: "LOOKUP_DICTIONARY", provider, query: this.query,
        ...(sourceLang === "auto" ? {} : { sourceLang }), ...(targetLang === "zh-CN" ? {} : { targetLang })
      });
      if (!this.canRender(version)) return;
      const queryKey = dictionaryHeadwordKey(this.query);
      const matchesPhrase = !queryKey.includes(" ") || dictionaryHeadwordKey(entry.word) === queryKey;
      if (matchesPhrase && (entry.meanings.some(meaning => meaning.definition.trim())
        || (chinese && targetLang === "zh-CN" && entry.pronunciations.some(item => item.phonetic?.trim())))) this.renderEntry(entry, version);
      else { translating = true; await this.translateSelection(version); }
    } catch (error) {
      if (version !== this.version || this.disposed) return;
      this.setCardMode(translating ? "translation" : "dictionary");
      this.resizeSourceEditor();
      this.body.replaceChildren();
      const message = document.createElement("p");
      message.className = "notice";
      message.textContent = this.errorMessage(error);
      const retry = document.createElement("button");
      retry.type = "button"; retry.textContent = t("retry"); retry.className = "retry";
      retry.addEventListener("click", () => { void this.lookup(provider, { forceTranslation: translating, preferGlossary }); });
      this.body.append(message, retry);
    } finally {
      window.clearTimeout(hintTimer);
      if (version === this.version) { this.body.removeAttribute("aria-busy"); this.positionCard(); }
    }
  }

  private updateSourceAction(): void {
    const action = this.usesTranslation(this.word.value.trim()) ? t("translate") : t("lookUp");
    this.submitSource.textContent = action;
    this.submitSource.title = this.shortcutEnabled["selection-submit"] ? `${action}（${formatLocalShortcut(this.localShortcuts["selection-submit"])}）` : action;
  }

  private submitEditedText(preferGlossary = true): void {
    if (this.disposed || this.card.hidden || !this.settings.enabled) return;
    const query = normalizeSelectionText(this.word.value);
    if (!query) {
      this.sourceActions.hidden = false;
      this.sourceError.textContent = Array.from(this.word.value.trim()).length > MAX_SELECTION_TEXT_LENGTH
        ? t("sourceTextCannotExceed5000Characters") : t("enterTextToLookUpOrTranslate");
      this.word.setAttribute("aria-invalid", "true");
      this.updateSourceAction();
      this.positionCard();
      return;
    }
    this.query = query;
    const provider = this.providerSelect.value === "bing" ? "bing"
      : this.providerSelect.value === "youdao" ? "youdao" : this.settings.provider;
    void this.lookup(provider, { focus: false, preferGlossary });
  }

  private shouldWidenCard(): boolean {
    // Compare both layouts once per submitted query, independent of the editor and viewport.
    const probe = document.createElement("div");
    probe.className = "card width-probe";
    const body = document.createElement("div");
    body.className = "body";
    const text = document.createElement("p");
    text.className = "selection-translation";
    text.textContent = this.query;
    body.append(text);
    probe.append(body);
    this.root.append(probe);
    try {
      const height = text.offsetHeight;
      const lineHeight = Number.parseFloat(window.getComputedStyle(text).lineHeight);
      if (height <= Math.ceil(lineHeight * 2)) return false;
      probe.classList.add("wide");
      return text.offsetHeight < height;
    } finally {
      probe.remove();
    }
  }

  private resizeSourceEditor(): void {
    if (this.card.hidden) return;
    const view = visibleViewport();
    this.card.classList.toggle("touch-card", this.touchSelection);
    this.card.style.maxWidth = `${Math.max(0, view.width - 24)}px`;
    const measured = Number.parseFloat(window.getComputedStyle(this.word).lineHeight);
    const lineHeight = measured >= 8 ? measured : this.card.classList.contains("translation-mode") ? 20 : 28;
    const expanded = this.root.activeElement === this.word;
    const limit = Math.max(36, Math.min(expanded ? 150 : lineHeight * 2 + 8, view.height / 3));
    this.word.style.height = "0px";
    const height = Math.min(limit, Math.max(lineHeight + 8, this.word.scrollHeight));
    this.word.style.height = `${height}px`;
    this.word.style.overflowY = this.word.scrollHeight > height ? "auto" : "hidden";
    this.positionCard();
  }

  private canRender(version: number): boolean {
    if (version !== this.version || this.disposed) return false;
    if (!this.selection || !selectionSourceConnected(this.selection)) { this.close(); return false; }
    return true;
  }

  private setCardMode(mode: "pending" | "dictionary" | "translation"): void {
    this.card.classList.toggle("translation-mode", mode === "translation");
    this.card.classList.toggle("wide", mode === "translation" && this.shouldWidenCard());
    this.card.dataset.mode = mode;
    this.providerSelect.hidden = mode !== "dictionary";
    this.translationService.hidden = mode !== "translation";
    this.footer.hidden = mode !== "dictionary";
  }

  private async translateSelection(version: number): Promise<void> {
    if (!this.canRender(version)) return;
    const settings = await this.context.getSettings();
    if (!this.canRender(version) || !this.selection) return;
    const provider = settings.providers.find(item => item.id === settings.activeProviderId && item.enabled !== false);
    if (!provider) throw new Error(t("chooseAnAvailableTranslationServiceInSettings"));
    this.translationService.textContent = provider.label;
    this.translationService.title = `${provider.label} → ${settings.targetLang}`;
    this.pendingTranslation = new AbortController();
    const result = await this.context.translate({
      texts: [this.query], providerId: provider.id,
      sourceLang: settings.sourceLang, targetLang: settings.targetLang
    }, this.selection, this.pendingTranslation.signal);
    if (!this.canRender(version)) return;
    const translated = result.translations?.[0];
    if (typeof translated !== "string" || !translated.trim()) throw new Error(t("theServiceReturnedNoTranslationTryAgain"));
    if (this.card.dataset.mode === "pending") {
      this.setCardMode("translation");
      this.resizeSourceEditor();
    }
    this.renderTranslation(translated, version, settings.targetLang);
  }

  private renderTranslation(translated: string, version: number, language = ""): void {
    this.translation = translated.trim();
    const text = document.createElement("p");
    text.className = "selection-translation";
    text.lang = language;
    text.textContent = this.translation;
    this.body.replaceChildren(text);
    this.showFavorite({ term: this.query, meanings: [], pronunciations: [], translation: this.translation }, version);
    this.updateReplacement();
  }

  private glossaryTarget(query: string, groups = this.glossaryGroups): string | undefined {
    return lookupGlossary(applicableGlossary(groups, this.context.websiteUrl()), query);
  }

  private get languages() {
    return this.context.getLanguages?.() ?? this.pageLanguages;
  }

  private usesTranslation(query: string, provider = this.settings.provider): boolean {
    const { sourceLang, targetLang } = this.languages;
    return !!this.selection && isEditorSelection(this.selection) || !isDictionarySelection(query, this.settings.queryMode)
      || !dictionaryTarget(provider, query, targetLang, sourceLang);
  }

  private resetTranslation(): void {
    this.pendingTranslation?.abort();
    this.pendingTranslation = undefined;
    this.translation = "";
    this.favoriteSnapshot = undefined;
    this.favoriteEntryId = undefined;
    this.favoriteBusy = false;
    this.favoriteButton.hidden = true;
    this.favoriteButton.disabled = false;
    this.setFavoriteStatus("");
    this.resultActions.hidden = true;
    this.replacementStatus.textContent = "";
  }

  private updateReplacement(): void {
    this.resultActions.hidden = !this.translation || !this.selection || !selectionReplacementAvailable(this.selection);
    if (this.resultActions.hidden || !this.selection) return;
    const stale = this.replacementInvalidated || !selectionSourceUnchanged(this.selection);
    this.replaceButton.disabled = stale;
    this.replacementStatus.textContent = stale ? t("theSourceTextHasChangedSelectItAgain") : "";
    this.positionCard();
  }

  private replaceSelection(): void {
    if (!this.selection || !this.translation || this.replacementInvalidated) return;
    try {
      replaceSelectionSource(this.selection, this.translation);
      this.close();
    } catch (error) {
      this.replacementStatus.textContent = this.errorMessage(error);
      this.replaceButton.disabled = !selectionSourceUnchanged(this.selection);
      this.positionCard();
    }
  }

  private errorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : t("requestFailure");
    if (message.startsWith("Unhandled message:")) return t("theExtensionBackgroundIsOutOfDateReload");
    if (message.includes("Extension context invalidated")) return t("theExtensionHasBeenUpdatedRefreshThePage");
    return message;
  }

  private renderEntry(entry: DictionaryEntry, version: number): void {
    this.setCardMode("dictionary");
    this.word.value = this.query;
    this.resizeSourceEditor();
    this.body.replaceChildren();
    const phonetics = document.createElement("div");
    phonetics.className = "phonetics";
    for (const pronunciation of entry.pronunciations) {
      const line = document.createElement("div");
      const accent = pronunciation.accent === "uk" ? t("ukAccent") : pronunciation.accent === "us" ? t("us") : pronunciation.accent === "pinyin" ? t("pinyin") : t("pronunciation");
      const label = document.createElement("span");
      label.textContent = `${accent} ${pronunciation.phonetic ? pronunciation.accent === "uk" || pronunciation.accent === "us" ? `/${pronunciation.phonetic}/` : pronunciation.phonetic : ""}`;
      if (pronunciation.accent === "pinyin") label.lang = "zh-Latn-pinyin";
      line.append(label);
      if (pronunciation.audioUrl) {
        const button = document.createElement("button");
        button.type = "button"; button.className = "speak"; setHtmlContent(button, uiIconMarkup("volume"));
        const voice = pronunciation.accent === "pinyin" ? t("chinese") : pronunciation.accent === "default" ? t("word") : t("accentPronunciationType", accent);
        button.setAttribute("aria-label", t("playPronunciation", voice));
        button.addEventListener("click", () => { void this.play(entry.provider, pronunciation.audioUrl!, button, version); });
        line.append(button);
      }
      phonetics.append(line);
    }
    if (phonetics.childElementCount) this.body.append(phonetics);
    const meanings = document.createElement("ul");
    meanings.className = "meanings";
    for (const meaning of entry.meanings) {
      const item = document.createElement("li");
      const pos = document.createElement("span");
      pos.className = "part-of-speech"; pos.textContent = meaning.partOfSpeech;
      const definition = document.createElement("span");
      if (meaning.pronunciation) {
        const reading = document.createElement("span");
        reading.className = "meaning-pronunciation"; reading.lang = "zh-Latn-pinyin";
        reading.textContent = meaning.pronunciation;
        definition.append(reading);
      }
      definition.append(document.createTextNode(meaning.definition));
      item.append(pos, definition); meanings.append(item);
    }
    if (meanings.childElementCount) this.body.append(meanings);
    else {
      const empty = document.createElement("p"); empty.className = "notice";
      empty.textContent = isChineseDictionaryQuery(this.query) ? t("noDefinitionsFoundViewTheDictionaryWebsite") : t("noDefinitionsFoundSwitchDictionariesOrViewThe");
      this.body.append(empty);
    }
    this.showFavorite({ term: this.query,
      dictionaryProvider: entry.provider, pronunciations: entry.pronunciations, meanings: entry.meanings, examples: entry.examples }, version);
  }

  private showFavorite(snapshot: VocabularySnapshot, version: number): void {
    if (Array.from(snapshot.term).length > VOCABULARY_MAX_TERM_LENGTH) return;
    this.favoriteSnapshot = snapshot;
    this.favoriteEntryId = undefined;
    this.setFavoriteStatus("");
    this.favoriteButton.hidden = false;
    this.favoriteButton.disabled = true;
    this.favoriteButton.classList.remove("is-saved");
    this.favoriteButton.setAttribute("aria-pressed", "false");
    this.favoriteButton.setAttribute("aria-label", t("saveWord"));
    setHtmlContent(this.favoriteButton, uiIconMarkup("star"));
    void sendRuntimeRequest<VocabularyEntry | null>({ type: "VOCABULARY_GET", term: snapshot.term })
      .then(entry => {
        if (!this.canRender(version) || this.favoriteSnapshot !== snapshot) return;
        this.setFavoriteState(entry, false);
      })
      .catch(error => {
        if (!this.canRender(version) || this.favoriteSnapshot !== snapshot) return;
        this.setFavoriteStatus(this.errorMessage(error), true);
        this.favoriteButton.removeAttribute("aria-pressed");
        this.favoriteButton.setAttribute("aria-label", t("retry"));
        this.favoriteButton.title = t("retry");
        this.favoriteButton.disabled = false;
      });
  }

  private setFavoriteState(entry: VocabularyEntry | null, busy: boolean): void {
    this.favoriteEntryId = entry?.id ?? null;
    this.favoriteBusy = busy;
    this.favoriteButton.disabled = busy;
    this.favoriteButton.classList.toggle("is-saved", !!entry);
    this.favoriteButton.setAttribute("aria-pressed", String(!!entry));
    this.favoriteButton.setAttribute("aria-label", t(entry ? "removeSavedWord" : "saveWord"));
    this.favoriteButton.removeAttribute("title");
    setHtmlContent(this.favoriteButton, uiIconMarkup("star"));
    this.setFavoriteStatus(busy ? t("savingWord") : entry ? t("wordSaved") : "");
  }

  private setFavoriteStatus(message: string, error = false): void {
    this.favoriteStatus.textContent = message;
    this.favoriteStatus.classList.toggle("is-error", error);
    if (!this.card.hidden) this.positionCard();
  }

  private async toggleFavorite(version: number): Promise<void> {
    if (!this.favoriteSnapshot || this.favoriteBusy || !this.canRender(version)) return;
    const snapshot = this.favoriteSnapshot;
    if (this.favoriteEntryId === undefined) {
      this.showFavorite(snapshot, version);
      return;
    }
    this.favoriteBusy = true;
    this.favoriteButton.disabled = true;
    this.setFavoriteStatus(t("savingWord"));
    try {
      if (this.favoriteEntryId) {
        await sendRuntimeRequest({ type: "VOCABULARY_DELETE", id: this.favoriteEntryId });
        if (this.canRender(version) && this.favoriteSnapshot === snapshot) this.setFavoriteState(null, false);
      } else {
        const entry = await sendRuntimeRequest<VocabularyEntry>({ type: "VOCABULARY_SAVE", entry: snapshot });
        if (this.canRender(version) && this.favoriteSnapshot === snapshot) this.setFavoriteState(entry, false);
      }
    } catch (error) {
      if (this.canRender(version) && this.favoriteSnapshot === snapshot) {
        this.favoriteBusy = false;
        this.favoriteButton.disabled = false;
        this.setFavoriteStatus(this.errorMessage(error), true);
      }
    }
  }

  private async play(provider: DictionaryProvider, url: string, button: HTMLButtonElement, version: number): Promise<void> {
    const audioVersion = ++this.audioVersion;
    this.audioRequested = true;
    button.disabled = true;
    this.audioStatus.textContent = t("loadingPronunciation");
    try {
      await sendRuntimeRequest({ type: "PLAY_DICTIONARY_AUDIO", provider, url });
      if (version === this.version && audioVersion === this.audioVersion) this.audioStatus.textContent = "";
    } catch (error) {
      if (version === this.version && audioVersion === this.audioVersion) this.audioStatus.textContent = this.errorMessage(error);
    } finally { button.disabled = false; }
  }

  private stopAudio(): void {
    this.audioVersion++;
    this.audioStatus.textContent = "";
    if (!this.audioRequested) return;
    this.audioRequested = false;
    void sendRuntimeRequest({ type: "STOP_DICTIONARY_AUDIO" }).catch(() => undefined);
  }

  private positionCard(): boolean {
    if (!this.selection || !selectionSourceConnected(this.selection) || (this.overlayParent && !isTopLayer(this.overlayParent))) return false;
    const rects = this.rects();
    const view = visibleViewport();
    const first = rects[0], last = rects[rects.length - 1];
    this.card.style.maxHeight = `${Math.max(0, view.height - 24)}px`;
    const width = this.card.offsetWidth || Math.min(360, view.width - 24);
    const height = this.card.offsetHeight || 160;
    // Retain the last available position when the source scrolls out of view.
    const top = this.touchSelection ? view.bottom - height - 12 : !last ? Number.parseFloat(this.card.style.top) || view.top + 12
      : last.bottom + 10 + height <= view.bottom - 12 ? last.bottom + 10 : first.top - height - 10;
    const left = this.touchSelection ? view.left + (view.width - width) / 2 : first?.left ?? (Number.parseFloat(this.card.style.left) || view.left + 12);
    this.card.style.left = `${Math.max(view.left + 12, Math.min(view.right - width - 12, left))}px`;
    this.card.style.top = `${Math.max(view.top + 12, Math.min(view.bottom - height - 12, top))}px`;
    return true;
  }

  close(within?: Element): void {
    if (within && (!this.selection || !within.contains(this.selection.kind === "range" ? this.selection.startNode : this.selection.element))) return;
    this.cancelTriggerHide();
    window.clearTimeout(this.selectionTimer);
    if (this.positionFrame !== undefined) window.cancelAnimationFrame(this.positionFrame);
    this.positionFrame = undefined;
    this.overlayScope?.abort();
    this.version++;
    if (this.root.activeElement instanceof HTMLElement) this.root.activeElement.blur();
    this.card.hidden = true;
    this.triggers.replaceChildren();
    this.setOverlayVisible(false);
    if (this.overlayParent || !this.host.isConnected) document.documentElement.append(this.host);
    this.overlayParent = undefined;
    this.selection = undefined;
    this.resetTranslation();
    this.query = "";
    this.stopAudio();
  }
}

let controller: SelectionTranslationController | undefined;

export function initSelectionTranslation(context = webpageSelection, initialSettings?: Promise<ExtensionSettings>): SelectionTranslationController | undefined {
  if (typeof document === "undefined" || !globalThis.chrome?.runtime?.id || controller) return controller;
  const active = new SelectionTranslationController({ ...DEFAULT_SELECTION_TRANSLATION, enabled: false }, context);
  controller = active;
  let revision = 0;
  const apply = (settings: Partial<ExtensionSettings> | undefined) => {
    active.update(normalizeSelectionTranslation(settings?.selectionTranslation), settings?.targetLang || "zh-CN", settings?.sourceLang || "auto");
    active.updateGlossary(settings?.glossaryGroups);
    active.updateShortcuts(settings?.shortcutEnabled, settings?.localShortcuts);
  };
  const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local" || !changes[SETTINGS_KEY]) return;
    revision++;
    apply(changes[SETTINGS_KEY].newValue as Partial<ExtensionSettings> | undefined);
  };
  const storageChanges = chrome.storage?.onChanged;
  storageChanges?.addListener(onChanged);
  const loading = initialSettings ?? sendRuntimeRequest<ExtensionSettings>({ type: "GET_SETTINGS" });
  void loading.then(settings => {
    if (!revision) apply(settings);
  }).catch(() => undefined);
  const onPageHide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    revision++;
    storageChanges?.removeListener(onChanged);
    window.removeEventListener("pagehide", onPageHide);
    active.dispose();
    controller = undefined;
  };
  window.addEventListener("pagehide", onPageHide);
  return active;
}
