import { initializeInterfaceLanguage, localizeDocument, t } from "../shared/i18n";
import { anySignal } from "../shared/abort";
// The worker computes PDF fingerprints in its own realm. Both bundles need
// PDF.js's compatibility helpers on browsers without Uint8Array.toHex().
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { renderUiIcons, uiIconUrl } from "../shared/ui-icons";
import { setupAppearance } from "../shared/appearance-runtime";
import { DEFAULT_SETTINGS } from "../shared/defaults";
import { query } from "../shared/html";
import { renderLanguageOptions, SOURCE_LANGUAGES, TARGET_LANGUAGES } from "../shared/languages";
import { enhanceProviderSelect } from "../shared/provider-picker";
import { sendRuntimeMessage } from "../shared/messaging";
import { requestPdfTranslation } from "../shared/pdf-translation";
import { initSelectionTranslation, type SelectionTranslationController } from "../content/selection-translation";
import { glossaryIdentity } from "../shared/glossary";
import { getEffectiveProviderPerformance } from "../shared/performance";
import { translationProviderParameters } from "../shared/translation-identity";
import { ProviderError } from "../shared/errors";
import { doubaoProviderNotice, isDoubaoProviderUnavailable, syncDoubaoTargetControls } from "../shared/doubao-ui";
import type { ExtensionSettings } from "../shared/types";
import { readTranslationBlockEdit } from "./editor";
import { layoutEditScale, setupPdfLayoutHistory } from "./layout-history";
import { bindPdfLinks, collectPdfLinks, mountPdfLinks, unmountPdfLinks } from "./link-view";
import { setupPdfFontControl } from "./font-control";
import { setupPdfToolbarMenu } from "./toolbar-menu";
import { setupPdfReadingView } from "./reading-view";
import { setupPdfFind } from "./find-bar";
import {
  buildRasterPdf, collectPdfExportScene, canvasToJpegBytes, composeTranslatedPageCanvas, downloadPdfBytes,
  translatedPdfFileName, type PdfExportLayout, type RasterPdfPage
} from "./export";
import { getPdfLaunchOptions, openPdfWorkspaceInNewTab } from "../shared/pdf-launch";
import { getExtensionDetailsUrl, hasFileAccess } from "../shared/file-access";
import { originalPageView, paintOriginalPage, renderPageWithoutText, renderRotatedPdfText } from "./rendering";
import { PdfRasterCache } from "./raster-cache";
import { validatePdfMathTranslation } from "./math";
import { preparePdfDocument, pdfPageTranslationContext, type PdfDocumentContext } from "./document";
import { preparePdfDocumentTranslations, type PdfPageParagraphPlan } from "./paragraph-flow";
import { createPreviewQueue, findReadingPage, selectPdfTranslationPages } from "./scheduling";
import { pdfSelectionContext } from "./selection";
import { PdfTranslationQueue, type PdfQueuePage } from "./translation-queue";
import { type PdfPageState, createPageState, renderOriginalTextLayer } from "./page-view";
import { preparePdfPages } from "./page-extraction";
import { showOpeningPreview } from "./opening-preview";
import { paintTranslatedPage } from "./translation-layer";

import { paintMarks, setupPdfMarks, unmountMarks } from "./annotation-view";
import "./styles.css";
import "./annotations.css";

await initializeInterfaceLanguage();
localizeDocument(document);
renderUiIcons();
document.documentElement.style.setProperty("--wp-select-arrow", uiIconUrl("arrow-down-03", "#edf5f1"));

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_DOWNLOAD_TIMEOUT_MS = 30_000;
const PDF_OPEN_TIMEOUT_MS = 45_000;
const TRANSLATION_SCROLL_DELAY_MS = 200;
let documentContext: PdfDocumentContext = { context: "", abbreviations: new Map() };
let documentParagraphs: PdfPageParagraphPlan[] = [];

interface PdfTranslationSession {
  controller: AbortController;
  queue: PdfTranslationQueue;
  runId: number;
  forDownload: boolean;
  finished: Promise<void>;
  resolveFinished: () => void;
  radius: number | null;
  requestOptions: { sourceLang: string; targetLang: string; providerId: string };
  context: string;
  readingPage: number;
  scopePages: PdfPageState[];
  scopeProgress: Map<number, { completed: number; total: number; failed: number }>;
  completed: number;
  total: number;
  failed: Set<PdfPageState>;
  followReading: boolean;
  scrolling: boolean;
  busy: boolean;
  translated: number;
  cached: number;
  failedPages: number;
  pauseError?: ProviderError;
}

const sourceLang = query<HTMLSelectElement>("#sourceLang");
const targetLang = query<HTMLSelectElement>("#targetLang");
const provider = query<HTMLSelectElement>("#provider");
const translateButton = query<HTMLButtonElement>("#translateDocument");
const replaceButton = query<HTMLButtonElement>("#replaceDocument");
const downloadButton = query<HTMLButtonElement>("#downloadDocument");
const downloadMenu = setupPdfToolbarMenu(downloadButton, item =>
  void downloadTranslatedDocument(item.id === "downloadBilingual" ? "bilingual" : "translated"));
const chooseFileButton = query<HTMLButtonElement>("#chooseFile");
const fileInput = query<HTMLInputElement>("#fileInput");
const dropZone = query<HTMLElement>("#dropZone");
const dropOverlay = query<HTMLElement>("#pdfDropOverlay");
const urlForm = query<HTMLFormElement>("#urlForm");
const pdfUrlInput = query<HTMLInputElement>("#pdfUrl");
const welcomeView = query<HTMLElement>("#welcomeView");
const readerView = query<HTMLElement>("#readerView");
const pagesElement = query<HTMLElement>("#pages");
const documentSummary = query<HTMLElement>("#documentSummary");
const documentName = query<HTMLElement>("#documentName");
const documentMeta = query<HTMLElement>("#documentMeta");
const loadingOverlay = query<HTMLElement>("#loadingOverlay");
const loadingTitle = query<HTMLElement>("#loadingTitle");
const loadingDetail = query<HTMLElement>("#loadingDetail");
const progressBar = query<HTMLElement>("#progressBar");
const statusToast = query<HTMLElement>("#statusToast");
const fileAccessNotice = query<HTMLElement>("#fileAccessNotice");
const fileAccessSettingsButton = query<HTMLButtonElement>("#openFileAccessSettings");
const retryLocalPdfButton = query<HTMLButtonElement>("#retryLocalPdf");
const fontControl = setupPdfFontControl();

