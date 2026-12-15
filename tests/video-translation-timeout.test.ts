import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getTranslationDebugSnapshot } from "../src/background/translation";
import { clearVideoTab, translateVideo } from "../src/background/video";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { t } from "../src/shared/i18n";
import { getSettings } from "../src/shared/settings";

vi.mock("../src/shared/settings", () => ({ getSettings: vi.fn() }));

const sender = { tab: { id: 4 }, frameId: 0 } as chrome.runtime.MessageSender;
const texts = Array.from({ length: 8 }, (_, i) => `字幕です。${i}`);
const translations = texts.map((_, i) => `字幕译文 ${i}`);
const request = { type: "TRANSLATE_VIDEO_SUBTITLES" as const, sessionId: "session", requestId: "one",
  texts, sourceLang: "ja", targetLang: "zh-CN" };

beforeEach(() => {
  vi.mocked(getSettings).mockResolvedValue({ ...DEFAULT_SETTINGS, activeProviderId: "test",
    providers: [{ type: "openai-compatible", id: "test", label: "Test", baseURL: "https://example.test/v1",
      apiKey: "", model: "test", systemPrompt: "Translate.", ollamaCompatibility: false,
      performanceMode: "custom", chunkSize: 200, concurrency: 1 }] });
  vi.useFakeTimers();
  // Native AbortSignal.timeout does not use the fake clock.
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
});

afterEach(() => {
  clearVideoTab(4);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function delayedReply(ms: number) {
  return (_url: string, { signal }: RequestInit) => new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(Response.json({
      choices: [{ message: { content: JSON.stringify(translations) } }]
    })), ms);
    signal!.addEventListener("abort", () => { clearTimeout(timer); reject(signal!.reason); }, { once: true });
  });
}

it("accepts an eight-cue LLM subtitle response after 15 seconds", async () => {
  vi.stubGlobal("fetch", delayedReply(16_000));
  await Promise.all([
    expect(translateVideo(request, sender)).resolves.toEqual({ translations, cached: 0 }),
    vi.advanceTimersByTimeAsync(16_000)
  ]);
  expect(getTranslationDebugSnapshot().tasks[0]).toMatchObject({ status: "succeeded", textCount: 8 });
});

it("starts the LLM timeout after the subtitle leaves the queue and reports it in debug", async () => {
  const fetch = vi.fn(delayedReply(100_000)).mockImplementationOnce(delayedReply(20_000));
  vi.stubGlobal("fetch", fetch);
  const message = t("requestTimeout", 90);
  await Promise.all([
    expect(translateVideo(request, sender)).resolves.toEqual({ translations, cached: 0 }),
    expect(translateVideo({ ...request, requestId: "two" }, sender)).rejects.toMatchObject({ errorCode: "service-unavailable", message }),
    vi.advanceTimersByTimeAsync(20_000 + 90_000)
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
  const [task] = getTranslationDebugSnapshot().tasks;
  expect(task).toMatchObject({ status: "failed", error: message, startedAt: task.createdAt + 20_000, finishedAt: task.startedAt! + 90_000 });
});
