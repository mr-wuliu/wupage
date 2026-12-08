// Browser A/B for scrolling with a mounted player and a growing/recycled comment feed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { browserTarget, verifyBrowserIdentity } from './lib/browser-target.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = browserTarget();
assert.notEqual(target.kind, 'firefox', 'This benchmark uses Chromium renderer counters.');
const option = (name, fallback) => process.argv.find(arg => arg.startsWith('--' + name + '='))?.split('=')[1] ?? fallback;
const rounds = Number(option('rounds', '3'));
const sizes = option('comments', '100,1000').split(',').map(Number);
const retentionCycles = Number(option('retention-cycles', '0'));
const profileCPU = process.argv.includes('--cpu-profile');
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 20);
assert.ok(sizes.length && sizes.every(n => Number.isInteger(n) && n >= 60 && n <= 10000));
assert.ok(Number.isInteger(retentionCycles) && retentionCycles >= 0 && retentionCycles <= 50);
const modeOrder = ['uninstalled', 'idle', 'active', 'restored'];
const steps = 40, pauseMs = 160, settleMs = 450;
const fixture = await readFile(path.join(root, 'tests/fixtures/comment-feed.html'), 'utf8');
const extension = path.join(root, 'dist');
const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const scripts = ['content.js', 'frame-bootstrap.js', 'frame-content.js', 'video-content.js', 'video-page-bridge.js', 'background.js'];
const hashes = Object.fromEntries(await Promise.all(scripts.map(async name => [name, sha256(await readFile(path.join(extension, name)))])));
const output = path.join(root, '.npm-cache', 'comment-feed', target.kind);
await mkdir(output, { recursive: true });
const runId = Date.now();
const reportPath = path.join(output, 'baseline-' + runId + '.json');
const moduleName = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(path.isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName);

let requests = 0;
const provider = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/translate') { response.writeHead(404).end(); return; }
  let body = '';
  for await (const chunk of request) body += chunk;
  const { texts } = JSON.parse(body);
  requests++;
  const translations = texts.map(text => text.includes('⟪WUPAGESEGMENT')
    ? text.replace(/(⟪WUPAGESEGMENT\d+⟫\s*\n)/gu, '$1译 ') : '译 ' + text);
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ translations }));
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const endpoint = 'http://127.0.0.1:' + provider.address().port + '/translate';
const report = {
  date: new Date().toISOString(), browser: target.label, extensionVersion: manifest.version, hashes,
  fixtureSha256: sha256(fixture), runnerSha256: sha256(await readFile(fileURLToPath(import.meta.url))),
  platform: os.platform(), osRelease: os.release(), cpu: os.cpus()[0].model, logicalCores: os.cpus().length,
  ramGiB: Math.round(os.totalmem() / 2 ** 30), node: process.version, viewport: { width: 1280, height: 800 },
  workload: { rounds, sizes, steps, pauseMs, settleMs, afterPruneMs: 1500, wheelPixels: 240, retentionCycles, profileCPU }, samples: []
};

async function configure(context) {
  const session = await context.browser().newBrowserCDPSession();
  await session.send('Extensions.loadUnpacked', { path: extension });
  await session.detach();
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const control = await context.newPage();
  await control.goto('chrome-extension://' + new URL(worker.url()).host + '/options.html');
  await control.evaluate(async url => {
    const { data: settings } = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    Object.assign(settings, { activeProviderId: 'http-template', sourceLang: 'en', targetLang: 'zh-CN', cacheEnabled: false });
    Object.assign(settings.providers.find(item => item.id === 'http-template'), {
      enabled: true, method: 'POST', url, headers: { 'Content-Type': 'application/json' },
      bodyTemplate: '{"texts":{{json texts}}}', responsePath: 'translations'
    });
    const saved = await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings });
    if (!saved.ok) throw new Error(saved.error);
  }, endpoint);
  return control;
}