let settings: ExtensionSettings = structuredClone(DEFAULT_SETTINGS);
let pdfDocument: PDFDocumentProxy | undefined;
let pdfLoadingTask: ReturnType<typeof getDocument> | undefined;
let pageStates: PdfPageState[] = [];
let currentDocumentName = "";
let currentDocumentUrl: string | undefined;
let translationRun = 0;
let renderedPages = new Set<number>();
let pageRenderTasks = new Map<number, Promise<void>>();
const rasterCache = new PdfRasterCache();
let renderObserver: IntersectionObserver | undefined;
let pendingSource: { url: string; autoTranslate: boolean } | undefined;
let translationSession: PdfTranslationSession | undefined;
let translationScrollTimer: number | undefined;
let opening: AbortController | undefined;
let openingPreview: ReturnType<typeof showOpeningPreview> | undefined;
let selectionTools: SelectionTranslationController | undefined;
const pdfFind = setupPdfFind(getReadingPageNumber, () => renderedPages);
const layoutHistory = setupPdfLayoutHistory(paintMarks);
bindPdfLinks(pagesElement, number => pageStates[number - 1]);
const readingView = setupPdfReadingView(pagesElement, () => pageStates[getReadingPageNumber() - 1]?.canvasShell, view => {
  selectionTools?.close();
  pdfMarks.close();
  pdfFind.setView(view);
});
const pdfMarks = setupPdfMarks(pagesElement, layoutHistory, () => selectionTools?.close(),
  readingView.reveal, downloadAnnotatedOriginal, message => showStatus(message, "error"));
let savingOriginal = false;
const previews = createPreviewQueue<PdfPageState>(getReadingPageNumber, page => {
  return renderPdfPage(page).catch(error => {
    if (pageStates[page.pageNumber - 1] === page && page.previewRequested) renderPageError(page, error);
  });
}, page => {
  if (!pageRenderTasks.has(page.pageNumber)) releaseOffscreenPage(page);
});

function beginOpen(): AbortController {
  pdfMarks.close();
  downloadMenu.close();
  readingView.close();
  opening?.abort();
  hideLoading();
  opening = new AbortController();
  return opening;
}

function assertCurrentOpen(operation: AbortController): void {
  operation.signal.throwIfAborted();
}

void init();

async function init(): Promise<void> {
  const loading = loadSettings();
  selectionTools = initSelectionTranslation(pdfSelectionContext(
    () => ({ providers: settings.providers, sourceLang: sourceLang.value, targetLang: targetLang.value, activeProviderId: provider.value }),
    () => currentDocumentUrl
  ), loading);
  settings = await loading;
  renderLanguageOptions(sourceLang, settings.sourceLang, SOURCE_LANGUAGES);
  renderLanguageOptions(targetLang, settings.targetLang, TARGET_LANGUAGES);
  renderProviders();
  updateDoubaoControls();
  updateTranslationScopeControl();
  setupAppearance(settings.appearance, { extensionPage: false });
  bindEvents();

  const launchOptions = getPdfLaunchOptions(window.location.href);
  if (launchOptions.url) {
    pdfUrlInput.value = launchOptions.url;
    await openRequestedPdf(launchOptions.url, launchOptions.autoTranslate);
  }
}

function bindEvents(): void {
  chooseFileButton.addEventListener("click", (event) => {
    event.stopPropagation();
    fileInput.click();
  });
  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void openLocalPdf(file);
  });
  bindDocumentDrops();
  urlForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = pdfUrlInput.value.trim();
    if (value) void openRequestedPdf(value);
  });
  fileAccessSettingsButton.addEventListener("click", () => {
    void chrome.tabs.create({ url: getExtensionDetailsUrl(chrome.runtime.id, navigator.userAgent) })
      .catch((error: unknown) => handleOpenError(error));
  });
  retryLocalPdfButton.addEventListener("click", () => {
    if (pendingSource) void openRequestedPdf(pendingSource.url, pendingSource.autoTranslate);
  });
  replaceButton.addEventListener("click", () => {
    void openPdfWorkspaceInNewTab(
      (properties) => chrome.tabs.create(properties),
      (path) => chrome.runtime.getURL(path)
    );
  });
  translateButton.addEventListener("click", () => void translateDocument());
  sourceLang.addEventListener("change", onReaderSettingsChange);
  targetLang.addEventListener("change", onReaderSettingsChange);
  provider.addEventListener("change", onReaderSettingsChange);
  window.addEventListener("scroll", scheduleReadingTranslation, { passive: true });
  window.addEventListener("resize", scheduleReadingTranslation);
  window.addEventListener("pagehide", () => {
    opening?.abort();
    cancelTranslationSession();
    translationRun += 1;
    window.removeEventListener("scroll", scheduleReadingTranslation);
    window.removeEventListener("resize", scheduleReadingTranslation);
  }, { once: true });
}

function bindDocumentDrops(): void {
  let dragDepth = 0;
  const events = new window.AbortController();
  const options = { signal: events.signal };
  const exporting = () => savingOriginal || downloadButton.classList.contains("is-loading");
  const reset = () => {
    dragDepth = 0;
    dropOverlay.hidden = true;
  };
  const acceptFileDrag = (event: DragEvent): boolean => {
    const transfer = event.dataTransfer;
    // File objects are only available after drop. Text and link drags keep
    // their browser behavior, including inside the translation editor.
    if (!transfer?.types.includes("Files")) return false;
    event.preventDefault();
    const busy = exporting();
    transfer.dropEffect = busy ? "none" : "copy";
    dropOverlay.hidden = busy;
    return true;
  };

  window.addEventListener("dragenter", (event) => {
    if (acceptFileDrag(event)) dragDepth += 1;
  }, options);
  window.addEventListener("dragover", acceptFileDrag, options);
  window.addEventListener("dragleave", () => {
    // Entering a child fires dragenter before the parent's dragleave.
    if (dragDepth > 0) dragDepth -= 1;
    if (!dragDepth) reset();
  }, options);
  window.addEventListener("dragend", reset, options);
  window.addEventListener("pagehide", (event) => {
    reset();
    if (!event.persisted) events.abort();
  }, options);
  window.addEventListener("drop", (event) => {
    const transfer = event.dataTransfer;
    const file = transfer?.files[0];
    if (!file && !transfer?.types.includes("Files")) return;
    event.preventDefault();
    reset();
    if (exporting()) {
      showStatus(t("pdfDropWaitForExport"), "info");
    } else if (file) {
      // An already open reader treats the drop as a fresh translation request.
      void openLocalPdf(file, readerView.hidden ? undefined : true);
    } else {
      showStatus(t("chooseAPdfFile"), "error");
    }
  }, options);
}

function onReaderSettingsChange(): void {
  if (downloadButton.classList.contains("is-loading")) return;
  if (openingPreview) {
    cancelTranslationSession();
    translateButton.classList.remove("is-loading");
    void saveReaderSettings();
    return;
  }
  selectionTools?.close();
  for (const page of pageStates) page.translationRetryButton.hidden = true;
  // A different language or service requires an explicit start with that config.
  const session = translationSession;
  if (session) {
    cancelTranslationSession();
    translateButton.classList.remove("is-loading");
    translateButton.disabled = false;
    updateDownloadButtonState();
    session.followReading = false;
    for (const number of session.queue.activePages) renderPageError(pageStates[number - 1], new Error(t("translationSettingsChangedChooseTranslateToStartAgain")));
    progressBar.style.width = "0%";
    showStatus(t("translationSettingsChangedChooseTranslateToStartAgain"), "info");
  }
  void saveReaderSettings();
}

