// Real keyboard events, saved in-page configuration and a local translation service.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const moduleName = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(path.isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName);
const isEdge = /msedge/i.test(process.env.CHROME_TEST_BROWSER || process.env.PDF_TEST_BROWSER || '');
const output = path.join(root, '.npm-cache/shortcuts', isEdge ? 'edge' : '');
await fs.mkdir(output, { recursive: true });
const calls = [], errors = [], checks = [];
const server = createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/translate') {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const data = JSON.parse(raw); calls.push(data);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ translations: data.texts.map(text =>
      `译文：${text.replace(/(⟪WUPAGESEGMENT\d+⟫\n)/gu, '$1译文：')}`) }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shortcut reading test</title><style>body{margin:60px;font:20px/1.8 system-ui;color:#243a35}main{max-width:800px}textarea{display:block}</style></head><body><main><h1>A quiet place to read</h1><p id="selection">A selected sentence for translation.</p><p id="paragraph">Another paragraph to read and translate.</p><textarea aria-label="Private draft">Private draft</textarea></main></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let context;
try {
  const chromeBrowser = process.env.CHROME_TEST_BROWSER;
  const executablePath = chromeBrowser || process.env.PDF_TEST_BROWSER;
  const channel = !executablePath || /ms-playwright/i.test(executablePath) ? 'Chromium' : isEdge ? 'Edge' : 'Chrome';
  const profile = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'WuPage', 'Automation', channel) : '';
  // Chromium caches extension workers by ID on a reused profile. The path of
  // this keyless test copy determines the ID. Change it with the worker bundle.
  const dist = path.join(root, 'dist');
  const revision = createHash('sha256').update(await fs.readFile(path.join(dist, 'background.js'))).digest('hex').slice(0, 16);
  const build = path.join(output, 'extension-' + revision);
  await fs.cp(dist, build, { recursive: true });
  const manifest = JSON.parse(await fs.readFile(path.join(build, 'manifest.json'), 'utf8'));
  delete manifest.key;
  await fs.writeFile(path.join(build, 'manifest.json'), JSON.stringify(manifest));
  context = await chromium.launchPersistentContext(profile, {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    headless: true, locale: 'zh-CN', ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--lang=zh-CN', `--disable-extensions-except=${build}`,
      chromeBrowser ? '--enable-unsafe-extension-debugging' : `--load-extension=${build}`],
    viewport: { width: 1200, height: 1000 }
  });
  if (chromeBrowser) {
    const session = await context.browser().newBrowserCDPSession();
    const { extensions } = await session.send('Extensions.getExtensions');
    if (!extensions.some(item => item.enabled && item.path && path.relative(build, item.path) === '')) {
      await session.send('Extensions.loadUnpacked', { path: build });
    }
    await session.detach();
  }
  const isExtension = worker => worker.url().startsWith('chrome-extension://') && worker.url().endsWith('/background.js');
  const worker = context.serviceWorkers().find(isExtension) || await context.waitForEvent('serviceworker', { predicate: isExtension, timeout: 15000 });
  const extensionId = new URL(worker.url()).host;
  await worker.evaluate(async () => {
    if (chrome.runtime.getManifest().key || !chrome.runtime.getManifest().name.includes('WuPage')) throw new Error('Expected isolated WuPage test extension');
    await chrome.storage.local.remove('wupage.settings');
    await chrome.storage.local.set({ 'wupage.interface-language': 'zh-CN' });
  });
  const options = await context.newPage();
  options.on('pageerror', error => errors.push(error.message));
  const optionsURL = `chrome-extension://${extensionId}/options.html#shortcutSettings`;
  await options.goto(optionsURL);
  await options.locator('#shortcut-toggle-page-translation:enabled').waitFor();
  await options.evaluate(async baseURL => {
    const { data: settings } = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    if (settings.shortcutEnabled['hover-translation'] !== false) throw new Error('Expected a fresh background with hover translation off');
    settings.providers.push({ type: 'http-template', id: 'shortcut-test', label: 'Shortcut test', method: 'POST',
      url: `${baseURL}/translate`, headers: { 'Content-Type': 'application/json' }, bodyTemplate: '{"texts":{{json texts}}}', responsePath: 'translations' });
    settings.activeProviderId = 'shortcut-test'; settings.floatingBallEnabled = false;
    settings.cacheEnabled = false; settings.selectionTranslation.enabled = true;
    settings.selectionTranslation.queryMode = 'translation-first';
    settings.translationDisplayMode = 'bilingual'; settings.sourceLang = 'en'; settings.targetLang = 'zh-CN';
    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings });
  }, origin);
  await options.reload();
  const field = options.locator('#shortcut-toggle-page-translation');
  await options.locator('#shortcut-toggle-page-translation:enabled').waitFor();
  assert.equal(await options.locator('#shortcutBindings input').count(), 4);
  assert.equal(await options.getByRole('switch').count(), 11);
  assert.equal(await options.locator('#manageShortcuts').count(), 0);
  const record = async combination => { await field.focus(); await field.press(combination); };
  const saveSettings = async () => {
    await options.locator('#save').click();
    await options.locator('#status').filter({ hasText: '已保存' }).waitFor();
    return options.evaluate(async () => {
      const { data } = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      return { shortcuts: data.shortcuts, enabled: data.shortcutEnabled, local: data.localShortcuts };
    });
  };
  const save = async (binding, enabled = Boolean(binding)) => {
    const saved = await saveSettings();
    assert.equal(saved.shortcuts['toggle-page-translation'], binding);
    assert.equal(saved.enabled['toggle-page-translation'], enabled);
  };
  await field.focus(); await field.press('Tab');
  const special = options.locator('#shortcut-toggle-page-translation + .shortcut-special-keys');
  assert.equal(await special.evaluate(element => document.activeElement === element), true);
  await special.press('Enter'); await field.press('Delete');
  assert.equal(await field.inputValue(), 'Delete');
  await record('Alt+Shift+J');
  assert.equal(await field.inputValue(), 'Alt＋Shift＋J');
  await record('Alt+Shift+Q');
  assert.match(await options.locator('#shortcut-error-toggle-page-translation').textContent(), /已用于/);
  await field.press('Escape');
  assert.equal(await field.inputValue(), 'Alt＋Shift＋J');
  await save('Alt+Shift+J');
  await options.reload(); await options.locator('#shortcut-toggle-page-translation:enabled').waitFor();
  assert.equal(await field.inputValue(), 'Alt＋Shift＋J');
  checks.push('in-page recording, keyboard access to special keys, conflict, cancellation, persistence and no navigation');
  assert.ok((await options.locator('#shortcutSettings').boundingBox()).height < 800, 'compact desktop shortcut panel');
  await options.screenshot({ path: path.join(output, 'settings-desktop.png'), fullPage: true });
  await options.setViewportSize({ width: 390, height: 844 });
  assert.equal(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await options.screenshot({ path: path.join(output, 'settings-mobile.png'), fullPage: true });
  checks.push('responsive recorder and save controls');
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/article`);
  await page.waitForSelector('#wupage-selection-tools', { state: 'attached' });
  const press = async combination => { await page.bringToFront(); await page.keyboard.press(combination); };
  const translationCount = () => page.locator('.wupage-translation').count();
  await press('Alt+Shift+Y'); await page.waitForTimeout(150); assert.equal(await translationCount(), 0);
  await press('Alt+Shift+J'); await page.locator('.wupage-translation').filter({ hasText: '译文：' }).first().waitFor();
  const translated = calls.length;
  await press('Alt+Shift+M');
  await page.waitForFunction(() => document.querySelector('.wupage-translation')?.getAttribute('data-wupage-display-mode') === 'emphasis');
  assert.equal(calls.length, translated);
  await press('Alt+Shift+J'); await page.waitForFunction(() => document.querySelectorAll('.wupage-translation').length === 0);
  checks.push('actual custom keystroke, old key disabled, page toggle and display reuse');
  await options.bringToFront();
  const pageSwitch = options.locator('[data-shortcut-toggle="toggle-page-translation"]');
  await pageSwitch.click(); await save('Alt+Shift+J', false);
  assert.equal(await field.inputValue(), 'Alt＋Shift＋J');
  await options.reload(); await options.locator('#shortcut-toggle-page-translation:enabled').waitFor();
  assert.equal(await pageSwitch.getAttribute('aria-checked'), 'false');
  assert.equal(await field.inputValue(), 'Alt＋Shift＋J');
  await press('Alt+Shift+J'); await page.waitForTimeout(150); assert.equal(await translationCount(), 0);
  await press('Alt+Shift+L'); await page.waitForFunction(() => document.documentElement.classList.contains('wupage-paragraph-mode'));
  await press('Alt+Shift+L'); await page.waitForFunction(() => !document.documentElement.classList.contains('wupage-paragraph-mode'));
  await options.bringToFront(); await pageSwitch.click(); await save('Alt+Shift+J', true);
  await press('Alt+Shift+J'); await page.locator('.wupage-translation').first().waitFor();
  await press('Alt+Shift+J'); await page.waitForFunction(() => document.querySelectorAll('.wupage-translation').length === 0);
  checks.push('independent on/off switch retains the key across reloads and does not disable other actions');
  await options.bringToFront(); await record(';'); await save('Semicolon');
  await press('Alt+Shift+J'); await page.waitForTimeout(150); assert.equal(await translationCount(), 0);
  await press(';'); await page.locator('.wupage-translation').first().waitFor();
  await press(';'); await page.waitForFunction(() => document.querySelectorAll('.wupage-translation').length === 0);
  await options.bringToFront();
  await record('Delete');
  assert.equal(await pageSwitch.isDisabled(), true);
  assert.equal(await pageSwitch.getAttribute('aria-checked'), 'false');
  assert.equal(await field.inputValue(), '');
  await save('');
  await options.reload(); await options.locator('#shortcut-toggle-page-translation:enabled').waitFor();
  assert.equal(await pageSwitch.isDisabled(), true);
  assert.equal(await field.inputValue(), '');
  await press(';'); await page.waitForTimeout(150); assert.equal(await translationCount(), 0);
  await options.bringToFront(); await options.locator('#restorePageDefaults').click(); await save('Alt+Shift+Y');
  await press('Alt+Shift+Y'); await page.locator('.wupage-translation').first().waitFor();
  await press('Alt+Shift+Y'); await page.waitForFunction(() => document.querySelectorAll('.wupage-translation').length === 0);
  checks.push('live rebinding to a single punctuation key, empty bindings stay disabled across reloads, explicit default restoration without reloading the reading page');
  await press('Alt+Shift+L'); await page.waitForFunction(() => document.documentElement.classList.contains('wupage-paragraph-mode'));
  await press('Alt+Shift+L'); await page.waitForFunction(() => !document.documentElement.classList.contains('wupage-paragraph-mode'));
  await page.locator('#selection').evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await press('Alt+Shift+Q'); await page.locator('.wupage-translation').first().waitFor();
  await page.waitForFunction(() => document.querySelector('.wupage-translation')?.textContent.includes('译文'));
  assert.match(await page.locator('.wupage-translation').first().textContent(), /译文/);
  assert.equal(await page.locator('.wupage-translation').first().getAttribute('data-wupage-translation-target'), await page.locator('#selection').getAttribute('data-wupage-target-id'));
  assert.equal(await page.locator('#paragraph').getAttribute('data-wupage-target-id'), null);
  assert.equal(await page.locator('#wupage-selection-tools .card').isVisible(), false);
  const paragraphRequests = calls.length;
  await press('Alt+Shift+Q'); await page.waitForFunction(() => !document.querySelector('.wupage-translation'));
  assert.equal(calls.length, paragraphRequests);
  await page.locator('#selection').evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new PointerEvent('pointerup', { button: 0, bubbles: true }));
  });
  await page.locator('#wupage-selection-tools .trigger-dot, #wupage-selection-tools .trigger-line').first().click();
  await page.locator('#wupage-selection-tools .selection-translation').waitFor();
  const selectionRequests = calls.length;
  await press('Alt+Shift+Q'); assert.equal(calls.length, selectionRequests);
  await page.keyboard.press('Escape'); await page.locator('#wupage-selection-tools .card').waitFor({ state: 'hidden' });
  checks.push('keyboard paragraph mode, inline paragraph translation and restoration, selection card Escape');
  await page.getByRole('textbox', { name: 'Private draft', exact: true }).focus();
  await page.keyboard.press('Alt+Shift+Y'); await page.keyboard.press('Alt+Shift+Q');
  await page.waitForTimeout(150); assert.equal(await translationCount(), 0); assert.equal(calls.length, selectionRequests);
  await page.evaluate(() => { document.activeElement.blur(); window.getSelection().removeAllRanges(); });
  await page.mouse.move(0, 0);
  await press('Alt+Shift+Q'); await page.locator('#wupage-shortcut-notice p').filter({ hasText: '正文段落' }).waitFor();
  assert.equal(calls.length, selectionRequests);
  checks.push('typing protection and visible selection guidance');
  await page.screenshot({ path: path.join(output, 'page-feedback.png'), fullPage: true });
  const hoverSwitch = name => options.locator(`[data-shortcut-toggle="hover-${name}"]`);
  const hoverMaster = options.getByRole('switch', { name: '鼠标悬停翻译', exact: true });
  const toggleHover = () => options.locator('.hover-shortcut-master .setting-toggle-control').click();
  const hoverField = name => options.locator(`#shortcut-local-hover-${name}`);
  const saveHover = async (paragraph, word, enabled = true) => {
    assert.equal(await hoverMaster.isChecked(), enabled, 'master before saving');
    const saved = await saveSettings();
    assert.equal(saved.enabled['hover-translation'], enabled, 'saved master');
    assert.equal(await hoverMaster.isChecked(), enabled, 'rendered master after saving');
    for (const [name, key] of Object.entries({ 'hover-paragraph': paragraph, 'hover-word': word })) {
      assert.equal(saved.enabled[name], true, name);
      assert.equal(saved.local[name], key, name);
    }
  };
  const pointAtWord = async () => {
    await page.bringToFront();
    const { x, y } = await page.locator('#paragraph').evaluate(p => {
      const range = document.createRange();
      range.setStart(p.firstChild, 8); range.setEnd(p.firstChild, 17);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(x, y);
  };
  await pointAtWord(); await press('Control'); await press('Alt');
  await page.waitForTimeout(120); assert.equal(calls.length, selectionRequests);
  await options.bringToFront();
  assert.equal(await hoverMaster.isChecked(), false);
  for (const name of ['paragraph', 'word']) {
    assert.equal(await hoverSwitch(name).getAttribute('aria-checked'), 'false');
    assert.equal(await hoverSwitch(name).isDisabled(), true);
  }
  await toggleHover();
  assert.equal(await hoverMaster.isChecked(), true);
  await saveHover('Ctrl', 'Alt');
  await pointAtWord();
  await press('Control+c');
  await page.keyboard.down('Control'); await page.mouse.click(75, 90); await page.keyboard.up('Control');
  await pointAtWord();
  await page.keyboard.down('Control'); await page.mouse.wheel(0, 1); await page.keyboard.up('Control');
  await page.keyboard.down('Alt'); await page.waitForTimeout(350); await page.keyboard.up('Alt');
  const draft = page.getByRole('textbox', { name: 'Private draft', exact: true });
  await draft.focus(); await press('Control'); await press('Alt');
  await draft.blur();
  await page.waitForTimeout(120); assert.equal(calls.length, selectionRequests);
  await page.locator('#selection').evaluate(element => window.getSelection().selectAllChildren(element));
  await pointAtWord(); await press('Alt');
  const card = page.locator('#wupage-selection-tools .card');
  await card.locator('.selection-translation').waitFor();
  assert.equal(await card.locator('.word').inputValue(), 'paragraph');
  assert.equal(await page.evaluate(() => getSelection().toString()), 'A selected sentence for translation.');
  await press('Escape'); await card.waitFor({ state: 'hidden' });
  await press('Control'); await page.locator('.wupage-translation').filter({ hasText: '译文' }).waitFor();
  assert.equal(await page.locator('#selection').getAttribute('data-wupage-target-id'), null);
  await press('Control'); await page.waitForFunction(() => !document.querySelector('.wupage-translation'));
  await page.evaluate(() => getSelection().removeAllRanges());
  await options.bringToFront();
  await hoverField('paragraph').press('Shift');
  await hoverField('word').press('Control+Shift+k');
  await saveHover('Shift', 'Ctrl+Shift+K');
  await options.reload(); await hoverField('word').waitFor();
  await options.locator('#shortcut-local-hover-word:enabled').waitFor();
  assert.equal(await hoverField('paragraph').inputValue(), 'Shift');
  assert.equal(await hoverField('word').inputValue(), 'Ctrl＋Shift＋K');
  const beforeRemap = calls.length;
  await toggleHover();
  await saveHover('Shift', 'Ctrl+Shift+K', false);
  await options.reload(); await options.locator('#hoverTranslationEnabled:enabled').waitFor({ state: 'attached' });
  assert.equal(await hoverMaster.isChecked(), false);
  assert.equal(await hoverSwitch('word').isDisabled(), true);
  await pointAtWord(); await press('Shift'); await press('Control+Shift+k');
  await page.waitForTimeout(150);
  assert.equal(calls.length, beforeRemap);
  assert.equal(await card.isVisible(), false);
  assert.equal(await translationCount(), 0);
  await options.bringToFront();
  await toggleHover();
  await saveHover('Shift', 'Ctrl+Shift+K');
  checks.push('hover master switch pauses both remapped shortcuts across reloads without losing their settings');
  await pointAtWord(); await press('Control'); await press('Alt');
  await page.waitForTimeout(120); assert.equal(calls.length, beforeRemap);
  await press('Control+Shift+k'); await card.locator('.selection-translation').waitFor();
  await press('Escape'); await card.waitFor({ state: 'hidden' });
  await press('Shift'); await page.locator('.wupage-translation').filter({ hasText: '译文' }).waitFor();
  await press('Shift'); await page.waitForFunction(() => !document.querySelector('.wupage-translation'));
  checks.push('hover taps, selection preservation, click/zoom/long press/typing guards and live modifier/chord remapping');
  await options.bringToFront(); await record('Control+c');
  assert.equal(await field.inputValue(), 'Ctrl＋C');
  assert.equal(await field.getAttribute('aria-invalid'), null);
  const warning = options.locator('#shortcut-error-toggle-page-translation');
  assert.match(await warning.textContent(), /可能与浏览器或编辑快捷键冲突/);
  await save('Ctrl+C'); await options.reload();
  await options.locator('#shortcut-toggle-page-translation:enabled').waitFor();
  assert.equal(await field.inputValue(), 'Ctrl＋C');
  assert.match(await warning.textContent(), /可能与浏览器或编辑快捷键冲突/);
  await options.setViewportSize({ width: 1200, height: 1000 });
  await options.screenshot({ path: path.join(output, 'settings-warning.png'), fullPage: true });
  await press('Control+c'); await page.locator('.wupage-translation').filter({ hasText: '译文：' }).first().waitFor();
  await press('Control+c'); await page.waitForFunction(() => document.querySelectorAll('.wupage-translation').length === 0);
  checks.push('advisory warning does not block recording, saving, reloading or actual shortcut execution');
  const popup = await context.newPage(); popup.on('pageerror', error => errors.push(error.message));
  const readingTab = await options.evaluate(async url => (await chrome.tabs.query({ url }))[0], page.url());
  await popup.addInitScript(tab => { chrome.tabs.query = async () => [tab]; }, readingTab);
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#translationDisplayMode:enabled').waitFor();
  await popup.locator('#sourceLang').selectOption('auto');
  await popup.waitForFunction(async () => (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).data.sourceLang === 'auto');
  for (const width of [264, 320]) {
    await popup.setViewportSize({ width, height: 700 });
    assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const row = await popup.evaluate(() => {
      const target = document.querySelector('#targetLang').getBoundingClientRect();
      const auto = document.querySelector('#autoTranslation').getBoundingClientRect();
      return { targetRight: target.right, autoLeft: auto.left, centerDifference: Math.abs(target.y + target.height / 2 - auto.y - auto.height / 2) };
    });
    assert.ok(row.autoLeft > row.targetRight && row.centerDifference < 1);
    await popup.screenshot({ path: path.join(output, `popup-${width}.png`), fullPage: true });
  }
  await popup.screenshot({ path: path.join(output, 'popup-entry.png'), fullPage: true });
  assert.equal(await popup.locator('header button:visible').count(), 1);
  assert.equal(await popup.getByRole('button', { name: '打开设置', exact: true }).isVisible(), true);
  assert.equal(await popup.locator('#openOptions svg').count(), 1);
  assert.equal(await popup.locator('#openOptions').textContent().then(text => text.trim()), '');
  assert.equal(await popup.locator('#autoTranslation').textContent(), '自动');
  const selectionToggle = popup.getByRole('button', { name: '划词翻译', exact: true });
  await selectionToggle.click();
  await popup.waitForFunction(() => document.querySelector('#selectionTranslation').getAttribute('aria-pressed') === 'false');
  await popup.reload(); await popup.locator('#selectionTranslation:enabled').waitFor();
  assert.equal(await selectionToggle.getAttribute('aria-pressed'), 'false');
  const beforeDisabledLookup = calls.length;
  await pointAtWord(); await press('Control+Shift+k'); await page.waitForTimeout(150);
  assert.equal(await card.isVisible(), false);
  assert.equal(calls.length, beforeDisabledLookup);
  await page.locator('#selection').evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await press('Alt+Shift+Q');
  await page.locator('.wupage-translation').first().waitFor();
  await press('Alt+Shift+Q'); await page.waitForFunction(() => !document.querySelector('.wupage-translation'));
  await popup.bringToFront(); await selectionToggle.click();
  await popup.waitForFunction(() => document.querySelector('#selectionTranslation').getAttribute('aria-pressed') === 'true');
  await page.bringToFront();
  await page.locator('#selection').evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new PointerEvent('pointerup', { button: 0, bubbles: true }));
  });
  await page.locator('#wupage-selection-tools .trigger-dot, #wupage-selection-tools .trigger-line').first().click();
  await page.locator('#wupage-selection-tools .selection-translation').waitFor();
  checks.push('compact settings icon, automatic switch beside target language, independent selection toggle and paragraph shortcut');
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, checks, errors }, null, 2));
  console.log(JSON.stringify({ passed: true, checks, output }));
} catch (error) {
  for (const [index, page] of (context?.pages() ?? []).entries()) {
    console.error(JSON.stringify({ url: page.url(), errors, calls, state: await page.locator('body').innerText().catch(() => 'unavailable') }));
    await page.screenshot({ path: path.join(output, `failure-${index}.png`), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await context?.close(); await new Promise(resolve => server.close(resolve));
}
