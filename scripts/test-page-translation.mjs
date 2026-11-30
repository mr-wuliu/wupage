// Optional browser regression against the built MV3 extension and a local model stub.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const chromeBrowser = process.env.CHROME_TEST_BROWSER;
const output = path.join(root, chromeBrowser ? ".npm-cache/chrome-translation" : ".npm-cache/page-translation");
await fs.mkdir(output, { recursive: true });
// A content script must parse as a classic script even when it reuses helpers
// also imported by the background worker or the PDF reader.
new vm.Script(await fs.readFile(path.join(root, "dist/content.js"), "utf8"));
const moduleName = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(path.isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName);
const calls = [];
let damagedOnce = false;
let releaseSlow;
const commentSources = [
  "Wonderful video!",
  "The footage and the information in these videos are so valuable that I could easily watch even more than an hour. Please make the videos longer!",
  "Please keep making these videos. See the previous episode for more details."
];
const commentTranslation = "这些视频中的素材和信息非常有价值，希望以后可以继续制作更长的视频。".repeat(6);
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Translation regression</title>
<style>body{margin:24px;font:16px/1.5 sans-serif}main{max-width:700px}code{white-space:nowrap}</style></head><body><main>
<h2>Review <em>request</em></h2>
<p id="rich">Use <code>first()</code> instead of <code>second()</code> before continuing.</p>
<div id="prose">Please <strong>review</strong> the attached contract.</div>
<p>Published <em>message</em>.<span contenteditable="plaintext-only">Unsent inline draft.</span></p>
<p hidden>Hidden private message.</p></main></body></html>`;
const server = createServer(async (request, response) => {
  try {
    if (request.method !== "POST") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(html);
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content);
    calls.push(input);
    if (input.texts.includes("Old pending message.")) await new Promise(resolve => { releaseSlow = resolve; });
    const translations = input.texts.map(text => {
      const plain = text.replace(/⟪WUPAGE(?:OPEN|CLOSE|BREAK)\d+⟫/gu, "").replace(/\s+/gu, " ").trim();
      if (commentSources.includes(plain)) {
        const parts = text.split(/(⟪WUPAGE(?:OPEN|CLOSE|BREAK)\d+⟫)/gu);
        let remaining = parts.filter(part => !part.startsWith("⟪WUPAGE") && /\p{L}/u.test(part)).length, offset = 0;
        const translated = [...commentTranslation];
        return parts.map(part => {
          if (part.startsWith("⟪WUPAGE") || !/\p{L}/u.test(part)) return part;
          const end = offset + Math.ceil((translated.length - offset) / remaining--);
          const value = translated.slice(offset, end).join(""); offset = end; return value;
        }).join("");
      }
      if (text === "Short source.") return "A translated sentence that needs to wrap naturally inside a narrow container. ".repeat(6);
      if (!text.includes("WUPAGE")) return `译文：${text}`;
      // Preserve structured inline markup; corrupt only the code-token sample
      // that this fixture deliberately uses to exercise recovery.
      if (text.includes("WUPAGEOPEN")) return `译文：${text}`;
      if (!damagedOnce) {
        damagedOnce = true;
        return "⟪WUPAGE0⟫ 替代 ⟪WUPAGE0⟫。";
      }
      return "先检查 ⟪WUPAGE1⟫，再使用 ⟪WUPAGE0⟫。";
    });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(translations) } }] }));
  } catch (error) { response.writeHead(500).end(String(error)); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let context;
try {
  context = await chromium.launchPersistentContext(path.join(output, `profile-${Date.now()}`), {
    ...(chromeBrowser || process.env.PDF_TEST_BROWSER ? { executablePath: chromeBrowser || process.env.PDF_TEST_BROWSER } : { channel: "chromium" }),
    headless: true, ignoreDefaultArgs: ["--disable-extensions"],
    args: chromeBrowser ? ['--lang=zh-CN', "--enable-unsafe-extension-debugging"] : ['--lang=zh-CN', `--load-extension=${path.join(root, "dist")}`],
    viewport: { width: 1000, height: 900 }
  });
  if (chromeBrowser) {
    // Branded Chrome loads test extensions through CDP in the isolated profile.
    const session = await context.browser().newBrowserCDPSession();
    await session.send("Extensions.loadUnpacked", { path: path.join(root, "dist") });
    await session.detach();
  }
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 15000 });
  const control = await context.newPage();
  await control.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`);
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const url = `http://127.0.0.1:${server.address().port}/`;
  await control.evaluate(async (baseURL) => {
    const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
    const provider = settings.providers.find(entry => entry.type === "deepseek");
    provider.baseURL = `${baseURL}v1`; provider.apiKey = "test-only";
    settings.activeProviderId = provider.id; settings.cacheEnabled = false;
    settings.sourceLang = "en"; settings.targetLang = "zh-CN"; settings.translationDisplayMode = "bilingual";
    await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings });
  }, url);
  await page.goto(url);
  await page.waitForSelector("#wupage-floating-ball", { state: "attached" });
  const original = await page.locator("main").innerHTML();
  const originalText = await page.locator("main").textContent();
  const message = (request, address = url) => worker.evaluate(async ({ url, request }) => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.tabs.sendMessage(tab.id, request);
  }, { url: address, request });
  const result = await message({ type: "TRANSLATE_PAGE" });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.failed, 0);
  assert.equal(result.data.translated, 4);
  assert.equal(damagedOnce, true);
  // The first request may already contain just this segment. Count its single
  // recovery independently of how the scheduler groups the initial batch.
  assert.equal(calls.filter(call => call.texts.some(text => text.startsWith("Use ⟪WUPAGE0⟫"))).length, 2);
  assert.equal(calls.some(call => /Unsent|Hidden private/u.test(JSON.stringify(call))), false);
  assert.deepEqual(await page.locator(".wupage-translation code").allTextContents(), ["second()", "first()"]);

  const modeReports = [];
  for (const width of [1000, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const mode of ["replace", "bilingual-accent", "bilingual"]) {
      const before = calls.length;
      await control.evaluate(async (mode) => {
        const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
        await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, translationDisplayMode: mode } });
      }, mode);
      await page.waitForFunction(mode => [...document.querySelectorAll(".wupage-translation")]
        .every(node => node.dataset.wupageDisplayMode === mode), mode);
      await page.waitForTimeout(250);
      assert.equal(calls.length, before, `Switching modes must reuse translations (${width}, ${mode}): ${JSON.stringify(calls)}`);
      // Replace mode can update inline text without creating a copied wrapper.
      assert.equal(await page.locator('[data-wupage-translated="true"]').count(), 4);
      assert.equal(await page.locator(".wupage-translation-pending").count(), 0);
      assert.equal(await page.locator("main").evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
      modeReports.push({ width, mode });
    }
  }
  await message({ type: "CLEAR_TRANSLATION" });
  assert.equal(await page.locator("main").innerHTML(), original);

  // Verify the Ctrl-click paragraph path uses the same protected-token pipeline.
  await message({ type: "SET_PARAGRAPH_MODE", enabled: true });
  await page.locator("#rich").dispatchEvent("click", { ctrlKey: true });
  await page.waitForSelector(".wupage-translation code");
  assert.deepEqual(await page.locator(".wupage-translation code").allTextContents(), ["second()", "first()"]);
  await message({ type: "CLEAR_TRANSLATION" });
  await message({ type: "SET_PARAGRAPH_MODE", enabled: false });
  assert.equal(await page.locator("main").textContent(), originalText);
  assert.equal(await page.locator(".wupage-translation").count(), 0);
  assert.deepEqual(await page.locator("#rich code").allTextContents(), ["first()", "second()"]);

  // Updates feeds can mix loose list items with paragraph-wrapped items.
  // Both must put bilingual prose below the source, including one-link items.
  await page.locator("main").evaluate(node => {
    node.innerHTML = `<ul id="updates">
      <li>2026-09-15 - The latest <a href="/release">release</a> improves training and retires support for older versions.</li>
      <li><p>2025-05-16 - Please upgrade to the latest <a href="/previous">release</a> to continue contributing training games.</p></li>
      <li>Support for older versions has been retired.</li>
      <li><a href="/install">Download and install the latest version</a></li>
    </ul><nav><ul><li><a href="/guide">User guide</a></li></ul></nav>
    <table><tbody><tr><td>Training status</td></tr></tbody></table>`;
  });
  const originalLists = await page.locator("main").innerHTML();
  const listResult = await message({ type: "TRANSLATE_PAGE" });
  assert.equal(listResult.ok, true, JSON.stringify(listResult));
  assert.equal(listResult.data.failed, 0);
  assert.equal(listResult.data.translated, 6);
  const listRequests = calls.length;
  const listReports = [];
  for (const width of [1000, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const mode of ["bilingual", "bilingual-accent", "emphasis", "replace"]) {
      await control.evaluate(async mode => {
        const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
        await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, translationDisplayMode: mode } });
      }, mode);
      await page.waitForFunction(mode => [...document.querySelectorAll(".wupage-translation")]
        .every(node => node.dataset.wupageDisplayMode === mode), mode);
      const items = await page.locator("#updates > li").evaluateAll((items, mode) => items.map(item => {
        const output = item.querySelector(".wupage-translation") ?? (mode === "replace" ? item : null);
        const sourceRects = [];
        const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode;
          if (!text.textContent.trim() || text.parentElement.closest(".wupage-translation")) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          sourceRects.push(...range.getClientRects());
        }
        return { translated:item.matches('[data-wupage-translated="true"]')||!!item.querySelector('[data-wupage-translated="true"]'),
          mode: output.dataset.wupageMode, display: getComputedStyle(output).display,
          top: output.getBoundingClientRect().top, sourceBottom: Math.max(...sourceRects.map(rect => rect.bottom)) };
      }), mode);
      for (const item of items) {
        assert.equal(item.translated,true);
        if (mode !== "replace") {
          assert.equal(item.mode, "block"); assert.equal(item.display,"block");
          assert.ok(item.top >= item.sourceBottom - 1, `Translation must follow the source: ${JSON.stringify(item)}`);
        }
      }
      assert.deepEqual(await page.locator("nav .wupage-translation, td .wupage-translation")
        .evaluateAll(outputs => outputs.map(output => getComputedStyle(output).display)), ["inline", "inline"]);
      assert.equal(await page.locator("#updates").evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
      assert.equal(calls.length, listRequests, "List mode changes must reuse translations");
      listReports.push({ width, mode, items });
      if (mode === "bilingual") await page.screenshot({ path: path.join(output, `lists-${width}.png`) });
    }
  }
  await message({ type: "CLEAR_TRANSLATION" });
  assert.equal(await page.locator("main").innerHTML(), originalLists);

  // YouTube comments use inline text hosts even for long prose. Pair each
  // whole comment with a separate line, including rich text and legacy hosts.
  await page.locator("main").evaluate((node, sources) => {
    const rich = 'Please <b>keep</b> making these videos. See <a href="/watch?v=example">the previous episode</a> for more details.';
    node.innerHTML = `<style>
      ytd-comment-view-model,ytd-comment-renderer{display:block;margin-bottom:20px}
      #comments #content-text{display:inline;white-space:pre-wrap}
      #nowrap-source{width:180px;white-space:nowrap}
    </style><section id="comments">${["ytd-comment-view-model", "ytd-comment-renderer"].map(renderer => {
      const host = renderer === "ytd-comment-renderer" ? "yt-formatted-string" : "yt-attributed-string";
      return sources.map((source, index) => `<${renderer}><div class="comment-body"><${host} id="content-text" class="style-scope ${renderer}"><span>${index === 2 ? rich : source}</span></${host}></div></${renderer}>`).join("");
    }).join("")}</section><div id="nowrap-source"><span>Short source.</span></div>`;
  }, commentSources);
  const originalComments = await page.locator("main").innerHTML();
  const commentResult = await message({ type: "TRANSLATE_PAGE" });
  assert.equal(commentResult.ok, true, JSON.stringify(commentResult));
  assert.equal(commentResult.data.failed, 0);
  assert.equal(commentResult.data.translated, 7);
  const commentRequests = calls.length;
  const commentReports = [];
  for (const width of [1000, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const mode of ["bilingual", "bilingual-accent", "emphasis", "replace", "bilingual"]) {
      await control.evaluate(async mode => {
        const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
        await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, translationDisplayMode: mode } });
      }, mode);
      await page.waitForFunction(mode => [...document.querySelectorAll(".wupage-translation")]
        .every(node => node.dataset.wupageDisplayMode === mode), mode);
      const comments = await page.locator("#comments #content-text").evaluateAll((hosts, mode) => hosts.map(host => {
        const output = host.querySelector(".wupage-translation") ?? (mode === "replace" ? host : null);
        const rect = output.getBoundingClientRect();
        const sourceRects = [];
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode;
          if (!text.textContent.trim() || text.parentElement.closest(".wupage-translation")) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          sourceRects.push(...range.getClientRects());
        }
        return { outputs: host.querySelectorAll(".wupage-translation").length,
          translated:host.matches('[data-wupage-translated="true"]')||!!host.querySelector('[data-wupage-translated="true"]'),
          insideHost: output.parentElement === host, mode: output.dataset.wupageMode,
          display: getComputedStyle(output).display, top: rect.top,
          sourceBottom: Math.max(...sourceRects.map(rect => rect.bottom)) };
      }), mode);
      assert.equal(comments.length, 6);
      for (const comment of comments) {
        assert.equal(comment.translated,true);
        if (mode === "replace" && comment.outputs === 0) continue;
        assert.equal(comment.outputs, 1);
        assert.equal(comment.insideHost, true);
        assert.equal(comment.mode, "block");
        assert.equal(comment.display, mode === "replace" ? "inline" : "block");
        if (mode !== "replace") assert.ok(comment.top >= comment.sourceBottom - 1,
          `Comment translation must start below the source: ${JSON.stringify({ width, mode, comment })}`);
      }
      assert.deepEqual(await page.locator("#comments a").evaluateAll(links => links.map(link => link.getAttribute("href"))),
        Array(mode === "replace" ? 2 : 4).fill("/watch?v=example"));
      assert.equal(await page.locator("#nowrap-source .wupage-translation").evaluate(node => getComputedStyle(node).whiteSpace), "normal");
      assert.equal(await page.locator("main").evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
      assert.equal(calls.length, commentRequests, "Comment mode changes must reuse translations");
      commentReports.push({ width, mode, comments });
      if (mode === "bilingual") await page.screenshot({ path: path.join(output, `comments-${width}.png`), fullPage: true });
    }
  }
  await message({ type: "CLEAR_TRANSLATION" });
  assert.equal(await page.locator("main").innerHTML(), originalComments);
  // The paragraph entry point must also select the full rich comment.
  await message({ type: "SET_PARAGRAPH_MODE", enabled: true });
  const richComment = page.locator("ytd-comment-view-model #content-text").nth(2);
  await richComment.locator("b").dispatchEvent("click", { ctrlKey: true });
  await richComment.locator(":scope > .wupage-translation:not(.wupage-translation-pending)").waitFor();
  assert.equal(await page.locator(".wupage-translation").count(), 1);
  assert.equal(await richComment.locator(".wupage-translation").textContent(), commentTranslation);
  await message({ type: "CLEAR_TRANSLATION" });
  await message({ type: "SET_PARAGRAPH_MODE", enabled: false });
  assert.equal(await page.locator("main").innerHTML(), originalComments);

  // Check rendered colors in Chromium: jsdom does not resolve modern CSS color
  // spaces or inherited WebKit text fill, and tiny RGB changes look identical.
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.locator("main").evaluate(node => {
    const cases = [
      ["Black text", "rgb(0, 0, 0)", "rgb(255, 255, 255)"],
      ["Light text", "rgb(240, 240, 240)", "rgb(18, 24, 28)"],
      ["Teal text", "rgb(15, 118, 110)", "rgb(255, 255, 255)"],
      ["Modern light page", "oklch(0.25 0.02 250)", "oklch(1 0 0)"],
      ["Modern dark page", "oklch(0.95 0.02 250)", "oklch(0.18 0.02 250)"],
      ["Wide gamut text", "color(display-p3 0.15 0.2 0.3)", "color(srgb 1 1 1)"]
    ];
    node.innerHTML = '<style>#color-cases span { color: inherit !important; }</style><section id="color-cases"></section>';
    const section = node.querySelector("section");
    cases.forEach(([text, color, background]) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = `${text} should retain a visible translation accent.`;
      paragraph.dataset.colorCase = text;
      Object.assign(paragraph.style, { color, backgroundColor: background, padding: "12px" });
      paragraph.style.setProperty("-webkit-text-fill-color", color);
      section.append(paragraph);
    });
  });
  const colorResult = await message({ type: "TRANSLATE_PAGE" });
  assert.equal(colorResult.ok, true, JSON.stringify(colorResult));
  assert.equal(colorResult.data.failed, 0);
  assert.equal(await page.locator(".wupage-translation").count(), 6);
  const colorReports = [];
  const colorRequests = calls.length;
  for (const mode of ["bilingual", "bilingual-accent", "emphasis", "replace", "bilingual-accent", "bilingual"]) {
    await control.evaluate(async mode => {
      const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
      await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, translationDisplayMode: mode } });
    }, mode);
    await page.waitForFunction(mode => [...document.querySelectorAll(".wupage-translation")]
      .every(node => node.dataset.wupageDisplayMode === mode), mode);
    const reports = await page.locator("#color-cases p").evaluateAll(paragraphs => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      const rgb = css => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = css;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const luminance = channels => {
        const [r, g, b] = channels.map(channel => channel / 255).map(channel => channel <= 0.04045
          ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return paragraphs.map(paragraph => {
        const source = getComputedStyle(paragraph);
        const output = getComputedStyle(paragraph.querySelector(".wupage-translation"));
        const originalColor = rgb(source.color);
        const translatedColor = rgb(output.color);
        const background = rgb(source.backgroundColor);
        const lighter = Math.max(luminance(translatedColor), luminance(background));
        const darker = Math.min(luminance(translatedColor), luminance(background));
        return { name: paragraph.dataset.colorCase, originalColor, translatedColor,
          paintedColor: rgb(output.webkitTextFillColor),
          layout: output.display, borderWidth: output.borderInlineStartWidth, tint: output.backgroundColor,
          difference: Math.hypot(...translatedColor.map((channel, index) => channel - originalColor[index])),
          contrast: (lighter + 0.05) / (darker + 0.05) };
      });
    });
    for (const report of reports) {
      assert.deepEqual(report.paintedColor, report.translatedColor, `Text fill must follow ${mode}: ${report.name}`);
      if (mode === "bilingual-accent") {
        assert.ok(report.difference >= 48, `Accent must be visibly different: ${JSON.stringify(report)}`);
        assert.ok(report.contrast >= 4.5, `Accent must remain readable: ${JSON.stringify(report)}`);
      } else assert.deepEqual(report.translatedColor, report.originalColor, `${mode} must preserve source color: ${report.name}`);
      if (mode === "emphasis") {
        assert.equal(report.layout, "block", report.name);
        assert.equal(report.borderWidth, "2px", report.name);
        assert.notEqual(report.tint, "rgba(0, 0, 0, 0)", report.name);
      }
    }
    assert.equal(calls.length, colorRequests, "Color mode changes must not request new translations");
    colorReports.push({ mode, cases: reports });
    await page.screenshot({ path: path.join(output, `colors-${mode}.png`) });
  }
  await message({ type: "CLEAR_TRANSLATION" });

  // A reused application row must reject the previous source's late response.
  await page.locator("main").evaluate(node => { node.innerHTML = '<p id="pending">Old pending message.</p>'; });
  const pending = message({ type: "TRANSLATE_PAGE" });
  await page.waitForSelector(".wupage-translation-pending");
  await assertEventually(() => assert.equal(typeof releaseSlow, "function"));
  await page.locator("#pending").evaluate(node => { node.firstChild.data = "Current message."; });
  releaseSlow();
  await pending;
  await page.waitForFunction(() => document.querySelector("#pending .wupage-translation")?.textContent === "译文：Current message.");
  assert.equal(await page.locator("main").textContent(), "Current message.译文：Current message.");
  await message({ type: "CLEAR_TRANSLATION" });
  assert.equal(await page.locator("main").textContent(), "Current message.");

  const countdownUrl = "https://portwatch-vi.xyz/";
  await context.route(countdownUrl, route => route.fulfill({ contentType: "text/html", body: `<!doctype html>
    <meta charset="utf-8"><title>Countdown regression</title><main>
    <aside id="countdown" aria-live="polite" style="width: 240px">
      <p id="cd-title">Executable release</p>
      <div id="cd-digits" style="display: flex; font-variant-numeric: tabular-nums">
        <div><span id="cd-d">04</span><small>days</small></div>
        <div><span id="cd-h">02</span><small>hours</small></div>
        <div><span id="cd-m">13</span><small>min</small></div>
        <div><span id="cd-s">35</span><small>sec</small></div>
      </div>
      <p id="cd-status">Time since release. Projects can now try to boot the real thing.</p>
      <p id="cd-foot">See the release notes for more details.</p>
    </aside><article><p id="news-text">A newly published report.</p></article></main>` }));
  await page.goto(countdownUrl);
  await page.waitForSelector("#wupage-floating-ball", { state: "attached" });
  const countdownStatus = "Time since release. Projects can now try to boot the real thing.";
  const countdownRequests = calls.length;
  const countdownResult = await message({ type: "TRANSLATE_PAGE" }, countdownUrl);
  assert.equal(countdownResult.ok, true, JSON.stringify(countdownResult));
  assert.equal(countdownResult.data.failed, 0);
  for (const mode of ["bilingual", "bilingual-accent", "replace"]) {
    await control.evaluate(async mode => {
      const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
      await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, translationDisplayMode: mode } });
    }, mode);
    await page.waitForSelector(`#news-text .wupage-translation[data-wupage-display-mode="${mode}"]`);
    assert.equal(await page.locator('#cd-title[data-wupage-translated], #cd-foot[data-wupage-translated]').count(), 2);
    const countdownHeight = () => page.locator("#countdown").evaluate(node => node.getBoundingClientRect().height);
    const height = await countdownHeight();
    for (const second of ["36", "37", "38"]) {
      await page.evaluate(({ status, second }) => {
        const element = id => document.getElementById(id);
        for (const id of ["cd-d", "cd-h", "cd-m"]) element(id).textContent = element(id).textContent;
        element("cd-s").textContent = second;
        element("cd-status").textContent = status;
      }, { status: countdownStatus, second });
      await page.waitForTimeout(250);
      assert.equal(await page.locator("#cd-s").textContent(), second);
      assert.equal(await page.locator("#cd-status").textContent(), countdownStatus);
      assert.equal(await countdownHeight(), height, `${mode} countdown must keep its height between ticks`);
    }
  }
  assert.equal(calls.slice(countdownRequests).flatMap(call => call.texts).includes(countdownStatus), false);
  await page.locator("#news-text").evaluate(node => { node.textContent = "A different report is now available."; });
  await page.waitForFunction(() => document.querySelector("#news-text .wupage-translation")?.textContent === "译文：A different report is now available.");
  await message({ type: "CLEAR_TRANSLATION" }, countdownUrl);
  assert.equal(await page.locator("#cd-status").textContent(), countdownStatus);

  const articleUrl = "https://roadtovr.com/layout-fixture/";
  await context.route(articleUrl, route => route.fulfill({ contentType: "text/html", body: `<!doctype html>
    <meta charset="utf-8"><title>Article layout regression</title>
    <style>
      body { margin: 0; font: 18px/1.5 sans-serif; } main { max-width: 830px; margin: auto; }
      .author-row { display: flex; align-items: center; gap: 8px; height: 43px; overflow: hidden; }
      .tdb-author-name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
      time { white-space: nowrap; } .comments { margin-inline-start: auto; }
      .wp-block-paragraph { margin-inline: clamp(10px, 3vw, 30px); padding-inline: 4px 7px; }
      figure { margin-inline: 0; aspect-ratio: 16 / 9; background: #def; }
    </style><body class="single-post"><main><article>
      <h1>Article title for readers</h1>
      <div class="author-row"><a class="tdb-author-name" href="#author">Jordan Carter</a>
        <div class="tdb_single_date"><time datetime="2026-11-19">November 19, 2026</time></div>
        <a class="comments" href="#comments">15</a></div>
      <p id="article-prose" class="wp-block-paragraph">The review covers <em>several new games</em> and includes
        a <a href="#video">link to a trailer</a> for readers.</p>
      <figure id="video" aria-label="Trailer"></figure>
    </article></main>` }));
  const setArticleMode = mode => control.evaluate(async mode => {
    const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
    await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, translationDisplayMode: mode } });
  }, mode);
  await setArticleMode("bilingual");
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.goto(articleUrl);
  await page.waitForSelector("#wupage-floating-ball", { state: "attached" });
  const articleOriginal = await page.locator("main").innerHTML();
  const articleReadStart = calls.length;
  const articleResult = await message({ type: "TRANSLATE_PAGE" }, articleUrl);
  assert.equal(articleResult.ok, true, JSON.stringify(articleResult));
  assert.equal(articleResult.data.failed, 0);
  for (const mode of ["bilingual", "bilingual-accent", "emphasis"]) {
    await setArticleMode(mode);
    const rendered = page.locator(`.wupage-translation[data-wupage-display-mode="${mode}"]`)
      .filter({ hasText: "The review covers" });
    await rendered.waitFor();
    for (const width of [1365, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const geometry = await rendered.evaluate(output => {
        const paragraph = document.getElementById("article-prose");
        const box = paragraph.getBoundingClientRect();
        const css = getComputedStyle(paragraph);
        const text = output.getBoundingClientRect();
        return { left: text.left - box.left - parseFloat(css.paddingLeft),
          right: box.right - parseFloat(css.paddingRight) - text.right, withinParagraph: output.parentElement === paragraph };
      });
      assert(geometry.withinParagraph && Math.abs(geometry.left) < 1 && Math.abs(geometry.right) < 1,
        `${mode} at ${width}px must follow the article paragraph insets: ${JSON.stringify(geometry)}`);
    }
    assert.equal(await rendered.locator("a").count(), 1, "The translated paragraph retains its inline link formatting");
    assert.equal(await page.locator(".author-row .wupage-translation").count(), 0);
  }
  assert(calls.slice(articleReadStart).some(call => call.texts.some(text => text.includes("The review covers"))));
  assert.equal(calls.slice(articleReadStart).some(call => call.texts.some(text => /Jordan Carter|November 19/u.test(text))), false);
  await message({ type: "CLEAR_TRANSLATION" }, articleUrl);
  assert.equal(await page.locator("main").innerHTML(), articleOriginal);
  assert.deepEqual(errors, []);
  const report = { browser: context.browser().version(), modes: modeReports, lists: listReports, comments: commentReports, colors: colorReports, placeholderRecovery: true, paragraphTranslation: true,
    hiddenAndDraftTextExcluded: true, sourceRestored: true, staleResponseDiscarded: true, countdownStable: true, articleInsetsStable: true, errors };
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log("PASS: built MV3 extension; 6 viewport/mode combinations, 6 list layouts, 8 comment layouts, inherited nowrap, 30 rendered color cases, protected text, drafts, Ctrl-click, source restoration, stale responses, stable countdowns and aligned article paragraphs");
} finally {
  releaseSlow?.();
  await context?.close();
  await new Promise(resolve => server.close(resolve));
}

async function assertEventually(check) {
  for (let attempt = 0; ; attempt++) {
    try { check(); return; } catch (error) {
      if (attempt >= 100) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}