async function openLocalPdf(file: File, autoTranslate = pendingSource?.autoTranslate
  ?? getPdfLaunchOptions(window.location.href).autoTranslate): Promise<void> {
  if (!isPdfFile(file)) {
    showStatus(t("chooseAPdfFile"), "error");
    return;
  }
  if (!pdfMarks.canReplace()) return;
  const operation = beginOpen();
  try {
    const data = await file.arrayBuffer();
    assertCurrentOpen(operation);
    await loadPdf(data, file.name, autoTranslate, operation);
    if (opening === operation) pendingSource = undefined;
  } catch (error) {
    if (!operation.signal.aborted) handleOpenError(error);
  }
}

async function openRequestedPdf(value: string, autoTranslate = getPdfLaunchOptions(window.location.href).autoTranslate): Promise<void> {
  const operation = beginOpen();
  pendingSource = { url: value, autoTranslate };
  const opened = await openPdfUrl(value, autoTranslate, operation);
  if (opened && opening === operation) {
    pendingSource = undefined;
  }
}

async function openPdfUrl(value: string, autoTranslate: boolean, operation: AbortController): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    showStatus(t("invalidPdfAddress"), "error");
    return false;
  }
  const local = url.protocol === "file:";
  if (!local && url.protocol !== "http:" && url.protocol !== "https:") {
    showStatus(t("useAnHttpHttpsOrLocalFileUrl"), "error");
    return false;
  }

  fileAccessNotice.hidden = true;
  try {
    const fileAccess = !local || hasExtensionRuntime() && await hasFileAccess();
    assertCurrentOpen(operation);
    if (!fileAccess) {
      fileAccessNotice.hidden = false;
      fileAccessSettingsButton.hidden = !hasExtensionRuntime();
      showStatus(t("allowAccessToFileUrlsAndTryAgain"), "info", true);
      return false;
    }
    showLoading(local ? t("readingLocalPdf") : t("downloadingPdf"), local ? t("readingLocalDocument") : t("readingOnlineDocument"));
    assertCurrentOpen(operation);
    const response = await fetchWithTimeout(url.toString(), PDF_DOWNLOAD_TIMEOUT_MS, operation.signal);
    if (response.status === 403 && (url.searchParams.has("X-Amz-Signature") || url.searchParams.has("X-Goog-Signature"))) {
      throw new Error(t("pdfTemporaryLinkDenied"));
    }
    if (!response.ok) throw new Error(t("couldNotReadFileHttp", response.status));
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType && !contentType.includes("pdf") && !url.pathname.toLowerCase().endsWith(".pdf")) {
      throw new Error(t("theAddressDidNotReturnAPdfFile"));
    }
    const rawName = url.pathname.split("/").pop() || (local ? t("localDocumentPdf") : t("onlineDocumentPdf"));
    let name = rawName;
    try { name = decodeURIComponent(rawName); } catch { /* Literal percent signs are valid in remote file names. */ }
    const data = await withTimeout(
      response.arrayBuffer(),
      PDF_DOWNLOAD_TIMEOUT_MS,
      t("readingThePdfFile")
    );
    assertCurrentOpen(operation);
    await loadPdf(data, name, autoTranslate, operation, local ? undefined : url.href);
    return true;
  } catch (error) {
    if (!operation.signal.aborted) handleOpenError(error);
    return false;
  }
}

function previewDocument(pdf: PDFDocumentProxy, first: PDFPageProxy, name: string): void {
  selectionTools?.close();
  renderObserver?.disconnect();
  previews.clear();
  window.clearTimeout(translationScrollTimer);
  if (translationSession) {
    translationSession.scrolling = true;
    translationSession.queue.suspend();
  } else {
    // Invalidate an older request still waiting for its settings to be saved.
    translationRun++;
    translateButton.classList.remove("is-loading");
  }
  pdfFind.setDocument([]);
  pdfMarks.setBusy(true);
  readingView.hide();
  translateButton.disabled = downloadButton.disabled = true;
  statusToast.hidden = true;
  progressBar.style.width = "0%";
  documentName.textContent = name;
  documentMeta.textContent = t("parsingPageOf", 0, pdf.numPages);
  documentSummary.hidden = readerView.hidden = false;
  welcomeView.hidden = true;
  openingPreview = showOpeningPreview(pagesElement, pdf, first.getViewport({ scale: 1 }));
  hideLoading();
}

function restorePreviousDocument(): void {
  if (!openingPreview) return;
  openingPreview.cancel();
  pdfMarks.setBusy(false);
  openingPreview = undefined;
  progressBar.style.width = "0%";
  documentName.textContent = currentDocumentName;
  documentMeta.textContent = "";
  welcomeView.hidden = Boolean(pdfDocument);
  documentSummary.hidden = readerView.hidden = !pdfDocument;
  if (!pdfDocument) return;
  readingView.show();
  pdfFind.setDocument(pageStates);
  for (const page of pageStates) renderObserver?.observe(page.row);
  updateTranslationScopeControl();
  translateButton.disabled = translateButton.classList.contains("is-loading")
    || !pageStates.some(page => page.blocks.some(block => block.translatable));
  updateDownloadButtonState();
  if (translationSession) {
    translationSession.scrolling = false;
    refreshTranslationRange(translationSession);
    pumpTranslationQueue(translationSession);
  }
}

