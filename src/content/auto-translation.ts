import { chineseScriptFromText, isAutoTranslationWebsiteExcluded, languageFamily, matchesAutoTranslationSite, normalizeAutoTranslation } from "../shared/auto-translation";
import { SETTINGS_KEY } from "../shared/defaults";
import type { ExtensionSettings } from "../shared/types";
import { hasPageTranslations } from "./dom";
import { getPageTranslationState, hidePageTranslation, loadPageTranslationSettings, startPageTranslation, subscribePageTranslationState } from "./page-translation";
import { sendRuntimeRequest } from "./runtime";
import { observeDocumentSample, sampleDocumentText } from "./frame-sample";

interface AutoTranslationDependencies {
  loadSettings: () => Promise<ExtensionSettings>;
  start: (settings: ExtensionSettings) => Promise<unknown>;
  active: () => boolean;
  stop: () => void | Promise<void>;
  subscribe: typeof subscribePageTranslationState;
  detectLanguage?: (text: string) => Promise<{ languages: Array<{ language: string; percentage: number }> }>;
}

const OWNED = '.wupage-translation,.wupage-translation-pending,#wupage-floating-hitbox,#wupage-floating-menu,#wupage-debug-panel,#wupage-paragraph-highlight,[data-wupage-video],[data-wupage-video-style],[data-wupage-video-native]';

