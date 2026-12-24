// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlayerSubtitleController } from '../src/content/video-player';
import { sendRuntimeRequest } from '../src/content/runtime';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { pageSubtitleCatalogue, loadPageSubtitles } from '../src/video/bridge-client';
import { mediaKey, VIDEO_PLATFORMS } from '../src/video/platforms';
import { VIDEO_BRIDGE_CHANNEL } from '../src/video/site-cues';
vi.mock('../src/content/runtime', () => ({ sendRuntimeRequest: vi.fn() }));
vi.mock('../src/video/bridge-client', () => ({ pageSubtitleCatalogue: vi.fn(), loadPageSubtitles: vi.fn() }));
let controller: PlayerSubtitleController;
const flush = async () => { for (let index = 0; index < 30; index++) await Promise.resolve(); };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('chrome', { runtime: { id: 'wupage' }, storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } });
  document.body.innerHTML = '<div class="bpx-player-container" style="position:relative"><video></video><div class="bili-subtitle-x-subtitle-panel-major-group">另一种语言</div></div>';
  const video = document.querySelector('video')!;
  Object.defineProperty(video, 'textTracks', { value: [], configurable: true });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 360));
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList);
  vi.mocked(sendRuntimeRequest).mockImplementation(async request => request.type === 'GET_SETTINGS' ? DEFAULT_SETTINGS
    : request.type === 'TRANSLATE_VIDEO_SUBTITLES' ? { translations: request.texts.map(() => '正确译文'), cached: 0 } : null);
  vi.mocked(pageSubtitleCatalogue).mockResolvedValue({ key: mediaKey(), tracks: [
    { id: 'chinese', label: '中文', language: 'zh-CN' }, { id: 'english', label: 'English(US)', language: 'en-US' }
  ] });
  controller = new PlayerSubtitleController(video, video.parentElement!, VIDEO_PLATFORMS[1]);
});
afterEach(() => { controller.dispose(); document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

function youtubePlayer() {
  controller.dispose();
  const video = document.querySelector('video')!;
  const container = video.parentElement!;
  container.insertAdjacentHTML('beforeend', '<div class="ytp-caption-window-container"><div class="caption-visual-line">Hello.</div></div>');
  controller = new PlayerSubtitleController(video, container, VIDEO_PLATFORMS.find(platform => platform.id === 'youtube'));
  return container.querySelector('.caption-visual-line')!;
}

it('recovers a late YouTube track quickly and keeps an exact live translation across the switch', async () => {
  const line = youtubePlayer();
  vi.mocked(loadPageSubtitles).mockRejectedValueOnce(new Error('empty'))
    .mockResolvedValue({ key: mediaKey(), cues: [{ start: 0, end: 4, text: 'Hello.' }] });
  await controller.start();
  await vi.advanceTimersByTimeAsync(200);
  const host = controller.view.host;
  const translation = () => host.shadowRoot!.querySelector('.translation span')!.textContent;
  expect(host.dataset.subtitleSource).toBe('live');
  expect(translation()).toBe('正确译文');
  await vi.advanceTimersByTimeAsync(400);
  expect(host.dataset.subtitleSource).toBe('timeline');
  expect(translation()).toBe('正确译文');
  line.textContent = 'Obsolete live text.';
  await vi.advanceTimersByTimeAsync(500);
  expect(vi.mocked(sendRuntimeRequest).mock.calls.filter(([r]) => r.type === 'TRANSLATE_VIDEO_SUBTITLES')).toHaveLength(1);
  expect(loadPageSubtitles).toHaveBeenCalledTimes(2);
});

it('observes YouTube text mutations between ticks, backs off empty tracks and disconnects at stop', async () => {
  const line = youtubePlayer();
  vi.mocked(loadPageSubtitles).mockRejectedValue(new Error('unavailable'));
  await controller.start();
  await vi.advanceTimersByTimeAsync(740);
  line.firstChild!.textContent = 'New sentence.';
  await flush();
  expect(controller.view.host.shadowRoot!.querySelector('.source span')!.textContent).toBe('New sentence.');
  expect(loadPageSubtitles).toHaveBeenCalledTimes(2);
  const start = Date.now();
  for (const ms of [2000, 5600, 13000, 29000, 33000]) {
    vi.setSystemTime(start + ms);
    await vi.advanceTimersByTimeAsync(120);
  }
  expect(loadPageSubtitles).toHaveBeenCalledTimes(6);
  const available = (key: string) => window.dispatchEvent(new MessageEvent('message', { origin: location.origin, source: window,
    data: { channel: VIDEO_BRIDGE_CHANNEL, direction: 'available', key } }));
  available('unrelated');
  await vi.advanceTimersByTimeAsync(600);
  expect(loadPageSubtitles).toHaveBeenCalledTimes(6);
  available(mediaKey());
  await vi.advanceTimersByTimeAsync(600);
  expect(loadPageSubtitles).toHaveBeenCalledTimes(7);
  controller.stop();
  vi.mocked(sendRuntimeRequest).mockClear();
  line.textContent = 'After stop.';
  await vi.advanceTimersByTimeAsync(3000);
  expect(sendRuntimeRequest).not.toHaveBeenCalled();
});

it('recognizes regional English metadata when automatically choosing an original track', async () => {
  vi.mocked(loadPageSubtitles).mockResolvedValue({ key: mediaKey(), cues: [{ start: 0, end: 4, text: 'Hello' }] });
  await controller.start(); await flush();
  expect(loadPageSubtitles).toHaveBeenCalledWith('english', expect.any(AbortSignal));
  const root = document.querySelector('[data-wupage-video]')!.shadowRoot!;
  expect(root.querySelector('.source span')?.textContent).toBe('Hello');
  expect(root.querySelector('.translation span')?.textContent).toBe('正确译文');
});

it('exports a full site CC track using the selected subtitle language without starting playback translation', async () => {
  vi.mocked(pageSubtitleCatalogue).mockResolvedValue({ key: mediaKey(), selected: 'french', tracks: [
    { id: 'english', label: 'English', language: 'en' }, { id: 'french', label: 'Français', language: 'fr' }
  ] });
  vi.mocked(loadPageSubtitles).mockResolvedValue({ key: mediaKey(), cues: [
    { start: 0, end: 4, text: 'Bonjour.' }, { start: 120, end: 124, text: 'Au revoir.' }
  ] });
  const download = vi.spyOn(controller.view, 'downloadSubtitles').mockImplementation(() => {});
  controller.view.root.querySelector<HTMLButtonElement>('.export')!.click(); await flush();
  expect(loadPageSubtitles).toHaveBeenCalledWith('french', expect.any(AbortSignal));
  expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: 'TRANSLATE_VIDEO_SUBTITLES', sourceLang: 'fr' }));
  expect(download).toHaveBeenCalledWith('1\n00:00:00,000 --> 00:00:04,000\n正确译文\n\n2\n00:02:00,000 --> 00:02:04,000\n正确译文\n', expect.stringMatching(/\.srt$/u));
  expect(controller.enabled).toBe(false);
});

