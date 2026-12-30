import { describe, expect, it, vi } from "vitest";
import { parseSubtitles, serializeSrt, SubtitleTranslator, translateSubtitleTrack, type SubtitleCue } from "../src/video/subtitles";

const cues: SubtitleCue[] = [
  { start: 0, end: 3, text: "Hello" }, { start: 20, end: 24, text: "Later" }
];
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

describe("subtitle files", () => {
  it("parses BOM/CRLF SRT, formatting, entities and overlapping cues", () => {
    expect(parseSubtitles('\uFEFF1\r\n00:00:01,250 --> 00:00:03,500\r\n<i>Hello &amp; bye</i>\r\nSecond line\r\n\r\n2\r\n00:00:02,000 --> 00:00:04,000\r\n&#x4f60;&#22909;'))
      .toEqual([{ start: 1.25, end: 3.5, text: "Hello & bye\nSecond line" }, { start: 2, end: 4, text: "你好" }]);
  });
  it("reads VTT identifiers and cue settings, ignoring metadata blocks", () => {
    expect(parseSubtitles('WEBVTT\nKind: captions\n\nNOTE a note\nignored\n\nSTYLE\n::cue { color: red }\n\nsecond\n00:02.000 --> 00:04.000 align:start\n<v John><c.highlight>Later</c></v>\n\nfirst\n00:00.000 --> 00:01.000\nHi'))
      .toEqual([{ start: 0, end: 1, text: "Hi" }, { start: 2, end: 4, text: "Later" }]);
  });
  it.each(["", "hello", "WEBVTT\n\nNOTE no cues", "1\n00:60:00,000 --> 01:00:01,000\nBad", "1\n00:00:02,000 --> 00:00:01,000\nBad"])("rejects invalid or empty files: %s", source => {
    expect(() => parseSubtitles(source)).toThrow();
  });
  it("rejects oversized cues instead of sending unbounded provider requests", () => {
    expect(() => parseSubtitles(`00:00.000 --> 00:01.000\n${"a".repeat(4001)}`)).toThrow("过长");
  });
  it("exports numbered UTF-8 cues in time order, clipping the offset at zero and preserving plain text", () => {
    const srt = serializeSrt([
      { start: 3601.75, end: 3602.5, text: "中文\r\n\r\n<i> & 日本語" },
      { start: .25, end: 1.75, text: "你好" },
      { start: 0, end: 1, text: "Outside the playback time" }
    ], -1.25);
    expect(srt).toBe("1\n00:00:00,000 --> 00:00:00,500\n你好\n\n2\n01:00:00,500 --> 01:00:01,250\n中文\n&lt;i&gt; &amp; 日本語\n");
    expect(parseSubtitles(srt)).toEqual([
      { start: 0, end: .5, text: "你好" }, { start: 3600.5, end: 3601.25, text: "中文\n<i> & 日本語" }
    ]);
  });
});