export function initAutoTranslation(overrides: Partial<AutoTranslationDependencies> = {}): () => void {
  // Site and language rules only address HTTP(S) URLs. Local files stay manual:
  // opening a personal document must not start a paid translation on its own.
  if (typeof document === "undefined" || typeof window === "undefined" || window.top !== window
    || !/^https?:$/u.test(location.protocol) || !["text/html", "application/xhtml+xml"].includes(document.contentType)) return () => {};
  const deps: AutoTranslationDependencies = {
    loadSettings: loadPageTranslationSettings,
    start: startPageTranslation,
    active: () => getPageTranslationState().active || hasPageTranslations(),
    stop: hidePageTranslation,
    subscribe: listener => subscribePageTranslationState(listener),
    detectLanguage: typeof chrome !== "undefined" && chrome.i18n?.detectLanguage ? text => chrome.i18n.detectLanguage(text) : undefined,
    ...overrides
  };
  let settings: ExtensionSettings | undefined;
  let route = new URL(location.href);
  let handled = deps.active();
  let previouslyActive = handled;
  let owned = false;
  let transitioning = false;
  let invokingStop = false;
  let generation = 0;
  let timer: number | undefined;
  let running = false;
  let dirty = false;
  let disposed = false;
  let lastSample = "";
  let stopObserving: (() => void) | undefined;

  const unsubscribe = deps.subscribe(event => {
    checkRoute();
    const active = deps.active();
    // Automatic route/rule changes include an asynchronous background stop.
    // Its notifications are not a user's request to keep the page restored.
    if (transitioning) {
      if (event === "stopped" && !invokingStop) { handled = true; owned = false; generation++; }
      previouslyActive = active; return;
    }
    if (!active && (previouslyActive || event === "stopped")) {
      handled = true; owned = false; generation++;
    } else if (active) handled = true;
    previouslyActive = active;
    if (!active && !handled) schedule();
  });

  function stopOwned(): void {
    if (owned && deps.active()) {
      transitioning = true;
      invokingStop = true;
      let stopped: void | Promise<void>;
      try { stopped = deps.stop(); } catch { stopped = undefined; } finally { invokingStop = false; }
      void Promise.resolve(stopped).catch(() => {}).finally(() => {
        transitioning = false; previouslyActive = deps.active();
        if (previouslyActive) handled = true;
        schedule();
      });
    }
    owned = false; previouslyActive = deps.active();
  }

  function checkRoute(): void {
    if (location.href === route.href) return;
    const previous = route;
    route = new URL(location.href);
    const config = settings?.autoTranslation;
    const siteMatch = config && matchesAutoTranslationSite(config, route.href);
    // Discourse writes the visible post number to history. Removing translations
    // changes post heights and can make the forum switch right back (#145).
    if (isDiscourseReadingProgress(previous, route)
      && (!config || matchesAutoTranslationSite(config, previous.href) === siteMatch)) return;
    generation++; lastSample = "";
    // A selected site/path still owns this same document. Its existing DOM
    // observer already handles new posts, including replies arriving later.
    if (owned && deps.active() && siteMatch) return;
    stopOwned(); handled = deps.active();
  }

  function schedule(): void {
    if (disposed || handled || !settings?.autoTranslation?.enabled || isAutoTranslationWebsiteExcluded(settings.autoTranslation, location.href) || document.visibilityState === "hidden") return;
    if (transitioning) return;
    if (running) { dirty = true; return; }
    if (timer !== undefined) return;
    timer = window.setTimeout(() => { timer = undefined; void evaluate(); }, 350);
  }

  async function evaluate(): Promise<void> {
    if (disposed || handled || transitioning || !settings || document.visibilityState === "hidden") return;
    running = true; dirty = false;
    const version = generation;
    const current = settings;
    try {
      if (deps.active()) { handled = true; return; }
      const config = normalizeAutoTranslation(current.autoTranslation);
      if (!config.enabled || isAutoTranslationWebsiteExcluded(config, location.href)) return;
      const siteMatch = matchesAutoTranslationSite(config, location.href);
      if (!siteMatch && !config.nonTargetLanguage) return;
      const localSample = sampleDocumentText(true);
      const samples = [localSample];
      if ((!siteMatch || !localSample) && !overrides.start && chrome.runtime?.id
        && typeof chrome.runtime.onMessage?.addListener === "function") {
        const frames = await sendRuntimeRequest<unknown>({ type: "FRAME_SESSION_SAMPLES" }).catch(() => []);
        if (Array.isArray(frames)) samples.push(...frames.filter((sample): sample is string => typeof sample === "string"));
      }
      if (!samples.some(sample => sample.trim())) return;
      if (!siteMatch) {
        const candidates = samples.filter(sample => sample.length >= 40);
        if (!candidates.length) return;
        const signature = `${document.documentElement.lang}\n${current.targetLang}\n${candidates.join("\n")}`;
        if (signature === lastSample) return;
        const targetFamily = languageFamily(current.targetLang);
        const target = targetFamily === "zh" ? "zh-Hans" : targetFamily;
        let foreign = false;
        for (const sample of candidates) {
          let language = "";
          if (deps.detectLanguage) {
            const result = await deps.detectLanguage(sample);
            const best = result.languages[0];
            if (best && best.percentage >= 70 && best.language !== "und") language = languageFamily(best.language);
          } else language = languageFamily(document.documentElement.lang);
          if (disposed || version !== generation) return;
          if (language === "zh" && (target === "zh-Hans" || target === "zh-Hant")) {
            language = chineseScriptFromText(sample) ?? "";
            if (!language) {
              const declared = languageFamily(document.documentElement.lang);
              if (declared === "zh-Hans" || declared === "zh-Hant") language = declared;
            }
          }
          if (language && language !== "und" && language !== target) { foreign = true; break; }
        }
        if (!foreign) {
          lastSample = signature; return;
        }
      }
      if (disposed || version !== generation || handled || deps.active() || document.hidden) return;
      // Unrelated mutations (clocks, menus, animation classes) must not starve
      // asynchronous language detection. Recheck only the sample that mattered.
      if (dirty && localSample) {
        const currentSample = sampleDocumentText(true);
        if (!currentSample || (!siteMatch && currentSample !== localSample)) return;
      }
      handled = true; owned = true;
      await deps.start(current);
    } catch { /* Leave failures to the existing translation state; never retry automatically. */ }
    finally { running = false; if (dirty) schedule(); }
  }

  function applySettings(value: ExtensionSettings, initial = false): void {
    const config = normalizeAutoTranslation(value.autoTranslation);
    const identity = (entry: ExtensionSettings | undefined): string => JSON.stringify([entry?.autoTranslation, entry?.sourceLang, entry?.targetLang]);
    const changed = identity(settings) !== identity({ ...value, autoTranslation: config });
    const rulesChanged = JSON.stringify(settings?.autoTranslation) !== JSON.stringify(config);
    const stopped = handled && !owned && !deps.active();
    generation++;
    // Language changes must not resume a page the user explicitly restored.
    if (changed) { stopOwned(); handled = deps.active() || stopped && (initial || !rulesChanged); lastSample = ""; }
    settings = { ...value, autoTranslation: config };
    if (config.enabled && !isAutoTranslationWebsiteExcluded(config, location.href)) {
      stopObserving ??= observeDocumentSample(observer);
    } else {
      stopObserving?.(); stopObserving = undefined; dirty = false;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    }
    schedule();
  }

  const observer = new MutationObserver(records => {
    checkRoute();
    if (records.every(record => (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(OWNED))) return;
    if (!handled) schedule();
  });
  const storageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "local") return;
    const value = changes[SETTINGS_KEY]?.newValue as ExtensionSettings | undefined;
    if (value) applySettings(value);
  };
  chrome.storage?.onChanged?.addListener(storageChanged);
  const pageChanged = (): void => { checkRoute(); schedule(); };
  const visibilityChanged = (): void => { generation++; if (document.visibilityState !== "hidden") pageChanged(); };
  const pageHidden = (event: PageTransitionEvent): void => {
    if (event.persisted) { generation++; if (timer !== undefined) clearTimeout(timer); timer = undefined; }
    else dispose();
  };
  window.addEventListener("popstate", pageChanged);
  window.addEventListener("hashchange", pageChanged);
  window.addEventListener("pageshow", pageChanged);
  window.addEventListener("pagehide", pageHidden);
  document.addEventListener("visibilitychange", visibilityChanged);
  void deps.loadSettings().then(value => { if (!disposed && !settings && value) applySettings(value, true); }).catch(() => {});

  function dispose(): void {
    if (disposed) return;
    disposed = true; generation++;
    if (timer !== undefined) clearTimeout(timer);
    stopObserving?.(); unsubscribe();
    chrome.storage?.onChanged?.removeListener?.(storageChanged);
    window.removeEventListener("popstate", pageChanged);
    window.removeEventListener("hashchange", pageChanged);
    window.removeEventListener("pageshow", pageChanged);
    window.removeEventListener("pagehide", pageHidden);
    document.removeEventListener("visibilitychange", visibilityChanged);
  }
  return dispose;
}

function isDiscourseReadingProgress(previous: URL, next: URL): boolean {
  if (previous.origin !== next.origin || previous.search !== next.search || previous.hash !== next.hash) return false;
  const topicPath = /^(\/t\/[^/]+\/\d+)(?:\/\d+)?\/?$/u;
  const topic = topicPath.exec(previous.pathname)?.[1];
  if (!topic || topic !== topicPath.exec(next.pathname)?.[1]) return false;
  return next.hostname === "forums.unrealengine.com"
    || Boolean(document.head?.querySelector('meta[name="generator"][content^="Discourse "]'));
}