async function loadPdf(data: ArrayBuffer, name: string, autoTranslate: boolean, operation: AbortController, websiteUrl?: string): Promise<void> {
  assertCurrentOpen(operation);
  fileAccessNotice.hidden = true;
  showLoading(t("openingPdf"), t("readingDocumentStructure"));
  const task = getDocument({ data: new Uint8Array(data) });
  const parsing = new AbortController();
  let destroyed: Promise<void> | undefined;
  const discard = () => destroyed ??= Promise.resolve().then(() => task.destroy()).catch(() => {});
  const onAbort = () => { restorePreviousDocument(); void discard(); };
  operation.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const documentProxy = await withTimeout(task.promise, PDF_OPEN_TIMEOUT_MS, t("pdfParsing"));
    assertCurrentOpen(operation);
    const nextName = cleanFileName(name);
    if (documentProxy.numPages > 1) {
      const first = await withTimeout(documentProxy.getPage(1), PDF_OPEN_TIMEOUT_MS, t("pdfParsing"));
      assertCurrentOpen(operation);
      previewDocument(documentProxy, first, nextName);
    }
    const parsedPages = await withTimeout(preparePdfPages(
      documentProxy, anySignal([operation.signal, parsing.signal]),
      (count, number, viewport) => {
        if (!openingPreview) return;
        openingPreview.size(number, viewport);
        documentMeta.textContent = t("parsingPageOf", count, documentProxy.numPages);
        progressBar.style.width = `${Math.round(count * 100 / documentProxy.numPages)}%`;
      }
    ),
      Math.min(300_000, Math.max(60_000, documentProxy.numPages * 2_000)), t("pdfTextExtraction"));
    assertCurrentOpen(operation);
    const nextContext = preparePdfDocument(parsedPages, nextName);
    const nextParagraphs = preparePdfDocumentTranslations(parsedPages, nextContext.abbreviations);
    const rows = document.createDocumentFragment();
    const nextPages: PdfPageState[] = [];
    let lastYield = performance.now();
    for (const { page, operatorCount, blocks, textContent, links, marks } of parsedPages) {
      nextPages.push(createPageState(rows, page, nextPages.length + 1, operatorCount, blocks, textContent, retryPage, links, marks));
      if (performance.now() - lastYield >= 16) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        assertCurrentOpen(operation);
        lastYield = performance.now();
      }
    }

    // Keep the previous document and edits alive until the new layout is ready.
    const previousTask = pdfLoadingTask;
    selectionTools?.close();
    cancelTranslationSession();
    translationRun++;
    fontControl.cancel();
    translateButton.classList.remove("is-loading");
    renderObserver?.disconnect();
    previews.clear();
    rasterCache.clear();
    for (const page of pageStates) {
      page.originalTextLayerObserver?.disconnect();
      page.translationLayerObserver?.disconnect();
    }
    pdfDocument = documentProxy;
    pdfLoadingTask = task;
    pageStates = nextPages;
    layoutHistory.setDocument(pageStates);
    pdfMarks.setDocument(pageStates);
    pdfMarks.setBusy(false);
    pdfFind.setDocument(pageStates);
    documentContext = nextContext;
    documentParagraphs = nextParagraphs;
    currentDocumentName = nextName;
    currentDocumentUrl = websiteUrl;
    renderedPages = new Set();
    pageRenderTasks = new Map();
    documentName.textContent = nextName;
    if (openingPreview) {
      openingPreview.commit(pageStates, rows);
      openingPreview = undefined;
    } else {
      pagesElement.replaceChildren(rows);
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    progressBar.style.width = "0%";
    updateTranslationScopeControl();
    setupRenderObserver();
    for (const page of pageStates) renderObserver?.observe(page.row);
    if (previousTask) void Promise.resolve().then(() => previousTask.destroy()).catch(() => {});
  } catch (error) {
    parsing.abort();
    if (!operation.signal.aborted) restorePreviousDocument();
    await discard();
    throw error;
  } finally {
    operation.signal.removeEventListener("abort", onAbort);
  }

  welcomeView.hidden = true;
  readerView.hidden = false;
  documentSummary.hidden = false;
  readingView.show();
  replaceButton.hidden = false;
  query<HTMLElement>(".pdf-download").hidden = false;
  query<HTMLButtonElement>("#pdfFontAction").hidden = false;
  const hasTranslatableText = pageStates.some((page) => page.blocks.some((block) => block.translatable));
  translateButton.disabled = !hasTranslatableText;
  updateDownloadButtonState();
  hideLoading();
  if (hasTranslatableText && autoTranslate) {
    await translateDocument();
  } else {
    showStatus(
      hasTranslatableText
        ? t("documentOpenChooseToStartTranslating", translateButton.textContent?.trim())
        : t("noTranslatableTextFoundThisMayBeA"),
      hasTranslatableText ? "success" : "error"
    );
  }
}

function retryPage(pageNumber: number): void {
  const session = translationSession;
  if (!session || session.pauseError) return;
  window.clearTimeout(translationScrollTimer);
  session.scrolling = false;
  session.readingPage = pageNumber;
  refreshTranslationRange(session);
  session.queue.retryPage(pageNumber);
}

function setupRenderObserver(): void {
  renderObserver = new IntersectionObserver((entries) => {
    if (openingPreview) return;
    for (const entry of entries) {
      const pageState = pageStates[Number((entry.target as HTMLElement).dataset.page) - 1];
      if (!pageState || pageState.row !== entry.target) continue;
      pageState.previewRequested = entry.isIntersecting;
      pageState.canvasShell.classList.toggle("is-previewing", entry.isIntersecting);
      if (entry.isIntersecting) previews.add(pageState);
      else previews.remove(pageState);
    }
  }, { rootMargin: "900px 0px" });
}

async function renderPdfPage(pageState: PdfPageState): Promise<void> {
  if (!pdfDocument) return;
  if (renderedPages.has(pageState.pageNumber)) {
    if (pageState.translationPaintPending) renderTranslatedPdfPage(pageState);
    return;
  }
  const tasks = pageRenderTasks;
  const activeTask = tasks.get(pageState.pageNumber);
  if (activeTask) return activeTask;
  const task = renderPdfPageOnce(pageState, pdfDocument);
  tasks.set(pageState.pageNumber, task);
  try {
    await task;
  } finally {
    tasks.delete(pageState.pageNumber);
    if (tasks === pageRenderTasks && !pageState.previewRequested && !pageState.exporting) previews.remove(pageState);
  }
}

async function renderPdfPageOnce(pageState: PdfPageState, documentProxy: PDFDocumentProxy): Promise<void> {
  const needed = () => pdfDocument === documentProxy && Boolean(pageState.previewRequested || pageState.exporting);
  const page = await documentProxy.getPage(pageState.pageNumber);
  if (!needed()) return;
  const { cssViewport, viewport, outputScale } = originalPageView(page, pageState.canvasShell.clientWidth);
  pageState.renderViewport = viewport;
  pageState.canvas.style.width = `${Math.floor(viewport.width / outputScale)}px`;
  pageState.canvas.style.height = `${Math.floor(viewport.height / outputScale)}px`;
  const restored = rasterCache.take(pageState);
  const previewed = pageState.openingScale !== undefined && pageState.openingScale === viewport.scale;
  pageState.openingScale = undefined;
  if (!restored && !previewed) await paintOriginalPage(page, pageState.canvas, viewport, needed, pageState.importedMarks);
  if (!needed()) return;
  selectionTools?.close(pageState.originalTextLayer);
  await renderOriginalTextLayer(pageState, cssViewport);
  if (!needed()) { pageState.originalTextLayerObserver?.disconnect(); return; }
  if (!restored) {
    await renderPageWithoutText(page, pageState.translatedBaseCanvas, viewport, needed, pageState.importedMarks);
    if (!needed()) return;
  }
  if (pageState.blocks.some(block => block.backgroundText)) {
    pageState.backgroundTextCanvas = document.createElement("canvas");
    await renderRotatedPdfText(page, pageState.backgroundTextCanvas, viewport, needed, pageState.importedMarks);
  }
  if (!needed()) return;
  renderedPages.add(pageState.pageNumber);
  mountPdfLinks(pageState);
  pageState.canvasShell.classList.add("is-rendered");
  if (pageState.translations || pageState.translationDraft?.page.values.some((value, index) => pageState.blocks[index].translatable && value !== undefined)) renderTranslatedPdfPage(pageState);
  else paintMarks(pageState);
  if (pageState.previewRequested) pdfFind.layersChanged();
}

function renderTranslatedPdfPage(pageState: PdfPageState): void {
  // Keep accepting results from in-flight requests, but only lay out the
  // latest draft once the user settles. Export always needs current pixels.
  if (previews.moving && !pageState.exporting && !translationSession?.forDownload) {
    pageState.translationPaintPending = true;
    if (pageState.previewRequested) previews.add(pageState);
    return;
  }
  pageState.translationPaintPending = false;
  const rendered = paintTranslatedPage(pageState, () => {
    pdfFind.translationChanged(pageState);
    queueMicrotask(() => paintMarks(pageState));
    updateDownloadButtonState();
  }, block => layoutHistory.begin(pageState, block));
  if (!rendered) return;
  paintMarks(pageState);
  if (!pageState.translations) updatePartialPageStatus(pageState);
  if (pageState.previewRequested) pdfFind.layersChanged();
}