function action(control, url, type) {
  return control.evaluate(async ({ url, type }) => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === url);
    const response = await chrome.tabs.sendMessage(tab.id, { type, includeProgress: true });
    if (!response.ok) throw new Error(response.error);
    return response.data;
  }, { url, type });
}

async function prepare(page, control, url, mode) {
  await page.goto(url);
  await page.bringToFront();
  await page.locator('#comment-0').waitFor();
  if (control) await page.locator('[data-wupage-video]').first().waitFor({ state: 'attached' });
  if (mode !== 'active' && mode !== 'restored') return null;
  const start = performance.now();
  const [firstResultMs] = await Promise.all([
    page.locator('#comment-0 .wupage-translation:not(.wupage-translation-pending)').first()
      .waitFor({ state: 'visible', timeout: 120000 }).then(() => Math.round(performance.now() - start)),
    action(control, url, 'TRANSLATE_PAGE')
  ]);
  const deadline = performance.now() + 120000;
  for (;;) {
    const { progress } = await action(control, url, 'GET_TRANSLATION_STATE');
    assert.equal(progress.failed, 0, JSON.stringify(progress));
    if (progress.active && !progress.pending && progress.translated > 0) break;
    assert.ok(performance.now() < deadline, 'Initial translation did not settle');
    await delay(250);
  }
  if (mode === 'restored') {
    await action(control, url, 'CLEAR_TRANSLATION');
    assert.equal((await action(control, url, 'GET_TRANSLATION_STATE')).progress.active, false);
    await page.locator('#comment-0 .wupage-translation:visible').first().waitFor({ state: 'hidden' });
  }
  return firstResultMs;
}

async function retained(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  const { nodes, jsEventListeners, documents } = await cdp.send('Memory.getDOMCounters');
  return { heapBytes: usedSize, nodes, jsEventListeners, documents };
}

async function measureRetention(page, cdp, size, afterPrune) {
  const samples = [{ cycle: 0, ...afterPrune }];
  for (let cycle = 1; cycle <= retentionCycles; cycle++) {
    await page.evaluate(count => window.appendRows(count), size);
    await delay(100);
    await page.evaluate(() => document.getElementById('comments').replaceChildren());
    await delay(report.workload.afterPruneMs);
    assert.equal(await page.locator('ytd-comment-thread-renderer').count(), 0);
    samples.push({ cycle, ...await retained(cdp) });
  }
  return samples;
}

async function taskTime(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
}

