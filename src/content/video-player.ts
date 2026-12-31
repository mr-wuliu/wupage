import { t } from "../shared/i18n";
import { ocrSettingsIdentity } from "../shared/ocr-service";
import { glossaryIdentity } from "../shared/glossary";
import { hasExtensionContext } from "../shared/extension-context";
import { VideoView } from "./video-view";
import { VideoRequests } from "./video-requests";
import { PlayerFrameTranslation } from "./video-frame";
import { sendRuntimeRequest } from "./runtime";
import { SETTINGS_KEY } from "../shared/defaults";
import { TARGET_LANGUAGES } from "../shared/languages";
import { createSettingsSnapshot } from "../shared/settings-snapshot";
import { getEffectiveProviderPerformance } from "../shared/performance";
import type { ExtensionSettings } from "../shared/types";
import { DEFAULT_VIDEO_LAYOUT, normalizeVideoTranslation, sameVideoLanguage, type VideoSubtitleLayout, type VideoTranslationSettings } from "../shared/video";
import { loadPageSubtitles, pageSubtitleCatalogue } from "../video/bridge-client";
import { captionElements, mediaKey, renderedCaption, selectedNativeTrack, type VideoPlatform } from "../video/platforms";
import { VIDEO_BRIDGE_CHANNEL, type PageSubtitleCatalogue } from "../video/site-cues";
import { MAX_SUBTITLE_CUES, MAX_SUBTITLE_FILE_BYTES, nativeSubtitleCues, parseSubtitles, serializeSrt,
  SubtitleTranslator, translateSubtitleTrack, waitForNativeSubtitleTrack, type SubtitleCue } from "../video/subtitles";
import { LiveSubtitleTranslator } from "../video/live-subtitles";
import { playerControlDock, playerControlObstacles, playerControlScope, playerControlsVisible, playerContains, type PlayerControlDock } from "../video/player-controls";
import { hasXFullscreenControl, isXVideoHost, xPlayerScope } from "../video/x-player";
import { activeTranslationProvider } from "../shared/translation-identity";

interface ExportTrack {
  cues: SubtitleCue[];
  language: string;
  timeline?: SubtitleTranslator;
}

interface SubtitleExportJob {
  controller: AbortController;
  settings?: ExtensionSettings;
}

// The first catalogue request often races the player's own CC request.
// Retry early, then back off if only rendered captions are available.
const YOUTUBE_RETRY_MS = [480, 1500, 3500, 7000, 15000, 30000];

export class PlayerSubtitleController {
  readonly view: VideoView;
  private readonly frameTranslation: PlayerFrameTranslation;
  enabled = false;
  private resumeOnReplacement = false;
  private disposed = false;
  private settings?: ExtensionSettings;
  private readonly settingsSnapshot = createSettingsSnapshot(() => sendRuntimeRequest<ExtensionSettings>({ type: "GET_SETTINGS" }));
  private preferences = normalizeVideoTranslation(undefined);
  private timeline?: SubtitleTranslator;
  private nativeTrack?: TextTrack;
  private timelineHasCues = false;
  private live?: LiveSubtitleTranslator;
  private captionObserver?: MutationObserver;
  private captionRoot?: Element;
  private requests?: VideoRequests;
  private phase: "idle" | "loading" | "active" | "waiting" | "error" = "idle";
  private reportedError = "";
  private sourceError = "";
  private controller?: AbortController;
  private epoch = 0;
  private key = mediaKey();
  private source = "auto";
  private sourceLanguage = "auto";
  private loadedPageTrack?: { id: string; key: string; cues: SubtitleCue[] };
  private catalogue?: PageSubtitleCatalogue;
  private imported?: { name: string; cues: SubtitleCue[] };
  private subtitleExport?: SubtitleExportJob;
  private loadingExportTrack?: { track: TextTrack; restoreDisabled: boolean };
  private offset = 0;
  private clock?: ReturnType<typeof setInterval>;
  private controlsTimer?: ReturnType<typeof setTimeout>;
  private pointerOnToolbar = false;
  private controlsPointerEvents?: { target: HTMLElement; controller: AbortController };
  private started = 0;
  private suppressUntil = 0;
  private nextCatalogue = 0;
  private catalogueFailures = 0;
  private catalogueEpoch = 0;
  private originalModes: Array<{ track: TextTrack; mode: TextTrackMode }> = [];
  private nativeToggled = false;
  private nativeAttempts = 0;
  private lastNativeAttempt = 0;
  private nativeFullscreenTrack?: TextTrack;
  private nativeFullscreenCue?: VTTCue;
  private hiddenCaptions = new Map<HTMLElement, string | null>();
  private readonly nativeStyle = new CSSStyleSheet();
  private nativeStyleRoot?: Document | ShadowRoot;
  private readonly cleanups: Array<() => void> = [];
  private saveQueue: Promise<void> = Promise.resolve();
  private settingsRevision = 0;
  private originalPosition: { value: string; priority: string } | undefined;
  private readonly viewportPinned: boolean;
  private nativeDock?: PlayerControlDock;
  private controlsScanned = false;
  private controlsObserver?: MutationObserver;
  private readonly xPlayer: boolean;
  private readonly controlsScope: HTMLElement;

