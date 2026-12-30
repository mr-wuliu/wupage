// Real MV3 regression: local page, synthetic dictionaries and audio, isolated browser profile.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { browserTarget, verifyBrowserIdentity } from './lib/browser-target.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const moduleName = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(path.isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName);
const target = browserTarget();
const output = path.join(root, '.npm-cache/selection-translation', target.kind);
await fs.mkdir(output, { recursive: true });
const checks = [];
const errors = [];
const translationCalls = [];
// A short real PCM wave validates decoding/playback without calling a voice service.
const audio = Buffer.alloc(44 + 3200);
audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
audio.write('data', 36); audio.writeUInt32LE(3200, 40);
for (let i = 0; i < 1600; i++) audio.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 440 / 8000) * 500), 44 + i * 2);

const boardPath = 'src/app/features/boards/board-panel/board-panel-cards.component.html/.ts';
const longSource = `Show the time remaining in the tooltip without adding another badge or setting.

Update ${boardPath} and reuse the existing relative dates.
Test future, current and overdue dates, then run npm run checkFile.`;
const longTranslation = `在工具提示中显示剩余时间，无需增加徽章或设置。

修改 ${boardPath}，复用现有的相对日期。
测试未来、当天和已逾期的截止日期，然后运行 npm run checkFile。`;

