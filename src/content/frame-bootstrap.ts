import { initializeInterfaceLanguage, t } from "../shared/i18n";
import type { RuntimeRequest, RuntimeResponse } from "../shared/types";
import type { FrameDocumentIdentity, FrameSessionSnapshot } from "../shared/frame-session";
import { createDocumentKey, frameExclusion, normalizeFrameTranslation } from "../shared/frame-session";
import { observeDocumentSample, sampleDocumentText } from "./frame-sample";
import { initKeyboardShortcuts } from "./keyboard-shortcuts";
import { sendRuntimeRequest } from "./runtime";
import { frameIsRendered, installFrameVisibilityBridge } from "./frame-visibility";
import { SETTINGS_KEY } from "../shared/defaults";
import type { ExtensionSettings } from "../shared/types";
import { initVideoDiscovery } from "./video-bootstrap";
import { observeParagraphMode } from "../shared/paragraph-mode";
import { supportsHtmlContent } from "../shared/html";
import { configureElementRules } from "./element-exclusions";
import { captureSelectionSource, inputTranslationEditor } from "./selection-source";
import { initInputTranslation } from "./input-translation";

const scope = globalThis as typeof globalThis & { __wupageFrameBootstrap?: boolean };
const html = supportsHtmlContent();
const visibility = html ? installFrameVisibilityBridge() : { ready: Promise.resolve() };
if (window === window.top && html) {
  // Input translation is part of the local file opt-in when the document is local.
  if (location.protocol === "file:") {
    void sendRuntimeRequest<ExtensionSettings>({ type: "GET_SETTINGS" })
      .then(settings => { if (settings.localFileTranslationEnabled === true) initInputTranslation(); })
      .catch(() => undefined);
  } else initInputTranslation();
}
if (window !== window.top && html && !scope.__wupageFrameBootstrap) {
  scope.__wupageFrameBootstrap = true;
  initVideoDiscovery();
  const documentKey = createDocumentKey();
  let identify: () => FrameDocumentIdentity = () => ({ documentKey });
  let current: FrameSessionSnapshot | undefined;
  let frameId: number | undefined;
  let inputPolicy: { rules: string; allowed: boolean } | undefined;
  let worker: ReturnType<typeof import("./frame-content").activateFrameContent> | undefined;
  let stopObservingCandidates: (() => void) | undefined;
  let candidateTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSample = "";
  let paragraphMode = false;
  const domReady = document.readyState === "loading" ? new Promise<void>(resolve => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true })) : Promise.resolve();
  const ready = Promise.all([domReady, visibility.ready]);
  const activate = () => worker ??= ready.then(async () => {
    const module = await import(/* @vite-ignore */ chrome.runtime.getURL("frame-content.js"));
    const runtime = await module.activateFrameContent(documentKey, current?.settings);
    identify = runtime.identify;
    runtime.paragraph(paragraphMode && !!current && allowed(current));
    return runtime;
  }).catch(error => { worker = undefined; throw error; });
  const supported = () => ["text/html", "application/xhtml+xml"].includes(document.contentType);
  const allowed = (snapshot: FrameSessionSnapshot) => frameId !== undefined
    ? snapshot.frames.find(frame => frame.frameId === frameId)?.status !== "excluded"
    : !frameExclusion(snapshot.settings, snapshot.frames.find(frame => frame.frameId === 0)?.url ?? "", location.href, 1);
  const updateInputPolicy = (snapshot: FrameSessionSnapshot, permitted: boolean) => {
    inputPolicy = { rules: JSON.stringify(normalizeFrameTranslation(snapshot.settings.frameTranslation).excludeMatches), allowed: permitted };
  };
  const syncParagraphMode = async () => {
    if (!current || !supported() || !worker && (!paragraphMode || !allowed(current))) return;
    const runtime = await activate();
    runtime.paragraph(paragraphMode && !!current && allowed(current));
  };
  observeParagraphMode(enabled => {
    paragraphMode = enabled;
    void syncParagraphMode().catch(() => {});
  });
  const register = async () => {
    const value = await sendRuntimeRequest<FrameSessionSnapshot>({ type: "FRAME_REGISTER", documentKey,
      url: location.href, documentHidden: !frameIsRendered() });
    current = value;
    if (!worker) configureElementRules(value.settings);
    frameId = value.selfFrameId;
    updateInputPolicy(value, allowed(value));
    configureCandidates();
    if (supported() && allowed(value) && value.active) await (await activate()).apply(value);
    await syncParagraphMode();
  };
  // Automatic language detection must also notice an initially empty SPA frame.
  // This bounded local sample runs only when the user enabled automatic translation.
  const scheduleCandidate = () => {
    if (candidateTimer || !current?.settings.autoTranslation?.enabled || current.active) return;
    candidateTimer = setTimeout(() => {
      candidateTimer = undefined;
      const sample = sampleDocumentText();
      if (sample === lastSample) return;
      lastSample = sample; void register().catch(() => {});
    }, 350);
  };
  const configureCandidates = () => {
    if (current?.settings.autoTranslation?.enabled && !current.active && document.body && supported()) {
      stopObservingCandidates ??= observeDocumentSample(new MutationObserver(scheduleCandidate));
    } else {
      stopObservingCandidates?.(); stopObservingCandidates = undefined;
      clearTimeout(candidateTimer); candidateTimer = undefined;
    }
  };
  document.addEventListener("wupage:frame-visibility", scheduleCandidate);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[SETTINGS_KEY]?.newValue || !current) return;
    current = { ...current, settings: changes[SETTINGS_KEY].newValue as ExtensionSettings };
    if (!worker) configureElementRules(current.settings);
    configureCandidates();
  });
  chrome.runtime.onMessage.addListener((request: RuntimeRequest, _sender, respond) => {
    // Identify even a dormant frame without loading its translation runtime or
    // waiting for its initial registration with the recovering background.
    if (request.type === "FRAME_IDENTIFY") { respond({ ok: true, data: identify() }); return; }
    if (request.type === "FRAME_SAMPLE") {
      void visibility.ready.then(() => respond({ ok: true, data: supported() ? sampleDocumentText() : "" })); return true;
    }
    if (request.type !== "FRAME_APPLY" || request.documentKey !== documentKey) return;
    current = request.snapshot;
    updateInputPolicy(request.snapshot, request.allowed);
    if (!worker) configureElementRules(current.settings);
    configureCandidates();
    if (!supported()) {
      void initializeInterfaceLanguage().then(() => respond({ ok: false, error: t("thisDocumentUsesADedicatedViewer") }));
      return true;
    }
    if (!worker && (!request.allowed || (!request.snapshot.active && !paragraphMode))) {
      respond({ ok: true, data: { active: false, translated: 0, cached: 0, failed: 0, remaining: 0, pending: 0 } }); return;
    }
    void activate().then(runtime => {
      runtime.paragraph(paragraphMode && allowed(current!));
      return runtime.apply(request.snapshot, request.allowed, request.reuseResults);
    })
      .then(data => respond({ ok: true, data } satisfies RuntimeResponse), error => respond({ ok: false, error: String(error) }));
    return true;
  });
  initKeyboardShortcuts(async command => {
    if (!supported()) return;
    if (command === "translate-selection") { if (!current || allowed(current)) await (await activate()).selection(); }
    else await sendRuntimeRequest({ type: "FRAME_FORWARD_SHORTCUT", command });
  });
  const activateSelection = () => {
    if (!supported() || worker || current?.settings.selectionTranslation?.enabled === false || current && !allowed(current)
      || !captureSelectionSource()?.text.trim()) return;
    void activate().then(() => document.dispatchEvent(new Event("selectionchange"))).catch(() => {});
  };
  document.addEventListener("selectionchange", activateSelection, true);
  document.addEventListener("select", activateSelection, true);
  let inputInitialized = false;
  const activateInputTranslation = () => {
    if ((inputInitialized && worker) || !supported() || !inputTranslationEditor()) return;
    if (!inputInitialized) {
      inputInitialized = true;
      // Listen before the frame runtime waits on document readiness or visibility.
      initInputTranslation(frameSettings => {
        const policy = normalizeFrameTranslation(frameSettings);
        return policy.enabled && (!policy.excludeMatches.length
          || inputPolicy?.rules === JSON.stringify(policy.excludeMatches) && inputPolicy.allowed);
      });
    }
    if (!worker && current?.settings.inputTranslation?.enabled !== false && (!current || allowed(current))) void activate().catch(() => {});
  };
  document.addEventListener("focusin", activateInputTranslation, true);
  document.addEventListener("input", activateInputTranslation, true);
  window.addEventListener("pageshow", event => { if (event.persisted) void register().catch(() => {}); });
  window.addEventListener("pagehide", () => { void sendRuntimeRequest({ type: "FRAME_LEAVE", documentKey }).catch(() => {}); });
  void ready.then(register).catch(() => {});
}
