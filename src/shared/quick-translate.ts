import { t } from "./i18n";
import { sendRuntimeMessage } from "./messaging";
import type { OcrStatus } from "./ocr";
import type { ExtensionSettings, RecognizeImageTextResponse, TranslateBatchResponse } from "./types";
import { prepareQuickImage, type PreparedImage } from "./quick-image";

const DRAFT_KEY = "wupage.quick-translate.draft";
const MAX_TEXT_LENGTH = 5000;
const MAX_PERSISTED_IMAGE_LENGTH = 6_000_000;
const OCR_POLL_INTERVAL = 700;

export interface QuickDraftStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface QuickTranslateOptions {
  /** Popup document or the floating menu that contains the quick-translate markup. */
  root: ParentNode;
  /** Element that receives paste events (defaults to root when it is an event target). */
  pasteTarget?: EventTarget;
  getSettings(): ExtensionSettings | undefined;
  targetLangSelect: HTMLSelectElement;
  sourceLangSelect?: HTMLSelectElement;
  providerSelect?: HTMLSelectElement;
  prepareImage?: (file: Blob) => Promise<PreparedImage>;
  request?: typeof sendRuntimeMessage;
  copyText?: (text: string) => Promise<void>;
  /** Optional session draft storage; popup pages provide it, in-page menus keep the draft in the DOM. */
  storage?: QuickDraftStorage;
}

export interface QuickTranslateController {
  /** Refresh the "Translate to …" hint after the target language options change. */
  syncTarget(): void;
  dispose(): void;
}

interface QuickImage extends PreparedImage {
  /** OCR text has been inserted into the input at least once. */
  recognized: boolean;
}

interface QuickDraft {
  text?: string;
  image?: PreparedImage;
  ocrDone?: boolean;
  output?: string;
  meta?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Session storage is only reachable from trusted extension pages, not content scripts. */
export function sessionDraftStorage(): QuickDraftStorage | undefined {
  try {
    const area = (globalThis.chrome as typeof chrome | undefined)?.storage?.session as unknown as QuickDraftStorage | undefined;
    return area && typeof area.get === "function" && typeof area.set === "function" && typeof area.remove === "function" ? area : undefined;
  } catch {
    return undefined;
  }
}

async function defaultCopyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.append(helper);
  helper.select();
  try {
    if (!document.execCommand?.("copy")) throw new Error(t("quickTranslateCopyFailed"));
  } finally {
    helper.remove();
  }
}