function getReadingPageNumber(): number {
  const toolbarBottom = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 75;
  const readingY = toolbarBottom + Math.max(0, window.innerHeight - toolbarBottom) * 0.25;
  return findReadingPage(pageStates, (page) => page.canvasShell.getBoundingClientRect(), readingY)?.pageNumber ?? 1;
}

function updateTranslationScopeControl(): void {
  const radius = settings.pdfTranslationPageRadius;
  translateButton.querySelector("span")!.textContent = radius === null ? t("translatePage") : t("translateNearbyPages");
  translateButton.title = radius === null ? t("translateEntirePdf") : radius === 0
    ? t("translateThisPageAndContinueAsYouScroll")
    : t("translateThisPageAndPagesOnEachSide", radius);
  if (pdfDocument && !openingPreview) documentMeta.textContent = t("documentPageCount", pdfDocument.numPages, radius === null ? t("entireDocument") : t("pagesOnEachSide", radius));
}

function cancelTranslationSession(): void {
  translationSession?.queue.cancel();
  translationSession?.controller.abort();
  translationSession?.resolveFinished();
  translationSession = undefined;
  window.clearTimeout(translationScrollTimer);
}

async function translateDocument(forDownload = false): Promise<PdfTranslationSession | undefined> {
  if (openingPreview || !pdfDocument || !pageStates.length || translateButton.classList.contains("is-loading")
    || (!forDownload && downloadButton.classList.contains("is-loading"))) return;
  const startingPage = getReadingPageNumber();
  const runId = ++translationRun;
  cancelTranslationSession();
  translateButton.disabled = true;
  translateButton.classList.add("is-loading");
  updateDownloadButtonState();
  progressBar.style.width = "0%";
  try {
    await saveReaderSettings();
  } catch (error) {
    if (runId !== translationRun) return;
    translateButton.disabled = false;
    translateButton.classList.remove("is-loading");
    updateDownloadButtonState();
    if (forDownload) throw error;
    showStatus(t("couldNotStartTranslation", formatTranslationError(error)), "error");
    return;
  }
  if (runId !== translationRun) return;
  const requestOptions = { sourceLang: sourceLang.value, targetLang: targetLang.value, providerId: provider.value };
  const websiteUrl = currentDocumentUrl;
  const selectedProvider = settings.providers.find(entry => entry.id === requestOptions.providerId);
  const context = JSON.stringify([requestOptions, selectedProvider && translationProviderParameters(selectedProvider),
    glossaryIdentity(settings.glossaryGroups, websiteUrl)]);
  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  let session!: PdfTranslationSession;
  const performance = getEffectiveProviderPerformance(settings, requestOptions.providerId);
  const queue = new PdfTranslationQueue({
    concurrency: Math.max(1, Math.min(2, performance.concurrency)), maxChars: Math.min(1600, performance.chunkSize),
    translate: (entry, indexes, signal) => {
      const page = pageStates[entry.pageNumber - 1], draft = page.translationDraft!;
      return requestPdfTranslation({
        texts: indexes.map(index => draft.inputs.get(index)!.text),
        context: pdfPageTranslationContext(documentContext, page.blocks, [
          ...(pageStates[entry.pageNumber - 2]?.blocks.filter(block => block.translatable).slice(-2) ?? []),
          ...(pageStates[entry.pageNumber]?.blocks.filter(block => block.translatable).slice(0, 2) ?? [])
        ]), preservePlaceholders: true,
        translationStyle: "academic", ...session.requestOptions
      }, page.pageNumber, anySignal([signal, session.controller.signal]), websiteUrl);
    },
    restore: (entry, index, raw) => {
      const page = pageStates[entry.pageNumber - 1];
      const values = page.translationDraft!.inputs.get(index)!.restore(raw);
      for (const [region, value] of values) validatePdfMathTranslation(value, pageStates[region.pageNumber - 1].blocks[region.index].formulas);
      for (const [region, value] of values) {
        const target = pageStates[region.pageNumber - 1];
        target.translationDraft!.page.values[region.index] = value;
        pdfFind.translationChanged(target);
      }
      session.translated += values.size;
      return entry.values[index]!;
    },
    onChange: (entry, status) => {
      if (translationSession !== session) return;
      const page = pageStates[entry.pageNumber - 1];
      const previousCount = page.translationProgress?.completed;
      page.translationProgress = status;
      page.translationPending = status.running || status.pending;
      try {
        if (status.completed === status.total) {
          session.failed.delete(page);
          if (page.translations !== entry.values || page.translationContext !== session.context
            || page.translatedCanvasShell.classList.contains("has-error")) {
            renderPageTranslations(page, entry.values as string[], session.context);
          }
        } else {
          if (status.error) session.failed.add(page);
          else session.failed.delete(page);
          // Starting another job or reselecting the same range changes the
          // prompt, but does not change any of the translated paragraphs.
          if (status.completed && status.completed !== previousCount && renderedPages.has(page.pageNumber)) {
            renderTranslatedPdfPage(page);
          }
          updatePartialPageStatus(page);
        }
      } catch (error) {
        // A page display failure must not strand the remaining network queue.
        session.failed.add(page);
        renderPageError(page, error);
      }
      session.cached = queue.cached;
      if (queue.pauseError) {
        session.pauseError = queue.pauseError; session.followReading = false; session.scrolling = false;
        window.clearTimeout(translationScrollTimer);
      }
      const previous = session.scopeProgress.get(entry.pageNumber);
      if (previous) {
        const failed = Number(session.failed.has(page));
        session.completed += status.completed - previous.completed;
        session.total += status.total - previous.total;
        session.failedPages += failed - previous.failed;
        Object.assign(previous, { completed: status.completed, total: status.total, failed });
      }
      scheduleTranslationProgress(session);
    },
    onIdle: () => { if (translationSession === session && session.busy) finishTranslationBatch(session); }
  });
  session = {
    controller: new AbortController(),
    queue,
    runId, forDownload, finished, resolveFinished,
    radius: forDownload ? null : settings.pdfTranslationPageRadius, requestOptions, context,
    readingPage: startingPage, scopePages: [], scopeProgress: new Map(), completed: 0, total: 0, failed: new Set(),
    followReading: !forDownload, scrolling: false, busy: true, translated: 0, cached: 0, failedPages: 0
  };
  translationSession = session;
  refreshTranslationRange(session);
  pumpTranslationQueue(session);
  return session;
}