describe("subtitle translation scheduling", () => {
  it("groups distant refills while keeping at least 30 seconds of available text ready", async () => {
    const track = Array.from({ length: 40 }, (_, i) => ({ start: 3 * i, end: 3 * i + 3, text: `Line ${i}.` }));
    const translate = vi.fn(async (texts: string[]) => texts);
    const session = new SubtitleTranslator(() => track, translate, vi.fn(), 2);
    session.update(0); await flush();
    const initial = translate.mock.calls.length;
    for (const time of [1, 3, 5, 7, 9, 11, 13, 15]) {
      session.update(time); await flush();
      expect(session.current().translation).toBe(`Line ${Math.floor(time / 3)}.`);
    }
    expect(translate).toHaveBeenCalledTimes(initial);
    session.update(17); session.update(18); await flush();
    expect(translate).toHaveBeenCalledTimes(initial + 1);
    expect(translate.mock.calls.at(-1)![0].length).toBeGreaterThan(1);
    session.dispose();
  });
  it("renders the active line without waiting for a slow lookahead and never schedules it twice", async () => {
    const track = Array.from({ length: 12 }, (_, i) => ({ start: i * 2, end: i * 2 + 2, text: `Line ${i}.` }));
    const replies: (() => void)[] = [];
    const translate = vi.fn((texts: string[]) => new Promise<string[]>(resolve => {
      replies.push(() => resolve(texts.map(text => "译:" + text)));
    }));
    const session = new SubtitleTranslator(() => track, translate, vi.fn(), 5);
    session.update(0); session.update(.1);
    expect(translate.mock.calls.map(([texts]) => texts.length)).toEqual([1, 8]);
    expect(translate.mock.calls[0][0]).toEqual(["Line 0."]);
    replies[0](); await flush();
    expect(session.current().translation).toBe("译:Line 0.");
    expect(translate.mock.calls.flatMap(([texts]) => texts)).toEqual(track.map(cue => cue.text));
    replies[2](); replies[1](); await flush();
    session.update(2);
    expect(session.current().translation).toBe("译:Line 1.");
    expect(translate).toHaveBeenCalledTimes(3);
    session.dispose();
  });
  it("keeps the urgent request first for single-slot providers, including a short lead-in", async () => {
    const track = [1, 5, 10].map(start => ({ start, end: start + 1, text: `Line ${start}.` }));
    const translate = vi.fn(async (texts: string[]) => texts);
    const session = new SubtitleTranslator(() => track, translate, vi.fn(), 1);
    session.update(.1);
    expect(translate.mock.calls).toHaveLength(1);
    expect(translate.mock.calls[0][0]).toEqual(["Line 1."]);
    await flush();
    expect(translate.mock.calls[1][0]).toEqual(["Line 5.", "Line 10."]);
    session.dispose();
  });
  it("keeps overlapping cues across forward and backward seeks in a long track", async () => {
    const track = Array.from({ length: 10000 }, (_, i) => ({ start: i * 3, end: i * 3 + 2, text: `Line ${i}.` }));
    track[20].end = 25000;
    const session = new SubtitleTranslator(() => track, async texts => texts, vi.fn());
    for (const [time, expected] of [[24000, "Line 20.\nLine 8000."], [24002, "Line 20."],
      [60, "Line 20."], [57, "Line 19."], [25000, "Line 8333."]] as const) {
      session.update(time);
      await flush();
      expect(session.current()).toEqual({ source: expected, translation: expected });
      expect(session.progress()).toBeGreaterThanOrEqual(0);
    }
    const filter = Array.prototype.filter;
    let fullTrackScans = 0;
    const spy = vi.spyOn(Array.prototype, "filter").mockImplementation(function (this: unknown[], predicate, receiver) {
      if (this.length === track.length) fullTrackScans++;
      return filter.call(this, predicate, receiver);
    });
    try {
      for (const time of [25000.1, 25000.2, 25000.3]) {
        session.update(time);
        session.current(true);
        session.progress();
      }
    } finally { spy.mockRestore(); }
    expect(fullTrackScans).toBe(0);
    session.dispose();
  });
  it("translates a complete sentence once and shows the same bilingual unit across its original cue times", async () => {
    const fragments = [
      { start: 0, end: 1, text: "This tool can" }, { start: 1, end: 2, text: "save you a lot" },
      { start: 2, end: 3, text: "of time." }, { start: 4, end: 5, text: "Try it!" }
    ];
    const translate = vi.fn(async (texts: string[]) => texts.map(text => text.startsWith("This") ? "这个工具能为你节省很多时间。" : "试试看！"));
    const session = new SubtitleTranslator(() => fragments, translate, vi.fn());
    session.update(0); await flush();
    expect(translate.mock.calls.map(call => call[0])).toEqual([["This tool can save you a lot of time.", "Try it!"]]);
    const sentence = { source: "This tool can save you a lot of time.", translation: "这个工具能为你节省很多时间。" };
    expect(session.current()).toEqual(sentence);
    session.update(2.5); expect(session.current()).toEqual(sentence);
    session.update(3); expect(session.current()).toEqual({ source: "", translation: "" });
    session.update(1); await flush(); expect(session.current()).toEqual(sentence);
    expect(translate).toHaveBeenCalledTimes(1); session.dispose();
  });
  it("rebuilds sentence groups when a native track appends more cues during a request", async () => {
    const fragments = [{ start: 0, end: 1, text: "This tool can" }];
    let finish!: (texts: string[]) => void;
    const translate = vi.fn().mockImplementationOnce(() => new Promise<string[]>(resolve => { finish = resolve; }))
      .mockResolvedValue(["这个工具能节省时间。"]);
    const session = new SubtitleTranslator(() => fragments, translate, vi.fn());
    session.update(0);
    fragments.push({ start: 1, end: 2, text: "save time." });
    session.update(.5); finish(["这个工具可以"]); await flush();
    expect(translate.mock.calls[1][0]).toEqual(["This tool can save time."]);
    expect(session.current()).toEqual({ source: "This tool can save time.", translation: "这个工具能节省时间。" });
    session.dispose();
  });
  it("prefetches only the nearby window, uses end-exclusive cue times, and reuses translations", async () => {
    const translate = vi.fn(async (texts: string[]) => texts.map(text => `译:${text}`));
    const session = new SubtitleTranslator(() => cues, translate, vi.fn());
    session.update(0); await flush();
    expect(translate.mock.calls.map(call => call[0])).toEqual([["Hello", "Later"]]);
    expect(session.current()).toEqual({ source: "Hello", translation: "译:Hello" });
    session.update(3); expect(session.current().source).toBe("");
    session.update(20); await flush();
    expect(session.current().translation).toBe("译:Later");
    session.update(0); await flush(); expect(translate).toHaveBeenCalledTimes(1);
  });
  it("starts the seek target immediately and ignores the previous request even if cancellation is slow", async () => {
    let finish!: (texts: string[]) => void;
    const translate = vi.fn().mockImplementationOnce(() => new Promise<string[]>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(["稍后"]);
    const session = new SubtitleTranslator(() => cues, translate, vi.fn());
    session.update(0); session.update(20);
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate.mock.calls[0][1].aborted).toBe(true);
    expect(translate.mock.calls[1][0]).toEqual(["Later"]);
    await flush();
    expect(session.current().translation).toBe("稍后");
    finish(["你好", "过期"]); await flush();
    expect(session.cachedTranslation("Hello")).toBeUndefined();
    expect(session.current()).toEqual({ source: "Later", translation: "稍后" });
  });
  it("ignores late results and stops queueing after disposal", async () => {
    let finish!: (texts: string[]) => void;
    const translate = vi.fn(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const changed = vi.fn();
    const session = new SubtitleTranslator(() => cues, translate, changed);
    session.update(0); session.dispose(); changed.mockClear(); finish(["你好"]); await flush();
    expect(changed).not.toHaveBeenCalled(); expect(translate).toHaveBeenCalledTimes(1);
    expect(session.current().translation).toBe("");
  });
  it("does not retry failures on every playback tick and supports explicit retry", async () => {
    const translate = vi.fn().mockRejectedValueOnce(new Error("Quota exceeded")).mockResolvedValueOnce(["你好", "稍后"]);
    const session = new SubtitleTranslator(() => cues, translate, vi.fn());
    session.update(0); await flush();
    for (let i = 0; i < 20; i++) session.update(1);
    await flush(); expect(translate).toHaveBeenCalledTimes(1); expect(session.error).toBe("Quota exceeded");
    session.retry(); await flush(); expect(session.error).toBe(""); expect(session.current().translation).toBe("你好");
  });
  it("validates response completeness and deduplicates overlapping identical text", async () => {
    const translate = vi.fn(async () => []);
    const session = new SubtitleTranslator(() => [...cues, cues[0]], translate, vi.fn());
    session.update(0); await flush(); expect(translate.mock.calls).toHaveLength(1);
    expect(session.current().source).toBe("Hello"); expect(session.error).toContain("不完整");
  });
  it("bounds dense lookahead windows without translating the rest of the track", async () => {
    const dense = Array.from({ length: 300 }, (_, i) => ({ start: 1, end: 3, text: `Line ${i}` }));
    const translate = vi.fn(async (texts: string[]) => texts.map(text => `译:${text}`));
    const session = new SubtitleTranslator(() => dense, translate, vi.fn());
    session.update(0); await flush(); await flush(); await flush();
    expect(translate).toHaveBeenCalledTimes(16);
    expect(translate.mock.calls.every(([texts]) => texts.length <= 8)).toBe(true);
    session.update(0); await flush(); expect(translate).toHaveBeenCalledTimes(16);
  });
  it("keeps completed translations across playback windows, including results older than 256 cues", async () => {
    const track = Array.from({ length: 301 }, (_, index) => ({ start: index * 60, end: index * 60 + 2, text: `Line ${index}.` }));
    const translate = vi.fn(async (texts: string[]) => texts.map(text => `译:${text}`));
    const session = new SubtitleTranslator(() => track, translate, vi.fn());
    for (const cue of track.slice(0, -1)) { session.update(cue.start); await flush(); }
    expect(track.slice(0, -1).map(cue => session.cachedTranslation(cue.text))).toEqual(track.slice(0, -1).map(cue => `译:${cue.text}`));
    expect(session.cachedTranslation(track.at(-1)!.text)).toBeUndefined();
    expect(translate).toHaveBeenCalledTimes(300);
  });
});

describe("full subtitle translation", () => {
  it("fills the entire track in batches, reuses completed text, and preserves repeated cue times", async () => {
    const track = Array.from({ length: 21 }, (_, index) => ({ start: index * 60, end: index * 60 + 2, text: `Line ${index % 20}.` }));
    const translate = vi.fn(async (texts: string[]) => texts.map(text => `译:${text}`));
    const progress = vi.fn();
    const result = await translateSubtitleTrack(track, translate, new AbortController().signal, progress,
      text => text === "Line 0." ? "已译" : undefined);
    expect(result).toEqual(track.map(cue => ({ ...cue, text: cue.text === "Line 0." ? "已译" : `译:${cue.text}` })));
    expect(translate.mock.calls.map(([texts]) => texts.length)).toEqual([8, 8, 3]);
    expect(progress.mock.calls).toEqual([[1, 20], [9, 20], [17, 20], [20, 20]]);
  });
  it("rejects a partial provider response after earlier batches have succeeded", async () => {
    const track = Array.from({ length: 9 }, (_, index) => ({ start: index * 60, end: index * 60 + 2, text: `Line ${index}.` }));
    const translate = vi.fn().mockImplementationOnce(async (texts: string[]) => texts.map(text => `译:${text}`)).mockResolvedValueOnce([]);
    await expect(translateSubtitleTrack(track, translate, new AbortController().signal, vi.fn())).rejects.toThrow("不完整");
    expect(translate).toHaveBeenCalledTimes(2);
  });
});
