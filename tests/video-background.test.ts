import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { getSettings } from "../src/shared/settings";
import { translateWithSettings } from "../src/background/translation";
import { cancelVideo, clearVideoTab, initVideoSettings, openVideoInTab, translateVideo } from "../src/background/video";
import { SETTINGS_KEY } from "../src/shared/defaults";
import { normalizeVideoTranslation, videoPriority } from "../src/shared/video";
vi.mock("../src/shared/settings", () => ({ getSettings: vi.fn() }));
vi.mock("../src/background/translation", () => ({ translateWithSettings: vi.fn() }));
const sender = { tab: { id: 4 }, frameId: 0 } as chrome.runtime.MessageSender;
const request = { type: "TRANSLATE_VIDEO_SUBTITLES", sessionId: "session", requestId: "one", texts: ["Hello"], targetLang: "zh-CN" } as const;
function mockFrames(priorities: Record<number, number | Promise<number>>) {
  const sendMessage = vi.fn(async (_tab: number, request: { type: string }, { frameId }: { frameId: number }) => ({
    ok: true, data: request.type === "GET_VIDEO_PRIORITY" ? await priorities[frameId] : { opened: true }
  }));
  vi.stubGlobal("chrome", {
    webNavigation: { getAllFrames: vi.fn(async () => Object.keys(priorities).map(id => ({ frameId: Number(id) }))) },
    tabs: { sendMessage }
  });
  return sendMessage;
}
beforeEach(() => { vi.mocked(getSettings).mockResolvedValue(DEFAULT_SETTINGS); mockFrames({ 0: 0 }); });
afterEach(() => { clearVideoTab(4); vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
describe("video frame routing and cancellation", () => {
  it("rejects opening and translation while the video feature is disabled", async () => {
    vi.mocked(getSettings).mockResolvedValue({ ...DEFAULT_SETTINGS, videoTranslation: normalizeVideoTranslation({ enabled: false }) });
    await expect(openVideoInTab(4)).rejects.toThrow("已关闭");
    await expect(translateVideo({ ...request, texts: ["Hello"] }, sender)).rejects.toThrow("已关闭");
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled(); expect(translateWithSettings).not.toHaveBeenCalled();
  });

  it("cancels an in-flight subtitle request when the feature is globally disabled", async () => {
    let changed!: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
    Object.assign(chrome, { storage: { onChanged: { addListener: (listener: typeof changed) => { changed = listener; } } } });
    initVideoSettings();
    let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
    vi.mocked(translateWithSettings).mockImplementation((_settings, _request, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason)); started();
    }));
    const task = translateVideo({ ...request, texts: ["Hello"] }, sender);
    const result = expect(task).rejects.toMatchObject({ name: "AbortError" }); await ready;
    changed({ [SETTINGS_KEY]: { newValue: { ...DEFAULT_SETTINGS, videoTranslation: normalizeVideoTranslation({ enabled: false }) } } }, "local");
    await result;
  });
  it("opens the playing embedded video instead of an unrelated top-frame player", async () => {
    mockFrames({ 0: videoPriority(1000, false), 3: videoPriority(700, true) });
    await expect(openVideoInTab(4)).resolves.toEqual({ opened: true });
    expect(chrome.webNavigation.getAllFrames).toHaveBeenCalledWith({ tabId: 4 });
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(4, { type: "OPEN_VIDEO_SUBTITLES" }, { frameId: 3 });
  });
  it("opens a standalone player without probing for priority", async () => {
    await openVideoInTab(4);
    expect(chrome.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(4, { type: "OPEN_VIDEO_SUBTITLES" }, { frameId: 0 });
  });
  it("skips suspended frames and falls back to the main page if an embedded player disappears", async () => {
    vi.useFakeTimers();
    const send = mockFrames({ 0: 0, 1: 1000, 2: new Promise<number>(() => {}) });
    const route = send.getMockImplementation()!;
    send.mockImplementation(async (tab, request, target) => {
      if (request.type === "OPEN_VIDEO_SUBTITLES" && target.frameId === 1) throw new Error("Frame removed");
      return route(tab, request, target);
    });
    const result = openVideoInTab(4);
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).resolves.toEqual({ opened: true });
    expect(send.mock.calls.filter(([, request]) => request.type === "OPEN_VIDEO_SUBTITLES").map(([, , target]) => target.frameId)).toEqual([1, 0]);
  });
  it("cancellation is restricted to the originating tab, frame and session", async () => {
    let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
    vi.mocked(translateWithSettings).mockImplementation((_settings, _request, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason)); started();
    }));
    const task = translateVideo({ ...request, texts: ["Hello"] }, sender);
    const result = expect(task).rejects.toMatchObject({ name: "AbortError" }); await ready;
    const signal = vi.mocked(translateWithSettings).mock.calls[0][2]!.signal!;
    cancelVideo({ type: "CANCEL_VIDEO_SUBTITLES", sessionId: "session" }, { ...sender, frameId: 1 }); expect(signal.aborted).toBe(false);
    cancelVideo({ type: "CANCEL_VIDEO_SUBTITLES", sessionId: "another" }, sender); expect(signal.aborted).toBe(false);
    cancelVideo({ type: "CANCEL_VIDEO_SUBTITLES", sessionId: "session" }, sender); await result;
  });
  it("prefers the main paused video over a much smaller autoplay frame", async () => {
    mockFrames({ 0: videoPriority(360000, false), 3: videoPriority(40000, true) });
    await openVideoInTab(4);
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(4, { type: "OPEN_VIDEO_SUBTITLES" }, { frameId: 0 });
  });
  it("uses the shared provider limiter with priority and session-only caching", async () => {
    vi.mocked(translateWithSettings).mockResolvedValue({ translations: ["你好"], cached: 0 });
    await translateVideo({ ...request, texts: ["Hello"] }, sender);
    expect(translateWithSettings).toHaveBeenCalledWith(DEFAULT_SETTINGS, expect.objectContaining({ texts: ["Hello"] }),
      expect.objectContaining({ priority: true, persistentCache: false, signal: expect.any(AbortSignal) }));
  });
  it("rejects arbitrary/oversized subtitle jobs and extension-page callers", async () => {
    await expect(translateVideo({ ...request, texts: ["x".repeat(4001)] }, sender)).rejects.toThrow("格式无效");
    await expect(translateVideo({ ...request, texts: ["Hello"] }, { frameId: 0 })).rejects.toThrow("视频页面");
    expect(translateWithSettings).not.toHaveBeenCalled();
  });
});
