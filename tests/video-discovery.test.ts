// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initVideoSubtitles, openVideoSubtitles, VideoSubtitleManager } from "../src/content/video-subtitles";
import { PlayerSubtitleController } from "../src/content/video-player";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../src/shared/defaults";
import { normalizeVideoTranslation } from "../src/shared/video";
import { sendRuntimeRequest } from "../src/content/runtime";

vi.mock("../src/content/video-player", () => ({ PlayerSubtitleController: vi.fn() }));
vi.mock("../src/content/runtime", () => ({ sendRuntimeRequest: vi.fn(async () => null) }));
let manager: VideoSubtitleManager | undefined;
let changed: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("chrome", { runtime: { id: "wupage" }, storage: { onChanged: { addListener: (listener: typeof changed) => { changed = listener; }, removeListener: vi.fn() } } });
  vi.mocked(sendRuntimeRequest).mockImplementation(async request => request.type === "GET_SETTINGS" ? structuredClone(DEFAULT_SETTINGS) : null);
  vi.mocked(PlayerSubtitleController).mockImplementation(function (video, container) {
    const player = {
      video, container, enabled: false, get connected() { return video.isConnected; },
      get wantsTranslation() { return player.enabled; },
      open: vi.fn(), start: vi.fn(async () => { player.enabled = true; }), dispose: vi.fn()
    };
    return player as unknown as PlayerSubtitleController;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360));
});
afterEach(() => {
  manager?.dispose(); manager = undefined;
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren(); vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it("keeps discovery local and reports current playback priority only on demand", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  document.body.innerHTML = '<div><video src="main.webm"></video></div>';
  manager = new VideoSubtitleManager();
  expect(manager.priority()).toBe(640 * 360);
  await vi.advanceTimersByTimeAsync(60_000);
  visibility.mockReturnValue("hidden");
  await vi.advanceTimersByTimeAsync(60_000);
  const video = document.querySelector("video")!;
  Object.defineProperty(video, "paused", { value: false });
  expect(manager.priority()).toBe(640 * 360 * 1.5);
  video.remove();
  expect(manager.priority()).toBe(0);
  manager.dispose();
  expect(sendRuntimeRequest).not.toHaveBeenCalled();
});

it("stops discovery after reload, including in hidden tabs, without recreating orphan controls", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.body.innerHTML = '<div><video src="main.webm"></video></div>';
  manager = new VideoSubtitleManager();
  const player = vi.mocked(PlayerSubtitleController).mock.results[0].value;
  vi.mocked(sendRuntimeRequest).mockClear();
  Object.defineProperty(chrome.runtime, "id", { value: undefined });
  await vi.advanceTimersByTimeAsync(6000);
  expect(player.dispose).toHaveBeenCalledOnce();
  document.querySelector("div")!.append(document.createElement("video"));
  document.dispatchEvent(new Event("playing"));
  await vi.advanceTimersByTimeAsync(6000);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(1);
  expect(sendRuntimeRequest).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  initVideoSubtitles();
  expect(sendRuntimeRequest).not.toHaveBeenCalled();
});

it("discovers a video inserted into an already mounted open shadow root", async () => {
  document.body.innerHTML = '<div class="main"><video src="main.webm"></video></div><div id="shadow-player"></div>';
  const shadow = document.querySelector("#shadow-player")!.attachShadow({ mode: "open" });
  manager = new VideoSubtitleManager();
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(1);
  shadow.innerHTML = '<div style="position:relative"><video src="embedded.webm"></video></div>';
  await vi.advanceTimersByTimeAsync(200);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(2);
});

it("discovers a late shadow-root video while an existing player stays connected", async () => {
  document.body.innerHTML = '<div><video src="main.webm"></video></div><div id="late-player"></div>';
  manager = new VideoSubtitleManager();
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(1);
  document.querySelector("#late-player")!.attachShadow({ mode: "open" }).innerHTML = '<div><video src="embedded.webm"></video></div>';
  await vi.advanceTimersByTimeAsync(6100);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(2);
});

it("defers periodic discovery while hidden and resumes when the page becomes visible", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.body.innerHTML = '<div><video src="main.webm"></video></div><div id="late-player"></div>';
  manager = new VideoSubtitleManager();
  document.querySelector("#late-player")!.attachShadow({ mode: "open" }).innerHTML = '<div><video src="embedded.webm"></video></div>';
  await vi.advanceTimersByTimeAsync(6100);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(200);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(2);
});

it("reinitializes discovery after a page returns from the browser back-forward cache", async () => {
  document.body.innerHTML = '<div><video src="main.webm"></video></div>';
  initVideoSubtitles();
  await vi.advanceTimersByTimeAsync(0);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(1);
  vi.mocked(PlayerSubtitleController).mock.results[0].value.enabled = true;
  const event = new Event("pagehide"); Object.defineProperty(event, "persisted", { value: true });
  window.dispatchEvent(event);
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(2);
  expect(vi.mocked(PlayerSubtitleController).mock.results[1].value.start).toHaveBeenCalledOnce();
  await expect(openVideoSubtitles()).resolves.toEqual({ opened: true });
});