function scheduleReadingTranslation(event: Event): void {
  if (openingPreview) return;
  if (event.type === "scroll") {
    previews.scroll(window.scrollY, window.innerHeight, performance.now());
    if (pdfFind.consumeScroll()) return;
  }
  const session = translationSession;
  if (!session?.followReading) return;
  // Stop dispatching while the viewport is moving; keep at most the two
  // requests already in flight, then replace the waiting range after it settles.
  session.scrolling = true;
  session.queue.suspend();
  window.clearTimeout(translationScrollTimer);
  const readingPage = getReadingPageNumber();
  translationScrollTimer = window.setTimeout(() => {
    if (translationSession !== session || !session.followReading) return;
    session.scrolling = false;
    session.readingPage = readingPage;
    refreshTranslationRange(session);
    pumpTranslationQueue(session);
  }, TRANSLATION_SCROLL_DELAY_MS);
}

function refreshTranslationRange(session: PdfTranslationSession): void {
  session.scopePages = selectPdfTranslationPages(pageStates, session.readingPage, session.radius);
  for (const page of session.scopePages) {
    if (page.translations && page.translationContext === session.context) {
      if (page.translatedCanvasShell.classList.contains("has-error")) {
        renderPageTranslations(page, page.translations, session.context);
      }
    } else if (!page.blocks.some(block => block.translatable)) {
      // Bibliography-only and image-only pages still need a visible right
      // panel, even though they require no translation request.
      renderPageTranslations(page, page.blocks.map(block => block.text), session.context);
    }
  }
  const ensureDraft = (page: PdfPageState): PdfQueuePage => {
    if (page.translationDraft?.context !== session.context) {
      page.translationProgress = undefined;
      const { inputs, incoming } = documentParagraphs[page.pageNumber - 1];
      page.translationDraft = { context: session.context, inputs, page: {
        pageNumber: page.pageNumber, items: [...inputs].map(([index, input]) => ({
          index, text: input.text, targetPages: [...new Set(input.regions.map(region => region.pageNumber))]
        })), incoming,
        values: page.translationContext === session.context && page.translations ? page.translations
          : page.blocks.map(block => block.translatable ? undefined : block.text)
      } };
      if (page.translationContext !== session.context) {
        page.translations = undefined;
        pdfFind.translationChanged(page);
      }
    }
    return page.translationDraft.page;
  };
  const selected = session.scopePages.filter(page => page.blocks.some(block => block.translatable));
  session.scopeProgress = new Map(selected.map(page => [page.pageNumber, { completed: 0, total: 0, failed: 0 }]));
  session.completed = session.total = session.failedPages = 0;
  const scope = new Set(selected.map(page => page.pageNumber));
  const owners = new Set(selected.map(page => page.pageNumber));
  for (const page of selected) for (const incoming of documentParagraphs[page.pageNumber - 1].incoming) owners.add(incoming.pageNumber);
  const dependencies = new Set(owners);
  for (const owner of owners) for (const input of documentParagraphs[owner - 1].inputs.values()) {
    if (input.regions.some(region => scope.has(region.pageNumber))) {
      for (const region of input.regions) dependencies.add(region.pageNumber);
    }
  }
  // Register related pages without expanding the requested translation range:
  // only shared paragraphs touching that range are eligible to run.
  const registered = [...dependencies].map(number => ensureDraft(pageStates[number - 1]));
  session.queue.setScope(selected.map(ensureDraft), session.readingPage, registered);
}

let scheduledTranslationProgress: PdfTranslationSession | undefined;

function scheduleTranslationProgress(session: PdfTranslationSession): void {
  if (scheduledTranslationProgress === session) return;
  scheduledTranslationProgress = session;
  queueMicrotask(() => {
    if (scheduledTranslationProgress !== session) return;
    scheduledTranslationProgress = undefined;
    pumpTranslationQueue(session);
  });
}

function pumpTranslationQueue(session: PdfTranslationSession): void {
  if (openingPreview || translationSession !== session || session.runId !== translationRun || session.scrolling
    || (downloadButton.classList.contains("is-loading") && !session.forDownload)) return;
  if (session.queue.busy && !session.busy) {
    session.busy = true;
    session.translated = session.cached = 0;
  }
  if (session.queue.busy) {
    translateButton.disabled = true;
    translateButton.classList.add("is-loading");
    updateDownloadButtonState();
    const { completed, total } = session;
    progressBar.style.width = `${Math.round(completed / Math.max(1, total) * 100)}%`;
    const label = session.radius === null ? t("entireDocument")
      : t("documentPageRange", session.scopePages[0].pageNumber, session.scopePages.at(-1)!.pageNumber);
    if (session.pauseError) {
      showStatus(t("translationPausedWaitingForPendingRequestsToFinish", formatTranslationError(session.pauseError), session.queue.activeCount), "error", true);
    } else {
      const action = session.forDownload ? t("finishingTranslationBeforeDownload") : t("pdfTranslating");
      showStatus(t("paragraphs", action, label, completed, total), "info", true);
    }
  } else if (session.busy) {
    finishTranslationBatch(session);
  }
}

function finishTranslationBatch(session: PdfTranslationSession): void {
  if (openingPreview) return;
  session.busy = false;
  translateButton.disabled = downloadButton.classList.contains("is-loading");
  translateButton.classList.remove("is-loading");
  updateDownloadButtonState();
  session.resolveFinished();
  if (session.forDownload) return;
  if (session.pauseError) {
    showStatus(t("translationPausedCompletedParagraphsResolveTheIssueAnd", formatTranslationError(session.pauseError), session.translated), "error", true);
  } else if (session.failedPages) {
    const remaining = session.total - session.completed;
    showStatus(t("translationFinishedSuccessfulParagraphsFailedAcrossPagesCompleted", session.translated, remaining, session.failedPages), "error");
  } else {
    showStatus(t("translationCompleteParagraphsCacheHits", session.translated, session.cached), "success");
  }
  window.setTimeout(() => {
    if (!openingPreview && translationSession === session && !session.busy) progressBar.style.width = "0%";
  }, 1200);
}

function updatePartialPageStatus(page: PdfPageState): void {
  const status = page.translationProgress;
  if (!status || page.translations) return;
  const partial = status.completed > 0;
  page.translationRetryButton.hidden = !status.error || Boolean(translationSession?.queue.pauseError);
  const visible = partial && renderedPages.has(page.pageNumber);
  page.translatedCanvasShell.className = `canvas-shell translation-canvas-shell ${visible ? "is-rendered is-partial" : "is-pending"}`
    + (status.running ? " is-loading" : "") + (status.error ? " has-error" : "");
  if (!partial) page.translationLayer.replaceChildren();
  const progress = t("translatedParagraphs", status.completed, status.total);
  page.translationPrompt.hidden = false;
  page.translationPrompt.textContent = status.error
    ? t("remainingParagraphsFailed", progress, formatTranslationError(status.error), partial ? t("completedTranslationsWereKept") : "")
    : status.retrying ? t("connectionInterruptedRetryingUnfinishedParagraphs", progress)
    : status.running ? t("translatingThisPage", progress)
    : t("pageQueuedVisiblePagesAreTranslatedFirst", progress);
}

