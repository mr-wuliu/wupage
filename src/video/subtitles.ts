import { t } from "../shared/i18n";
import { subtitleSentences } from "./subtitle-sentences";
import { estimateSubtitleWords, revealedSubtitle } from "./subtitle-timing";

export interface SubtitleWord {
  start: number;
  /** Exclusive UTF-16 offset in the cue's plain text. */
  endOffset: number;
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
  words?: SubtitleWord[];
}

export const MAX_SUBTITLE_CUES = 20_000;
export const MAX_SUBTITLE_FILE_BYTES = 2 * 1024 * 1024;

export function subtitleText(value: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: " ", quot: '"', apos: "'" };
  return value.replace(/<[^>]*>/gu, "").replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|nbsp|quot|apos);/giu, (entity, name: string) => {
    if (!name.startsWith("#")) return entities[name.toLowerCase()] ?? entity;
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  }).replace(/\r/gu, "").trim();
}

function timestamp(value: string): number {
  const match = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/u.exec(value);
  if (!match || Number(match[2]) >= 60 || Number(match[3]) >= 60) throw new Error(t("invalidSubtitleTimeFormat"));
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
}

/** Preserve WebVTT karaoke timestamps before removing cue markup. */
export function subtitleCue(start: number, end: number, raw: string): SubtitleCue {
  const text = subtitleText(raw);
  const marks = [...raw.matchAll(/<((?:\d+:)?\d{2}:\d{2}\.\d{3})>/gu)];
  if (!marks.length) return { start, end, text };
  const words: SubtitleWord[] = [];
  let offset = 0, time = start;
  for (const mark of marks) {
    let next: number;
    try { next = timestamp(mark[1]); } catch { continue; }
    if (next < time || next >= end) continue;
    const boundary = subtitleText(raw.slice(0, mark.index)).length;
    words.push(...estimateSubtitleWords(text.slice(offset, boundary), time, next)
      .map(word => ({ ...word, endOffset: word.endOffset + offset })));
    offset = boundary; time = next;
  }
  words.push(...estimateSubtitleWords(text.slice(offset), time, end).map(word => ({ ...word, endOffset: word.endOffset + offset })));
  return { start, end, text, words };
}

export function nativeSubtitleCues(list: TextTrackCueList | null): SubtitleCue[] {
  return list ? Array.from(list).slice(0, MAX_SUBTITLE_CUES).map(cue => subtitleCue(cue.startTime, cue.endTime,
    "text" in cue ? String(cue.text) : "")).filter(cue => cue.text && cue.text.length <= 4000) : [];
}

export async function waitForNativeSubtitleTrack(element: HTMLTrackElement, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (element.readyState === element.LOADED) return;
  if (element.readyState === element.ERROR) throw new Error(t("fullSubtitleTrackUnavailable"));
  await new Promise<void>((resolve, reject) => {
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error(t("fullSubtitleTrackUnavailable"))); };
    const abort = () => { cleanup(); reject(signal.reason); };
    const timer = setTimeout(failed, 8000);
    const cleanup = () => {
      clearTimeout(timer);
      element.removeEventListener("load", done);
      element.removeEventListener("error", failed);
      signal.removeEventListener("abort", abort);
    };
    element.addEventListener("load", done);
    element.addEventListener("error", failed);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Read SRT and WebVTT, including cue identifiers and WebVTT cue settings. */
export function parseSubtitles(source: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const block of source.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").split(/\n[\t ]*\n/gu)) {
    const lines = block.trim().split("\n");
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/u.test(lines[0])) continue;
    const index = lines.findIndex(line => line.includes("-->"));
    if (index < 0) continue;
    const match = /^(\S+)\s+-->\s+(\S+)(?:\s.*)?$/u.exec(lines[index].trim());
    if (!match) throw new Error(t("invalidSubtitleTimeFormat"));
    const start = timestamp(match[1]);
    const end = timestamp(match[2]);
    const cue = subtitleCue(start, end, lines.slice(index + 1).join("\n"));
    const { text } = cue;
    if (end <= start) throw new Error(t("subtitleEndTimeMustBeLaterThanStart"));
    if (text.length > 4000) throw new Error(t("aSubtitleCueIsTooLongSplitIt"));
    if (text) cues.push(cue);
    if (cues.length > MAX_SUBTITLE_CUES) throw new Error(t("moreThan20000SubtitleCuesSplitThe"));
  }
  if (!cues.length) throw new Error(t("noUsableSubtitlesFoundChooseAUtf8"));
  return cues.sort((a, b) => a.start - b.start);
}

function srtTimestamp(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
  return `${time},${String(milliseconds % 1000).padStart(3, "0")}`;
}

