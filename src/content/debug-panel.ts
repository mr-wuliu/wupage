import { t, htmlMessage } from "../shared/i18n";
import { uiIconMarkup } from "../shared/ui-icons";
import { setHtmlContent } from "../shared/html";
import type { RuntimeRequest, TranslationDebugSnapshot, TranslationDebugTask } from "../shared/types";
import { sendRuntimeRequest } from "./runtime";
import { isLikelyPdfUrl } from "../shared/pdf-launch";
import { clamp } from "./floating-position";

const DEBUG_PANEL_ID = "wupage-debug-panel";
let debugRefreshTimer: number | undefined;
let debugDragging = false;
let debugDragOffsetX = 0;
let debugDragOffsetY = 0;
let debugResizing = false;
let debugResizeStartX = 0;
let debugResizeStartY = 0;
let debugResizeStartWidth = 0;
let debugResizeStartHeight = 0;
const expandedDebugTaskIds = new Set<number>();

export async function openDebugPanel(): Promise<void> {
  const existing = document.getElementById(DEBUG_PANEL_ID);
  if (existing) {
    existing.hidden = false;
    await refreshDebugPanel(existing);
    return;
  }

  const panel = document.createElement("section");
  panel.id = DEBUG_PANEL_ID;
  panel.lang = t("interfaceLanguage");
  setHtmlContent(panel, `
    <header>
      <strong>Debug</strong>
      <button type="button" data-action="close-debug" title="${htmlMessage("close")}" aria-label="${htmlMessage("closeDebugPanel")}">${uiIconMarkup("cross")}</button>
    </header>
    <div class="wupage-debug-summary">${htmlMessage("loadingTasks")}</div>
    <div class="wupage-debug-list"></div>
    <div class="wupage-debug-resize" title="${htmlMessage("resizeWindow")}" aria-label="${htmlMessage("resizeDebugWindow")}"></div>
  `);
  const header = panel.querySelector("header");
  const resizeHandle = panel.querySelector<HTMLElement>(".wupage-debug-resize");
  header?.addEventListener("pointerdown", startDebugDrag);
  resizeHandle?.addEventListener("pointerdown", startDebugResize);
  panel.addEventListener("click", (event) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.dataset.action !== "close-debug") return;
    panel.hidden = true;
    stopDebugRefresh();
  });
  document.documentElement.append(panel);
  startDebugRefresh(panel);
  await refreshDebugPanel(panel);
}

function startDebugDrag(event: PointerEvent): void {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.closest("button")) return;
  const panel = document.getElementById(DEBUG_PANEL_ID);
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  debugDragging = true;
  debugDragOffsetX = event.clientX - rect.left;
  debugDragOffsetY = event.clientY - rect.top;
  panel.classList.add("is-dragging");
  panel.style.left = `${rect.left}px`;
  panel.style.top = `${rect.top}px`;
  panel.style.right = "auto";
  panel.style.bottom = "auto";
  window.addEventListener("pointermove", dragDebugPanel);
  window.addEventListener("pointerup", stopDebugDrag);
  window.addEventListener("pointercancel", stopDebugDrag);
}

