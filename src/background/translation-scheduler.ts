import type { EffectiveProviderPerformance } from "../shared/performance";
import type { ProviderConfig, TranslateBatchRequest, TranslationDebugSnapshot, TranslationDebugTask } from "../shared/types";

const GLOBAL_LIMITER = Symbol("global-translation-limiter");
const providerLimiters = new Map<string | symbol, ProviderLimiter>();
const debugTasks: TranslationDebugTask[] = [];
let nextDebugTaskId = 1;
const MAX_DEBUG_TASKS = 100;

export function getTranslationDebugSnapshot(): TranslationDebugSnapshot {
  const activeCount = debugTasks.filter(
    (task) => task.status === "running" || task.status === "waiting"
  ).length;
  const queuedCount = debugTasks.filter((task) => task.status === "queued").length;
  return {
    tasks: [...debugTasks].reverse(),
    activeCount,
    queuedCount
  };
}

interface ProviderTask {
  providerConfig: ProviderConfig;
  request: TranslateBatchRequest;
  texts: string[];
  performance: EffectiveProviderPerformance;
  globalConcurrency: number;
  priority?: boolean;
  signal?: AbortSignal;
}

export async function runProviderTask(
  options: ProviderTask,
  task: () => Promise<string[]>
): Promise<string[]> {
  const { providerConfig, request, performance, globalConcurrency, signal } = options;
  const priority = options.priority ? 2 : request.pageSession ? 0 : 1;
  const debugTask = createDebugTask(options);
  let release: (() => void) | undefined;
  try {
    release = await acquireTaskSlots(
      providerConfig.id, performance.concurrency, globalConcurrency, debugTask, signal, priority
    );
    signal?.throwIfAborted();
    debugTask.status = "running";
    debugTask.startedAt = Date.now();
    const result = await task();
    signal?.throwIfAborted();
    debugTask.status = "succeeded";
    debugTask.finishedAt = Date.now();
    debugTask.translatedTexts = result.map(truncateDebugText);
    return result;
  } catch (error) {
    debugTask.status = "failed";
    debugTask.finishedAt = Date.now();
    debugTask.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    release?.();
  }
}

function createDebugTask({ providerConfig, request, texts, performance }: ProviderTask): TranslationDebugTask {
  const task: TranslationDebugTask = {
    id: nextDebugTaskId,
    providerId: providerConfig.id,
    providerLabel: providerConfig.label,
    status: "queued",
    textCount: texts.length,
    charCount: texts.reduce((sum, text) => sum + text.length, 0),
    createdAt: Date.now(),
    sourceLang: request.sourceLang ?? "auto",
    targetLang: request.targetLang,
    chunkSize: performance.chunkSize,
    concurrency: performance.concurrency,
    performanceMode: performance.performanceMode,
    sourceTexts: texts.map(truncateDebugText)
  };
  nextDebugTaskId += 1;
  debugTasks.push(task);
  if (debugTasks.length > MAX_DEBUG_TASKS) {
    debugTasks.splice(0, debugTasks.length - MAX_DEBUG_TASKS);
  }
  return task;
}

function truncateDebugText(text: string): string {
  return text.length > 1600 ? `${text.slice(0, 1600)}...` : text;
}

async function acquireProviderSlot(
  key: string | symbol,
  maxConcurrency: number,
  debugTask: TranslationDebugTask,
  signal?: AbortSignal,
  priority = 0
): Promise<() => void> {
  signal?.throwIfAborted();
  const limiter = getProviderLimiter(key);
  limiter.maxConcurrency = maxConcurrency;
  if (limiter.active < limiter.maxConcurrency) {
    limiter.active += 1;
    return () => releaseProviderSlot(limiter);
  }

  debugTask.status = "queued";
  return new Promise((resolve, reject) => {
    const abort = () => {
      const index = limiter.queue.indexOf(entry);
      if (index !== -1) limiter.queue.splice(index, 1);
      reject(signal!.reason);
    };
    const enter = () => {
      signal?.removeEventListener("abort", abort);
      limiter.active += 1;
      resolve(() => releaseProviderSlot(limiter));
    };
    const entry = { enter, priority };
    signal?.addEventListener("abort", abort, { once: true });
    limiter.queue.push(entry);
  });
}

async function acquireTaskSlots(
  providerId: string,
  providerConcurrency: number,
  globalConcurrency: number,
  debugTask: TranslationDebugTask,
  signal?: AbortSignal,
  priority = 0
): Promise<() => void> {
  const releaseProvider = await acquireProviderSlot(
    providerId,
    Math.max(1, providerConcurrency),
    debugTask,
    signal,
    priority
  );
  try {
    const releaseGlobal = await acquireProviderSlot(
      GLOBAL_LIMITER,
      Math.max(1, globalConcurrency),
      debugTask,
      signal,
      priority
    );
    return () => {
      releaseGlobal();
      releaseProvider();
    };
  } catch (error) {
    releaseProvider();
    throw error;
  }
}

function getProviderLimiter(key: string | symbol): ProviderLimiter {
  const existing = providerLimiters.get(key);
  if (existing) return existing;
  const limiter: ProviderLimiter = {
    active: 0,
    maxConcurrency: 1,
    queue: []
  };
  providerLimiters.set(key, limiter);
  return limiter;
}

function releaseProviderSlot(limiter: ProviderLimiter): void {
  limiter.active = Math.max(0, limiter.active - 1);
  while (limiter.active < limiter.maxConcurrency && limiter.queue.length) {
    const priority = limiter.queue.reduce((highest, entry) => Math.max(highest, entry.priority), 0);
    const index = limiter.queue.findIndex(entry => entry.priority === priority);
    const [next] = limiter.queue.splice(index, 1);
    if (!next) return;
    next.enter();
  }
}

interface ProviderLimiter {
  active: number;
  maxConcurrency: number;
  queue: Array<{ enter: () => void; priority: number }>;
}