const server = createServer(async (request, response) => {
  if (request.url === '/overlays') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
      <title>Selection overlay fixture</title>
      <style>
        body { margin: 0; min-height: 2200px; font: 20px system-ui; }
        #scrollSource { margin: 360px 40px 0; }
        #longSource { margin: 80px 40px 0 auto; max-width: 420px; white-space: pre-wrap; overflow-wrap: anywhere; }
        .overlay { position: fixed; inset: 80px auto auto 80px; width: 560px; padding: 28px; margin: 0; background: white; }
        .overlay button { display: block; margin-left: auto; }
        #cssOverlay { z-index: 2147483647; }
        .scroll-pane { max-height: 110px; overflow: auto; }
        .scroll-pane div { height: 260px; }
      </style>
      <p id="scrollSource">slow translation.</p>
      <p id="longSource">${longSource}</p>
      <div id="cssOverlay" class="overlay" hidden><p>Select text in a fixed overlay.</p><button>Page action</button></div>
      <div id="popover" class="overlay" popover><p>Select text in a native popover.</p><button>Page action</button></div>
      <dialog id="modal" class="overlay"><div class="scroll-pane"><p>Select text in a native modal.</p><div></div></div><button>Page action</button></dialog>`);
    return;
  }
  if (request.url === '/field-frame') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<input aria-label="Frame draft" value="before frame selected phrase after" style="width:90%;margin:30px">');
    return;
  }
  if (request.url === '/fields') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Editable selection fixture</title><style>body{font:18px system-ui;margin:30px;color:#243a35}input,textarea{display:block;width:min(600px,90%);margin:20px 0;font:inherit;padding:12px}#rich{margin:30px 0}iframe{width:90%;height:120px}</style>
      <h1>Translate a draft</h1><form id="draftForm"><input id="description" name="description" value="before selected phrase after">
      <textarea id="draft" name="draft">before\nselected phrase\nafter</textarea></form>
      <input id="readonly" readonly value="read only phrase"><input id="password" type="password" value="private password">
      <div id="rich" contenteditable="true"><span>before </span><strong>selected phrase</strong><span> after</span></div>
      <iframe src="/field-frame" title="Embedded draft"></iframe>
      <script>
      // A controlled field tracks changes in the same way as value-tracking UI frameworks.
      const field=document.getElementById('description'), descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
      let tracked=field.value;window.savedDraft=tracked;window.fieldInputCount=0;
      Object.defineProperty(field,'value',{configurable:true,get(){return descriptor.get.call(this)},set(value){tracked=String(value);descriptor.set.call(this,value)}});
      field.addEventListener('input',()=>{if(field.value!==tracked){tracked=field.value;window.savedDraft=tracked;window.fieldInputCount++}});
      </script>`);
    return;
  }
  if (request.method === 'POST' && request.url === '/translate') {
    let raw = ''; for await (const chunk of request) raw += chunk;
    let input;
    try { input = JSON.parse(raw); } catch { response.writeHead(400).end('Invalid test request JSON'); return; }
    translationCalls.push(input);
    if (input.texts.includes('slow translation.')) await new Promise(resolve => setTimeout(resolve, 500));
    const translations = input.texts.map(text => {
      if (text === longSource) return longTranslation;
      if (text === 'the selected phrase' && input.target === 'fr') return 'l’expression sélectionnée';
      return `译文：${text}`;
    });
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ translations }));
    return;
  }
  if (request.url === '/page.css') {
    response.writeHead(200, { 'content-type': 'text/css' }).end('body{font:20px/1.8 system-ui;margin:70px;color:#243a35}p{margin:30px 0}#multiline{width:180px}textarea{display:block}');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'none'" });
  response.end('<!doctype html><html><head><meta charset="utf-8"><title>Dictionary reading test</title><link rel="stylesheet" href="/page.css"></head><body><h1>A quiet place to read</h1><p id="first">example</p><p id="second">running</p><p id="slow">slow</p><p id="missing">missing</p><p id="failure">failure</p><p id="title">feat: add selection translation with dictionaries</p><p id="slowTranslation">slow translation.</p><p id="multiline">take off and explore a wider world</p><p id="chinese">齉</p><p id="polyphonic">重</p><p id="chinesePinyin">你好</p><p id="chineseMissing">龘</p><p id="chineseSentence">这是一句需要直接翻译的中文。</p><textarea aria-label="Draft">private draft</textarea><div id="editable" contenteditable="true">private note</div></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let context;
try {
  context = await chromium.launchPersistentContext(path.join(output, `profile-${Date.now()}`), {
    ...(process.env.PDF_TEST_BROWSER && target.kind !== 'edge' ? { executablePath: process.env.PDF_TEST_BROWSER } : target.chromiumOptions),
    headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--lang=zh-CN', '--enable-unsafe-extension-debugging', '--mute-audio'], viewport: { width: 1100, height: 800 }
  });
  const session = await context.browser().newBrowserCDPSession();
  await session.send('Extensions.loadUnpacked', { path: path.join(root, 'dist') }); await session.detach();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;
  await worker.evaluate(({ wav }) => {
    const original = globalThis.fetch.bind(globalThis);
    globalThis.dictionaryCalls = [];
    globalThis.dictionaryBadAudio = false;
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url || String(input));
      const isYoudao = url.hostname === 'dict.youdao.com';
      const isBing = url.hostname === 'cn.bing.com';
      if (!isYoudao && !isBing) return original(input, init);
      const voice = url.pathname === '/dictvoice' || url.pathname === '/dict/mediamp3';
      const q = url.searchParams.get('q');
      globalThis.dictionaryCalls.push({ provider: isYoudao ? 'youdao' : 'bing', voice, q, credentials: init?.credentials,
        dictionaries: url.searchParams.get('dicts'), language: url.searchParams.get('le') });
      if (voice) return globalThis.dictionaryBadAudio ? new Response('<html>unavailable</html>', { headers: { 'content-type': 'text/html' } })
        : new Response(Uint8Array.from(atob(wav), c => c.charCodeAt(0)), { headers: { 'content-type': 'audio/wav' } });
      if (q === 'slow') await new Promise(resolve => setTimeout(resolve, 500));
      if (q === 'failure') return new Response('limited', { status: 429 });
      if (isYoudao && q === '齉') return Response.json({ input: q, newhh: { word: q, dataList: [
        { pinyin: 'nàng', cat: '形容词', sense: [{ def: ['鼻子不通气；也指因鼻子不通气而发音不清'] }] }
      ] } });
      if (isYoudao && q === '重') return Response.json({ input: q, newhh: { word: q, dataList: [
        { pinyin: 'chóng', sense: [{ cat: '动词', def: ['重叠；重复'] }] },
        { pinyin: 'zhòng', sense: [{ cat: '形容词', def: ['重量大（跟“轻”相对）'] }] }
      ] } });
      if (isYoudao && q === '你好') return Response.json({ input: q, simple: { word: [{ phone: 'nǐ hǎo' }] } });
      if (isYoudao && q === '龘') return Response.json({ input: q });
      if (isYoudao) return Response.json(q === 'missing' ? { input: q } : { input: q, ec: { word: [{ 'return-phrase': { l: { i: q } },
        ukphone: 'ɪɡˈzɑːmpəl', usphone: 'ɪɡˈzæmpəl', ukspeech: q + '&type=1', usspeech: q + '&type=2',
        trs: [{ tr: [{ l: { i: ['n. 例子；范例'] } }] }] }] } });
      return new Response(`<html><head><title>${q} - 搜索 词典</title></head><body>${q === 'missing' ? '' : `<div class="qdef"><h1>${q}</h1><div class="hd_prUS">美 [ɪɡˈzæmpəl]</div><div class="hd_pr">英 [ɪɡˈzɑːmpəl]</div><a id="bigaud_uk" data-mp3link="/dict/mediamp3?blob=audio%2Fuk.mp3"></a><a id="bigaud_us" data-mp3link="/dict/mediamp3?blob=audio%2Fus.mp3"></a><ul><li><span class="pos">n.</span><span class="def">例子；示例</span></li></ul></div>`}</body></html>`, { headers: { 'content-type': 'text/html' } });
    };
  }, { wav: audio.toString('base64') });
  const labels = await worker.evaluate(keys =>
    Object.fromEntries(keys.map(key => [key, chrome.i18n.getMessage(key)])), [
    'tooManyDictionaryRequestsTryAgainLater', 'retry', 'original',
    'translate', 'enterTextToLookUpOrTranslate', 'theDictionaryReturnedNoUsablePronunciationAudioTry',
    'lookUp', 'pinyin', 'replaceSelection',
    'theSourceTextHasChangedSelectItAgain'
  ]);
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extensionId}/options.html#selectionTranslationSettings`);
  await settings.locator('#selectionTranslationEnabled').waitFor();
  await settings.waitForFunction(() => document.querySelector('#selectionTranslationEnabled').checked);
  assert.equal(await settings.locator('#selectionDictionary').inputValue(), 'youdao');
  assert.equal(await settings.locator('#selectionTriggerStyle').inputValue(), 'dot');
  assert.equal(await settings.locator('#selectionTriggerAutoHideSeconds').inputValue(), '2');
  await settings.evaluate(async origin => {
    const { data } = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    data.activeProviderId = 'http-template'; data.sourceLang = 'en'; data.targetLang = 'zh-CN'; data.cacheEnabled = false;
    Object.assign(data.providers.find(item => item.id === 'http-template'), { label: '本地测试翻译', enabled: true,
      url: `${origin}/translate`, method: 'POST', headers: { 'Content-Type': 'application/json' },
      bodyTemplate: '{"texts":{{json texts}},"source":"{{sourceLang}}","target":"{{targetLang}}"}', responsePath: 'translations' });
    const saved = await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: data });
    if (!saved.ok) throw new Error(saved.error);
  }, origin);
  await settings.reload();
  await settings.waitForFunction(() => document.querySelector('#providerTriggerLabel').textContent === '本地测试翻译');
  checks.push('default settings and category navigation');
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  const identity = verifyBrowserIdentity(target, await page.evaluate(() => navigator.userAgent));
  await page.locator('#wupage-selection-tools').waitFor({ state: 'attached' });
  const selector = '#wupage-selection-tools';
  const card = page.locator(`${selector} .card`);
  async function assertIdleOverlay() {
    const boxes = await page.locator(selector).evaluate(host => host.getClientRects().length);
    assert.equal(boxes, 0, 'an idle selection overlay must not cover form fields');
  }
  await assertIdleOverlay();
  async function select(id) {
    await page.locator(id).scrollIntoViewIfNeeded();
    // Let the layout settle before capturing a selection at the new position.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator(id).evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new PointerEvent('pointerup', { button: 0, bubbles: true }));
    });
    await page.locator(`${selector} .trigger-dot,${selector} .trigger-line`).first().waitFor();
  }
  async function open(id = '#first') {
    await select(id);
    await page.locator(`${selector} .trigger-dot,${selector} .trigger-line`).first().click();
    await card.waitFor();
  }
  await page.goto(`${origin}/overlays`);
  await select('#scrollSource');
  const dot = page.locator(`${selector} .trigger-dot`);
  const dotTop = (await dot.boundingBox()).y;
  await page.evaluate(() => window.scrollBy(0, 100));
  await page.waitForFunction(top => {
    const trigger = document.querySelector('#wupage-selection-tools').shadowRoot.querySelector('.trigger-dot');
    return trigger && Math.abs(trigger.getBoundingClientRect().top - (top - 100)) <= 1;
  }, dotTop, { timeout: 2000 });
  await page.evaluate(() => window.scrollTo(0, 700));
  await dot.waitFor({ state: 'hidden' });
  await assertIdleOverlay();
  await page.evaluate(() => window.scrollTo(0, 100));
  await dot.waitFor({ timeout: 2000 });
  const startedOnScroll = context.waitForEvent('request', { predicate: request => request.url() === `${origin}/translate` });
  await dot.click();
  await startedOnScroll;
  await page.evaluate(() => window.scrollTo(0, 700));
  await card.locator('.selection-translation').waitFor({ timeout: 2000 });
  assert.equal(await card.locator('.selection-translation').innerText(), '译文：slow translation.');
  await card.locator('.close').click();
  await assertIdleOverlay();
  checks.push('scrolling moves the selection trigger and keeps a pending or completed translation card open');

  for (const [id, show, hide] of [
    ['cssOverlay', element => { element.hidden = false; }, element => { element.hidden = true; }],
    ['popover', element => element.showPopover(), element => element.hidePopover()],
    ['modal', element => element.showModal(), element => element.close()]
  ]) {
    const overlay = page.locator(`#${id}`);
    await overlay.evaluate(show);
    await overlay.locator('p').click();
    await select(`#${id} p`);
    if (id === 'modal') {
      const pane = overlay.locator('.scroll-pane');
      await pane.evaluate(element => { element.scrollTop = 100; });
      await dot.waitFor({ state: 'hidden', timeout: 2000 });
      await pane.evaluate(element => { element.scrollTop = 0; });
      await dot.waitFor({ timeout: 2000 });
    }
    await dot.click({ timeout: 2000 });
    await card.locator('.selection-translation').waitFor({ timeout: 2000 });
    assert.match(await card.locator('.selection-translation').innerText(), /译文：Select text in/);
    await overlay.getByRole('button', { name: 'Page action' }).click({ timeout: 2000 });
    await card.waitFor({ state: 'hidden' });
    await overlay.evaluate(hide);
  }
  checks.push('selection and card controls stay clickable above fixed overlays, popovers and modal dialogs');
  await open('#longSource');
  assert.equal((await card.boundingBox()).width, 600);
  await card.locator('.selection-translation').waitFor();
  assert.equal(await card.locator('.selection-translation').textContent(), longTranslation);
  await card.screenshot({ path: path.join(output, 'long-translation.png') });
  for (const width of [1100, 480, 320, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(() => {
      const rect = document.querySelector('#wupage-selection-tools').shadowRoot.querySelector('.card').getBoundingClientRect();
      return rect.width === Math.min(600, visualViewport.width - 24)
        && rect.left >= 12 && rect.right <= visualViewport.width - 12;
    });
    assert.equal(await card.locator('.body').evaluate(element => element.scrollWidth > element.clientWidth), false);
  }
  await card.locator('.word').fill('One\nTwo\nThree');
  assert.equal((await card.boundingBox()).width, 600);
  await card.locator('.word').press('Control+Enter');
  await card.locator('.selection-translation').waitFor();
  assert.equal((await card.boundingBox()).width, 360);
  await card.locator('.close').click();
  checks.push('long selections expand within the viewport and stay stable until a short list is submitted');
  await page.goto(origin);
  // Native mouse selection and pointer activation, rather than only programmatic ranges.
  await page.locator('#first').dblclick({ position: { x: 25, y: 14 } });
  await dot.waitFor();
  await dot.waitFor({ state: 'detached', timeout: 4000 });
  await assertIdleOverlay();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), 'example');
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), 0);
  checks.push('idle dot disappears without clearing the native selection or looking up the word');
  await page.locator('#first').dblclick({ position: { x: 25, y: 14 } });
  await page.locator(`${selector} .trigger-dot`).waitFor();
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), 0);
  await page.screenshot({ path: path.join(output, 'dot-trigger.png') });
  await page.locator(`${selector} .trigger-dot`).click();
  await card.locator('.meanings').waitFor();
  assert.match(await card.innerText(), /例子/);
  assert.equal(await card.locator('.speak').count(), 2);
  await card.screenshot({ path: path.join(output, 'youdao-card.png') });
  checks.push('native selection, dot entry, click-only query and Youdao card');
  await card.locator('.speak').first().click();
  await page.waitForFunction(() => document.querySelector('#wupage-selection-tools').shadowRoot.querySelector('footer [role="status"]').textContent === '');
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.filter(call => call.voice).length), 1);
  assert.equal(await worker.evaluate(() => chrome.offscreen.hasDocument()), true);
  checks.push('real offscreen audio playback despite page media-src none');
  await card.locator('select').selectOption('bing');
  await card.locator('.meanings').waitFor();
  assert.match(await card.innerText(), /示例/);
  await card.locator('.speak').last().click();
  await page.waitForFunction(() => document.querySelector('#wupage-selection-tools').shadowRoot.querySelector('footer [role="status"]').textContent === '');
  await card.screenshot({ path: path.join(output, 'bing-card.png') });
  checks.push('Bing HTML parsed inside the extension and both voice endpoints');
  await page.keyboard.press('Escape'); assert.equal(await card.isVisible(), false);
  await open('#slow');
  await page.locator('#second').click(); await open('#second');
  await card.locator('.meanings').waitFor();
  await page.waitForTimeout(550);
  assert.equal(await card.locator('.word').inputValue(), 'running');
  checks.push('late lookup cannot replace a newer selection');
  await page.keyboard.press('Escape'); await open('#missing');
  await card.locator('.selection-translation').waitFor();
  assert.equal(await card.locator('.selection-translation').innerText(), '译文：missing');
  assert.equal(await card.getAttribute('data-mode'), 'translation');
  assert.deepEqual(await card.locator('.word').evaluate(element => {
    const style = getComputedStyle(element);
    return { fontSize: style.fontSize, fontWeight: style.fontWeight };
  }), { fontSize: '13px', fontWeight: '400' });
  assert.equal(await card.locator('.translation-service').innerText(), '本地测试翻译');
  assert.equal(translationCalls.at(-1).target, 'zh-CN');
  assert.equal(translationCalls.at(-1).source, 'en');
  checks.push('unlisted single word falls back to the configured translation service');
  await page.keyboard.press('Escape'); await open('#failure');
  await card.getByText(labels.tooManyDictionaryRequestsTryAgainLater).waitFor();
  assert.equal(await card.getByRole('button', { name: labels.retry, exact: true }).count(), 1);
  checks.push('dictionary request errors retain their retry action');
  await page.keyboard.press('Escape');
  assert.equal(await settings.locator('#selectionQueryMode').inputValue(), 'auto');
  await page.locator('#first').evaluate(element => { element.textContent = 'take off'; });
  const beforePhrase = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await open();
  await card.locator('.selection-translation').waitFor();
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), beforePhrase);
  await card.locator('.close').click();
  async function setLookupMode(mode) {
    await settings.locator('#selectionQueryMode').selectOption(mode);
    await settings.locator('#save').click();
    await settings.waitForFunction(async expected =>
      (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).data.selectionTranslation.queryMode === expected, mode);
  }
  await setLookupMode('dictionary-first');
  for (const [text, lookup] of [
    ['take off', true], ['a blessing in disguise', true], ['a'.repeat(34) + ' b c d', true],
    ['a b c d e', false], ['at the end of the day', false], ['a'.repeat(41), false]
  ]) {
    await page.locator('#first').evaluate((element, value) => { element.textContent = value; }, text);
    const lookupsBefore = await worker.evaluate(() => globalThis.dictionaryCalls.length);
    const translationsBefore = translationCalls.length;
    await open('#first');
    await card.locator(lookup ? '.meanings' : '.selection-translation').waitFor();
    assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), lookupsBefore + (lookup ? 1 : 0));
    assert.equal(translationCalls.length, translationsBefore + (lookup ? 0 : 1));
    const favorite = card.locator('.favorite-word');
    await favorite.waitFor();
    await favorite.click();
    await page.waitForFunction(() => document.querySelector('#wupage-selection-tools').shadowRoot.querySelector('.favorite-word').getAttribute('aria-pressed') === 'true');
    const saved = await settings.evaluate(async term => (await chrome.runtime.sendMessage({ type: 'VOCABULARY_GET', term })).data, text);
    assert.equal(saved.term, text);
    if (lookup) assert.ok(saved.meanings.length > 0);
    else assert.equal(saved.translation, `译文：${text}`);
    await favorite.click();
    await page.waitForFunction(() => document.querySelector('#wupage-selection-tools').shadowRoot.querySelector('.favorite-word').getAttribute('aria-pressed') === 'false');
    assert.equal(await settings.evaluate(async term => (await chrome.runtime.sendMessage({ type: 'VOCABULARY_GET', term })).data, text), null);
    await card.locator('.close').click();
  }
  await page.locator('#first').evaluate(element => { element.textContent = 'example'; });
  await setLookupMode('translation-first');
  const beforeDirect = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await open('#first');
  await card.locator('.selection-translation').waitFor();
  assert.equal(await card.locator('.selection-translation').innerText(), '译文：example');
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), beforeDirect);
  await card.locator('.close').click();
  checks.push('translation first bypasses the dictionary for a known word');
  await setLookupMode('auto');
  checks.push('default phrase translation, dictionary-first boundaries and favorite storage and removal');
  const dictionaryCount = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await open('#title'); await card.locator('.selection-translation').waitFor();
  assert.match(await card.locator('.selection-translation').innerText(), /译文：feat: add selection/);
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), dictionaryCount);
  assert.equal(await card.locator('select').isVisible(), false);
  assert.equal(await card.locator('.word').evaluate(element => getComputedStyle(element).fontSize), '13px');
  assert.equal(await card.locator('.selection-translation').evaluate(element => getComputedStyle(element).fontSize), '14px');
  assert.equal(await card.locator('.body').evaluate(element => element.scrollWidth > element.clientWidth), false);
  await card.screenshot({ path: path.join(output, 'text-translation.png') });
  assert.equal((await card.boundingBox()).width, 360);
  checks.push('multiword titles bypass dictionaries and use a compact source heading');
  const editor = card.getByRole('textbox', { name: labels.original, exact: true });
  const originalTitle = await page.locator('#title').innerText();
  const callsBeforeEdit = translationCalls.length;
  const editedText = 'OpenCode Go is designed for OpenCode and other coding agents.\nThe source can be edited inside this card.';
  await editor.fill(editedText);
  assert.equal(translationCalls.length, callsBeforeEdit);
  assert.equal(await card.locator('.body').isVisible(), false);
  await card.screenshot({ path: path.join(output, 'source-editor.png') });
  await card.getByRole('button', { name: labels.translate, exact: true }).click();
  await card.locator('.selection-translation').waitFor();
  assert.equal(translationCalls.at(-1).texts[0], editedText);
  assert.equal(await page.locator('#title').innerText(), originalTitle);
  assert.equal(await editor.inputValue(), editedText);
  await card.screenshot({ path: path.join(output, 'edited-translation.png') });
  checks.push('source editing submits only on request and leaves the original webpage unchanged');
  await editor.fill('example'); await editor.press('Control+Enter');
  await card.locator('.meanings').waitFor();
  assert.equal(await card.getAttribute('data-mode'), 'dictionary');
  assert.equal((await card.boundingBox()).width, 360);
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.at(-1).q), 'example');
  const callsBeforeInvalid = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await editor.fill(''); await card.getByRole('button', { name: labels.translate, exact: true }).click();
  await card.getByText(labels.enterTextToLookUpOrTranslate).waitFor();
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), callsBeforeInvalid);
  await editor.fill('edited sentence\nwith a new line'); await editor.press('Control+Enter');
  await card.locator('.selection-translation').waitFor();
  assert.equal(translationCalls.at(-1).texts[0], 'edited sentence\nwith a new line');
  checks.push('Ctrl+Enter reclassifies edited text, preserves newlines and rejects an empty draft');
  await page.keyboard.press('Escape');
  const started = context.waitForEvent('request', { predicate: request => request.url() === `${origin}/translate` });
  await open('#slowTranslation'); await started;
  await page.locator('#second').click(); await open('#second'); await card.locator('.meanings').waitFor();
  await page.waitForTimeout(550);
  assert.equal(await card.locator('.word').inputValue(), 'running');
  assert.equal(await card.locator('.selection-translation').count(), 0);
  checks.push('late text translations cannot replace a newer word result');
  await page.keyboard.press('Escape'); await open(); await card.locator('.meanings').waitFor();
  await worker.evaluate(() => { globalThis.dictionaryBadAudio = true; });
  await card.locator('.speak').first().click();
  await card.getByText(labels.theDictionaryReturnedNoUsablePronunciationAudioTry).waitFor();
  await worker.evaluate(() => { globalThis.dictionaryBadAudio = false; });
  checks.push('invalid audio response is reported');
  await page.keyboard.press('Escape');
  await settings.locator('#selectionTriggerStyle').selectOption('underline');
  await settings.locator('#selectionTriggerAutoHideSeconds').fill('1');
  await settings.locator('#selectionDictionary').selectOption('bing');
  await settings.locator('#save').click();
  await settings.waitForFunction(async () => {
    const selection = (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).data.selectionTranslation;
    return selection.style === 'underline' && selection.triggerAutoHideSeconds === 1;
  });
  await page.locator('#multiline').scrollIntoViewIfNeeded();
  await select('#multiline');
  assert.ok(await page.locator(`${selector} .trigger-line`).count() >= 2);
  await page.locator(`${selector} .trigger-line`).first().waitFor({ state: 'detached', timeout: 3000 });
  assert.equal(await page.evaluate(() => window.getSelection().toString()), 'take off and explore a wider world');
  await select('#multiline');
  assert.equal(await page.locator('#multiline').innerHTML(), 'take off and explore a wider world');
  await page.screenshot({ path: path.join(output, 'underline-trigger.png') });
  await page.locator(`${selector} .trigger-line`).first().click(); await card.locator('.selection-translation').waitFor();
  await page.waitForTimeout(1100);
  assert.equal(await card.isVisible(), true);
  assert.equal(await card.locator('.translation-service').innerText(), '本地测试翻译');
  checks.push('live settings changes and multiline selection translation');
  await settings.locator('#selectionTriggerAutoHideSeconds').fill('0');
  await settings.locator('#save').click();
  await settings.waitForFunction(async () => (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).data.selectionTranslation.triggerAutoHideSeconds === 0);
  assert.equal(await card.isVisible(), true);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 650 });
  await select('#first');
  await page.waitForTimeout(2100);
  const line = page.locator(`${selector} .trigger-line`).first();
  assert.equal(await line.isVisible(), true);
  checks.push('zero keeps the shortcut visible beyond the default timeout');
  await line.click(); await card.locator('.meanings').waitFor();
  assert.equal(await card.locator('select').inputValue(), 'bing');
  const bounds = await card.boundingBox(); assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await card.screenshot({ path: path.join(output, 'narrow-card.png') });
  checks.push('narrow viewport positioning');
  await page.keyboard.press('Escape');
  const beforeMismatch = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await open('#chinese');
  await card.locator('.selection-translation').waitFor();
  assert.deepEqual(translationCalls.at(-1), { texts: ['齉'], source: 'en', target: 'zh-CN' });
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), beforeMismatch);
  checks.push('explicit English source bypasses Chinese lookup and preserves the configured translation pair');
  async function setSourceLanguage(sourceLang) {
    await settings.evaluate(async source => {
      const { data } = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      const saved = await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { ...data, sourceLang: source } });
      if (!saved.ok) throw new Error(saved.error);
    }, sourceLang);
    await card.waitFor({ state: 'hidden' });
  }
  await setSourceLanguage('auto');
  const translationsBeforeChinese = translationCalls.length;
  await page.locator('#chinese').scrollIntoViewIfNeeded(); await select('#chinese');
  const callsBeforeChinese = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await page.waitForTimeout(80);
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), callsBeforeChinese);
  assert.equal(await page.locator(`${selector} .trigger-line`).first().getAttribute('title'), labels.lookUp);
  await page.locator(`${selector} .trigger-line`).first().click(); await card.locator('.meanings').waitFor();
  assert.ok((await card.locator('.phonetics').innerText()).includes(labels.pinyin + ' nàng'));
  assert.match(await card.locator('.meanings').innerText(), /鼻子不通气/);
  assert.equal(await card.locator('select').inputValue(), 'youdao');
  assert.equal(await card.locator('option[value="bing"]').isDisabled(), true);
  const chineseCall = await worker.evaluate(() => globalThis.dictionaryCalls.at(-1));
  assert.equal(chineseCall.provider, 'youdao');
  assert.equal(chineseCall.language, 'zh');
  assert.ok(JSON.parse(chineseCall.dictionaries).dicts[0].includes('newhh'));
  assert.equal(translationCalls.length, translationsBeforeChinese);
  assert.equal(await card.locator('.body').evaluate(element => element.scrollWidth > element.clientWidth), false);
  await card.screenshot({ path: path.join(output, 'chinese-card.png') });
  checks.push('click-only Chinese lookup displays tone-marked pinyin and Chinese definitions with Bing as the default');
  await page.keyboard.press('Escape');
  await page.locator('#polyphonic').scrollIntoViewIfNeeded(); await open('#polyphonic'); await card.locator('.meanings').waitFor();
  assert.match(await card.locator('.phonetics').innerText(), /chóng/);
  assert.match(await card.locator('.phonetics').innerText(), /zhòng/);
  assert.equal(await card.locator('.meaning-pronunciation').count(), 2);
  assert.match(await card.locator('.meanings li').first().innerText(), /chóng.*重叠/s);
  await card.screenshot({ path: path.join(output, 'chinese-polyphonic-card.png') });
  checks.push('polyphonic readings remain associated with their definitions in a narrow viewport');
  await page.keyboard.press('Escape');
  await page.locator('#chinesePinyin').scrollIntoViewIfNeeded(); await open('#chinesePinyin'); await card.locator('.phonetics').waitFor();
  assert.ok((await card.locator('.phonetics').innerText()).includes(labels.pinyin + ' nǐ hǎo'));
  assert.equal(translationCalls.length, translationsBeforeChinese);
  checks.push('Chinese pinyin remains visible even without dictionary meanings');
  await page.keyboard.press('Escape');
  await page.locator('#chineseMissing').scrollIntoViewIfNeeded(); await open('#chineseMissing'); await card.locator('.selection-translation').waitFor();
  assert.equal(translationCalls.at(-1).texts[0], '龘');
  await page.keyboard.press('Escape');
  const dictionaryCallsBeforeSentence = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  await page.locator('#chineseSentence').scrollIntoViewIfNeeded(); await open('#chineseSentence'); await card.locator('.selection-translation').waitFor();
  assert.equal(translationCalls.at(-1).texts[0], '这是一句需要直接翻译的中文。');
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), dictionaryCallsBeforeSentence);
  checks.push('unlisted Han selections fall back to translation while Chinese sentences bypass dictionaries');
  await page.keyboard.press('Escape');
  await page.locator('#first').scrollIntoViewIfNeeded(); await open(); await card.locator('.meanings').waitFor();
  assert.equal(await card.locator('select').inputValue(), 'bing');
  assert.equal(await card.locator('option[value="bing"]').isDisabled(), false);
  checks.push('Chinese lookup preserves the default dictionary for the next alphabetic word');
  await setSourceLanguage('en');
  await open('#editable'); await card.locator('.selection-translation').waitFor();
  assert.equal(translationCalls.at(-1).texts[0], 'private note');
  assert.equal(await card.getByRole('button', { name: labels.replaceSelection }).isVisible(), true);
  await page.keyboard.press('Escape');
  await settings.locator('label:has(#selectionTranslationEnabled)').click(); await settings.locator('#save').click();
  await settings.waitForFunction(async () => !(await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).data.selectionTranslation.enabled);
  await page.locator('#first').dblclick({ position: { x: 25, y: 14 } }); await page.waitForTimeout(80);
  assert.equal(await page.locator(`${selector} .trigger-line`).count(), 0);
  checks.push('editable text translates only after activation; disabled feature remains inactive');
  await settings.locator('label:has(#selectionTranslationEnabled)').click(); await settings.locator('#save').click();
  await settings.waitForFunction(async () => (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).data.selectionTranslation.enabled);
  await page.setViewportSize({ width: 1100, height: 800 }); await page.goto(`${origin}/fields`);
  await page.locator(selector).waitFor({ state: 'attached' });
  const replace = card.getByRole('button', { name: labels.replaceSelection, exact: true });
  async function selectField(field, start, end, surface = page) {
    await field.scrollIntoViewIfNeeded();
    await surface.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await field.evaluate((element, [start, end]) => {
      element.focus();
      // Undo can leave this exact range selected. Move the caret first so the
      // next selection emits the native events a user selection would produce.
      element.setSelectionRange(start, start); element.setSelectionRange(start, end);
    }, [start, end]);
    await surface.locator(`${selector} .trigger-dot`).waitFor();
  }
  async function translateField(field, start, end) {
    await selectField(field, start, end);
    await page.locator(`${selector} .trigger-dot`).click(); await card.locator('.selection-translation').waitFor();
  }
  const description = page.locator('#description');
  const callsBeforeField = translationCalls.length;
  await selectField(description, 7, 22);
  assert.equal(translationCalls.length, callsBeforeField);
  assert.equal(await page.locator(`${selector} .trigger-dot`).getAttribute('title'), labels.translate);
  await page.locator(`${selector} .trigger-dot`).click(); await card.locator('.selection-translation').waitFor();
  assert.deepEqual(translationCalls.at(-1).texts, ['selected phrase']);
  assert.equal(await description.inputValue(), 'before selected phrase after');
  await replace.click();
  assert.equal(await description.inputValue(), 'before 译文：selected phrase after');
  assert.equal(await page.evaluate(() => window.savedDraft), 'before 译文：selected phrase after');
  assert.equal(await page.evaluate(() => window.fieldInputCount), 1);
  assert.equal(await page.evaluate(() => new FormData(document.getElementById('draftForm')).get('description')), 'before 译文：selected phrase after');
  await description.press('ControlOrMeta+z');
  assert.equal(await description.inputValue(), 'before selected phrase after');
  checks.push('input selection, explicit partial replacement, controlled-field notification, saved form data and native undo');
  await page.keyboard.press('Escape');
  await translateField(description, 7, 22);
  await description.evaluate(element => { element.value += ' new draft'; });
  await replace.click();
  await card.getByText(labels.theSourceTextHasChangedSelectItAgain).waitFor();
  assert.equal(await description.inputValue(), 'before selected phrase after new draft');
  assert.equal(await replace.isDisabled(), true);
  checks.push('programmatic draft changes prevent stale replacement');
  await page.keyboard.press('Escape');
  await translateField(page.locator('#draft'), 7, 22); await replace.click();
  assert.equal(await page.locator('#draft').inputValue(), 'before\n译文：selected phrase\nafter');
  await page.locator('#draft').press('ControlOrMeta+z');
  assert.equal(await page.locator('#draft').inputValue(), 'before\nselected phrase\nafter');
  checks.push('textarea partial replacement retains surrounding line breaks and native undo');
  await page.keyboard.press('Escape');
  await translateField(page.locator('#readonly'), 0, 16);
  assert.equal(await replace.isVisible(), false);
  await page.keyboard.press('Escape');
  await page.locator('#password').focus(); await page.locator('#password').press('Control+a');
  await page.waitForTimeout(100);
  assert.equal(await page.locator(`${selector} .trigger-dot,${selector} .trigger-line`).count(), 0);
  await assertIdleOverlay();
  checks.push('read-only lookup and password-field exclusion');
  await page.locator('#password').blur(); await open('#rich strong'); await card.locator('.selection-translation').waitFor();
  await replace.click();
  // Native contenteditable edits may normalize strong/b and boundary spaces.
  assert.equal((await page.locator('#rich').innerText()).replaceAll('\u00a0', ' '), 'before 译文：selected phrase after');
  assert.equal(await page.locator('#rich b,#rich strong').innerText(), '译文：selected phrase');
  await page.locator('#rich').press('ControlOrMeta+z');
  assert.equal(await page.locator('#rich').innerText(), 'before selected phrase after');
  assert.equal(await page.locator('#rich').innerHTML(), '<span>before </span><strong>selected phrase</strong><span> after</span>');
  checks.push('contenteditable replacement preserves surrounding text, inline format and native undo restores the original markup');
  await page.keyboard.press('Escape');
  const frame = page.frameLocator('iframe'); const frameField = frame.getByRole('textbox', { name: 'Frame draft' });
  await frameField.evaluate(element => { element.focus(); element.setSelectionRange(7, 28); });
  await frame.locator(`${selector} .trigger-dot`).waitFor();
  await frame.locator(`${selector} .trigger-dot`).click();
  await frame.locator('.selection-translation').waitFor();
  assert.deepEqual(translationCalls.at(-1).texts, ['frame selected phrase']);
  await frame.getByRole('button', { name: labels.replaceSelection, exact: true }).click();
  assert.equal(await frameField.inputValue(), 'before 译文：frame selected phrase after');
  checks.push('dormant frame activates from a native input selection and replaces only that selection');
  await page.setViewportSize({ width: 390, height: 650 });
  await translateField(description, 7, 22);
  const fieldBounds = await card.boundingBox(); assert.ok(fieldBounds.x >= 0 && fieldBounds.x + fieldBounds.width <= 390);
  await card.screenshot({ path: path.join(output, 'field-translation.png') });
  checks.push('narrow input translation and replacement layout');

  const pdf = await PDFDocument.create();
  const pdfPage = pdf.addPage([500, 600]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, line] of ['example', 'Read the selected', 'phrase in context.'].entries()) {
    pdfPage.drawText(line, { x: 40, y: 540 - index * 26, size: 16, font });
  }
  const pdfFile = { name: 'selection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.goto(`chrome-extension://${extensionId}/pdf.html?translate=0`);
  await page.locator('#fileInput').setInputFiles(pdfFile);
  const lookupCount = await worker.evaluate(() => globalThis.dictionaryCalls.length);
  const pdfCalls = translationCalls.length;
  const pdfWord = page.locator('.original-text-layer span').filter({ hasText: /^example$/ });
  await pdfWord.dblclick();
  const pdfTrigger = page.locator(`${selector} .trigger-dot,${selector} .trigger-line`).first();
  await pdfTrigger.waitFor();
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), lookupCount);
  await pdfTrigger.click();
  await card.locator('.meanings').waitFor();
  assert.equal(await card.locator('.word').inputValue(), 'example');
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.at(-1).provider), 'bing');
  assert.equal(await card.locator('.favorite-word').isVisible(), true);
  assert.equal(translationCalls.length, pdfCalls);
  await card.locator('.close').click();
  await page.locator('#targetLang').selectOption('fr');
  async function openPdfPhrase() {
    const layer = page.locator('.original-text-layer');
    await layer.click({ position: { x: 5, y: 5 } });
    await layer.evaluate(element => {
      const spans = [...element.querySelectorAll('span')];
      const start = spans.find(span => span.textContent === 'Read the selected').firstChild;
      const end = spans.find(span => span.textContent === 'phrase in context.').firstChild;
      window.getSelection().setBaseAndExtent(start, 5, end, 6);
    });
    await pdfTrigger.click();
  }
  await openPdfPhrase();
  await card.locator('.selection-translation').waitFor();
  assert.equal(await card.locator('.selection-translation').innerText(), 'l’expression sélectionnée');
  assert.deepEqual(translationCalls.slice(pdfCalls), [{ texts: ['the selected phrase'], source: 'en', target: 'fr' }]);
  assert.equal(await page.locator('.translation-block').count(), 0);
  await card.locator('.favorite-word').click();
  await card.locator('.favorite-word[aria-pressed="true"]').waitFor();
  const savedPhrase = await settings.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: 'VOCABULARY_GET', term: 'the selected phrase' })).data);
  assert.equal(savedPhrase.translation, 'l’expression sélectionnée');
  await page.screenshot({ path: path.join(output, 'pdf-selection.png') });
  checks.push('native PDF word lookup and cross-line phrase translation use only selected text and reader languages');

  await setLookupMode('dictionary-first');
  await card.waitFor({ state: 'hidden' });
  await openPdfPhrase();
  await card.locator('.selection-translation').waitFor();
  assert.deepEqual(translationCalls.at(-1), { texts: ['the selected phrase'], source: 'en', target: 'fr' });
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), lookupCount + 1);
  await page.locator('#targetLang').selectOption('zh-CN');
  await openPdfPhrase();
  await card.locator('.meanings').waitFor();
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.at(-1).q), 'the selected phrase');
  assert.equal(translationCalls.length, pdfCalls + 2);
  await setLookupMode('translation-first');
  await card.waitFor({ state: 'hidden' });
  await page.locator('#targetLang').selectOption('fr');
  await pdfWord.dblclick();
  await pdfTrigger.click();
  await card.locator('.selection-translation').waitFor();
  assert.deepEqual(translationCalls.at(-1), { texts: ['example'], source: 'en', target: 'fr' });
  assert.equal(await worker.evaluate(() => globalThis.dictionaryCalls.length), lookupCount + 2);
  checks.push('PDF selections follow live lookup mode changes and save phrase translations to vocabulary');

  assert.ok(await worker.evaluate(() => globalThis.dictionaryCalls.every(call => call.credentials === 'omit')));
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, ...identity, checks, errors }, null, 2));
  console.log(JSON.stringify({ passed: true, checks: checks.length, output }));
} catch (error) {
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: false, checks, errors, error: String(error) }, null, 2));
  console.log(JSON.stringify({ checks, errors }));
  for (const [index, page] of (context?.pages() ?? []).entries()) {
    await page.screenshot({ path: path.join(output, `failure-${index}.png`) }).catch(() => undefined);
    if (page.url().startsWith(origin)) console.log(JSON.stringify(await page.evaluate(() => {
      const host = document.getElementById('wupage-selection-tools'); const selection = window.getSelection();
      const trigger = host?.shadowRoot?.querySelector('.trigger-dot,.trigger-line');
      return { url: location.href, selection: selection?.toString(), active: document.activeElement?.outerHTML?.slice(0, 200),
        host: !!host, trigger: trigger?.outerHTML, triggerStyle: trigger ? { width: getComputedStyle(trigger).width, height: getComputedStyle(trigger).height, display: getComputedStyle(trigger).display } : null,
        rects: selection?.rangeCount ? Array.from(selection.getRangeAt(0).getClientRects()).map(rect => rect.toJSON()) : [], errors: [] };
    })));
  }
  throw error;
} finally {
  await context?.close();
  await new Promise(resolve => server.close(resolve));
}