it("removes video controls when globally disabled and restores discovery when enabled again", async () => {
  document.body.innerHTML = '<div><video src="main.webm"></video></div>';
  initVideoSubtitles(); await vi.advanceTimersByTimeAsync(0);
  const first = vi.mocked(PlayerSubtitleController).mock.results[0].value;
  changed({ [SETTINGS_KEY]: { newValue: { ...DEFAULT_SETTINGS, videoTranslation: normalizeVideoTranslation({ enabled: false }) } } }, "local");
  expect(first.dispose).toHaveBeenCalledOnce();
  await expect(openVideoSubtitles()).resolves.toEqual({ opened: false });
  document.querySelector('video')!.replaceWith(document.querySelector('video')!.cloneNode());
  await vi.advanceTimersByTimeAsync(6100);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(1);
  changed({ [SETTINGS_KEY]: { newValue: DEFAULT_SETTINGS } }, "local");
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(2);
});

it("keeps controls absent when a disable arrives before the initial settings read finishes", async () => {
  document.body.innerHTML = '<div><video src="main.webm"></video></div>';
  let finish!: (value: typeof DEFAULT_SETTINGS) => void;
  vi.mocked(sendRuntimeRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  initVideoSubtitles();
  changed({ [SETTINGS_KEY]: { newValue: { ...DEFAULT_SETTINGS, videoTranslation: normalizeVideoTranslation({ enabled: false }) } } }, "local");
  finish(DEFAULT_SETTINGS); await vi.advanceTimersByTimeAsync(0);
  expect(PlayerSubtitleController).not.toHaveBeenCalled();
  await expect(openVideoSubtitles()).resolves.toEqual({ opened: false });
});

it("keeps a manually enabled session when a site replaces the video element", async () => {
  document.body.innerHTML = '<div><video src="main.webm"></video></div>';
  manager = new VideoSubtitleManager();
  vi.mocked(PlayerSubtitleController).mock.results[0].value.enabled = true;
  const video = document.querySelector('video')!;
  video.replaceWith(video.cloneNode());
  await vi.advanceTimersByTimeAsync(200);
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(2);
  expect(vi.mocked(PlayerSubtitleController).mock.results[1].value.start).toHaveBeenCalledOnce();
});

it("opens the main paused video rather than a small autoplay preview", () => {
  document.body.innerHTML = '<div><video id="main" src="main.webm"></video></div><div><video id="preview" src="preview.webm"></video></div>';
  const preview = document.querySelector<HTMLVideoElement>('#preview')!;
  Object.defineProperty(preview, 'paused', { value: false });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this === preview ? new DOMRect(0, 0, 240, 135) : new DOMRect(0, 0, 640, 360);
  });
  manager = new VideoSubtitleManager(); manager.open();
  const player = vi.mocked(PlayerSubtitleController).mock.results.find(result => result.value.video.id === 'main')!.value;
  expect(player.open).toHaveBeenCalledOnce();
});

it("replaces inactive offscreen controllers when scrolling a long video feed", async () => {
  document.body.innerHTML = Array.from({ length: 13 }, (_, index) => `<div><video id="video-${index}" src="${index}.webm"></video></div>`).join('');
  const videos = [...document.querySelectorAll('video')];
  let scrolled = false;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = videos.indexOf(this as HTMLVideoElement);
    return new DOMRect(0, scrolled ? index === 12 ? 0 : -1000 : index * 400, 640, 360);
  });
  manager = new VideoSubtitleManager();
  expect(PlayerSubtitleController).toHaveBeenCalledTimes(12);
  expect(vi.mocked(PlayerSubtitleController).mock.calls.some(([video]) => video === videos[12])).toBe(false);
  scrolled = true; window.dispatchEvent(new Event('scroll')); await vi.advanceTimersByTimeAsync(200);
  expect(vi.mocked(PlayerSubtitleController).mock.calls.some(([video]) => video === videos[12])).toBe(true);
  expect(vi.mocked(PlayerSubtitleController).mock.results.slice(0, 12).filter(result => result.value.dispose.mock.calls.length)).toHaveLength(1);
});

it("ignores empty and decorative videos while accepting playable media sources", () => {
  document.body.innerHTML = `
    <video id="empty" controls src=" "><source src=""></video>
    <video id="background" muted loop src="background.webm"></video>
    <video id="native" controls muted loop><source src="main.webm"></video>
    <div class="video-js"><video id="custom" muted loop src="custom.webm"></video></div>
    <video id="stream"></video>`;
  Object.defineProperty(document.querySelector("#stream"), "srcObject", { value: {} });
  manager = new VideoSubtitleManager();
  expect(vi.mocked(PlayerSubtitleController).mock.calls.map(([video]) => video.id)).toEqual(["native", "custom", "stream"]);
});

it("discovers a shadow video when its source is populated and removes controls when cleared", async () => {
  document.body.innerHTML = '<div id="host"></div>';
  const shadow = document.querySelector("#host")!.attachShadow({ mode: "open" });
  shadow.innerHTML = '<video controls><source></video>';
  manager = new VideoSubtitleManager();
  expect(manager.open()).toBe(false);
  const source = shadow.querySelector("source")!;
  source.src = "lazy.webm";
  await vi.advanceTimersByTimeAsync(200);
  expect(PlayerSubtitleController).toHaveBeenCalledOnce();
  source.remove();
  await vi.advanceTimersByTimeAsync(200);
  expect(vi.mocked(PlayerSubtitleController).mock.results[0].value.dispose).toHaveBeenCalledOnce();
  expect(manager.open()).toBe(false);
});