function renderPageTranslations(page: PdfPageState, translations: string[], context: string): void {
  page.translations = translations;
  page.translationContext = context;
  page.translationPending = false;
  page.translationRetryButton.hidden = true;
  if (renderedPages.has(page.pageNumber)) renderTranslatedPdfPage(page);
  else {
    // Translation can finish before lazy canvas rendering. Do not leave a
    // completed offscreen page displaying the old spinner or failure state.
    page.translatedCanvasShell.className = "canvas-shell translation-canvas-shell is-pending";
    page.translationPrompt.hidden = false;
    page.translationPrompt.textContent = t("translationReadyScrollToThisPageToView");
  }
}

async function downloadAnnotatedOriginal(): Promise<void> {
  const pdf = pdfDocument;
  if (!pdf || savingOriginal || openingPreview || downloadButton.classList.contains("is-loading")) return;
  savingOriginal = true;
  pdfMarks.setBusy(true);
  updateDownloadButtonState();
  showStatus(t("generating"), "info", true);
  try {
    const { annotatedOriginal } = await import("./annotation-export");
    const bytes = await annotatedOriginal(pdf, pageStates);
    if (pdfDocument !== pdf) return;
    downloadPdfBytes(bytes, translatedPdfFileName(currentDocumentName, "annotated"));
    pdfMarks.saved("original");
    showStatus(t("pdfMarkSaved"), "success");
  } catch (error) {
    if (pdfDocument === pdf) showStatus(t("downloadFailed", error instanceof Error ? error.message : String(error)), "error");
  } finally {
    savingOriginal = false;
    pdfMarks.setBusy(false);
    updateDownloadButtonState();
  }
}

async function downloadTranslatedDocument(layout: PdfExportLayout): Promise<void> {
  if (downloadButton.disabled || !pdfDocument || !pageStates.length) return;

  const documentProxy = pdfDocument;
  downloadButton.disabled = true;
  downloadButton.classList.add("is-loading");
  fontControl.setExporting(true);
  pdfMarks.setBusy(true);
  downloadButton.textContent = t("chooseExportFormat");
  sourceLang.disabled = targetLang.disabled = provider.disabled = true;
  enhanceProviderSelect(provider, settings.providers);
  progressBar.style.width = "0%";
  try {
    const choice = await fontControl.prepareExport();
    if (!choice || pdfDocument !== documentProxy) return;
    downloadButton.textContent = t("translationInProgress");
    const session = await translateDocument(true);
    if (!session || pdfDocument !== documentProxy) return;
    await session.finished;
    if (translationSession !== session || pdfDocument !== documentProxy) return;
    if (session.pauseError) throw session.pauseError;
    const incompletePages = pageStates.filter((page) => page.blocks.some((block) => block.translatable)
      && (!page.translations || page.translationContext !== session.context || session.failed.has(page)));
    if (incompletePages.length) {
      throw new Error(t("untranslatedPagesChooseDownloadTranslationAgainToRetry", incompletePages.length));
    }
    downloadButton.textContent = t("generating");
    const fileName = translatedPdfFileName(currentDocumentName, layout);
    let fontFallbackPages: number[] = [];
    const sourceBytes = choice.fontBytes ? await documentProxy.getData?.() : undefined;
    const pages = exportPdfPages(pageStates, documentProxy, session.controller.signal, {
      layout, searchable: Boolean(choice.fontBytes), canCopyUnchanged: Boolean(sourceBytes)
    });
    const bytes = await buildRasterPdf(pages, fileName.replace(/\.pdf$/iu, ""), sourceBytes, choice.fontBytes,
      pages => { fontFallbackPages = pages; });
    if (translationSession !== session || pdfDocument !== documentProxy) return;
    progressBar.style.width = "100%";
    downloadPdfBytes(bytes, fileName);
    pdfMarks.saved(layout === "bilingual" ? layout : "translation");
    downloadButton.dataset.fontFallbackPages = JSON.stringify(fontFallbackPages);
    showStatus(fontFallbackPages.length ? t("translatedPdfReadyWithFontFallback", fileName, fontFallbackPages.length)
      : t("translatedPdfReady", fileName), "success");
  } catch (error) {
    if (pdfDocument === documentProxy) showStatus(t("downloadFailed", error instanceof Error ? error.message : String(error)), "error");
  } finally {
    fontControl.setExporting(false);
    pdfMarks.setBusy(false);
    downloadButton.classList.remove("is-loading");
    downloadButton.textContent = t("pdfDownload");
    sourceLang.disabled = targetLang.disabled = provider.disabled = false;
    enhanceProviderSelect(provider, settings.providers);
    translateButton.disabled = Boolean(translationSession?.busy)
      || !pageStates.some((page) => page.blocks.some((block) => block.translatable));
    updateDownloadButtonState();
    if (translationSession?.forDownload) {
      translationSession.forDownload = false;
      translationSession.radius = settings.pdfTranslationPageRadius;
      translationSession.followReading = !translationSession.pauseError;
      translationSession.readingPage = getReadingPageNumber();
      if (!translationSession.pauseError) refreshTranslationRange(translationSession);
    }
    if (translationSession) pumpTranslationQueue(translationSession);
    window.setTimeout(() => {
      if (!translateButton.classList.contains("is-loading") && !downloadButton.classList.contains("is-loading")) {
        progressBar.style.width = "0%";
      }
    }, 1200);
  }
}

async function* exportPdfPages(pages: PdfPageState[], documentProxy: PDFDocumentProxy, signal: AbortSignal,
  { layout, searchable, canCopyUnchanged }: { layout: PdfExportLayout; searchable: boolean; canCopyUnchanged: boolean }
): AsyncGenerator<RasterPdfPage> {
  for (const [index, page] of pages.entries()) {
    signal.throwIfAborted();
    progressBar.style.width = `${Math.round((index + 1) / pages.length * 85)}%`;
    showStatus(t("generatingTranslatedPdfPageOf", index + 1, pages.length), "info", true);
    const loadOriginal = async () => {
      signal.throwIfAborted();
      await renderPdfPage(page);
      signal.throwIfAborted();
      return canvasToJpegBytes(page.canvas);
    };
    const geometry = { width: page.pdfWidth, height: page.pdfHeight, format: "jpeg" as const, marks: page.marks,
      original: layout === "bilingual" ? { loadImage: loadOriginal } : undefined };
    const unchanged = page.blocks.every(block => !block.translatable);
    page.exporting = true;
    try {
      const transform = searchable ? Array.from((await documentProxy.getPage(page.pageNumber)).getViewport({ scale: 1 }).transform ?? []) : [];
      if (canCopyUnchanged && unchanged) {
        yield { ...geometry, links: page.links, loadImage: loadOriginal, scene: { text: [], images: [], transform, unchanged } };
        continue;
      }
      await renderPdfPage(page);
      signal.throwIfAborted();
      if (page.marks.some(mark => mark.side === "translation" && !mark.rects.length)) throw new Error(t("pdfMarkDetached"));
      const scene = searchable ? await collectPdfExportScene(page.canvas, page.translationLayer, page.blocks, page.pdfWidth, page.pdfHeight,
        transform, page.backgroundTextCanvas) : undefined;
      signal.throwIfAborted();
      yield { ...geometry, scene, links: collectPdfLinks(page), loadImage: async () => {
        signal.throwIfAborted();
        if (!page.translations) return canvasToJpegBytes(page.canvas);
        const canvas = composeTranslatedPageCanvas(page.translatedCanvas, page.translationLayer);
        try { return await canvasToJpegBytes(canvas); }
        finally { canvas.width = canvas.height = 0; }
      } };
    } finally {
      page.exporting = false;
      if (pdfDocument === documentProxy) releaseOffscreenPage(page);
    }
  }
}