export function serializeSrt(cues: readonly SubtitleCue[], offset = 0): string {
  const blocks: string[] = [];
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, Math.round((cue.start + offset) * 1000));
    const end = Math.round((cue.end + offset) * 1000);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || cue.end <= cue.start || cue.end + offset <= 0) continue;
    const text = cue.text.replace(/\r\n?/gu, "\n").split("\n").filter(line => line.trim()).join("\n").trim()
      .replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
    if (text) blocks.push(`${blocks.length + 1}\n${srtTimestamp(start)} --> ${srtTimestamp(Math.max(start + 1, end))}\n${text}\n`);
  }
  return blocks.join("\n");
}

const MAX_BATCH_CUES = 8;
const MAX_BATCH_CHARS = 3000;
const MAX_LOOKAHEAD_CUES = 128;
const LOOKAHEAD_SECONDS = 45;
const REFILL_SECONDS = 30;
type TranslateSubtitles = (texts: string[], signal?: AbortSignal) => Promise<string[]>;

function storeTranslations(cache: Map<string, string>, texts: string[], result: string[]): void {
  if (result.length !== texts.length || texts.some((_, index) => typeof result[index] !== "string" || !result[index].trim())) {
    throw new Error(t("theServiceReturnedIncompleteSubtitlesTryAgain"));
  }
  texts.forEach((text, index) => cache.set(text, result[index]));
}

export async function translateSubtitleTrack(
  cues: readonly SubtitleCue[], translate: TranslateSubtitles, signal: AbortSignal,
  progress: (done: number, total: number) => void, cached?: (text: string) => string | undefined
): Promise<SubtitleCue[]> {
  const sentences = subtitleSentences(cues, true);
  const texts = [...new Set(sentences.map(cue => cue.text))];
  const translations = new Map<string, string>();
  const pending: string[] = [];
  for (const text of texts) {
    const existing = cached?.(text);
    if (existing) translations.set(text, existing);
    else pending.push(text);
  }
  progress(translations.size, texts.length);
  for (let index = 0; index < pending.length;) {
    const batch: string[] = [];
    let size = 0;
    while (index < pending.length && batch.length < MAX_BATCH_CUES) {
      const text = pending[index];
      if (batch.length && size + text.length > MAX_BATCH_CHARS) break;
      batch.push(text); size += text.length; index++;
    }
    signal.throwIfAborted();
    const result = await translate(batch, signal);
    signal.throwIfAborted();
    storeTranslations(translations, batch, result);
    progress(translations.size, texts.length);
  }
  return sentences.map(({ start, end, text }) => ({ start, end, text: translations.get(text)! }));
}

/** The scheduler is independent of playback events, so late responses never select a stale cue. */
export class SubtitleTranslator {
  private readonly cache = new Map<string, string>();
  private sourceCues?: SubtitleCue[];
  private sourceLength = -1;
  private sentences: SubtitleCue[] = [];
  private endIndex = new Float64Array(0);
  private firstLeaf = 1;
  private nextCue = 0;
  private activeCues: SubtitleCue[] = [];
  private windowStart = Infinity;
  private windowEnd = -Infinity;
  private time = 0;
  private readonly pending = new Map<AbortController, string[]>();
  private disposed = false;
  error = "";

  constructor(
    private readonly readCues: () => SubtitleCue[],
    private readonly translate: TranslateSubtitles,
    private readonly changed: () => void,
    private readonly concurrency = 1,
    previous?: { source: string; translation: string }
  ) {
    if (previous?.source && previous.translation) this.cache.set(previous.source, previous.translation);
  }

  update(time: number): void {
    if (this.disposed) return;
    if (Math.abs(time - this.time) > 2) this.cancelPending();
    this.time = time;
    this.changed();
    this.pump();
  }

  current(progressive = false): { source: string; translation: string } {
    const active = this.readWindow().slice(0, 8);
    const texts = [...new Set(active.map(cue => cue.text))];
    return { source: progressive ? [...new Set(active.map(cue => revealedSubtitle(cue, this.time)))].filter(Boolean).join("\n") : texts.join("\n"),
      translation: texts.every(text => this.cache.has(text)) ? texts.map(text => this.cache.get(text)!).join("\n") : "" };
  }

  /** Media time, not request completion time, controls long-caption paging. */
  progress(): number {
    const active = this.readWindow().slice(0, 8);
    if (!active.length) return 0;
    const start = Math.min(...active.map(cue => cue.start)), end = Math.max(...active.map(cue => cue.end));
    return Math.max(0, Math.min(1, (this.time - start) / (end - start)));
  }

  cachedTranslation(text: string): string | undefined { return this.cache.get(text); }