export function setupQuickTranslate(options: QuickTranslateOptions): QuickTranslateController {
  const request = options.request ?? sendRuntimeMessage;
  const prepareImage = options.prepareImage ?? prepareQuickImage;
  const copyText = options.copyText ?? defaultCopyText;
  const draftStorage = options.storage;
  const root = options.root;
  const pasteTarget: EventTarget = options.pasteTarget ?? (root instanceof EventTarget ? root : document);
  const input = query<HTMLTextAreaElement>(root, '[data-quick="input"]');
  const box = query<HTMLElement>(root, '[data-quick="box"]');
  const imageRow = query<HTMLElement>(root, '[data-quick="image"]');
  const removeImageButton = query<HTMLButtonElement>(root, '[data-quick="remove-image"]');
  const translateButton = query<HTMLButtonElement>(root, '[data-quick="translate"]');
  const translateLabel = query<HTMLElement>(root, '[data-quick="translate-label"]');
  const pickButton = query<HTMLButtonElement>(root, '[data-quick="pick-image"]');
  const clearButton = query<HTMLButtonElement>(root, '[data-quick="clear"]');
  const installBox = query<HTMLElement>(root, '[data-quick="install"]');
  const ocrMessage = query<HTMLElement>(root, '[data-quick="ocr-message"]');
  const ocrProgress = query<HTMLProgressElement>(root, '[data-quick="ocr-progress"]');
  const installButton = query<HTMLButtonElement>(root, '[data-quick="install-button"]');
  const resultBox = query<HTMLElement>(root, '[data-quick="result"]');
  const outputBox = query<HTMLElement>(root, '[data-quick="output"]');
  const metaLine = query<HTMLElement>(root, '[data-quick="meta"]');
  const copyButton = query<HTMLButtonElement>(root, '[data-quick="copy"]');
  const statusLine = query<HTMLElement>(root, '[data-quick="status"]');
  const targetLabel = root.querySelector<HTMLElement>('[data-quick="target"]');

  let image: QuickImage | undefined;
  /** Text inserted by the latest OCR run, so pasting another image can replace it. */
  let lastOcrText = "";
  let output = "";
  let meta = "";
  let busy = false;
  let runToken = 0;
  let imageToken = 0;
  let queue: Promise<void> = Promise.resolve();
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let fileInput: HTMLInputElement | undefined;
  let preview: HTMLImageElement | undefined;
  let disposed = false;

  function syncTarget(): void {
    const label = options.targetLangSelect.selectedOptions[0]?.textContent?.trim() || options.targetLangSelect.value;
    const text = label ? t("quickTranslateTo", label) : "";
    if (targetLabel && targetLabel.textContent !== text) targetLabel.textContent = text;
    if (text) translateButton.title = `${t("quickTranslateShortcutTitle")} · ${text}`;
  }

  function setStatus(message: string, state?: "error"): void {
    statusLine.textContent = message;
    if (state) statusLine.dataset.state = state;
    else delete statusLine.dataset.state;
  }

  function setBusy(value: boolean): void {
    busy = value;
    translateButton.disabled = value;
    translateButton.setAttribute("aria-busy", String(value));
    const label = value ? t("quickTranslateBusy") : t("quickTranslateAction");
    if (translateLabel.textContent !== label) translateLabel.textContent = label;
  }

  // The preview is created only while an image is attached, so the menu adds no stray <img> to the page.
  function renderImage(): void {
    input.readOnly = Boolean(image);
    input.setAttribute("aria-readonly", String(Boolean(image)));
    if (image) {
      if (!preview) {
        preview = document.createElement("img");
        preview.dataset.quick = "preview";
        imageRow.insertBefore(preview, imageRow.firstChild);
      }
      preview.alt = t("quickTranslateImageAlt");
      if (preview.getAttribute("src") !== image.dataUrl) preview.src = image.dataUrl;
      imageRow.hidden = false;
    } else {
      imageRow.hidden = true;
      preview?.remove();
      preview = undefined;
    }
  }

  function renderResult(): void {
    const hasOutput = Boolean(output);
    resultBox.hidden = !hasOutput;
    outputBox.textContent = hasOutput ? output : "";
    metaLine.textContent = hasOutput ? meta : "";
    copyButton.textContent = t("quickTranslateCopy");
    copyButton.disabled = false;
  }

  function scheduleDraftSave(): void {
    if (draftTimer !== undefined) clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      draftTimer = undefined;
      void saveDraft();
    }, 250);
  }

  async function saveDraft(): Promise<void> {
    const area = draftStorage;
    if (!area) return;
    try {
      if (!input.value && !image && !output) {
        await area.remove(DRAFT_KEY);
        return;
      }
      const draft: QuickDraft = { text: input.value, output, meta };
      if (image && image.dataUrl.length <= MAX_PERSISTED_IMAGE_LENGTH) {
        draft.image = { dataUrl: image.dataUrl, width: image.width, height: image.height };
        draft.ocrDone = image.recognized;
      }
      await area.set({ [DRAFT_KEY]: draft });
    } catch {
      // Draft persistence is best-effort only.
    }
  }

  async function restoreDraft(): Promise<void> {
    const area = draftStorage;
    if (!area) return;
    try {
      const stored = (await area.get(DRAFT_KEY))?.[DRAFT_KEY] as QuickDraft | undefined;
      if (!stored || typeof stored !== "object" || disposed || input.value || image || output) return;
      if (typeof stored.text === "string") input.value = stored.text.slice(0, MAX_TEXT_LENGTH);
      if (typeof stored.output === "string") {
        output = stored.output;
        meta = typeof stored.meta === "string" ? stored.meta : "";
      }
      const saved = stored.image;
      if (saved && typeof saved.dataUrl === "string" && /^data:image\/png;base64,/.test(saved.dataUrl)
        && saved.dataUrl.length <= MAX_PERSISTED_IMAGE_LENGTH) {
        image = {
          dataUrl: saved.dataUrl,
          width: Number(saved.width) || 0,
          height: Number(saved.height) || 0,
          recognized: stored.ocrDone === true
        };
      }
      renderImage();
      renderResult();
      if (image && !image.recognized) setStatus(t("quickTranslateImagePending"));
    } catch {
      // Ignore unreadable drafts.
    }
  }

  function hideInstall(): void {
    installBox.hidden = true;
    ocrMessage.textContent = "";
    delete ocrMessage.dataset.state;
    ocrProgress.hidden = true;
    installButton.hidden = false;
    installButton.disabled = false;
  }

  function stopPolling(): void {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function showInstallPrompt(status: OcrStatus): void {
    stopPolling();
    installBox.hidden = false;
    ocrProgress.hidden = true;
    installButton.hidden = false;
    installButton.disabled = false;
    installButton.textContent = t("installOcrModelsAbout205Mb");
    if (status.state === "error" && status.error) {
      ocrMessage.dataset.state = "error";
      ocrMessage.textContent = t("quickTranslateOcrError", status.error);
    } else {
      delete ocrMessage.dataset.state;
      ocrMessage.textContent = t("quickTranslateOcrRequired");
    }
  }

  function showInstalling(status: OcrStatus): void {
    const total = Math.max(1, status.total || 0);
    const downloaded = Math.min(Math.max(0, status.downloaded || 0), total);
    installBox.hidden = false;
    installButton.hidden = true;
    ocrProgress.hidden = false;
    ocrProgress.max = total;
    ocrProgress.value = downloaded;
    delete ocrMessage.dataset.state;
    ocrMessage.textContent = t("downloadingOcrModels", Math.floor(downloaded / total * 100));
    stopPolling();
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void pollOcr();
    }, OCR_POLL_INTERVAL);
  }

  async function pollOcr(): Promise<void> {
    if (disposed || installBox.hidden) return;
    let status: OcrStatus;
    try {
      status = await request<OcrStatus>({ type: "GET_OCR_STATUS" });
    } catch (error) {
      if (!disposed && !installBox.hidden) showInstallPrompt({ state: "error", downloaded: 0, total: 0, error: errorMessage(error) });
      return;
    }
    if (disposed || installBox.hidden) return;
    if (status.state === "installed") onOcrInstalled();
    else if (status.state === "installing") showInstalling(status);
    else showInstallPrompt(status);
  }

  function onOcrInstalled(): void {
    stopPolling();
    hideInstall();
    setStatus("");
    if (image && (!image.recognized || !input.value.trim())) requestRun();
  }

  async function ensureOcr(token: number): Promise<boolean> {
    const status = await request<OcrStatus>({ type: "GET_OCR_STATUS" });
    if (token !== runToken) return false;
    if (status.state === "installed") {
      stopPolling();
      hideInstall();
      return true;
    }
    if (status.state === "installing") showInstalling(status);
    else showInstallPrompt(status);
    return false;
  }

  async function runTranslation(token: number): Promise<void> {
    const attached = image;
    if (!input.value.trim() && !attached) {
      setStatus(t("quickTranslateStatusEmpty"), "error");
      return;
    }
    output = "";
    meta = "";
    renderResult();
    let truncated = false;
    // Re-run recognition when the user cleared the recognized text but kept the image.
    if (attached && (!attached.recognized || !input.value.trim())) {
      if (!await ensureOcr(token) || token !== runToken) return;
      setStatus(t("quickTranslateStatusRecognizing"));
      let recognized: RecognizeImageTextResponse;
      try {
        recognized = await request<RecognizeImageTextResponse>({
          type: "RECOGNIZE_IMAGE_TEXT",
          dataUrl: attached.dataUrl,
          width: attached.width,
          height: attached.height
        });
      } catch (error) {
        if (token !== runToken) return;
        const status = await request<OcrStatus>({ type: "GET_OCR_STATUS" }).catch(() => undefined);
        if (token !== runToken) return;
        if (status && status.state !== "installed") {
          showInstallPrompt(status);
          return;
        }
        throw error;
      }
      if (token !== runToken) return;
      const recognizedText = recognized.text.trim();
      if (!recognizedText) {
        setStatus(t("quickTranslateStatusNoTextInImage"), "error");
        void saveDraft();
        return;
      }
      attached.recognized = true;
      const existing = input.value.trim();
      const base = existing ? existing.length + 2 : 0;
      const inserted = recognizedText.slice(0, Math.max(0, MAX_TEXT_LENGTH - base));
      truncated = inserted.length < recognizedText.length;
      lastOcrText = inserted;
      input.value = existing && inserted ? `${existing}\n\n${inserted}` : existing || inserted;
    }
    if (token !== runToken) return;
    const text = input.value.trim();
    if (!text) {
      setStatus(t("quickTranslateStatusEmpty"), "error");
      return;
    }
    setStatus(t("quickTranslateStatusTranslating"));
    const settings = options.getSettings();
    const targetLang = options.targetLangSelect.value || settings?.targetLang || "zh-CN";
    const providerId = options.providerSelect?.value || settings?.activeProviderId || "";
    const providerLabel = settings?.providers.find((entry) => entry.id === providerId)?.label
      || options.providerSelect?.selectedOptions[0]?.textContent?.trim() || providerId;
    const targetText = options.targetLangSelect.selectedOptions[0]?.textContent?.trim() || targetLang;
    const response = await request<TranslateBatchResponse>({
      type: "TRANSLATE_BATCH",
      texts: [text],
      sourceLang: options.sourceLangSelect?.value || settings?.sourceLang || "auto",
      targetLang,
      providerId
    });
    if (token !== runToken) return;
    const translated = typeof response?.translations?.[0] === "string" ? response.translations[0].trim() : "";
    if (!translated) throw new Error(t("theServiceReturnedNoTranslationTryAgain"));
    output = translated;
    meta = `${providerLabel} → ${targetText}`;
    renderResult();
    setStatus(truncated ? t("quickTranslateStatusDoneTruncated") : t("quickTranslateStatusDone"));
  }

  function requestRun(): void {
    const token = ++runToken;
    setBusy(true);
    queue = queue.then(async () => {
      if (token !== runToken) return;
      try {
        await runTranslation(token);
      } catch (error) {
        if (token === runToken) setStatus(errorMessage(error), "error");
      } finally {
        if (token === runToken) {
          setBusy(false);
          void saveDraft();
        }
      }
    }).catch(() => undefined);
  }

  function insertText(text: string): void {
    if (image) {
      setStatus(t("quickTranslateImageInputLocked"), "error");
      return;
    }
    const value = text.slice(0, MAX_TEXT_LENGTH);
    const focused = document.activeElement === input;
    const start = focused ? input.selectionStart ?? input.value.length : input.value.length;
    const end = focused ? input.selectionEnd ?? start : input.value.length;
    input.value = (input.value.slice(0, start) + value + input.value.slice(end)).slice(0, MAX_TEXT_LENGTH);
    scheduleDraftSave();
  }

  function removeLastOcrText(): void {
    if (!lastOcrText) return;
    const index = input.value.lastIndexOf(lastOcrText);
    if (index >= 0) {
      const before = input.value.slice(0, index).replace(/\s+$/u, "");
      const after = input.value.slice(index + lastOcrText.length).replace(/^\s+/u, "");
      input.value = [before, after].filter(Boolean).join("\n\n");
    }
    lastOcrText = "";
  }

  async function acceptImage(file: File): Promise<void> {
    // Text and images are mutually exclusive: clear the text before attaching an image.
    if (!image && input.value.trim()) {
      setStatus(t("quickTranslateNeedEmptyInput"), "error");
      return;
    }
    const token = ++imageToken;
    setStatus(t("quickTranslateStatusReadingImage"));
    let prepared: PreparedImage;
    try {
      prepared = await prepareImage(file);
    } catch (error) {
      if (token === imageToken) setStatus(errorMessage(error), "error");
      return;
    }
    if (token !== imageToken || disposed) return;
    // Supersede any in-flight run so its result cannot land between the text replacement and the new run.
    runToken++;
    // Pasting a replacement image should translate the new image, not the old image text plus the new one.
    removeLastOcrText();
    image = { ...prepared, recognized: false };
    renderImage();
    setStatus("");
    scheduleDraftSave();
    requestRun();
  }

  function removeImage(): void {
    imageToken++;
    runToken++;
    image = undefined;
    lastOcrText = "";
    renderImage();
    stopPolling();
    hideInstall();
    setBusy(false);
    scheduleDraftSave();
  }

  function clearAll(): void {
    runToken++;
    imageToken++;
    stopPolling();
    hideInstall();
    input.value = "";
    image = undefined;
    lastOcrText = "";
    output = "";
    meta = "";
    renderImage();
    renderResult();
    setStatus("");
    setBusy(false);
    if (draftTimer !== undefined) {
      clearTimeout(draftTimer);
      draftTimer = undefined;
    }
    if (draftStorage) void draftStorage.remove(DRAFT_KEY).catch(() => undefined);
    input.focus();
  }

  async function copyOutput(): Promise<void> {
    if (!output) return;
    try {
      await copyText(output);
      copyButton.textContent = t("quickTranslateCopied");
      copyButton.disabled = true;
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = undefined;
        copyButton.textContent = t("quickTranslateCopy");
        copyButton.disabled = false;
      }, 1600);
    } catch (error) {
      setStatus(errorMessage(error), "error");
    }
  }

  function clipboardImage(data: DataTransfer): File | undefined {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile?.();
        if (file) return file;
      }
    }
    return Array.from(data.files ?? []).find((file) => file.type.startsWith("image/"));
  }

  function onPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data) return;
    const target = event.target instanceof HTMLElement ? event.target : undefined;
    const editing = target === input || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable === true;
    const text = data.getData?.("text/plain") ?? "";
    if (text.trim()) {
      if (image) {
        event.preventDefault();
        setStatus(t("quickTranslateImageInputLocked"), "error");
        return;
      }
      if (editing) return;
      event.preventDefault();
      insertText(text);
      input.focus();
      return;
    }
    const file = clipboardImage(data);
    if (!file) return;
    event.preventDefault();
    void acceptImage(file);
  }

  function onDragOver(event: DragEvent): void {
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (!types.includes("Files")) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    box.dataset.dragging = "true";
  }

  function onDragLeave(event: DragEvent): void {
    if (event.relatedTarget instanceof Node && box.contains(event.relatedTarget)) return;
    delete box.dataset.dragging;
  }

  function onDrop(event: DragEvent): void {
    delete box.dataset.dragging;
    const file = Array.from(event.dataTransfer?.files ?? []).find((entry) => entry.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    void acceptImage(file);
  }

  function onInputKeyDown(event: KeyboardEvent): void {
    if (image && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setStatus(t("quickTranslateImageInputLocked"), "error");
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!busy) requestRun();
    }
  }

  function onTranslateClick(): void {
    if (!busy) requestRun();
  }

  function onRemoveImageClick(): void {
    removeImage();
    setStatus("");
  }

  // The file picker is created on demand so the menu never leaves a stray <input> in the host page.
  function ensureFileInput(): HTMLInputElement {
    if (fileInput) return fileInput;
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = "image/*";
    picker.hidden = true;
    picker.tabIndex = -1;
    picker.addEventListener("change", onFileChange);
    (pickButton.parentElement ?? document.body).append(picker);
    fileInput = picker;
    return picker;
  }

  function onPickImageClick(): void {
    if (!image && input.value.trim()) {
      setStatus(t("quickTranslateNeedEmptyInput"), "error");
      return;
    }
    const picker = ensureFileInput();
    picker.value = "";
    picker.click();
  }

  function onFileChange(): void {
    const file = fileInput?.files?.[0];
    if (fileInput) fileInput.value = "";
    if (file) void acceptImage(file);
  }

  function onCopyClick(): void {
    void copyOutput();
  }

  function onInstallClick(): void {
    if (installButton.disabled) return;
    installButton.disabled = true;
    void (async () => {
      try {
        const status = await request<OcrStatus>({ type: "INSTALL_OCR" });
        if (disposed) return;
        if (status.state === "installed") onOcrInstalled();
        else if (status.state === "installing") showInstalling(status);
        else showInstallPrompt(status);
      } catch (error) {
        if (!disposed) showInstallPrompt({ state: "error", downloaded: 0, total: 0, error: errorMessage(error) });
      }
    })();
  }

  function onInput(): void {
    scheduleDraftSave();
  }

  pasteTarget.addEventListener("paste", onPaste as EventListener);
  box.addEventListener("dragover", onDragOver);
  box.addEventListener("dragleave", onDragLeave);
  box.addEventListener("drop", onDrop);
  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onInputKeyDown);
  translateButton.addEventListener("click", onTranslateClick);
  clearButton.addEventListener("click", clearAll);
  removeImageButton.addEventListener("click", onRemoveImageClick);
  pickButton.addEventListener("click", onPickImageClick);
  copyButton.addEventListener("click", onCopyClick);
  installButton.addEventListener("click", onInstallClick);
  options.targetLangSelect.addEventListener("change", syncTarget);

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    stopPolling();
    if (draftTimer !== undefined) clearTimeout(draftTimer);
    if (copyTimer !== undefined) clearTimeout(copyTimer);
    pasteTarget.removeEventListener("paste", onPaste as EventListener);
    box.removeEventListener("dragover", onDragOver);
    box.removeEventListener("dragleave", onDragLeave);
    box.removeEventListener("drop", onDrop);
    input.removeEventListener("input", onInput);
    input.removeEventListener("keydown", onInputKeyDown);
    translateButton.removeEventListener("click", onTranslateClick);
    clearButton.removeEventListener("click", clearAll);
    removeImageButton.removeEventListener("click", onRemoveImageClick);
    pickButton.removeEventListener("click", onPickImageClick);
    if (fileInput) {
      fileInput.removeEventListener("change", onFileChange);
      fileInput.remove();
      fileInput = undefined;
    }
    copyButton.removeEventListener("click", onCopyClick);
    installButton.removeEventListener("click", onInstallClick);
    options.targetLangSelect.removeEventListener("change", syncTarget);
    window.removeEventListener("pagehide", onPageHide);
  }

  function onPageHide(): void {
    void saveDraft();
    dispose();
  }

  window.addEventListener("pagehide", onPageHide, { once: true });

  renderImage();
  renderResult();
  syncTarget();
  void restoreDraft();

  return { syncTarget, dispose };
}

function query<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}