// The probe lives only on the synthetic page. Do not instrument extension DOM APIs during timing.
function startFrames() {
  let frame, previous, maxScrollY = window.scrollY;
  const intervals = [], longTasks = [];
  const tick = time => {
    if (previous !== undefined) intervals.push(time - previous);
    previous = time;
    maxScrollY = Math.max(maxScrollY, window.scrollY);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  const collect = entries => longTasks.push(...entries.map(entry => entry.duration));
  const observer = new PerformanceObserver(list => collect(list.getEntries()));
  observer.observe({ type: 'longtask' });
  window.finishFrames = () => {
    cancelAnimationFrame(frame);
    collect(observer.takeRecords()); observer.disconnect();
    intervals.sort((a, b) => a - b);
    const percentile = quantile => intervals[Math.ceil(quantile * intervals.length) - 1];
    return { frames: intervals.length, p50FrameMs: percentile(.5), p95FrameMs: percentile(.95),
      p99FrameMs: percentile(.99), maxFrameMs: intervals.at(-1), longTasks: longTasks.length,
      longestTaskMs: Math.max(0, ...longTasks), maxScrollY, scrollY: window.scrollY };
  };
}

async function measure(context, control, size, mode, round) {
  const page = await context.newPage();
  const url = 'https://www.youtube.com/watch?v=wupage-benchmark&comments=' + size;
  try {
    // Exercise the installed YouTube adapters using a local response for every visit.
    await page.route(/^https?:\/\//u, route => route.request().url() === url
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }) : route.abort());
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const startRequests = requests;
    const firstResultMs = await prepare(page, control, url, mode);
    await delay(500);
    const before = await retained(cdp);
    const readyRequests = requests;
    await page.mouse.move(600, 400);
    if (profileCPU) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
      await cdp.send('Profiler.start');
    }
    await page.evaluate(startFrames);
    const a = await taskTime(cdp);
    for (let step = 0; step < steps; step++) {
      await page.mouse.wheel(0, step < 25 ? 240 : -240);
      if (step % 2 === 0) await page.evaluate(step => window.changeComments(step), step);
      await delay(pauseMs);
    }
    await delay(settleMs);
    const b = await taskTime(cdp);
    const frames = await page.evaluate(() => window.finishFrames());
    let profileFile;
    if (profileCPU) {
      const { profile } = await cdp.send('Profiler.stop');
      await cdp.send('Profiler.disable');
      profileFile = [runId, round, mode, size].join('-') + '.cpuprofile';
      await writeFile(path.join(output, profileFile), JSON.stringify(profile));
    }
    assert.ok(frames.frames > 0 && frames.maxScrollY > 0, 'Browser did not render and scroll: ' + JSON.stringify(frames));
    assert.equal(await page.locator('ytd-comment-thread-renderer').count(), size);
    const after = await retained(cdp);
    const scrollRequests = requests - readyRequests;
    await page.evaluate(() => document.getElementById('comments').replaceChildren());
    await delay(report.workload.afterPruneMs);
    const afterPrune = await retained(cdp);
    const retention = retentionCycles && (mode === 'idle' || mode === 'restored')
      ? await measureRetention(page, cdp, size, afterPrune) : undefined;
    if (mode === 'uninstalled' || mode === 'idle') assert.equal(requests - startRequests, 0);
    if (mode === 'restored') assert.equal(requests - readyRequests, 0);
    if (mode === 'active') assert.ok(scrollRequests > 0, 'Newly visible comments did not reach the provider');
    const elapsed = b.Timestamp - a.Timestamp;
    const perSecond = name => Math.round(1000 * (b[name] - a[name]) / elapsed);
    return { round, mode, comments: size, firstResultMs, elapsedMs: Math.round(elapsed * 1000),
      taskMsPerSecond: perSecond('TaskDuration'), scriptMsPerSecond: perSecond('ScriptDuration'),
      layoutMsPerSecond: perSecond('LayoutDuration'), ...frames,
      initialRequests: readyRequests - startRequests, scrollRequests, before, after, afterPrune, profileFile, retention };
  } finally { await page.close(); }
}

try {
  for (let round = 1; round <= rounds; round++) {
    // Alternate installation and size order between repeats to reduce warm-up and thermal bias.
    for (const installed of (round % 2 ? [false, true] : [true, false])) {
      const context = await chromium.launchPersistentContext('', {
        ...target.chromiumOptions, headless: true, viewport: report.viewport,
        ignoreDefaultArgs: ['--disable-extensions'], args: ['--lang=zh-CN', '--enable-unsafe-extension-debugging']
      });
      try {
        report.browserVersion = context.browser().version();
        const control = installed ? await configure(context) : undefined;
        const modes = installed ? modeOrder.slice(1) : modeOrder.slice(0, 1);
        if (installed) modes.push(...modes.splice(0, (round - 1) % modes.length));
        for (const size of (round % 2 ? sizes : [...sizes].reverse())) {
          for (const mode of modes) {
            const sample = await measure(context, control, size, mode, round);
            report.samples.push(sample);
            await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
            console.log(JSON.stringify({ round, mode, size, taskMsPerSecond: sample.taskMsPerSecond,
              p95FrameMs: sample.p95FrameMs, longestTaskMs: sample.longestTaskMs }));
          }
        }
        verifyBrowserIdentity(target, await context.pages()[0].evaluate(() => navigator.userAgent));
      } finally { await context.close(); }
    }
  }
  console.log(reportPath);
} finally { await new Promise(resolve => provider.close(resolve)); }