  constructor(readonly video: HTMLVideoElement, readonly container: HTMLElement, readonly platform?: VideoPlatform,
    private autoStart = true, floatingControls?: { hidden: boolean; dismiss: () => void }) {
    this.xPlayer = isXVideoHost();
    this.controlsScope = (this.xPlayer ? xPlayerScope(video) : playerControlScope(video, container, platform)) ?? container;
    this.view = new VideoView({
      toggle: () => { if (this.enabled) this.stop(); else void this.start(); },
      dismiss: floatingControls?.dismiss,
      frame: () => { void this.frameTranslation.toggle(); },
      retry: () => { void this.start(); },
      source: id => { this.subtitleExport?.controller.abort(); this.source = id; if (this.enabled) void this.start(); },
      settings: patch => this.save(patch),
      preferences: patch => {
        this.save({}, patch);
      },
      layout: layout => this.save({}, undefined, layout),
      import: file => { void this.importFile(file); },
      exportSubtitles: () => { void this.exportSubtitles(); },
      offset: value => { this.offset = value; this.live?.reset(); this.tick(); }
    }, this.site);
    this.view.setFloatingControlsHidden(floatingControls?.hidden ?? false);
    this.frameTranslation = new PlayerFrameTranslation(video, this.view, () => this.settingsSnapshot.read());
    // A media document lays out its <video> against the body box. Making the body
    // positioned shrinks that box to zero height, which collapses the video to 0x0
    // (the whole page turns black). Pin the overlay to the viewport instead.
    this.viewportPinned = (document.contentType ?? "").startsWith("video/") && (container === document.body || container === document.documentElement);
    if (!this.viewportPinned && getComputedStyle(container).position === "static") {
      this.originalPosition = { value: container.style.getPropertyValue("position"), priority: container.style.getPropertyPriority("position") };
      container.style.setProperty("position", "relative");
    }
    this.nativeStyle.replaceSync(`
      [data-wupage-video-native="${this.view.id}"] { opacity: 0 !important; }
      video[data-wupage-video-cues="${this.view.id}"]::cue { color: transparent; background-color: transparent; text-shadow: none; }
    `);
    container.append(this.view.host);
    this.on(video, "timeupdate", () => this.tick()); this.on(video, "pause", () => this.tick()); this.on(video, "playing", () => this.tick());
    this.on(video, "seeking", () => { this.suppressUntil = Date.now() + 160; this.live?.reset(); this.clearCaption(); this.timeline?.update(video.currentTime - this.offset); });
    this.on(video, "seeked", () => { this.suppressUntil = Date.now() + 100; this.clearCaption(); });
    this.on(video, "emptied", () => {
      this.subtitleExport?.controller.abort();
      this.imported = undefined; this.source = "auto"; this.catalogue = undefined;
      this.changedVideo();
    });
    this.on(video, "loadedmetadata", () => this.changedVideo());
    if (typeof video.textTracks.addEventListener === "function") {
      this.on(video.textTracks, "addtrack", () => this.populateTracks());
      this.on(video.textTracks, "removetrack", () => this.populateTracks());
    }
    this.on(video, "enterpictureinpicture", () => { this.clearCaption(); this.view.tell(t("inPictureInPictureBilingualSubtitlesAreAvailable")); });
    this.on(document, "fullscreenchange", () => { this.position(); this.showControls(); this.tick(); });
    this.on(window, "resize", () => { this.controlsScanned = false; this.position(); });
    this.on(container, "click", event => {
      const target = event.target;
      if (!(target instanceof Element) || !event.isTrusted) return;
      if (target.closest(this.platform?.toggle || ".wupage-no-caption-toggle")) this.nativeToggled = false;
      if (this.platform?.id === "youtube" && target.closest(".ytp-subtitles-button")?.getAttribute("aria-pressed") === "false") this.stop();
      if (this.enabled && target.closest("[class*='subtitle'],[class*='caption']")) {
        this.nextCatalogue = 0; this.catalogueFailures = 0;
      }
    });
    chrome.storage?.onChanged?.addListener(this.settingsChanged);
    this.cleanups.push(() => { if (hasExtensionContext()) chrome.storage?.onChanged?.removeListener?.(this.settingsChanged); });
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => { this.controlsScanned = false; this.position(); }) : undefined;
    resize?.observe(video); resize?.observe(container); this.cleanups.push(() => resize?.disconnect());
    const controls = new MutationObserver(records => {
      if (records.some(record => !(record.target instanceof Element) || !record.target.closest('[id^="wupage-"]'))) this.mountControls(true);
    });
    this.controlsObserver = controls;
    controls.observe(this.controlsScope, this.controlsObservation);
    this.cleanups.push(() => controls.disconnect());
    this.on(container, "transitionend", () => this.mountControls(), true);
    this.on(container, "animationend", () => this.mountControls(), true);
    this.populateTracks(); this.position(); this.showControls();
    void this.settingsSnapshot.read().then(settings => {
      if (this.disposed) return;
      this.applySettings(settings);
      if (this.preferences.enabled && !this.enabled && this.autoStart && this.preferences.enabledSites.includes(this.site) && (window === window.top || !this.video.paused)) void this.start();
    }).catch(() => undefined);
  }

  get site(): string { return this.platform?.id ?? location.hostname; }
  get wantsTranslation(): boolean { return this.enabled || this.resumeOnReplacement; }
  get connected(): boolean {
    if (this.disposed || !this.video.isConnected || !this.container.isConnected || !this.view.host.isConnected) return false;
    let node: Node | null = this.video;
    while (node) {
      if (node === this.container) return true;
      node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
    }
    return false;
  }
  open(): void {
    this.setFloatingControlsHidden(false); this.position(); this.showControls();
    if (!this.enabled) void this.start(); else this.view.setPanel(true);
  }

  setFloatingControlsHidden(hidden: boolean): void {
    const hadFloatingControls = this.view.hasFloatingControls;
    this.view.setFloatingControlsHidden(hidden);
    if (!hadFloatingControls && this.view.hasFloatingControls) this.mountControls();
    if (hidden) this.pointerOnToolbar = false;
  }

  private on(target: EventTarget, type: string, callback: EventListener, capture = false): void {
    const listener: EventListener = event => { if (this.activeContext()) callback(event); };
    target.addEventListener(type, listener, capture); this.cleanups.push(() => target.removeEventListener(type, listener, capture));
  }

  private activeContext(): boolean {
    if (this.disposed) return false;
    if (!hasExtensionContext()) { this.dispose(); return false; }
    return true;
  }

  private watchPointerControls(target: HTMLElement): void {
    if (this.controlsPointerEvents?.target === target) return;
    this.controlsPointerEvents?.controller.abort();
    const controller = new AbortController();
    this.controlsPointerEvents = { target, controller };
    const { signal } = controller;
    const pointer = (event: PointerEvent) => { if (this.activeContext()) this.updatePointerControls(event); };
    target.addEventListener("pointermove", pointer, { capture: true, passive: true, signal });
    target.addEventListener("pointerenter", pointer, { signal });
    target.addEventListener("pointerdown", pointer, { capture: true, signal });
    target.addEventListener("pointerleave", event => {
      if (!this.activeContext() || event.pointerType === "touch") return;
      this.pointerOnToolbar = false;
      this.view.setControls(false);
    }, { signal });
  }

  private updatePointerControls(event: PointerEvent): void {
    if (!this.view.hasFloatingControls || this.view.host.hidden) return;
    if (event.pointerType !== "touch") {
      this.pointerOnToolbar = this.view.pointerNearToolbar(event.clientX, event.clientY);
      clearTimeout(this.controlsTimer);
      this.view.setControls(this.pointerOnToolbar);
      return;
    }
    this.pointerOnToolbar = false;
    const { left, top, right, bottom } = this.video.getBoundingClientRect();
    if (event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom) this.showControls();
    else this.view.setControls(false);
  }

  private showControls(): void {
    if (!this.view.hasFloatingControls) return;
    clearTimeout(this.controlsTimer); this.view.setControls(true);
    if (!this.nativeDock) this.mountControls();
    this.controlsTimer = setTimeout(() => { if (!this.pointerOnToolbar) this.view.setControls(false); }, 2600);
  }

  async start(): Promise<void> {
    if (!this.activeContext() || !this.video.isConnected) return;
    this.clearSession(false); this.enabled = true; this.phase = "loading"; this.started = Date.now();
    const epoch = ++this.epoch;
    const controller = new AbortController(); this.controller = controller;
    this.key = mediaKey(); this.catalogue = undefined; this.loadedPageTrack = undefined; this.nativeAttempts = 0;
    this.nextCatalogue = Infinity; this.catalogueFailures = 0;
    this.view.setState(true, "loading", t("readingPlayerSubtitles")); this.showControls();
    try {
      const settings = await this.settingsSnapshot.read();
      if (!this.valid(epoch)) return;
      this.applySettings(settings);
      if (!this.preferences.enabled) { this.stop(); return; }
      const provider = settings.providers.find(entry => entry.id === settings.activeProviderId);
      if (!provider || provider.enabled === false) throw new Error(t("chooseAnAvailableTranslationServiceFirst"));
      this.clock = setInterval(() => this.tick(), 120);
      if (this.imported && this.source === "file") this.useTimeline(() => this.imported?.cues ?? [], settings.sourceLang);
      else {
        const tracks = this.nativeTracks();
        const track = this.source.startsWith("native:") ? tracks[Number(this.source.slice(7))]
          : this.source.startsWith("page:") ? undefined : this.chooseNative(tracks);
        if (track) this.useNative(track);
        else if (!this.source.startsWith("page:")) this.useRendered();
      }
      this.populateTracks(); this.tick();
      if (this.platform?.bridge && !this.source.startsWith("native:") && this.source !== "file") {
        await this.readPageTrack(epoch);
      }
      if (this.valid(epoch)) { this.phase = "active"; this.tick(); }
    } catch (error) {
      if (!this.valid(epoch) || controller.signal.aborted) return;
      this.phase = "error"; this.state(error instanceof Error ? error.message : String(error)); this.view.setPanel(true);
    }
  }

  private nativeTracks(): TextTrack[] { return Array.from(this.video.textTracks).filter(track => ["subtitles", "captions"].includes(track.kind) && track !== this.nativeFullscreenTrack); }
  private chooseNative(tracks: TextTrack[], preferred = this.preferredSource(this.settings)): TextTrack | undefined {
    return selectedNativeTrack(this.container, this.platform, tracks) || tracks.find(track => track.mode === "showing") || tracks.find(track => track.mode === "hidden" && (track.cues?.length ?? 0) > 0)
      || tracks.find(track => preferred && preferred !== "auto" && track.language.startsWith(preferred.split("-")[0]))
      || tracks.find(track => track.language.startsWith("en")) || tracks[0];
  }

  private useNative(track: TextTrack): void {
    for (const entry of this.nativeTracks().filter(candidate => candidate === track || candidate.mode === "showing")) {
      const original = this.originalModes.find(candidate => candidate.track === entry);
      const exportLoading = this.loadingExportTrack;
      if (!original) this.originalModes.push({ track: entry, mode: exportLoading?.track === entry && exportLoading.restoreDisabled ? "disabled" : entry.mode });
      else if (entry.mode !== "hidden") original.mode = entry.mode;
      entry.mode = "hidden";
    }
    let list: TextTrackCueList | null = null; let length = -1; let cues: SubtitleCue[] = [];
    this.useTimeline(() => {
      const current = track.cues;
      if (current !== list || (current?.length ?? 0) !== length) {
        list = current; length = current?.length ?? 0;
        cues = nativeSubtitleCues(current);
      }
      return cues;
    }, track.language || this.settings!.sourceLang);
    this.nativeTrack = track;
  }

  private useTimeline(cues: () => SubtitleCue[], language: string): void {
    this.nativeTrack = undefined;
    this.view.host.dataset.subtitleSource = "timeline";
    const canReuse = !sameVideoLanguage(language, this.settings!.targetLang)
      && (this.sourceLanguage === "auto" || sameVideoLanguage(this.sourceLanguage, language));
    const previous = canReuse ? this.live?.current() : undefined;
    this.disconnectCaptions();
    this.timeline?.dispose(); this.live?.dispose(); this.requests?.cancel();
    this.live = undefined; this.sourceLanguage = language;
    this.requests = new VideoRequests(this.settings!, language);
    const requests = this.requests;
    const { concurrency } = getEffectiveProviderPerformance(this.settings!);
    this.timeline = new SubtitleTranslator(() => {
      const value = cues(); this.timelineHasCues = value.length > 0; return value;
    }, (texts, signal) => requests.translate(texts, signal), () => this.paint(), concurrency, previous);
  }

  private useRendered(): void {
    this.nativeTrack = undefined;
    this.view.host.dataset.subtitleSource = "live";
    this.sourceLanguage = this.settings!.sourceLang;
    this.requests = new VideoRequests(this.settings!, this.sourceLanguage);
    const requests = this.requests;
    this.live = new LiveSubtitleTranslator((texts, signal) => requests.translate(texts, signal), () => this.paint(),
      getEffectiveProviderPerformance(this.settings!).concurrency);
    if (this.platform?.id === "youtube") {
      window.addEventListener("message", event => {
        if (!this.live || event.source !== window || event.origin !== location.origin || event.data?.channel !== VIDEO_BRIDGE_CHANNEL
          || event.data.direction !== "available" || event.data.key !== this.key) return;
        this.catalogueFailures = 0;
        this.nextCatalogue = Math.min(this.nextCatalogue, Date.now() + YOUTUBE_RETRY_MS[0]);
      }, { signal: this.controller!.signal });
    }
    this.enableRenderedCaptions();
  }

  private disconnectCaptions(): void {
    this.captionObserver?.disconnect();
    this.captionObserver = undefined; this.captionRoot = undefined;
  }

  private watchYouTubeCaptions(): void {
    if (!this.live || this.platform?.id !== "youtube" || this.captionRoot?.isConnected) return;
    this.disconnectCaptions();
    const root = this.container.querySelector(this.platform.captions);
    if (!root) return;
    this.captionRoot = root;
    // Observe just the text layer. Video ticks still handle replacement of
    // the layer, but words need not wait for the next 120 ms layout pass.
    this.captionObserver = new MutationObserver(() => {
      if (!this.activeContext() || !this.live || this.video.seeking || Date.now() < this.suppressUntil
        || this.advertising() || !this.connected || mediaKey() !== this.key
        || (this.video.paused && document.visibilityState === "hidden")) return;
      this.live.update(renderedCaption(this.container, this.platform));
    });
    this.captionObserver.observe(root, { childList: true, characterData: true, subtree: true });
  }

  private enableRenderedCaptions(): void {
    if (this.nativeAttempts >= 2 || this.advertising() || Date.now() - this.lastNativeAttempt < 3000) return;
    const button = this.platform?.id === "youtube" ? this.container.querySelector<HTMLElement>(".ytp-subtitles-button") : null;
    if (button?.getAttribute("aria-pressed") === "false") {
      this.nativeAttempts++; this.lastNativeAttempt = Date.now(); button.click(); this.nativeToggled = true;
    }
  }

  private preferredSource(settings: ExtensionSettings | undefined): string {
    const preferred = normalizeVideoTranslation(settings?.videoTranslation).preferredSource;
    return preferred !== "auto" ? preferred : settings?.sourceLang ?? "auto";
  }

  private choosePageTrack(catalogue: PageSubtitleCatalogue, source: string, preferred: string) {
    if (source.startsWith("page:")) return catalogue.tracks.find(track => track.id === source.slice(5));
    return catalogue.tracks.find(track => track.id === catalogue.selected)
      || catalogue.tracks.find(track => preferred !== "auto" && track.language.startsWith(preferred.split("-")[0]))
      || catalogue.tracks.find(track => sameVideoLanguage(track.language, "en") && !track.automatic)
      || catalogue.tracks.find(track => sameVideoLanguage(track.language, "en")) || catalogue.tracks[0];
  }

  private async readPageTrack(epoch: number): Promise<void> {
    if (!this.valid(epoch) || this.catalogueEpoch === epoch) return;
    this.catalogueEpoch = epoch;
    this.nextCatalogue = Date.now() + (this.platform?.id === "youtube" ? 3500 : 20_000);
    try {
      const catalogue = await pageSubtitleCatalogue(this.controller?.signal);
      if (!this.valid(epoch)) return;
      if (catalogue?.key !== this.key || !catalogue.tracks.length) {
        if (this.source.startsWith("page:")) throw new Error(t("theSubtitleListHasChanged"));
        return;
      }
      this.catalogue = catalogue; this.populateTracks();
      const selected = this.choosePageTrack(catalogue, this.source, this.preferredSource(this.settings));
      if (!selected) {
        if (this.source.startsWith("page:")) throw new Error(t("theSelectedSubtitleTrackWasRemoved"));
        return;
      }
      if (this.loadedPageTrack?.id === selected.id) return;
      const payload = await loadPageSubtitles(selected.id, this.controller?.signal);
      if (!this.valid(epoch)) return;
      if (payload.key !== this.key || !payload.cues.length) throw new Error(t("theSelectedSubtitleTrackReturnedNoContent"));
      this.catalogueFailures = 0;
      this.loadedPageTrack = { id: selected.id, ...payload }; this.useTimeline(() => payload.cues, selected.language); this.phase = "active"; this.tick();
    } catch {
      if (this.valid(epoch) && this.source.startsWith("page:")) {
        this.sourceError = t("couldNotReadTheSelectedTrackEnableIts");
        this.clearCaption(); throw new Error(this.sourceError);
      }
      // The rendered source continues translating when full tracks need site authorization.
    } finally {
      if (this.catalogueEpoch === epoch) {
        this.catalogueEpoch = 0;
        if (this.platform?.id === "youtube" && this.live && this.source === "auto" && this.nextCatalogue) {
          const delay = YOUTUBE_RETRY_MS[Math.min(this.catalogueFailures++, YOUTUBE_RETRY_MS.length - 1)];
          this.nextCatalogue = Date.now() + delay;
        }
      }
    }
  }

  private populateTracks(): void {
    this.view.tracks([
      ...this.nativeTracks().map((track, index) => ({ id: `native:${index}`, label: track.label || track.language || t("subtitles", index + 1) })),
      ...(this.catalogue?.tracks.map(track => ({ id: `page:${track.id}`, label: track.label })) ?? []),
      ...(this.imported ? [{ id: "file", label: this.imported.name }] : [])
    ], this.source);
  }

  private advertising(): boolean { return this.platform?.id === "youtube" && this.container.classList.contains("ad-showing"); }

  private tick(): void {
    if (!this.activeContext() || !this.enabled) return;
    if (!this.connected) { this.dispose(true); return; }
    // The clock fires more than eight times a second. A paused video in a
    // background tab cannot change anything a user could see, and the state is
    // re-read by the next tick once the tab or the player resumes.
    if (this.video.paused && document.visibilityState === "hidden") return;
    if (mediaKey() !== this.key) { this.changedVideo(); return; }
    this.position();
    if (this.video.seeking || Date.now() < this.suppressUntil || this.advertising()) { this.live?.reset(); this.clearCaption(); return; }
    try {
      if (this.source === "auto") {
        const tracks = this.nativeTracks(), current = this.nativeTrack;
        const selected = selectedNativeTrack(this.container, this.platform, tracks);
        // Native fullscreen controls can disable the source when our replacement
        // track becomes visible. Keep reading it without changing its saved mode.
        if (current?.mode === "disabled" && (selected === current || this.nativeFullscreenTrack?.mode === "showing")) current.mode = "hidden";
        const changed = current && (current.mode === "disabled" || !tracks.includes(current)
          || (current.language || this.settings!.sourceLang) !== this.sourceLanguage
          || (selected && selected !== current)
          || tracks.some(track => track !== current && track.mode === "showing"));
        if (!this.timeline || changed) {
          const track = this.chooseNative(tracks);
          if (track && (track !== current || (track.language || this.settings!.sourceLang) !== this.sourceLanguage)) {
            this.live?.reset(); this.useNative(track); this.populateTracks();
          }
        }
      }
      if (this.timeline) this.timeline.update(this.video.currentTime - this.offset);
      else {
        this.enableRenderedCaptions();
        this.watchYouTubeCaptions();
        if (!this.live?.update(renderedCaption(this.container, this.platform))) this.paint();
      }
      if (this.platform?.bridge && this.source === "auto" && !this.imported && !this.advertising()
        && Date.now() >= this.nextCatalogue) void this.readPageTrack(this.epoch);
    } catch (error) {
      this.phase = "error"; this.state(error instanceof Error ? error.message : t("subtitlesTemporarilyUnavailableTryAgain"));
    }
  }

  private paint(): void {
    if (!this.activeContext() || !this.enabled) return;
    const progressive = this.preferences.displayMode === "western";
    const value = this.timeline?.current(progressive) ?? this.live?.current(progressive) ?? { source: "", translation: "" };
    const error = this.sourceError || this.timeline?.error || this.live?.error;
    if (this.advertising() || this.video.seeking || Date.now() < this.suppressUntil) { this.clearCaption(); return; }
    // Rendered ASR captions have no future timestamps: follow the newest page
    // rather than replaying the beginning whenever a rolling window grows.
    const progress = this.timeline?.progress() ?? 1;
    const shown = this.view.render(value.source, value.translation, this.preferences, progress);
    this.hideNative(!!shown.translation || !!shown.source);
    this.renderNativeFullscreen(shown.source, shown.translation);
    if (error) { this.phase = "error"; this.state(t("translationTemporarilyUnavailable", error)); }
    else if (!value.source && Date.now() - this.started > 2500 && !this.loadedPageTrack && (!this.timeline || !this.timelineHasCues)) {
      const message = this.timeline ? t("sourceSubtitlesAreNotReadyEnableThemIn")
        : this.platform?.id === "bilibili" ? t("enableSubtitlesInThePlayerSomeTracksRequire") : t("enableCcOrSubtitlesInThePlayerTranslation");
      if (this.phase !== "waiting") this.view.tell(message);
      this.phase = "waiting"; this.state(message);
    } else if (this.phase !== "loading") {
      this.phase = "active";
      const target = TARGET_LANGUAGES.find(language => language.code === this.settings?.targetLang)?.label ?? this.settings?.targetLang;
      this.state(`${this.platform?.label ?? t("videoSubtitles")} · ${target} · ${this.video.paused ? t("paused") : t("translating")}`);
    }
  }

  private renderNativeFullscreen(source: string, translation: string): void {
    if (document.fullscreenElement !== this.video) {
      if (this.nativeFullscreenTrack) this.nativeFullscreenTrack.mode = "disabled";
      return;
    }
    if (!this.nativeFullscreenTrack) this.nativeFullscreenTrack = this.video.addTextTrack("subtitles", t("wupageBilingual"), this.settings?.targetLang);
    const track = this.nativeFullscreenTrack;
    const original = this.preferences.showOriginal && source !== translation ? source : "";
    const text = translation ? (this.preferences.originalPosition === "below" ? [translation, original] : [original, translation]).filter(Boolean).join("\n") : source;
    const align = this.preferences.displayMode === "western" ? "left" : "center";
    if (this.nativeFullscreenCue?.text === text && this.nativeFullscreenCue.align === align && this.nativeFullscreenCue.endTime > this.video.currentTime) {
      track.mode = "showing";
      return;
    }
    if (this.nativeFullscreenCue) { try { track.removeCue(this.nativeFullscreenCue); } catch { /* Media source replacement clears cues. */ } }
    this.nativeFullscreenCue = undefined;
    if (text) {
      const cue = new VTTCue(Math.max(0, this.video.currentTime - .05), this.video.currentTime + 1, text);
      cue.align = align; cue.position = align === "left" ? (100 - DEFAULT_VIDEO_LAYOUT.width) / 2 : 50; cue.size = DEFAULT_VIDEO_LAYOUT.width;
      if ("positionAlign" in cue) cue.positionAlign = align === "left" ? "line-left" : "center";
      track.addCue(cue); this.nativeFullscreenCue = cue; track.mode = "showing";
    }
  }

  private hideNative(hide: boolean): void {
    // Suppression has the same lifetime as a visible replacement. Clearing the
    // rule also releases detached/rebuilt native layers with leftover markers.
    const root = hide ? this.container.getRootNode() : undefined;
    if (this.nativeStyleRoot && this.nativeStyleRoot !== root) {
      this.nativeStyleRoot.adoptedStyleSheets = this.nativeStyleRoot.adoptedStyleSheets.filter(sheet => sheet !== this.nativeStyle);
      this.nativeStyleRoot = undefined;
    }
    if ((root instanceof Document || root instanceof ShadowRoot) && !root.adoptedStyleSheets?.includes(this.nativeStyle)) {
      root.adoptedStyleSheets = [...(root.adoptedStyleSheets ?? []), this.nativeStyle];
      this.nativeStyleRoot = root;
    }
    if (hide && document.fullscreenElement !== this.video) this.video.setAttribute("data-wupage-video-cues", this.view.id);
    else if (this.video.getAttribute("data-wupage-video-cues") === this.view.id) this.video.removeAttribute("data-wupage-video-cues");
    const elements = hide ? captionElements(this.container, this.platform) : [];
    for (const [element, before] of this.hiddenCaptions) if (!elements.includes(element)) {
      if (before === null) element.removeAttribute("data-wupage-video-native"); else element.setAttribute("data-wupage-video-native", before);
      this.hiddenCaptions.delete(element);
    }
    for (const element of elements) if (!this.hiddenCaptions.has(element)) {
      this.hiddenCaptions.set(element, element.getAttribute("data-wupage-video-native")); element.setAttribute("data-wupage-video-native", this.view.id);
    }
  }

  private clearCaption(): void { this.view.render("", "", this.preferences); this.hideNative(false); this.renderNativeFullscreen("", ""); }
  private state(message: string): void {
    if (message.includes(t("apiKeyRequired")) || message.includes("API key is required")) message = t("thisServiceRequiresAnApiKeyEnterIt");
    else if (message.includes("Extension context invalidated")) message = t("theExtensionWasUpdatedOrReloadedRefreshThe");
    else if (/message (?:channel|port) closed|Receiving end does not exist|No response from extension runtime/u.test(message)) {
      message = t("theExtensionDisconnectedChooseRetrySubtitlesIfYou");
    }
    this.view.setState(this.enabled, this.phase, message);
    if (this.phase === "error" && this.reportedError !== message) { this.reportedError = message; this.view.setPanel(true); }
    else if (this.phase !== "error") this.reportedError = "";
  }
  private valid(epoch: number): boolean { return !this.disposed && this.enabled && epoch === this.epoch && mediaKey() === this.key; }

  private changedVideo(): void {
    const key = mediaKey();
    if (key !== this.key) {
      this.subtitleExport?.controller.abort();
      this.key = key; this.imported = undefined; this.source = "auto"; this.catalogue = undefined;
    }
    if (!this.enabled) { this.populateTracks(); return; }
    this.imported = undefined; this.source = "auto"; this.suppressUntil = Date.now() + 500;
    void this.start();
  }

  private readonly settingsChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    const settings = changes[SETTINGS_KEY]?.newValue as ExtensionSettings | undefined;
    if (area !== "local" || !settings || this.disposed) return;
    this.settingsRevision++;
    this.settingsSnapshot.receive(settings);
    this.receiveSettings(settings);
  };

  private receiveSettings(settings: ExtensionSettings): void {
    const previous = this.settings;
    this.applySettings(settings);
    const exportSettings = this.subtitleExport?.settings;
    if (!this.preferences.enabled || (exportSettings && this.translationIdentity(exportSettings) !== this.translationIdentity(settings))) {
      this.subtitleExport?.controller.abort();
    }
    if (this.enabled && !this.preferences.enabled) { this.stop(); return; }
    const translationChanged = previous && this.translationIdentity(previous) !== this.translationIdentity(settings);
    if (previous && (translationChanged || previous.imageTranslationEnabled !== settings.imageTranslationEnabled
      || ocrSettingsIdentity(previous.ocr) !== ocrSettingsIdentity(settings.ocr))) this.frameTranslation.reset();
    if (this.enabled && translationChanged) void this.start();
    else this.paint();
  }

  private translationIdentity(settings: ExtensionSettings): string {
    return JSON.stringify([settings.sourceLang, settings.targetLang, settings.activeProviderId,
      activeTranslationProvider(settings), this.preferredSource(settings),
      glossaryIdentity(settings.glossaryGroups, location.href)]);
  }

  private applySettings(settings: ExtensionSettings): void {
    this.settings = settings; this.preferences = normalizeVideoTranslation(settings.videoTranslation); this.view.settings(settings, this.site);
  }

  private save(patch: Partial<ExtensionSettings>, preferences?: Partial<VideoTranslationSettings>, layout?: VideoSubtitleLayout): Promise<void> {
    const pending = this.saveQueue.then(async () => {
      const latest = await this.settingsSnapshot.read();
      if (this.disposed) throw new Error(t("thePlayerHasClosed"));
      const videoSettings = normalizeVideoTranslation(latest.videoTranslation);
      const settings = { ...latest, ...patch,
        ...(preferences || layout ? { videoTranslation: { ...videoSettings, ...preferences, ...(layout ? {
          siteLayouts: [...(videoSettings.siteLayouts ?? []).filter(entry => entry.id !== location.hostname), { id: location.hostname, ...layout }].slice(-100)
        } : {}), ...(preferences?.enabledSites ? {
          enabledSites: preferences.enabledSites.includes(this.site) ? [...videoSettings.enabledSites.filter(site => site !== this.site), this.site]
            : videoSettings.enabledSites.filter(site => site !== this.site)
        } : {}) } } : {}) };
      const revision = this.settingsRevision;
      await sendRuntimeRequest({ type: "SAVE_SETTINGS", settings, previousSettings: latest });
      if (!this.disposed && revision === this.settingsRevision) { this.settingsSnapshot.receive(settings); this.receiveSettings(settings); }
    });
    this.saveQueue = pending.catch(error => { if (!this.disposed) this.view.tell(t("settingsCouldNotBeSaved", error instanceof Error ? error.message : String(error))); });
    return pending;
  }

  private async importFile(file: File): Promise<void> {
    const key = mediaKey();
    try {
      if (file.size > MAX_SUBTITLE_FILE_BYTES) throw new Error(t("subtitleFilesMustBe2MibOrSmaller"));
      const cues = parseSubtitles(await file.text());
      if (this.disposed || key !== mediaKey()) return;
      this.subtitleExport?.controller.abort();
      this.imported = { name: file.name, cues }; this.source = "file"; this.populateTracks();
      this.view.setPanel(false); this.view.tell(t("loadedSubtitleCues", cues.length)); await this.start();
    } catch (error) { this.view.tell(error instanceof Error ? error.message : String(error)); }
  }

  private async readNativeExportTrack(track: TextTrack, settings: ExtensionSettings, signal: AbortSignal): Promise<ExportTrack> {
    const element = [...this.video.querySelectorAll("track")].find(entry => entry.track === track);
    const loading = { track, restoreDisabled: track.mode === "disabled" };
    this.loadingExportTrack = loading;
    if (loading.restoreDisabled) track.mode = "hidden";
    try {
      if (element?.getAttribute("src")) await waitForNativeSubtitleTrack(element, signal);
      signal.throwIfAborted();
      if ((track.cues?.length ?? 0) > MAX_SUBTITLE_CUES) throw new Error(t("subtitleDataExceedsTheSupportedLimit"));
      return { cues: nativeSubtitleCues(track.cues), language: track.language || settings.sourceLang,
        timeline: this.nativeTrack === track ? this.timeline : undefined };
    } finally {
      this.loadingExportTrack = undefined;
      if (loading.restoreDisabled && track.mode === "hidden" && !this.originalModes.some(entry => entry.track === track)) track.mode = "disabled";
    }
  }

  private async readExportTrack(source: string, key: string, settings: ExtensionSettings, signal: AbortSignal): Promise<ExportTrack> {
    if (source === "file") {
      if (!this.imported) throw new Error(t("fullSubtitleTrackUnavailable"));
      return { cues: this.imported.cues, language: settings.sourceLang, timeline: this.timeline };
    }
    const tracks = this.nativeTracks();
    const preferred = this.preferredSource(settings);
    const native = source.startsWith("native:") ? tracks[Number(source.slice(7))] : this.chooseNative(tracks, preferred);
    if (this.platform?.bridge && (source === "auto" || source.startsWith("page:"))) {
      try {
        const catalogue = await pageSubtitleCatalogue(signal);
        if (catalogue?.key !== key || key !== mediaKey()) throw new Error(t("fullSubtitleTrackUnavailable"));
        this.catalogue = catalogue; this.populateTracks();
        const selected = this.choosePageTrack(catalogue, source, preferred);
        if (!selected) throw new Error(t("fullSubtitleTrackUnavailable"));
        const loaded = this.loadedPageTrack;
        if (loaded?.id === selected.id && loaded.key === key) {
          return { cues: loaded.cues, language: selected.language, timeline: this.nativeTrack ? undefined : this.timeline };
        }
        const payload = await loadPageSubtitles(selected.id, signal);
        if (payload.key !== key || !payload.cues.length) throw new Error(t("fullSubtitleTrackUnavailable"));
        return { cues: payload.cues, language: selected.language };
      } catch (error) {
        signal.throwIfAborted();
        if (source !== "auto" || !native) throw error;
      }
    }
    if (native) return this.readNativeExportTrack(native, settings, signal);
    throw new Error(t("fullSubtitleTrackUnavailable"));
  }

  private async exportSubtitles(): Promise<void> {
    if (!this.activeContext() || !this.connected) return;
    if (this.subtitleExport) { this.subtitleExport.controller.abort(); return; }
    const job: SubtitleExportJob = { controller: new AbortController() };
    this.subtitleExport = job;
    const { signal } = job.controller;
    const key = mediaKey(), source = this.source, offset = this.offset;
    const title = source === "file" ? this.imported?.name.replace(/\.(?:srt|vtt)$/iu, "") : document.title;
    const check = () => {
      signal.throwIfAborted();
      if (!this.connected || mediaKey() !== key) throw new Error(t("theVideoHasChanged"));
    };
    this.view.setExportStatus(t("readingFullSubtitleTrack"), true);
    let message = "";
    try {
      await this.saveQueue;
      const settings = await this.settingsSnapshot.read();
      check();
      job.settings = settings;
      if (!normalizeVideoTranslation(settings.videoTranslation).enabled) throw new Error(t("videoSubtitlesAreOff"));
      const track = await this.readExportTrack(source, key, settings, signal);
      check();
      if (!track.cues.length) throw new Error(t("fullSubtitleTrackUnavailable"));
      if (!sameVideoLanguage(track.language, settings.targetLang) && !settings.providers.some(provider => provider.id === settings.activeProviderId && provider.enabled !== false)) {
        throw new Error(t("chooseAnAvailableTranslationServiceFirst"));
      }
      const requests = new VideoRequests(settings, track.language);
      const timeline = this.settings && this.translationIdentity(settings) === this.translationIdentity(this.settings) ? track.timeline : undefined;
      const cues = await translateSubtitleTrack(track.cues, (texts, signal) => requests.translate(texts, signal), signal, (done, total) => {
        check();
        this.view.setExportStatus(t("translatingFullSubtitleTrack", done, total), true);
      }, text => timeline?.cachedTranslation(text));
      check();
      const earliest = cues.reduce((start, cue) => Math.min(start, cue.start), Infinity);
      const text = serializeSrt(cues, Math.max(offset, -earliest));
      if (!text) throw new Error(t("fullSubtitleTrackUnavailable"));
      const name = Array.from(title ?? "").slice(0, 100).join("").replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").trim();
      const language = settings.targetLang.replace(/[^\w-]/gu, "");
      this.view.downloadSubtitles(text, `${name || "subtitles"}-translated${language ? `-${language}` : ""}.srt`);
    } catch (error) {
      if (!signal.aborted) message = t("downloadFailed", error instanceof Error ? error.message : String(error));
    } finally {
      this.subtitleExport = undefined;
      if (!this.disposed) this.view.setExportStatus(message);
    }
  }

  position(): void {
    if (this.disposed) return;
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen instanceof HTMLElement && fullscreen !== this.video && fullscreen.contains(this.video) ? fullscreen : this.container;
    if (this.view.host.parentElement !== parent) parent.append(this.view.host);
    // The fullscreen overlay can sit outside the normal player container.
    this.watchPointerControls(parent);
    // Media documents keep the body unpositioned, so the overlay is fixed to the
    // viewport and uses viewport coordinates directly.
    const pinned = this.viewportPinned && (parent === document.body || parent === document.documentElement);
    if (this.view.host.hasAttribute("data-viewport-fixed") !== pinned) this.view.host.toggleAttribute("data-viewport-fixed", pinned);
    // Full-page players can keep all content fixed, leaving the HTML box height zero.
    const bounds = pinned || (parent === fullscreen && (parent === document.documentElement || parent === document.body))
      ? new DOMRect(0, 0, innerWidth, innerHeight) : parent.getBoundingClientRect();
    const rect = this.video.getBoundingClientRect();
    const scaleX = !pinned && parent.clientWidth ? bounds.width / parent.clientWidth : 1;
    const scaleY = !pinned && parent.clientHeight ? bounds.height / parent.clientHeight : 1;
    const scrollLeft = pinned ? 0 : parent.scrollLeft;
    const scrollTop = pinned ? 0 : parent.scrollTop;
    this.view.host.style.setProperty("--wp-layer-left", `${(rect.left - bounds.left) / (scaleX || 1) + scrollLeft}px`);
    this.view.host.style.setProperty("--wp-layer-top", `${(rect.top - bounds.top) / (scaleY || 1) + scrollTop}px`);
    this.view.host.style.setProperty("--wp-layer-width", `${rect.width / (scaleX || 1)}px`);
    this.view.host.style.setProperty("--wp-layer-height", `${rect.height / (scaleY || 1)}px`);
    this.view.host.hidden = fullscreen === this.video || rect.width < 160 || rect.height < 90;
    this.view.resizeLayout();
    this.mountControls();
    if (this.view.panelOpen) this.view.positionPanel();
  }

  private readonly controlsObservation: MutationObserverInit = { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "inert", "aria-hidden", "data-testid"] };

  private mountControls(refresh = false): void {
    const fullscreen = document.fullscreenElement;
    if (this.xPlayer) {
      // X's compact native control row cannot reserve space for an extra toolbar.
      this.view.setFloatingControlsSuppressed(!!fullscreen || hasXFullscreenControl(this.controlsScope));
      return;
    }
    if (refresh || !this.controlsScanned || (this.nativeDock && !this.nativeDock.container.isConnected)) {
      this.nativeDock = playerControlDock(this.video, this.container, this.platform, root => this.controlsObserver?.observe(root, this.controlsObservation));
      this.controlsScanned = true;
    }
    const dock = this.nativeDock;
    const controls = dock && (!fullscreen || playerContains(fullscreen, dock.container)) ? dock : undefined;
    this.view.mountControls(controls?.container, controls?.before, controls?.reference);
    if (controls) this.view.setNativeControlsVisible(playerControlsVisible(controls.container));
    else this.view.avoidControlOverlap(playerControlObstacles(this.video, this.container, this.platform));
  }

  stop(): void {
    this.resumeOnReplacement = false; this.enabled = false; this.epoch++; this.clearSession(); this.phase = "idle";
    this.state(t("clickTrOnThePlayerToEnableSubtitle")); this.showControls();
  }

  private clearSession(restoreNative = true): void {
    const fullscreenSource = this.nativeFullscreenTrack?.mode === "showing" ? this.nativeTrack : undefined;
    if (this.nativeFullscreenTrack) this.nativeFullscreenTrack.mode = "disabled";
    this.nativeTrack = undefined;
    this.sourceError = "";
    this.view.host.dataset.subtitleSource = "none";
    this.disconnectCaptions();
    this.controller?.abort(); this.timeline?.dispose(); this.live?.dispose(); this.requests?.cancel();
    this.timeline = undefined; this.timelineHasCues = false; this.live = undefined; this.requests = undefined;
    clearInterval(this.clock); this.clock = undefined; this.catalogueEpoch = 0;
    // A stop can arrive before the next tick repairs a source disabled by the
    // native fullscreen controls. Restore that source after hiding our track.
    for (const entry of this.originalModes) {
      if (entry.track.mode !== "hidden" && (entry.track !== fullscreenSource || entry.track.mode !== "disabled")) continue;
      if (entry.track === this.loadingExportTrack?.track && entry.mode === "disabled") this.loadingExportTrack.restoreDisabled = true;
      else entry.track.mode = entry.mode;
    }
    this.originalModes = [];
    if (this.nativeToggled && restoreNative) {
      const button = this.container.querySelector<HTMLElement>(".ytp-subtitles-button");
      if (button?.getAttribute("aria-pressed") === "true") button.click();
      this.nativeToggled = false;
    }
    this.clearCaption();
  }

  dispose(preserveTranslation = false): void {
    if (this.disposed) return;
    const resume = preserveTranslation && this.enabled;
    // Teardown must not repaint the idle UI or register another controls timer:
    // both can still call extension APIs after a reload.
    this.disposed = true; this.enabled = false; this.epoch++;
    this.subtitleExport?.controller.abort();
    this.clearSession(); this.frameTranslation.dispose(); clearTimeout(this.controlsTimer);
    this.controlsPointerEvents?.controller.abort();
    this.resumeOnReplacement = resume;
    for (const cleanup of this.cleanups) cleanup(); this.cleanups.length = 0;
    if (this.originalPosition && this.container.style.position === "relative") {
      if (this.originalPosition.value) this.container.style.setProperty("position", this.originalPosition.value, this.originalPosition.priority);
      else this.container.style.removeProperty("position");
    }
    this.imported = undefined; this.catalogue = undefined; this.view.dispose();
  }
}
