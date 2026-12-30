// Optional extension browser regression; build dist/ first. No external translation API is used.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const output = path.join(root, ".npm-cache/pdf-scope");
await fs.mkdir(output, { recursive: true });
const fixture = await PDFDocument.create();
const font = await fixture.embedFont(StandardFonts.Helvetica);
for (let number = 1; number <= 40; number++) {
  fixture.addPage([595, 842]).drawText(`Scope page ${number}.`, { x: 60, y: 740, size: 12, font });
}
const webAddress = "https://example.invalid/paper";
for (const [index, action] of [
  { Dest: [fixture.getPage(1).ref, "XYZ", 60, 740, null] },
  { A: { S: "URI", URI: PDFString.of(webAddress) } }
].entries()) {
  fixture.getPage(index).node.addAnnot(fixture.context.register(fixture.context.obj({
    Type: "Annot", Subtype: "Link", Rect: [60, 737, 140, 751], ...action
  })));
}
const file = path.join(output, "scope.pdf");
await fs.writeFile(file, await fixture.save());
const moduleName = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(path.isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName);
const calls = [];
const gates = [];
let holdFirstTwo = false;
const server = createServer(async (request, response) => {
  try {
    if (request.method === "GET" && request.url === "/scope.pdf") {
      response.setHeader("content-type", "application/pdf");
      response.end(await fs.readFile(file));
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const texts = JSON.parse(JSON.parse(body).messages.at(-1).content).texts;
    calls.push(...texts.map(text => Number(/Scope page\s*(\d+)/u.exec(text)[1])));
    if (holdFirstTwo && gates.length < 2) await new Promise(resolve => gates.push(resolve));
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: {
      content: JSON.stringify(texts.map(text => text.replace(/Scope page\s*(\d+)\./u, "第 $1 页译文")))
    } }] }));
  } catch (error) { response.writeHead(500).end(String(error)); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let context;
try {
  context = await chromium.launchPersistentContext(path.join(output, `profile-${Date.now()}`), {
    ...(process.env.PDF_TEST_BROWSER ? { executablePath: process.env.PDF_TEST_BROWSER } : { channel: "chromium" }),
    headless: true, ignoreDefaultArgs: ["--disable-extensions"], args: ['--lang=zh-CN', "--enable-unsafe-extension-debugging"],
    viewport: { width: 1600, height: 1000 }, acceptDownloads: true
  });
  const browserSession = await context.browser().newBrowserCDPSession();
  await browserSession.send("Extensions.loadUnpacked", { path: path.join(root, "dist") });
  await browserSession.detach();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 30_000 });
  const base = `chrome-extension://${new URL(worker.url()).host}`;
  const reader = await context.newPage();
  const errors = [];
  reader.on("pageerror", error => errors.push(error.message));
  // Explicit opt-out isolates the manual scheduling and direct-download checks below.
  await reader.goto(`${base}/pdf.html?translate=0`);
  await reader.waitForSelector("#provider option", { state: "attached" });
  await reader.evaluate(async (port) => {
    const { data: settings } = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
    if (settings.pdfTranslationPageRadius !== 5) throw new Error("Default scope must be five pages");
    const provider = settings.providers.find(entry => entry.type === "deepseek");
    provider.baseURL = `http://127.0.0.1:${port}/v1`; provider.apiKey = "test-only";
    settings.activeProviderId = provider.id; settings.cacheEnabled = false;
    await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings });
  }, server.address().port);
  const openFixture = async () => {
    await reader.reload();
    await reader.waitForSelector("#provider option", { state: "attached" });
    await reader.locator("#fileInput").setInputFiles(file);
    await reader.waitForFunction(() => !document.querySelector("#translateDocument").disabled);
  };
  const scrollTo = async (number) => reader.evaluate(number => {
    const page = document.querySelector(`article[data-page="${number}"]`);
    window.scrollTo({ top: page.getBoundingClientRect().top + window.scrollY - 110, behavior: "instant" });
  }, number);
  const clickTranslate = async () => reader.evaluate(() => document.querySelector("#translateDocument").click());
  const waitIdle = async (expected) => {
    await assertEventually(() => assert.equal(calls.length, expected));
    await reader.waitForFunction(() => !document.querySelector("#translateDocument").disabled
      && document.querySelector("#statusToast").textContent.includes("翻译完成"));
  };
  await openFixture();
  await scrollTo(20);
  await reader.waitForTimeout(300);
  assert.equal(calls.length, 0, "Scrolling before activation must not translate");
  await clickTranslate();
  await waitIdle(11);
  assert.equal(calls[0], 20);
  assert.deepEqual([...calls].sort((a, b) => a - b), Array.from({ length: 11 }, (_, i) => i + 15));
  await reader.waitForTimeout(400);
  assert.equal(calls.length, 11, "An idle viewport must not expand the paid range");

  const edited = reader.locator('article[data-page="20"] .translation-block-text').first();
  await edited.fill("手动校对的译文");
  const editedBlock = edited.locator("..");
  const geometry = node => [node.style.left, node.style.top, node.style.width, node.style.height,
    node.querySelector(".translation-block-text").style.fontSize].map(parseFloat);
  const initialGeometry = await editedBlock.evaluate(geometry);
  const checkGeometry = async expected => {
    const current = await editedBlock.evaluate(geometry);
    assert.ok(current.every((value, i) => Math.abs(value - expected[i]) < 0.05),
      `Expected layout ${expected}, received ${current}`);
  };
  // Start with the caret in the text, then drag the handle with a real pointer.
  await edited.hover();
  const handle = editedBlock.locator(".translation-block-move");
  await handle.hover();
  const grip = await handle.boundingBox();
  await reader.mouse.down();
  await reader.mouse.move(grip.x + grip.width / 2 + 16, grip.y + grip.height / 2 + 12, { steps: 6 });
  await reader.mouse.up();
  const movedGeometry = await editedBlock.evaluate(geometry);
  assert.ok(movedGeometry[0] > initialGeometry[0] && movedGeometry[1] > initialGeometry[1]);
  await reader.keyboard.press("Control+z");
  await checkGeometry(initialGeometry);
  assert.equal(await edited.textContent(), "手动校对的译文");
  await reader.keyboard.press("Control+y");
  await checkGeometry(movedGeometry);
  await edited.press("End");
  await reader.keyboard.type("x");
  assert.equal(await edited.textContent(), "手动校对的译文x");
  await reader.keyboard.press("Control+z");
  assert.equal(await edited.textContent(), "手动校对的译文");
  await checkGeometry(movedGeometry);
  await editedBlock.evaluate(block => {
    block.querySelector(".translation-block-resize").dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 100, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 112, clientY: 108 }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    block.querySelector(".translation-block-font-increase").click();
  });
  const editedGeometry = await editedBlock.evaluate(geometry);
  assert.ok(editedGeometry.every((value, index) => value > initialGeometry[index]), "move, resize and font controls edited the block");
  const chooseView = async view => {
    await reader.locator("#pdfViewToggle").click();
    await reader.locator(`#pdfViewMenu button[value="${view}"]`).click();
    assert.equal(await reader.locator("#pages").getAttribute("data-view"), view);
    assert.equal(await reader.locator('#pdfViewMenu [aria-checked="true"]').getAttribute("value"), view);
  };
  const row = reader.locator('article[data-page="20"]');
  const position = () => row.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return (document.querySelector(".topbar").getBoundingClientRect().bottom - rect.top) / rect.height;
  });
  await reader.locator("#pdfFindToggle").click();
  const scope = reader.locator("#pdfFindScope");
  await scope.selectOption("translation");
  await reader.locator("#pdfFindInput").fill("手动校对");
  await reader.waitForFunction(() => document.querySelector("#pdfFindStatus").value.startsWith("1 / 1"));
  await reader.evaluate(() => window.scrollBy({ top: 340, behavior: "instant" }));
  const anchor = await position();
  for (const view of ["original", "translation", "both"]) {
    await chooseView(view);
    assert.equal(await row.locator(".original-panel").isVisible(), view !== "translation");
    assert.equal(await row.locator(".translated-panel").isVisible(), view !== "original");
    assert.equal(await scope.isVisible(), view === "both");
    assert.equal(await scope.inputValue(), view === "original" ? "original" : "translation");
    assert.equal(await reader.locator("#pdfFindNext").isEnabled(), view !== "original");
    assert.ok(Math.abs(await position() - anchor) < 0.005, "retain the reading position within the page");
    assert.equal(await edited.textContent(), "手动校对的译文");
    assert.deepEqual(await editedBlock.evaluate(geometry), editedGeometry);
  }
  await reader.locator("#pdfFindClose").click();
  assert.equal(calls.length, 11, "Switching views must reuse translations");
  await reader.locator("#fileInput").setInputFiles({ name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-invalid") });
  await reader.waitForFunction(() => document.querySelector("#statusToast").dataset.tone === "error" && document.querySelector("#loadingOverlay").hidden);
  assert.equal(await reader.locator("#documentName").textContent(), "scope.pdf");
  assert.equal(await reader.locator(".page-row").count(), 40);
  assert.equal(await edited.textContent(), "手动校对的译文");
  assert.deepEqual(await editedBlock.evaluate(geometry), editedGeometry);
  await scrollTo(25);
  await waitIdle(16);
  await reader.waitForFunction(() => [...document.querySelectorAll('article[data-page="20"] canvas')].every(canvas => !canvas.width && !canvas.height));
  assert.equal(await edited.count(), 0, "the offscreen text editor is also released");
  const deleted = reader.locator('article[data-page="25"] .translation-block-delete').first();
  await deleted.evaluate(button => button.click());
  assert.equal(calls[11], 26, "The current page is already translated, so its nearest missing page goes first");
  await scrollTo(20);
  await reader.waitForTimeout(400);
  assert.equal(calls.length, 16);
  assert.equal(await edited.textContent(), "手动校对的译文");
  await checkGeometry(editedGeometry);
  // The three layout edits must still be undoable after all editors were released.
  for (let i = 0; i < 3; i++) await reader.keyboard.press("Control+z");
  await checkGeometry(initialGeometry);
  for (let i = 0; i < 3; i++) await reader.keyboard.press("Control+Shift+z");
  await checkGeometry(editedGeometry);
  assert.equal(await edited.textContent(), "手动校对的译文");
  await scrollTo(25);
  await reader.waitForFunction(() => document.querySelector('article[data-page="25"] .original-panel .canvas-shell.is-rendered'));
  assert.equal(await deleted.count(), 0, "a deleted block stays deleted when the page is rebuilt");
  await scrollTo(20);
  await edited.waitFor();
  await reader.screenshot({ path: path.join(output, "reading-translated.png") });

  // Jump through one viewport to another in the same frame. Only the settled range is submitted.
  await reader.evaluate(() => {
    for (const number of [5, 35]) {
      const page = document.querySelector(`article[data-page="${number}"]`);
      window.scrollTo({ top: page.getBoundingClientRect().top + window.scrollY - 110, behavior: "instant" });
    }
  });
  await waitIdle(26);
  assert.equal(calls[16], 35);
  assert.equal(new Set(calls).size, 26);
  assert(calls.every(number => number >= 15));

  const options = await context.newPage();
  options.on("pageerror", error => errors.push(error.message));
  await options.goto(`${base}/options.html#pdfSettings`);
  await options.waitForFunction(() => document.querySelector("#pdfTranslationPageRadius").value === "5");
  await options.locator("#pdfTranslationPageRadius").fill("0");
  await options.locator("#save").click();
  await options.waitForFunction(async () => (await chrome.runtime.sendMessage({ type: "GET_SETTINGS" })).data.pdfTranslationPageRadius === 0);
  await clickTranslate();
  await waitIdle(26);
  await scrollTo(5);
  await waitIdle(27);
  assert.equal(calls.at(-1), 5);
  await scrollTo(6);
  await waitIdle(28);
  assert.equal(calls.at(-1), 6);
  assert(!calls.includes(4) && !calls.includes(7));

  // Download completes the entire document even when reading is limited to one page.
  const exportDocument = async (name) => {
    await reader.bringToFront();
    const downloadEvent = reader.waitForEvent("download", { timeout: 90_000 });
    await reader.locator("#downloadDocument").click();
    await reader.locator("#downloadTranslated").click();
    await reader.waitForFunction(() => document.querySelector("#pdfFontDialog").open || !document.querySelector("#downloadDocument").textContent.includes("选择导出方式"));
    if (await reader.locator("#pdfFontDialog").evaluate(dialog => dialog.open)) await reader.locator("#pdfFontBasic").click();
    const downloaded = await downloadEvent;
    const pdf = path.join(output, name);
    await downloaded.saveAs(pdf);
    const document = await PDFDocument.load(await fs.readFile(pdf));
    assert.equal(document.getPageCount(), 40);
    const firstLink = index => document.getPage(index).node.Annots().lookup(0);
    assert.equal(firstLink(0).lookup(PDFName.of("Dest")).get(0), document.getPage(1).ref);
    assert.equal(firstLink(1).lookup(PDFName.of("A")).lookup(PDFName.of("URI")).decodeText(), webAddress);
    await reader.waitForFunction(() => !document.querySelector("#downloadDocument").disabled);
  };
  await exportDocument("full-translated.pdf");
  assert.equal(calls.length, 40, "Export must translate every remaining page");
  assert.equal(new Set(calls).size, 40, "Export must reuse completed translations");
  await scrollTo(20);
  assert.equal(await edited.textContent(), "手动校对的译文");
  const lastPage = reader.locator('article[data-page="40"]');
  assert.equal(await lastPage.locator(".original-panel canvas").evaluate(canvas => canvas.width), 0,
    "Export-only pages must release their canvases");
  assert.equal(await lastPage.locator(".translation-block-text").count(), 0);
  assert.equal(await reader.evaluate(async () => (await chrome.runtime.sendMessage({ type: "GET_SETTINGS" })).data.pdfTranslationPageRadius), 0);
  await exportDocument("full-translated-repeat.pdf");
  assert.equal(calls.length, 40, "Repeated downloads must preserve translations and edits");
  await scrollTo(40);
  await lastPage.locator(".translation-block-text").waitFor();
  assert.match(await lastPage.locator(".translation-block-text").textContent(), /40/);
  assert.equal(calls.length, 40, "Opening a released preview must reuse its translated text");

  await options.locator("#pdfTranslationScope").selectOption("unlimited");
  assert.equal(await options.locator("#pdfTranslationPageRadiusField").isVisible(), false);
  await options.locator("#save").click();
  await options.waitForFunction(async () => (await chrome.runtime.sendMessage({ type: "GET_SETTINGS" })).data.pdfTranslationPageRadius === null);
  await clickTranslate();
  await waitIdle(40);
  assert.equal(new Set(calls).size, 40);
  assert((await reader.locator("#translateDocument").textContent()).includes("翻译全文"));

  // A settled jump must preempt obsolete slow requests and start the new page.
  await options.locator("#pdfTranslationScope").selectOption("nearby");
  await options.locator("#pdfTranslationPageRadius").fill("5");
  await options.locator("#save").click();
  await options.waitForFunction(async () => (await chrome.runtime.sendMessage({ type: "GET_SETTINGS" })).data.pdfTranslationPageRadius === 5);
  calls.length = 0;
  holdFirstTwo = true;
  await reader.bringToFront();
  await openFixture();
  await scrollTo(10);
  await clickTranslate();
  await assertEventually(() => assert.equal(gates.length, 2));
  assert.deepEqual(calls, [10, 11]);
  await scrollTo(30);
  await reader.waitForTimeout(300);
  assert(/第 25–35 页|翻译完成/u.test(await reader.locator("#statusToast").textContent()));
  await assertEventually(() => assert.equal(calls[2], 30));
  await waitIdle(13);
  gates.forEach(release => release());
  assert.deepEqual(calls.slice(2).sort((a, b) => a - b), Array.from({ length: 11 }, (_, i) => i + 25));
  assert.equal(new Set(calls).size, 13);
  const activeJumpCalls = [...calls];

  // A freshly opened PDF can be downloaded without first starting nearby translation.
  holdFirstTwo = false;
  calls.length = 0;
  await openFixture();
  assert.equal(calls.length, 0);
  assert.equal(await reader.locator("#downloadDocument").isEnabled(), true);
  await chooseView("original");
  await exportDocument("direct-translated.pdf");
  assert.equal(calls.length, 40);
  assert.equal(new Set(calls).size, 40);
  assert.equal(await lastPage.locator(".original-panel canvas").evaluate(canvas => canvas.width), 0);

  // Normal document-open entry points start the configured nearby range automatically.
  const pdfBytes = await fs.readFile(file);
  const automaticSources = ["file", "drop", "url"];
  for (const source of automaticSources) {
    calls.length = 0;
    await reader.goto(`${base}/pdf.html`);
    await reader.waitForSelector("#provider option", { state: "attached" });
    assert.equal(calls.length, 0, "A blank workspace has no document to translate");
    if (source === "file") {
      await reader.locator("#fileInput").setInputFiles(file);
    } else if (source === "drop") {
      const transfer = await reader.evaluateHandle(bytes => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(bytes)], "scope.pdf", { type: "application/pdf" }));
        return transfer;
      }, [...pdfBytes]);
      await reader.locator("#dropZone").dispatchEvent("drop", { dataTransfer: transfer });
      await transfer.dispose();
    } else {
      await reader.locator("#pdfUrl").fill(`http://127.0.0.1:${server.address().port}/scope.pdf`);
      await reader.locator("#pdfUrl").press("Enter");
    }
    await waitIdle(6);
    assert.equal(calls[0], 1, `${source}: automatic translation starts at the first page`);
    assert.deepEqual([...calls].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
    await reader.waitForTimeout(300);
    assert.equal(calls.length, 6, `${source}: automatic translation respects the nearby range`);
  }
  const secondFile = path.join(output, "second.pdf");
  await fs.writeFile(secondFile, pdfBytes);
  const firstPage = await reader.locator(".page-row .original-panel").first().boundingBox();
  assert.ok(firstPage, "The translated document is still open when the next file is dropped");
  const drag = await context.newCDPSession(reader);
  const dragPayload = {
    x: firstPage.x + 40, y: firstPage.y + 40,
    data: { items: [], files: [secondFile], dragOperationsMask: 1 }
  };
  try {
    await drag.send("Input.dispatchDragEvent", { type: "dragEnter", ...dragPayload });
    await drag.send("Input.dispatchDragEvent", { type: "dragOver", ...dragPayload });
    await reader.locator("#pdfDropOverlay").waitFor({ state: "visible" });
    await drag.send("Input.dispatchDragEvent", { type: "drop", ...dragPayload });
    await reader.locator("#pdfDropOverlay").waitFor({ state: "hidden" });
  } finally {
    await drag.detach();
  }
  await waitIdle(12);
  assert.equal(await reader.locator("#documentName").textContent(), "second.pdf");
  assert.deepEqual(calls.slice(6).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  await reader.screenshot({ path: path.join(output, "opened-auto-translated.png") });
  await reader.evaluate(() => {
    window.open = (url, target, features) => { window.openedLink = { url, target, features }; };
  });
  for (const panel of [".original-panel", ".translated-panel"]) {
    await scrollTo(1);
    const citation = reader.locator('article[data-page="1"] ' + panel + ' a.pdf-link');
    if (panel === ".translated-panel") {
      assert.equal(await citation.textContent(), "第 1 页译文");
      await citation.click({ modifiers: ["Alt"] });
      assert.ok(await reader.evaluate(() => document.activeElement.isContentEditable));
    }
    await citation.click();
    await reader.waitForFunction(() => {
      const rect = document.querySelector('article[data-page="2"] .canvas-shell').getBoundingClientRect();
      const top = document.querySelector(".topbar").getBoundingClientRect().bottom;
      return Math.abs(rect.top + rect.height * (1 - 740 / 842) - top - 12) < 2;
    });
    await reader.evaluate(() => { window.openedLink = null; });
    await reader.locator('article[data-page="2"] ' + panel + ' a.pdf-link').click();
    assert.deepEqual(await reader.evaluate(() => window.openedLink),
      { url: webAddress, target: "_blank", features: "noopener,noreferrer" });
  }
  assert.deepEqual(errors, []);
  const report = { samplePages: 40, defaultPages: 11, afterOverlap: 16, afterJump: 26,
    afterCurrentOnly: 28, afterFullExport: 40, afterUnlimited: 40, activeJumpCalls,
    fullExportPages: 40, directExportPages: 40, preservedEdit: true, repeatedExportReused: true,
    readingViews: ["original", "translation", "both"], preservedFindScope: true, exportFromOriginal: true,
    layoutUndoRedo: true, nativeTextUndo: true, linksOnBothSides: true, exportedLinks: true,
    automaticSources, automaticPages: 6, replacementDropAutoTranslated: true };
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  for (const release of gates) release();
  await context?.close();
  await new Promise(resolve => server.close(resolve));
}

async function assertEventually(check) {
  for (let attempt = 0; ; attempt++) {
    try { check(); return; } catch (error) {
      if (attempt >= 100) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}