  retry(): void { this.error = ""; this.update(this.time); }
  dispose(): void { this.disposed = true; this.cancelPending(); this.cache.clear(); }

  private cancelPending(): void {
    for (const controller of this.pending.keys()) controller.abort();
    this.pending.clear();
  }

  private readWindow(): SubtitleCue[] {
    const cues = this.readCues();
    if (cues !== this.sourceCues || cues.length !== this.sourceLength) {
      this.sourceCues = cues; this.sourceLength = cues.length;
      this.sentences = subtitleSentences(cues, true).sort((left, right) => left.start - right.start);
      // Each subtree records its latest end. A seek past one long caption
      // can skip thousands of expired shorter captions that overlapped it.
      this.firstLeaf = 1;
      while (this.firstLeaf < this.sentences.length) this.firstLeaf *= 2;
      this.endIndex = new Float64Array(this.firstLeaf * 2).fill(-Infinity);
      this.sentences.forEach((cue, index) => { this.endIndex[this.firstLeaf + index] = cue.end; });
      for (let i = this.firstLeaf - 1; i > 0; i--) this.endIndex[i] = Math.max(this.endIndex[2 * i], this.endIndex[2 * i + 1]);
      this.windowEnd = -Infinity;
      // Keep completed translations for the whole current track, including
      // cues that already left the playback window.
      if (this.cache.size) {
        const texts = new Set(this.sentences.map(cue => cue.text));
        for (const text of this.cache.keys()) if (!texts.has(text)) this.cache.delete(text);
      }
    }
    if (this.time >= this.windowStart && this.time < this.windowEnd) return this.activeCues;
    let low = 0, high = this.sentences.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.sentences[mid].start <= this.time) low = mid + 1;
      else high = mid;
    }
    this.nextCue = low;
    this.windowStart = this.time;
    this.windowEnd = this.sentences[low]?.start ?? Infinity;
    this.activeCues = [];
    const collect = (node: number, first: number, end: number): void => {
      if (first >= this.nextCue || this.endIndex[node] <= this.time || this.activeCues.length >= MAX_LOOKAHEAD_CUES) return;
      if (end - first === 1) {
        const cue = this.sentences[first];
        this.activeCues.push(cue);
        this.windowEnd = Math.min(this.windowEnd, cue.end);
      } else {
        const middle = (first + end) / 2;
        collect(2 * node, first, middle);
        collect(2 * node + 1, middle, end);
      }
    };
    collect(1, 0, this.firstLeaf);
    return this.activeCues;
  }

  private pump(): void {
    const limit = Math.min(2, this.concurrency);
    if (this.disposed || this.pending.size >= limit || this.error) return;
    const upcoming = [...this.readWindow()];
    for (let index = this.nextCue; upcoming.length < MAX_LOOKAHEAD_CUES && index < this.sentences.length; index++) {
      const cue = this.sentences[index];
      if (cue.start > this.time + LOOKAHEAD_SECONDS) break;
      upcoming.push(cue);
    }
    const scheduled = new Set([...this.pending.values()].flat());
    const missing: SubtitleCue[] = [];
    for (const cue of upcoming) {
      if (this.cache.has(cue.text) || scheduled.has(cue.text)) continue;
      scheduled.add(cue.text);
      missing.push(cue);
    }
    // Once playback is buffered, refill in groups instead of sending one
    // request per distant line as it enters the window.
    if (!missing.length || (missing.length < MAX_BATCH_CUES && missing[0].start > this.time + REFILL_SECONDS
      && upcoming[0].start < missing[0].start)) return;
    // Isolate current cues from a long batch so they can render before
    // prefetch finishes. Keep one- and two-line requests together.
    const urgentUntil = missing.length > 2 && missing[0].start <= this.time + 1 ? Math.max(this.time, missing[0].start) : -Infinity;
    for (let index = 0; index < missing.length && this.pending.size < limit;) {
      const urgent = missing[index].start <= urgentUntil;
      const texts: string[] = [];
      let size = 0;
      while (index < missing.length && texts.length < MAX_BATCH_CUES) {
        const cue = missing[index];
        if (urgent && cue.start > urgentUntil) break;
        if (texts.length && size + cue.text.length > MAX_BATCH_CHARS) break;
        texts.push(cue.text); size += cue.text.length; index++;
      }
      void this.runBatch(texts);
    }
  }

  private async runBatch(texts: string[]): Promise<void> {
    const controller = new AbortController();
    this.pending.set(controller, texts);
    try {
      const result = await this.translate(texts, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      storeTranslations(this.cache, texts, result);
    } catch (error) {
      if (!this.disposed && !controller.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (this.pending.delete(controller) && !this.disposed) {
        this.changed();
        this.pump();
      }
    }
  }
}