it('follows a changed site catalogue selection in automatic mode', async () => {
  vi.mocked(loadPageSubtitles).mockImplementation(async id => ({key:mediaKey(),cues:[{start:0,end:4,text:id==='english'?'Hello':'你好'}]}));
  await controller.start(); await flush();
  vi.mocked(pageSubtitleCatalogue).mockResolvedValue({key:mediaKey(),selected:'chinese',tracks:[
    {id:'chinese',label:'中文',language:'zh-CN'},{id:'english',label:'English',language:'en-US'}
  ]});
  // Jump to either side of the refresh deadline without rendering 170 idle ticks.
  const started = Date.now();
  vi.setSystemTime(started + 19000);
  await vi.advanceTimersByTimeAsync(120); await flush();
  expect(pageSubtitleCatalogue).toHaveBeenCalledTimes(1);
  vi.setSystemTime(started + 20500);
  await vi.advanceTimersByTimeAsync(120); await flush();
  expect(pageSubtitleCatalogue).toHaveBeenCalledTimes(2);
  expect(loadPageSubtitles).toHaveBeenLastCalledWith('chinese', expect.any(AbortSignal));
  expect(document.querySelector('[data-wupage-video]')!.shadowRoot!.querySelector('.translation span')?.textContent).toBe('你好');
});

it('does not silently translate a different rendered language when an explicit track fails', async () => {
  vi.mocked(loadPageSubtitles).mockRejectedValue(new Error('CDN failed'));
  await controller.start(); await flush();
  vi.mocked(sendRuntimeRequest).mockClear();
  const root = document.querySelector('[data-wupage-video]')!.shadowRoot!;
  const select = root.querySelector<HTMLSelectElement>('.track')!;
  select.value = 'page:english'; select.dispatchEvent(new Event('change')); await flush();
  await vi.advanceTimersByTimeAsync(4000);
  expect(root.querySelector('.status')?.textContent).toContain('未能读取所选原字幕');
  expect(root.host.hasAttribute('data-error')).toBe(true);
  expect(root.querySelector('.translation span')?.textContent).toBe('');
  expect(document.querySelector('[data-wupage-video-native]')).toBeNull();
  expect(vi.mocked(sendRuntimeRequest).mock.calls.some(([request]) => request.type === 'TRANSLATE_VIDEO_SUBTITLES')).toBe(false);
});
