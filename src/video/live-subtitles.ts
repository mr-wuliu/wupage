import { t } from "../shared/i18n";
const SETTLE_MS = 160;
const FIRST_ROLL_MS = 300;
const ROLLING_MS = 600;
const MIN_UPDATE_MS = 480;
const CARRY_MS = 1500;
const EMPTY_MS = 180;

/** Recognize growing/rolling ASR windows without joining unrelated captions. */
function continues(previous: string, next: string): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const a = normalize(previous), b = normalize(next);
  if (!a || !b) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  const words = a.split(" "), following = b.split(" ");
  for (let count = Math.min(words.length, following.length); count >= 2; count--) {
    const overlap = words.slice(-count).join(" ");
    if (overlap.length >= 10 && overlap === following.slice(0, count).join(" ")) return true;
  }
  // Unspaced captions also roll, notably Chinese/Japanese native subtitles.
  if (!a.includes(" ") && !b.includes(" ")) {
    for (let count = Math.min(a.length, b.length); count >= 4; count--) if (a.slice(-count) === b.slice(0, count)) return true;
  }
  return false;
}

function accumulatedCaption(previous: string, next: string): string {
  const words = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const a = words(previous), b = words(next);
  let joined = next;
  for (let count = Math.min(a.length, b.length); count >= 2; count--) {
    if (a.slice(-count).every((word, index) => word[0].toLowerCase() === b[index][0].toLowerCase())) {
      const end = b[count - 1].index! + b[count - 1][0].length;
      const previousEnd = a.at(-1)!.index! + a.at(-1)![0].length;
      joined = previous.slice(0, previousEnd) + next.slice(end);
      break;
    }
  }
  if (!previous.includes(" ") && !next.includes(" ")) {
    for (let count = Math.min(previous.length, next.length); count >= 4; count--) {
      if (previous.slice(-count) === next.slice(0, count)) { joined = previous + next.slice(count); break; }
    }
  }
  if (joined.length <= 320) return joined;
  const tail = joined.slice(-320);
  // Keep a bounded rolling utterance without cutting through a Latin word.
  return /\s/u.test(tail) ? tail.slice(tail.indexOf(" ") + 1) : tail;
}

/** Show matching completed snapshots while an ASR utterance continues to evolve. */
export class LiveSubtitleTranslator {
  private cache = new Map<string, string>();
  private text = "";
  private visibleText = "";
  private shown?: { source: string; translation: string };
  private carryUntil = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private emptyTimer?: ReturnType<typeof setTimeout>;
  private pending = new Map<string, AbortController>();
  private disposed = false;
  private firstChanged = 0;
  private lastSent = -Infinity;
  private lastChanged = 0;
  private sequence = 0;
  private displayed = 0;
  private carryMs = CARRY_MS;
  error = "";

  constructor(private translate: (texts: string[], signal?: AbortSignal) => Promise<string[]>, private changed: () => void,
    private readonly concurrency = 1) {}
  current(progressive = false): { source: string; translation: string } {
    if (this.shown && (this.shown.source === this.text || Date.now() < this.carryUntil)) {
      return progressive ? { source: this.visibleText, translation: this.shown.translation } : this.shown;
    }
    return { source: this.visibleText, translation: "" };
  }

  /** Returns whether this update notified the view synchronously. */
  update(value: string): boolean {
    value = value.replace(/\s+/gu, " ").trim();
    if (this.disposed) return false;
    this.visibleText = value;
    if (value === this.text) return false;
    const previous = this.text, now = Date.now();
    // A rendered ASR window can drop its first words before translation returns.
    // Retain verified overlap so later requests still contain the whole thought.
    if (value && previous && continues(previous, value)) value = accumulatedCaption(previous, value);
    if (value === previous) return false;
    this.text = value; this.lastChanged = now;
    clearTimeout(this.timer); clearTimeout(this.emptyTimer);
    if (!value) {
      // Caption nodes are briefly empty while YouTube replaces visual lines.
      this.carryUntil = Math.min(this.carryUntil || now + EMPTY_MS, now + EMPTY_MS);
      this.emptyTimer = setTimeout(() => { if (!this.text) this.reset(); }, EMPTY_MS);
    } else {
      const continuation = continues(previous || this.shown?.source || "", value);
      const completeCue = !continuation && Number.isFinite(this.lastSent) && now - this.lastSent >= MIN_UPDATE_MS
        && /[.!?。！？…]$/u.test(value);
      if (!continuation) {
        this.cancelPending();
        this.shown = undefined; this.carryUntil = 0;
        this.firstChanged = now; this.lastSent = -Infinity;
      }
      const cached = this.cache.get(value);
      if (cached) {
        this.cancelPending();
        this.shown = { source: value, translation: cached }; this.carryUntil = 0;
      } else if (this.shown && continuation) {
        if (!previous || !this.carryUntil) this.carryUntil = now + this.carryMs;
      } else { this.shown = undefined; this.carryUntil = 0; }
      // A clean transition between complete captions can skip the debounce.
      if (completeCue) void this.pump();
      else this.schedule();
    }
    this.changed();
    return true;
  }

  reset(): void {
    this.cancelPending(); clearTimeout(this.timer); clearTimeout(this.emptyTimer);
    this.text = ""; this.visibleText = ""; this.shown = undefined; this.carryUntil = 0;
    this.lastSent = -Infinity; this.changed();
  }
  retry(): void { this.error = ""; void this.pump(); }
  dispose(): void {
    this.disposed = true; this.cancelPending(); clearTimeout(this.timer); clearTimeout(this.emptyTimer);
    this.shown = undefined; this.cache.clear();
  }

  private cancelPending(): void {
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
  }

  private ready(): boolean {
    return !this.disposed && !this.error && !!this.text && !this.cache.has(this.text)
      && !this.pending.has(this.text) && this.pending.size < Math.min(2, this.concurrency);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (!this.ready()) return;
    // Send an early first snapshot, then coalesce intermediate words even
    // when the provider is fast enough to finish before the next word.
    const deadline = Number.isFinite(this.lastSent) ? this.lastSent + ROLLING_MS : this.firstChanged + FIRST_ROLL_MS;
    const next = Math.max(this.lastSent + MIN_UPDATE_MS, Math.min(this.lastChanged + SETTLE_MS, deadline));
    this.timer = setTimeout(() => { void this.pump(); }, Math.max(0, next - Date.now()));
  }

  private async pump(): Promise<void> {
    if (!this.ready()) return;
    const text = this.text, started = Date.now(), sequence = ++this.sequence;
    this.lastSent = started;
    const controller = new AbortController();
    this.pending.set(text, controller);
    try {
      const result = await this.translate([text], controller.signal);
      if (this.disposed || controller.signal.aborted || sequence < this.displayed) return;
      if (result.length !== 1 || !result[0]?.trim()) throw new Error(t("incompleteTranslationTryAgain"));
      this.cache.delete(text); this.cache.set(text, result[0]);
      if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!);
      this.carryMs = Math.min(2500, Math.max(CARRY_MS, Date.now() - started + 300));
      if (this.text === text || (this.text && Date.now() - started < 5000)) {
        this.displayed = sequence;
        this.shown = { source: text, translation: result[0] };
        this.carryUntil = this.text === text ? 0 : Date.now() + this.carryMs;
      }
    } catch (error) {
      if (!this.disposed && !controller.signal.aborted && sequence === this.sequence) {
        this.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (this.pending.get(text) === controller) {
        this.pending.delete(text);
        if (!this.disposed) { this.changed(); this.schedule(); }
      }
    }
  }
}