function dragDebugPanel(event: PointerEvent): void {
  if (!debugDragging) return;
  const panel = document.getElementById(DEBUG_PANEL_ID);
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  const left = clamp(event.clientX - debugDragOffsetX, 8, window.innerWidth - rect.width - 8);
  const top = clamp(event.clientY - debugDragOffsetY, 8, window.innerHeight - rect.height - 8);
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

function stopDebugDrag(): void {
  const panel = document.getElementById(DEBUG_PANEL_ID);
  debugDragging = false;
  if (!panel) return;
  panel.classList.remove("is-dragging");
  window.removeEventListener("pointermove", dragDebugPanel);
  window.removeEventListener("pointerup", stopDebugDrag);
  window.removeEventListener("pointercancel", stopDebugDrag);
}

function startDebugResize(event: PointerEvent): void {
  event.preventDefault();
  event.stopPropagation();
  const panel = document.getElementById(DEBUG_PANEL_ID);
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  debugResizing = true;
  debugResizeStartX = event.clientX;
  debugResizeStartY = event.clientY;
  debugResizeStartWidth = rect.width;
  debugResizeStartHeight = rect.height;
  panel.classList.add("is-resizing");
  panel.style.left = `${rect.left}px`;
  panel.style.top = `${rect.top}px`;
  panel.style.right = "auto";
  panel.style.bottom = "auto";
  panel.style.width = `${rect.width}px`;
  panel.style.height = `${rect.height}px`;
  window.addEventListener("pointermove", resizeDebugPanel);
  window.addEventListener("pointerup", stopDebugResize);
  window.addEventListener("pointercancel", stopDebugResize);
}

function resizeDebugPanel(event: PointerEvent): void {
  if (!debugResizing) return;
  const panel = document.getElementById(DEBUG_PANEL_ID);
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  const maxWidth = Math.max(1, window.innerWidth - rect.left - 8);
  const maxHeight = Math.max(1, window.innerHeight - rect.top - 8);
  const minWidth = Math.min(280, maxWidth);
  const minHeight = Math.min(200, maxHeight);
  panel.style.width = `${clamp(
    debugResizeStartWidth + event.clientX - debugResizeStartX,
    minWidth,
    maxWidth
  )}px`;
  panel.style.height = `${clamp(
    debugResizeStartHeight + event.clientY - debugResizeStartY,
    minHeight,
    maxHeight
  )}px`;
}

function stopDebugResize(): void {
  const panel = document.getElementById(DEBUG_PANEL_ID);
  debugResizing = false;
  panel?.classList.remove("is-resizing");
  window.removeEventListener("pointermove", resizeDebugPanel);
  window.removeEventListener("pointerup", stopDebugResize);
  window.removeEventListener("pointercancel", stopDebugResize);
}

function startDebugRefresh(panel: HTMLElement): void {
  stopDebugRefresh();
  debugRefreshTimer = window.setInterval(() => {
    void refreshDebugPanel(panel);
  }, 1000);
}

function stopDebugRefresh(): void {
  if (debugRefreshTimer === undefined) return;
  window.clearInterval(debugRefreshTimer);
  debugRefreshTimer = undefined;
}

async function refreshDebugPanel(panel: HTMLElement): Promise<void> {
  if (panel.hidden) return;
  const summary = panel.querySelector<HTMLElement>(".wupage-debug-summary");
  const list = panel.querySelector<HTMLElement>(".wupage-debug-list");
  if (!summary || !list) return;

  try {
    const snapshot = await sendRuntimeRequest<TranslationDebugSnapshot>({
      type: "GET_TRANSLATION_DEBUG"
    } satisfies RuntimeRequest);
    summary.textContent = t("runningQueuedRecent", snapshot.activeCount, snapshot.queuedCount, snapshot.tasks.length);
    list.replaceChildren(...snapshot.tasks.slice(0, 30).map(renderDebugTask));
    if (snapshot.frames?.length) {
      const frames = document.createElement("details");
      frames.className = "wupage-debug-task";
      const title = document.createElement("summary");
      title.textContent = t("pageDocuments", snapshot.frames.length);
      frames.append(title);
      const labels = { ready: t("ready"), loading: t("connecting"), translating: t("translating"), "waiting-viewport": t("waitingToScrollIntoView"),
        empty: t("noTranslatableText"), excluded: t("excluded"), unavailable: t("unavailable"), failed: t("translationFailed") };
      for (const frame of snapshot.frames) {
        const row = document.createElement("p");
        row.textContent = `${frame.frameId === 0 ? t("mainPage") : t("embeddedPage")} · ${labels[frame.status]} · ${frame.url.slice(0, 240)}${frame.reason ? ` · ${frame.reason}` : ""}`;
        if (frame.frameId !== 0 && /^https?:/u.test(frame.url) && isLikelyPdfUrl(frame.url)) {
          const open = document.createElement("button");
          open.type = "button"; open.textContent = t("translateThisPdf");
          open.addEventListener("click", () => { void sendRuntimeRequest({ type: "OPEN_EMBEDDED_PDF", url: frame.url }).catch(() => {}); });
          row.append(" ", open);
        }
        frames.append(row);
      }
      list.prepend(frames);
    }
    if (!snapshot.tasks.length) {
      const empty = document.createElement("div");
      empty.className = "wupage-debug-empty";
      empty.textContent = t("noTasks");
      list.append(empty);
    }
  } catch (error) {
    summary.textContent = error instanceof Error ? error.message : String(error);
  }
}

function renderDebugTask(task: TranslationDebugTask): HTMLElement {
  const item = document.createElement("details");
  item.className = "wupage-debug-task";
  item.dataset.status = task.status;
  item.open = expandedDebugTaskIds.has(task.id);
  item.addEventListener("toggle", () => {
    if (item.open) {
      expandedDebugTaskIds.add(task.id);
    } else {
      expandedDebugTaskIds.delete(task.id);
    }
  });

  const title = document.createElement("summary");
  title.className = "wupage-debug-task-title";
  const name = document.createElement("strong");
  name.textContent = `#${task.id} ${task.providerLabel}`;
  const status = document.createElement("span");
  status.textContent = formatTaskStatus(task);
  title.append(name, status);

  const meta = document.createElement("div");
  meta.className = "wupage-debug-task-meta";
  meta.textContent =
    t("segmentsCharacters", task.textCount, task.charCount, task.sourceLang ?? "auto", task.targetLang ?? "-", formatTaskTime(task));

  item.append(title, meta);
  item.append(renderDebugDetails(task));
  return item;
}

function renderDebugDetails(task: TranslationDebugTask): HTMLElement {
  const details = document.createElement("div");
  details.className = "wupage-debug-task-detail";
  if (task.chunkSize || task.concurrency) {
    const performance = document.createElement("p");
    performance.textContent = t("performanceChunkSizeConcurrency", task.chunkSize ?? "-", task.concurrency ?? "-", task.performanceMode === "custom" ? t("serviceOverride") : t("generalSettings"));
    details.append(performance);
  }
  details.append(renderDebugTextBlock(t("requestText"), task.sourceTexts));
  if (task.translatedTexts?.length) {
    details.append(renderDebugTextBlock(t("translationResults"), task.translatedTexts));
  }
  if (task.error) {
    const error = document.createElement("div");
    error.className = "wupage-debug-task-error";
    error.textContent = task.error;
    details.append(error);
  }
  return details;
}

function renderDebugTextBlock(label: string, values: string[] | undefined): HTMLElement {
  const block = document.createElement("section");
  block.className = "wupage-debug-text-block";
  const title = document.createElement("h4");
  title.textContent = `${label}${values?.length ? ` (${values.length})` : ""}`;
  block.append(title);

  if (!values?.length) {
    const empty = document.createElement("p");
    empty.textContent = t("none");
    block.append(empty);
    return block;
  }

  values.forEach((value, index) => {
    const pre = document.createElement("pre");
    pre.textContent = `${index + 1}. ${value}`;
    block.append(pre);
  });
  return block;
}

function formatTaskStatus(task: TranslationDebugTask): string {
  if (task.status === "waiting" && task.waitUntil) {
    return t("waitS", Math.max(0, Math.ceil((task.waitUntil - Date.now()) / 1000)));
  }
  const labels: Record<TranslationDebugTask["status"], string> = {
    queued: t("queued"),
    waiting: t("waiting"),
    running: t("running"),
    succeeded: t("done"),
    failed: t("failed")
  };
  return labels[task.status];
}

function formatTaskTime(task: TranslationDebugTask): string {
  const start = task.startedAt ?? task.createdAt;
  const end = task.finishedAt ?? Date.now();
  return `${Math.max(0, Math.round((end - start) / 1000))}s`;
}