function releaseOffscreenPage(page: PdfPageState): void {
  if (page.previewRequested || page.exporting || !page.renderViewport) return;
  const scale = layoutEditScale(page);
  for (const block of page.translationLayer.querySelectorAll<HTMLElement>(".translation-block[data-user-edited]")) {
    (page.layoutEdits ??= new Map()).set(block.dataset.blockId!, readTranslationBlockEdit(block, scale));
  }
  const complete = renderedPages.delete(page.pageNumber);
  rasterCache.release(page, complete);
  page.originalTextLayerObserver?.disconnect();
  page.translationLayerObserver?.disconnect();
  page.originalTextLayerObserver = page.translationLayerObserver = undefined;
  for (const canvas of [page.translatedCanvas, page.backgroundTextCanvas]) {
    if (canvas) canvas.width = canvas.height = 0;
  }
  page.backgroundTextCanvas = page.renderViewport = undefined;
  page.openingScale = undefined;
  page.translationPaintPending = false;
  selectionTools?.close(page.originalTextLayer);
  page.originalTextLayer.replaceChildren();
  unmountPdfLinks(page);
  unmountMarks(page);
  page.readableText?.replaceChildren();
  page.translationLayer.replaceChildren();
  pdfFind.layersChanged();
  page.canvasShell.classList.remove("is-rendered");
  if (page.translations) renderPageTranslations(page, page.translations, page.translationContext!);
}

function updateDownloadButtonState(): void {
  downloadButton.disabled = savingOriginal || downloadButton.classList.contains("is-loading")
    || translateButton.classList.contains("is-loading")
    || !pdfDocument || !pageStates.some((page) => page.blocks.some((block) => block.translatable));
  if (downloadButton.disabled) downloadMenu.close();
}

function renderPageError(page: PdfPageState, error: unknown): void {
  page.translationPending = false;
  if (!page.translations && page.translationDraft && page.translationProgress?.completed) {
    page.translationProgress = { ...page.translationProgress, running: false, pending: false, error };
    updatePartialPageStatus(page); return;
  }
  page.translatedCanvasShell.className = "canvas-shell translation-canvas-shell has-error";
  page.translationLayer.replaceChildren();
  page.translationPrompt.hidden = false;
  page.translationPrompt.textContent = t("pageTranslationFailed", formatTranslationError(error));
}

function formatTranslationError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/translation response was interrupted|translation request timed out|cannot connect to the translation service/iu.test(message)) {
    return t("translationServiceDisconnectedOrTimedOutTryAgain");
  }
  if (provider.value === "google-web-translate" && /timed out|timeout|超时/iu.test(message)) {
    return t("googleWebTranslateTimedOutThisFreeService");
  }
  return message;
}

async function saveReaderSettings(): Promise<void> {
  const readerSettings = {
    sourceLang: sourceLang.value || "auto",
    targetLang: targetLang.value || "zh-CN",
    activeProviderId: provider.value || settings.activeProviderId
  };
  // Update provider controls immediately while the latest stored settings are loading.
  settings = { ...settings, ...readerSettings };
  updateDoubaoControls();
  const previousSettings = await loadSettings();
  settings = {
    ...previousSettings,
    ...readerSettings
  };
  updateTranslationScopeControl();
  if (hasExtensionRuntime()) {
    await sendRuntimeMessage({ type: "SAVE_SETTINGS", settings, previousSettings });
  }
}

async function loadSettings(): Promise<ExtensionSettings> {
  if (!hasExtensionRuntime()) return structuredClone(DEFAULT_SETTINGS);
  return sendRuntimeMessage<ExtensionSettings>({ type: "GET_SETTINGS" });
}

function renderProviders(): void {
  provider.replaceChildren();
  for (const item of settings.providers.filter((entry) => entry.enabled !== false)) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.label;
    option.disabled = isDoubaoProviderUnavailable(item);
    provider.append(option);
  }
  provider.value = settings.activeProviderId;
  enhanceProviderSelect(provider, settings.providers);
}

function updateDoubaoControls(): void {
  syncDoubaoTargetControls(settings, targetLang);
  const message = doubaoProviderNotice(settings);
  let notice = document.getElementById("doubaoProviderNotice");
  if (!notice && message) {
    notice = document.createElement("p");
    notice.id = "doubaoProviderNotice";
    notice.setAttribute("role", "status");
    const description = document.createElement("span");
    description.dataset.role = "doubao-description";
    const settingsButton = document.createElement("button");
    settingsButton.type = "button";
    settingsButton.textContent = t("signInAndCheck");
    settingsButton.addEventListener("click", () => {
      void sendRuntimeMessage({ type: "OPEN_OPTIONS_PAGE" }).catch((error: unknown) => showStatus(error instanceof Error ? error.message : String(error), "error"));
    });
    notice.append(description, settingsButton);
    provider.closest("header")?.after(notice);
  }
  if (notice) {
    notice.hidden = !message;
    const description = notice.querySelector("[data-role='doubao-description']");
    if (description) description.textContent = message ?? "";
  }
}

function showLoading(title: string, detail: string): void {
  loadingTitle.textContent = title;
  loadingDetail.textContent = detail;
  loadingOverlay.hidden = false;
}

function hideLoading(): void {
  loadingOverlay.hidden = true;
}

function handleOpenError(error: unknown): void {
  hideLoading();
  const message = error instanceof Error ? error.message : String(error);
  showStatus(t("couldNotOpenPdf", message), "error");
}

function showStatus(
  message: string,
  tone: "info" | "success" | "error",
  persistent = false
): void {
  statusToast.textContent = message;
  statusToast.dataset.tone = tone;
  statusToast.hidden = false;
  window.clearTimeout(Number(statusToast.dataset.timer) || 0);
  if (persistent) return;
  const timer = window.setTimeout(() => { statusToast.hidden = true; }, 4200);
  statusToast.dataset.timer = String(timer);
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function cleanFileName(name: string): string {
  const normalized = name.trim() || t("untitledDocumentPdf");
  return normalized.length > 64 ? `${normalized.slice(0, 61)}…` : normalized;
}

function hasExtensionRuntime(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);
}

async function fetchWithTimeout(url: string, timeoutMs: number, source: AbortSignal): Promise<Response> {
  const signal = anySignal([source, AbortSignal.timeout(timeoutMs)]);
  try {
    return await fetch(url, { signal });
  } catch (error) {
    if (signal.reason instanceof DOMException && signal.reason.name === "TimeoutError") {
      throw new Error(t("pdfDownloadExceededSecondsCheckYourConnectionOr", Math.round(timeoutMs / 1000)));
    }
    throw error;
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () => reject(new Error(t("exceededSecondsTheTaskWasStopped", label, Math.round(timeoutMs / 1000)))),
      timeoutMs
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}
